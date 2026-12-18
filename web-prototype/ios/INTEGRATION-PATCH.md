# INTEGRATION-PATCH.md — merging the detector toggle into CricketNets

Target repo: `Achyuta-Anandakrishnan/CricketNets`, `main` at commit
`b2aac05` (the state these files were written against). No file in the
repo is deleted and no M1–M3 file is rewritten. The patch is additive:
four new files, ~15 lines of edits in `CameraController.swift`, and
the picker on one screen. (A fifth file, `best.mlpackage`, is exported
and ready at `models/best.mlpackage` — add it to the target per Step 5;
until then the YOLO mode reports not-loaded and falls back to colour.)

## Step 0 — Add the files (no code changes)

In Xcode, add to the `CricketNets` target (File → Add Files, or drag
into the `CricketNets/` group):

```
ios/DetectorToggle.swift          -> CricketNets/DetectorToggle.swift
ios/MotionMaskerIntegration.swift -> CricketNets/MotionMaskerIntegration.swift
ios/TrackNetLite.swift            -> CricketNets/TrackNetLite.swift
ios/YOLOv8CoreML.swift            -> CricketNets/YOLOv8CoreML.swift
```

No new frameworks, packages, or entitlements. They use only
AVFoundation / CoreMedia / CoreVideo / SwiftUI / Vision / CoreML,
already linked.

## Step 1 — CameraController: own a router and settings

In `CricketNets/CameraController.swift`, in the `// MARK: Detection
configuration` section, next to `private var tracker = BallTracker()`:

```swift
/// Detector choice + routing. Session-queue only, like `tracker`.
private var detectorRouter = DetectorRouter()
/// Main-thread settings store the picker binds to.
let detectorSettings = DetectorSettings()
```

In `start()` / `configureAndRun()`, wherever `tracker.reset()` is
called, add the router reset alongside it:

```swift
detectorRouter.reset()
```

In `stop()` and `armNow()`, next to the existing
`sessionQueue.async { self?.tracker.reset() }`, add:

```swift
sessionQueue.async { [weak self] in self?.detectorRouter.reset() }
```

## Step 2 — CameraController: route frames through the router

In the `captureOutput(_:didOutput:from:)` extension, replace the
detection call — and only that call:

Before (existing code, do not keep a copy of it elsewhere):

```swift
guard let hit = tracker.track(in: pixelBuffer, profile: profile, time: time) else {
    publish(nil, followed: false, sample: nil, frameSize: size)
    return
}
```

After:

```swift
// Route the frame to the selected detector. The router returns the
// same BallDetector.Detection the tracker returned, so everything
// below this line is unchanged.
detectorRouter.settings = detectorSettings.snapshot
guard let hit = detectorRouter.detect(sampleBuffer: sampleBuffer,
                                      profile: profile,
                                      time: time) else {
    publish(nil, followed: false, sample: nil, frameSize: size)
    return
}
```

Notes on what changed and what did not:

- `detectorRouter.detect` takes the `CMSampleBuffer`, not just the
  pixel buffer — `MotionMasker` needs the sample buffer to preserve
  frame timing.
- The returned value is `DetectorResult`, not `BallTracker.Result`,
  but it carries the same `.detection` and `.followed` fields, so
  the `guard hit.followed || hit.detection.looksLikeABall` check and
  the `calibration.planeSample(...)` / `publish(...)` calls below
  compile unchanged.
- `tracker` itself is **not deleted**. The router owns a `BallTracker`
  internally and uses it for the colour path. If you ever need to
  revert, delete the router lines above and restore the single
  `tracker.track(...)` call — a two-line revert.
- The cooldown, `latestBuffer` calibration sampling, funnel counting
  and `ShotAssembler` wiring are untouched.

Optional, for the HUD: publish the router's active source. In
`publish(...)`, add (main thread):

```swift
// Add these two @Published vars to CameraController if you want them:
// @Published var activeDetector: DetectorMode = .colourBlob
// @Published var detectorFellBack = false
// activeDetector = detectorRouter.activeSource
// detectorFellBack = <the last DetectorResult's fellBackToColour;
//   store it in a property in captureOutput before publish()>
```

Simplest correct version: store the last result in a session-queue
property in `captureOutput` (`lastDetectorResult = hit`), and read it
in `publish` on the main thread via a lock, mirroring how
`calibration` already uses `calibrationLock`. Do not read
`detectorRouter` directly from the main thread — it is session-queue
only.

## Step 3 — Add the picker to a screen

In the Nets tab (or the Ball Tracker / Testing screen — whichever
screen owns the `CameraController`), add:

```swift
DetectorPickerView(settings: cameraController.detectorSettings,
                   activeSource: cameraController.activeDetector,
                   fellBackToColour: cameraController.detectorFellBack,
                   consecutiveMisses: cameraController.detectorMisses)
```

`activeDetector` / `detectorFellBack` / `detectorMisses` are the
optional `@Published` vars from Step 2. If you skip them, pass the
defaults (`activeSource` defaults to `.colourBlob`) and the picker
still works — it just will not show live active-source feedback.
Do not skip the picker itself: without it there is no way to switch
modes on device, which is the point of the merge.

## Step 4 — MotionMasker dials (no code)

The motion-mask contrast/brightness sliders in the picker write to
`DetectorSettings`, which the router passes to
`MotionMaskerIntegration` every frame. Defaults are the ROADMAP
values (contrast 4.0, brightness −0.35). If the white-ball test
fires on the batter moving, raise contrast / lower brightness in the
picker and re-test — no rebuild of the masker is needed.

## Step 5 — Drop in the real YOLOv8 CoreML model (exported 17 Dec ~18:02 EST)

The YOLO mode is already wired (`.yolo` case in `DetectorToggle.swift`,
`YOLOv8CoreMLDetector`, YOLO confidence slider in the picker). The model
file now exists at `models/best.mlpackage` (5.9 MB, `model.mlmodel` +
`weight.bin` verified, log `models/EXPORT-LOG-COREML.txt`):

1. Add `best.mlpackage` to the CricketNets target. The generated
   class is named `best` by default; `YOLOv8CoreMLDetector.modelName`
   is already `"best"`, so nothing else changes. (Already exported with
   `yolo export model=models/best.pt format=coreml imgsz=640`; the ONNX
   sibling `models/best.onnx`, 11.7 MB, is also exported and verified.)
2. Re-run the test checklist in `ios/README.md` plus the YOLO-vs-
   colour A/B test in `REAL-MODELS.md` (10 balls each at 60 / 90 /
   120 km/h, red then white; start at confidence 0.25, try 0.5 —
   the noise test suggests 0.25 may be too low).

The old Step 5 (TrackNetV5 Lite / BlurBall) is superseded by YOLO
as the first trained model: do **not** do this as part of this merge.
When a trained TrackNetV5 Lite / BlurBall checkpoint exists:

1. Convert with coremltools (input 3× 320×180 RGB, output heatmap),
   INT8-quantise, add `TrackNetV5Lite.mlmodel` to the target.
2. In `DetectorToggle.swift`, change
   `private var temporal = TrackNetLiteDetector()` to
   `private var temporal: any TemporalBallDetector = CoreMLTrackNetDetector()`,
   and delete the `temporal.flavour = flavour` line in `temporalHit`.
3. Re-run the test checklist in `ios/README.md`, especially tests
   3–7 (fast ball, white ball, auto).

## Step 6 — Verify

1. ⌘B in Xcode. (No `swiftc` on the machine that wrote this, so
   this is the first real compile check — see ios/README.md.)
2. Run the test checklist in `ios/README.md` on device, in the nets.
3. If anything in the router misbehaves, the revert is Step 2 in
   reverse: restore `tracker.track(in:profile:time:)` and delete the
   four new files. M1–M3 are untouched, so the app is exactly where
   it was before the merge.
