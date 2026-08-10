# TRACKING.md — the ball-tracking pipeline

> **Purpose.** The technical deep-dive on how a ball becomes a scored shot: architecture, stages,
> coordinate spaces, tuning parameters, and known failure modes. **Update this file in the same
> commit as any change to detection, tracking, calibration, physics, or the overlays.**
>
> Rule for this document: no number appears here that isn't in the source or a test. Anything not
> confirmed is marked **unverified**.
>
> Line references are against branch `colour-tracking-everywhere` at commit `674522f` **plus the
> uncommitted working-tree changes described in §6 B1**, as of 2026-08-10.

---

## 1. Architecture

There are **two capture paths**. They cannot run at the same time — ARKit permits one ARSession per
app, and an ARSession and an AVCaptureSession both want the back camera. `CaptureArbiter`
(`CricketNets/CaptureArbiter.swift:17`) enforces one owner and stops the previous one on acquire.

| Path | Owner | Capture | Depth | Azimuth |
|---|---|---|---|---|
| **Fast 2D** | `CameraController` | AVCaptureSession, target 120 fps (`CameraController.swift:72`) | none | not observable, reported as 0 |
| **3D (LiDAR)** | `DepthTrajectoryTracker` | ARKit `sceneDepth`, fastest supported video format (`DepthTrajectoryTracker.swift:173-175`) | per-frame depth map | measured |

**Both paths run the same three pieces.** `VNDetectTrajectoriesRequest` has been removed from the
repo entirely (`TrajectoryDetector.swift` deleted in `674522f`); there is no `import Vision` left in
the tree. The shared chain is:

```
BallDetector   find the ball in THIS frame, by colour        BallDetector.swift
BallTracker    follow it from the last frame, else re-scan   BallTracker.swift
ShotAssembler  decide which run of sightings was a shot      ShotAssembler.swift
```

A fix to any of the three lands on both paths. That is why the two diagnostic screens (Testing /
3D testing) report the same funnel and a result on one transfers to the other.

---

## 2. Stages and data flow

### Fast 2D path

```
AVCaptureVideoDataOutput (sessionQueue, BGRA, portrait-rotated)   CameraController.swift:226-242
  → BallTracker.track(in:profile:time:)                           CameraController.swift:347
      → follow: BallDetector.detect(region:, adaptive step, .nearest)   BallTracker.swift:142-152
      → else acquire: BallDetector.detect(step: acquireStep, .largest)  BallTracker.swift:163-164
  → looksLikeABall gate (skipped for followed hits)               CameraController.swift:354-357
  → SceneCalibration.planeSample(at:frameAspect:time:)            CameraController.swift:360
  → publish → DispatchQueue.main.async                            CameraController.swift:365-392
  → ShotAssembler.add / checkSettled (main thread)                CameraController.swift:400-426
  → onShotCompleted → AppState.record(planeSamples:)              ContentView.swift:69
  → ShotAnalysis.from2D → ScoringEngine.evaluate → ScoreResult    AppState.swift:63-82
```

### 3D LiDAR path

```
ARSession didUpdate frame (arQueue)                               DepthTrajectoryTracker.swift:237
  → BallTracker.track(in: frame.capturedImage, time: frame.timestamp)  :259
  → looksLikeABall gate (skipped for followed hits)               :272
  → ballDepth(at:) — two-pass, nearest confident reading          :289-292, :350-365
  → range gate 0.3 m … 5.0 m                                      :134-135, :294-301
  → LiDARCalibrator.cameraSpacePoint → worldPoint                 :304-307
  → publish → main → ShotAssembler                                :430-466
  → onShotCompleted → AppState.record(worldSamples:groundDirection:)   DepthNetsView.swift:42
```

The ARFrame is never retained past the delegate call — everything needed is copied out synchronously
(`DepthTrajectoryTracker.swift:238-247`), because ARKit's frame pool is small and stalls if frames
are held.

### Detection (`BallDetector.detect`, `BallDetector.swift:83`)

1. Clamp the optional normalized `region` into pixel bounds (`:91-101`).
2. Build a `BallProfile.Matcher` **once**, outside the loop (`:109`), then build a binary mask by
   sampling every `step`th pixel (`:110-127`).
3. Flood-fill **all** 8-connected blobs (`:130-159`) — every blob, so the right one can be chosen
   rather than assumed.
4. Convert the winning blob's centroid back to **full-frame** normalized coordinates by adding the
   region origin (`:164-179`). Omitting that step would send every downstream depth lookup and world
   coordinate somewhere else.
5. Pick a blob by `Preference` (`:182-192`): `.largest` when acquiring, `.nearest(to:radii:)` when
   following.

Equivalent-circle radius is back-scaled by the stride (`:173`) so a coarse scan and a fine scan
report the same radius for the same ball.

### Colour matching (`BallProfile.swift`)

Default space is **luma-normalised chroma** (`BallProfile.swift:25`, `:30`). `rgbToChroma`
(`:372`) divides Cb/Cr by luma with a floor of 0.04, so the same ball in sun and in shade lands on
the same point — asserted in `ColourSpaceTests.testChromaIsUnchangedByScalingBrightness`. HSV
(`:136-147`) is still selectable live from the Ball Tracker screen for comparison.

`BallProfile.Matcher` (`:81-131`) is the hot path: it flattens the profile into the handful of
constants a pixel test needs, pre-squares the chroma tolerance, and inlines `rgbToChroma` so the
per-pixel test is a dot product and a squared distance with no square root.
`BallProfile.matches(r:g:b:)` (`:70-72`) forwards to a freshly built matcher and is for one-off
checks and tests only — calling it per pixel rebuilds the reference chroma tens of thousands of
times per frame.

Two pixel formats reach this code and are **not** interchangeable: BGRA (fast path, requested at
`CameraController.swift:227`) and bi-planar YCbCr (ARKit `capturedImage`, not configurable).
`BallColor.withPixelReader` (`BallProfile.swift:326`) handles both and returns nil for anything else.
`PixelFormatTests` covers the round trip and the "unknown format returns nil, not noise" case.

---

## 3. Coordinate spaces, and where conversions happen

| Space | Origin / units | Produced by | Converted where |
|---|---|---|---|
| Capture buffer pixels | top-left, px | `CVPixelBuffer` | `BallDetector.swift:91-101, :164-179` |
| Detection normalized | **top-left**, x = fraction of width, y = fraction of height | `BallDetector.Detection.center` | — |
| `radiusNormalized` | fraction of **width** (not height) | `BallDetector.swift:175` | `PreviewMapping.length`, `ContentView.swift:262` |
| Flight-plane metres (2D) | x along ground, y up from ground, z = 0 | `SceneCalibration.planeSample`, `Calibration.swift:77-83` | the only place 2D geometry lives |
| Camera-local metres (3D) | ARKit camera, looks down −Z | `LiDARCalibrator.cameraSpacePoint`, `LiDARCalibrator.swift:105-113` | — |
| ARKit world metres (3D) | y up | `LiDARCalibrator.worldPoint`, `:116-119` | — |
| Field metres | striker at origin, +x off side (RH), +y down the ground | `ScoringEngine`, `FieldModel.swift:4-11` | — |
| Preview view points (2D) | aspect-fill of the buffer into the view | `PreviewMapping`, `ContentView.swift:246-265` | overlay only |
| Preview view points (3D) | `ARFrame.displayTransform(for:.portrait,viewportSize:)` | `BallTrackerView.swift:172`, `DepthTrajectoryTracker.swift:246` | overlay only |

Three conversions are load-bearing and easy to get wrong:

- **Aspect.** `metersPerNormalizedUnit` is metres per frame *width*, but normalized y spans the
  frame's *height*. `planeSample` takes `frameAspect` and applies it only to y
  (`Calibration.swift:81`). Converting both axes at the same rate flattens every launch angle by the
  aspect ratio. `BallPhysicsTests.testTheVerticalAxisIsScaledByTheFrameAspect` pins this.
- **Aspect-fill crop.** The preview layer uses `.resizeAspectFill` (`ContentView.swift:311`), so
  multiplying a normalized point by the view size ignores the crop and drifts worse toward the
  edges. `PreviewMapping` undoes it.
- **Landscape image vs portrait preview (3D).** ARKit's captured image is camera-native landscape.
  Overlays must go through `displayTransform` or they travel at right angles to the ball. Detection
  and depth stay in captured-image space throughout, so they remain self-consistent.

---

## 4. Tuning parameters and where they live

**Live sliders** (preferred over editing constants):

| Control | Screen | Backing property |
|---|---|---|
| How fussy about colour | Testing, 3D testing, Ball tracker | `CameraController.colourTolerance` (`:123`), `DepthTrajectoryTracker.colourTolerance` (`:142`), `BallTrackerModel.tolerance` |
| How hard a hit counts as a shot | Testing, 3D testing | `ShotAssembler.minShotSpeed` (`ShotAssembler.swift:22`) |
| Which way is down the ground | 3D testing | `DepthTrajectoryTracker.setGroundOffset` (`:210`) |
| Colour space (HSV / chroma) | Ball tracker | `BallProfile.space` (`BallProfile.swift:25`) |

All tolerance scaling goes through `BallProfile.loosened(by:)` (`BallTracker.swift:212-223`). Scaling
the HSV fields by hand is a known trap: chroma is the default space, so hand-scaling silently does
nothing (this was the 3D slider bug fixed in `674522f`).

**Constants**, with their defaults:

| Parameter | Default | Where | What it decides |
|---|---|---|---|
| `targetFPS` | 120 | `CameraController.swift:72` | fast-path capture rate |
| `acquireStep` | 6 | `BallTracker.swift:69` | full-frame stride; sets the **smallest ball that can ever be acquired** |
| `trackingStep` | 3 | `BallTracker.swift:51` | *finest* stride inside the predicted window |
| `samplesAcrossBall` | 12 | `BallTracker.swift:61` | target samples across the ball's diameter; the follow stride scales with apparent size and is floored at `trackingStep` (`:142-143`) |
| `bootstrapHalfWidth` | 0.30 | `BallTracker.swift:36` | first-follow window half-width, before velocity is known |
| `searchRadiusMultiple` | 5 | `BallTracker.swift:22` | window as a multiple of ball radius, once velocity is known |
| `minSearchHalfWidth` | 0.04 | `BallTracker.swift:26` | floor on the window |
| `predictionMargin` | 0.6 | `BallTracker.swift:41` | extra window as a fraction of expected travel |
| `trackingTolerance` | 2.5 | `BallTracker.swift:45` | colour loosening inside the window |
| `maxCoastSeconds` | 0.15 | `BallTracker.swift:48` | lock lifetime with no sighting |
| plausible radius band | 0.4× … 2.5× | `BallTracker.swift:182-185` | size continuity when choosing a blob |
| velocity smoothing | 0.3 old / 0.7 new | `BallTracker.swift:196-197` | first measurement taken whole (`:201-202`) |
| `looksLikeABall` | coverage < 0.25, concentration > 0.3 | `BallDetector.swift:55` | global-scan sanity gate |
| `minPixels` | 4 global / 3 in the follow window | `BallDetector.swift:87`, `BallTracker.swift:149` | speck rejection |
| `chromaTol` | 0.35 | `BallProfile.swift:30` | chroma match radius |
| `hueTol/satTol/valTol` | 0.04 / 0.20 / 0.28 | `BallProfile.swift:15-17` | HSV mode only |
| `loosened` ceilings | hue 0.5, sat/val 1.0, chroma 1.5 | `BallTracker.swift:214-220` | |
| `minShotSpeed` | 4.0 m/s | `ShotAssembler.swift:22` | struck vs carried |
| `settleSeconds` | 0.35 | `ShotAssembler.swift:25` | quiet time that ends a shot |
| `minSamples` | 3 | `ShotAssembler.swift:28` | fewest sightings worth fitting |
| LiDAR range gate | 0.3 … 5.0 m | `DepthTrajectoryTracker.swift:134-135` | |
| depth confidence gate | ≥ `.medium` | `DepthTrajectoryTracker.swift:407` | |
| depth patch radius | `min(12, ballRadiusPixels + 1)` | `DepthTrajectoryTracker.swift:361-362` | sized to the ball at its measured distance |
| cooldown | 10 s | `CameraController.swift:94` | post-shot re-arm |
| trail length | 12 sightings | `CameraController.swift:90` | drawn tail |

**Not persisted on purpose:** tolerances and colour space are stripped from `BallProfile`'s
`CodingKeys` (`BallProfile.swift:33-35`), so changing a default applies to already-saved
calibrations. `SceneCalibration` is not persisted at all (`AppState.swift:37-39`) — recalibrate each
session.

---

## 5. Current state

### Verified on device (per commit history `c3b771e`, `674522f`)

- **Per-frame detection works on a slow, clean target.** The Ball Tracker screen locks a ring onto a
  blue ball.
- **Geometry, scale and frame timing are right.** The Accuracy screen measures gravity at ≈9.81 m/s²
  from a drop. That single number requires detection to be on the real ball, depth to be the ball's
  distance, the unprojection to be correctly scaled, and the timestamps to be real.

### Verified only by unit test (not on device)

**121 XCTest functions across 12 classes** in `CricketNetsTests/` (XCTest throughout; no Swift
Testing, no UI-test target). They cover pure logic only: `BallPhysics` (2D and 3D fits, gravity
measurement, quadratic/linear fits), `BallDetector` against synthetic BGRA and YCbCr buffers,
`BallTracker` acquire/follow/coast/blob-choice, `BallProfile` and `BallColor` colour spaces and pixel
formats, the `ShotAssembler` state machine, `SceneCalibration.planeSample`, `ScoringEngine`,
`Field`/`SessionStats`, `PhonePlacement.rotate`, and the two pure statics
`DepthTrajectoryTracker.ballRadiusPixels` / `.horizontalForward`.

**Untested:** `CameraController`, the `DepthTrajectoryTracker` instance/ARKit path, `LiDARCalibrator`,
`AppState`, `CaptureArbiter`, `CaptureCapabilities`, and all 13 SwiftUI view files. No concurrency
tests, no performance tests. Whether the suite currently passes is **unverified** — it has not been
run against this working tree.

### Dead code

`MotionMasker.swift` and `SampleBuffer.swift` are **unreferenced** by anything but each other
(`MotionMasker.swift:50`). Both existed to build `CMSampleBuffer`s for the stateful Vision request.
They are kept because motion masking is the plan of record for a white ball, but a colour-tracking
version would difference pixel buffers directly.

`SceneCalibration.fromReference` (`Calibration.swift:45`) exists and is correct but has **no UI
caller** — manual (non-LiDAR) calibration is not reachable in the app.

---

## 6. Known blockers / open issues

### B1 — Tracking overlay lags the ball by roughly 5 frames

**Reported** 2026-08-10, branch `colour-tracking-everywhere`.

> Moving the ball in front of the camera, the drawn tracking ring visibly trails the real ball. It is
> nowhere near instantaneous.

**Status: partially addressed in the working tree, and only on the Ball Tracker screen.** As of
2026-08-10 16:27 there are uncommitted changes to `BallProfile.swift`, `BallDetector.swift`,
`BallTracker.swift` and `BallTrackerView.swift` attacking three of the causes below. `CameraController`
(fast 2D nets + Testing mode) and `DepthTrajectoryTracker` (3D nets + 3D testing) have **not** received
the publish-side fix and still lag.

Nothing in the code measures the latency, so the causes below are **mechanisms with citations, not
measurements**. Ranked by how much delay each can produce.

**5 frames is ambiguous:** ≈42 ms at 120 fps on the fast path, ≈83 ms at 60 fps on the AR paths.
Establishing which screen the report came from narrows the list sharply.

---

**1. The preview and the overlay are two independent pipelines, and only one of them waits for
detection.** *(structural — cannot be removed, only shrunk)*

`CameraPreview` wires `AVCaptureVideoPreviewLayer` straight to the session
(`ContentView.swift:306-324`); it displays frames with essentially no processing. The ring comes from
`camera.detection`, assigned only after a full detect plus a main-queue hop
(`CameraController.swift:347-392`). By construction the ring can never be newer than the image, and
its age is *one whole detection latency plus one main-queue hop plus up to one display refresh*.
`alwaysDiscardsLateVideoFrames = true` (`CameraController.swift:232`) guarantees the analysed frame
is systematically not the displayed frame. A 5-frame gap at 120 fps implies a detect-plus-publish
cost around 25–40 ms.

**2. Unbounded main-queue backlog on the publish hop.** *(fixed on the Ball Tracker screen only)*

`DispatchQueue.main.async` queues without bound. One hop per frame turns any main-thread slowness
into *permanent* lag — the backlog never drains while the camera runs, so the ring is drawn from a
detection several frames old for as long as the screen is open. This is the mechanism that best
explains "consistently ~5 frames" rather than "occasionally late".

- **Fixed in the working tree for `BallTrackerView`**: a single-slot claim
  (`BallTrackerView.swift:218`, `:251`) *drops* frames the main thread could not take instead of
  queueing them, so what reaches the screen is always the newest result rather than the oldest
  unshown one.
- **Still unfixed** in `CameraController.publish` (`:365-392`) and
  `DepthTrajectoryTracker.publish` (`:430-448`) — plus `DepthTrajectoryTracker.count(_:)` (`:422-427`),
  which schedules an *additional* unbounded main-queue block per frame purely to bump counters.

**3. Per-frame detection cost.** *(largely fixed in the working tree, in both paths)*

Two compounding problems, both now addressed:

- *Matcher rebuilt per pixel.* `profile.matches(r:g:b:)` re-derived the reference chroma from the
  stored HSV on every call. The detector now builds one `BallProfile.Matcher` per scan
  (`BallDetector.swift:109`, `BallProfile.swift:81-131`) with the tolerance pre-squared and
  `rgbToChroma` inlined, removing a square root per pixel.
- *The "cheap" narrow window was not cheap.* The follow window is sized in ball radii, so its **area**
  grows with the square of apparent size; at a fixed stride a ball held near the camera cost more
  samples than a full-frame scan while buying nothing, since what matters is how many samples land
  *on* the ball. `samplesAcrossBall = 12` (`BallTracker.swift:61`) now scales the stride with the
  ball (`:142-143`), floored at `trackingStep`, making a follow roughly constant-cost at any distance.

Residual, unaddressed: `track` runs follow and *then* acquire on failure (`BallTracker.swift:87-93`),
so a failed follow pays for both scans in one frame; and each `detect` call still allocates two
`[Bool]` arrays plus a BFS queue (`BallDetector.swift:110`, `:130`, `:132`). Absolute costs are
**unverified** — there is no instrumentation.

**4. Every frame invalidated the whole screen.** *(fixed on the Ball Tracker screen only)*

Publishing several `@Published` properties per frame fires `objectWillChange` for each, invalidating
the entire view. On the Ball Tracker screen that meant a new detection re-rendered the sliders,
picker, swatch and header at frame rate. The fix splits the ring's state into its own observable
(`BallSighting` / `BallSightingState`, `BallTrackerView.swift:11-20`, `:65`), drawn by a dedicated
`BallRing` view (`:271`), and throttles the text readouts to 10 Hz (`readoutInterval`, `:76`,
gate at `:232`) with the frame counters kept on the capture queue so throttling loses no frames.

**Still unfixed on the live paths:** `CameraController.publish` writes `funnel`, `detection`,
`wasFollowed`, `frameSize` and `trail` in one main-queue block (`:372-387`), and `funnel.framesSeen`
increments on **every** frame (`:372`) so there is never a quiet frame. `FastNetsView` /
`TestingView` rebuild `topHUD` including `MiniField` — a `Canvas` drawing 10–11 fielders
(`ShotHUD.swift:39-72`) — on every publish.

**5. Nothing extrapolates the drawn position forward, though the data exists.** *(unfixed everywhere)*

`BallTracker` maintains a velocity estimate in normalized units/second (`BallTracker.swift:80`,
`:188-207`) and uses it to aim the search window — but the drawn point is the raw measured centre
(`CameraController.swift:361`, `:378`; `ContentView.swift:291-297`). A system with known latency and
a velocity estimate could draw at `center + v·Δt`. It doesn't, so whatever latency remains is
displayed uncorrected. The same applies to the trail (`CameraController.swift:384`).

**6. Slow detection collapses the tracker into acquire-only mode.** *(unfixed; amplifier)*

`follow` drops the lock whenever `dt > maxCoastSeconds` (0.15 s, `BallTracker.swift:48`, gate at
`:110-113`). If detection is slow enough that consecutive *processed* frames are further apart than
that, every frame becomes a fresh acquire, which returns the **largest** blob anywhere in the frame
(`:163-164`). That can jump to a distractor or sit on the trailing part of a smear — read by a user
as lag rather than as a wrong pick. Self-reinforcing: slow detection → no follow → full scans → slow
detection.

**7. Centroid-of-blob sits behind the leading edge on a blurred ball.** *(inherent)*

The reported centre is the blob centroid (`BallDetector.swift:165-170`) and motion blur smears the
blob backwards. Sub-frame at hand-waving speed, so it contributes at shot speed but does **not**
explain the reported hand-waved case.

---

**Explicitly not implicated** (checked, so they aren't chased):

- **Coordinate conversions.** `PreviewMapping` (`ContentView.swift:246-265`) is a pure per-render
  calculation from `bufferSize` / `viewSize`. No round trip, nothing buffered. On the AR paths the
  display transform travels *with* the detection it belongs to (`BallTrackerView.swift:11-16`,
  `:218-224`), so there is no cross-frame mismatch either.
- **SwiftUI animation.** The only `.animation` modifiers on these screens are value-scoped to
  `camera.cooldownRemaining` (`ContentView.swift:67`) and `app.lastShot` (`DepthNetsView.swift:39`),
  so neither animates the ring's position.
- **Velocity smoothing** (`BallTracker.swift:196-197`) affects the *prediction window*, not the drawn
  point.
- **Capture-side buffering.** `alwaysDiscardsLateVideoFrames` drops rather than queues, so there is
  no backlog at the capture layer. The backlog was on the *UI* hop — see cause 2.

**How to localise what remains, without changing behaviour:** `TestingView` already shows
`framesSeen` (`TestingView.swift:90`). Detection frames per second, compared against 120, gives the
detection period directly, and the detection period is the lower bound on the overlay's age.

**Not yet done:** carry the fixes from `BallTrackerView` across to `CameraController` and
`DepthTrajectoryTracker`, which are the paths used in an actual match.

### B2 — Frame budget at shot speed

A struck ball crosses the view in ~0.08 s. `ShotAssembler.minSamples = 3` (`ShotAssembler.swift:28`)
and `DepthTrajectoryTracker.minSamplesPerShot = 3` (`:85`) are the floor for a fit, so on the 3D path
there is little headroom and none once a frame fails to resolve. `CapabilitiesView` /
`CaptureCapabilities.expectedFrames` (`CaptureCapabilities.swift:88-93`) computes the budget on the
actual device rather than from assumption. The open question it answers: **does AVFoundation's
`builtInLiDARDepthCamera` offer a depth-capable format faster than ARKit's ceiling on this device?**
If it does, moving the depth path onto it roughly doubles every sample count; the only thing lost is
camera pose, which a tripod does not need.

`minSamplesPerShot` could be 2 with a velocity-only fit — over 0.08 s the gravity correction is
negligible. `BallPhysics.launchVector(planeSamples:)` already accepts 2 (`BallPhysics.swift:207`);
the assembler is what still asks for 3.

### B3 — Portrait lock costs field of view

`project.yml` pins `UISupportedInterfaceOrientations` to portrait, so the capture's **short** axis
spans the world horizontally. `CaptureCapabilities.horizontalFOVDegrees(portrait:)`
(`CaptureCapabilities.swift:100-104`) quantifies the difference on device. Narrower view = fewer
frames per shot.

### B4 — LiDAR resolution and range

LiDAR is 256×192 and useful to ~5 m (`DepthTrajectoryTracker.swift:134-135`). A cricket ball covers
very few depth pixels at net range, so `ballDepth` takes the **nearest confident** reading in a
ball-sized patch rather than the mean (`:340-365`) — the ball is always in front of what is behind
it, and averaging drags the reading toward the net. Whether this resolves a real ball at range is the
mode's main accuracy risk; the resolve rate in the HUD is how you check.

### B5 — Depth may lag a fast ball

LiDAR depth is temporally smoothed, so a quickly crossing ball may be assigned depth belonging to
what was behind it. **Unverified.** The check is the Ball Tracker screen's LiDAR-vs-ball-size
comparison: if they diverge as the ball speeds up, this is real.

### B6 — `CameraController` never releases the capture arbiter

`CameraController.start()` acquires (`:167`) but `stop()` does not call
`CaptureArbiter.shared.release(id:)` — every other owner does (`LiDARCalibrator.swift:44`,
`BallTrackerView.swift:123`, `DepthTrajectoryTracker.swift:192`). Benign today because `acquire`
stops the previous holder anyway, but `currentOwner` stays stale after the fast path stops.

### B7 — White ball is not solvable by colour

White has almost no chroma, so it is genuinely indistinguishable from a sightscreen, pale netting or
an overcast sky. This is recorded as a test rather than left to be discovered:
`ColourSpaceTests.testWhiteIsNearlyIndistinguishableFromGreyInEitherSpace` asserts that a white
profile *does* match mid-grey. Carrying a white ball needs some combination of predicted-window
tracking (exists), motion masking (`MotionMasker`, unreferenced), and a size gate against depth (not
built) — we know the real diameter and, from LiDAR, the distance, so the expected apparent size is
computable and a sightscreen at 4 m fails it instantly. Which of the three it needs is empirical;
build it when the ball actually changes.

---

## 7. Failure modes and how to tell them apart

Each diagnostic screen isolates one stage.

| Screen | File | Answers | Read this |
|---|---|---|---|
| Ball tracker | `BallTrackerView.swift` | Can we see the ball at all? | Ring locks on; LiDAR and ball-size distances agree |
| Accuracy | `AccuracyTestView.swift` | Are the numbers real? | Gravity ≈ 9.81 from a ≥1.5 m drop |
| Testing (fast 2D) | `TestingView.swift` | Is the fast path healthy? | High **% followed**; plausible shot speed |
| 3D testing | `DepthTestingView.swift` | Is the funnel healthy? | `ball seen → 3D` close together |
| Limits | `CapabilitiesView.swift` | What can the hardware do? | ARKit vs AVFoundation max fps |

**The single most diagnostic number is "% followed, not re-scanned."** Low means every frame is an
independent strict scan of a motion-blurred target — the one thing that reliably fails, and the
failure mode the counter was built to expose (`CameraController.Funnel.followedShare`, `:58`).

Triage:

- `framesSeen` climbs but `ballSeen` doesn't → **detection**. Raise the colour tolerance, or
  recalibrate in the light you're actually playing in. Check the swatch really is your ball.
- `ballSeen` climbs but `% followed` is low → **continuity**. The window or the blob choice is
  wrong; the ball is being re-acquired from scratch every frame.
- `tooBroad` climbs → **colour gate too loose**. The blob covers ≥25% of the frame
  (`BallDetector.swift:55`).
- `ballSeen` climbs but `resolved` doesn't (3D) → **depth**. Move inside 5 m.
- Nothing found at all and no error → **no ball calibrated**. Both paths deliberately track nothing
  rather than tracking whatever moves (`CameraController.swift:338-343`,
  `DepthTrajectoryTracker.swift:253-256`).
- Accuracy reads ≈ half or double 9.81 → **scale**, usually depth. Near zero → depth pinned to the
  background. Wildly noisy between drops → detection jumping between objects
  (`AccuracyTestView.swift:188-196`).

### Ball colour

- **Blue** — works; distinctive against netting and turf.
- **Red** — should be fine. Hue wraparound is handled (`BallProfile.swift:142-144`) and chroma
  separates red from grass; asserted in `ColourSpaceTests.testBlueAndRedSitOnOppositeSidesOfChroma`.
  **Unverified on device.**
- **White** — see B7.
