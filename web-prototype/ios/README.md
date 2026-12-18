# Cricket Nets — iOS merge (detector toggle + MotionMasker + 3-frame model)

These four files drop into the **existing** CricketNets Xcode project
([Achyuta-Anandakrishnan/CricketNets](https://github.com/Achyuta-Anandakrishnan/CricketNets),
Swift, public). They delete nothing and rewrite no M1–M3 code.

## Why merge, not restart from scratch

Restarting would throw away work that is already verified on device:

- **M1 — live colour-blob tracking at 120 fps.** `BallDetector.swift`
  (per-frame colour blob, largest-vs-nearest preference, optical
  distance) + `BallTracker.swift` (follow with a predicted window,
  bootstrap half-width 0.30 for fast balls, velocity smoothing 0.3/0.7,
  0.15 s coast) + `CameraController.swift` (AVFoundation, 120 fps,
  BGRA, backpressure via `alwaysDiscardsLateVideoFrames`).
- **M2 — LiDAR / reference calibration.** Scene calibration turning
  image positions into metres, launch vector (speed, angle, azimuth),
  3D LiDAR mode at ~60 fps with a real left/right measurement.
- **M3 — field + physics scoring.** Draggable field, presets, physics
  scoring (drag + bounce + roll), wagon wheel, stats, persistence.
- **The debugging history.** `TRACKING.md` records *why* Apple Vision
  `VNDetectTrajectoriesRequest` was removed (it only reports objects
  already on a parabola — silent for a held or just-struck ball, with no
  way to tell "can't see it" from "it isn't flying yet"). A restart
  would re-learn that the hard way. `BallProfile.swift` (chroma
  matching, white-ball hue exemption at saturation < 0.2) and
  `ShotAssembler.swift` (min shot speed 4.0 m/s, settle 0.35 s) are
  tuned against real nets footage.

What this merge adds is a *choice of detector feeding that pipeline*,
plus the two fixes ROADMAP.md already lists under "Tracking noise":
re-enabling `MotionMasker` and a 3-frame temporal detector. The
scoring engine never sees the difference — it still gets
`BallDetector.Detection` values, exactly as today.

## Files in this folder

| File | What it is | Real vs stub |
|---|---|---|
| `DetectorToggle.swift` | `DetectorMode` enum (colour / motion-mask / TrackNet / BlurBall / **YOLOv8** / auto), `DetectorSettings` (persisted), `DetectorRouter` (routes each frame, falls back to colour after 3 misses), `DetectorPickerView` (SwiftUI picker) | **Real.** Wires into verified APIs only: `BallDetector.detect`, `BallTracker.track`, `BallProfile`. |
| `MotionMaskerIntegration.swift` | Re-enables the repo's existing `MotionMasker` as a search-region gate for the colour detector | **Real.** `MotionMasker` itself already exists in the repo (contrast 4.0, brightness −0.35, `maskedSampleBuffer(from:)`). This file only adds the region extraction + wiring. |
| `TrackNetLite.swift` | `TemporalBallDetector` protocol, `TrackNetLiteDetector` (CPU 3-frame detector), `CoreMLTrackNetDetector` (stub), `TrackNetSpeedTable` | **Mixed — read the header.** CPU detector is real code using colour + motion + prediction. There is **no trained TrackNet model** in this repo. The CoreML class is an honest stub that returns nil until a real TrackNet model file is added. (The YOLO model file, `models/best.mlpackage`, is separate — see the row below.) |
| `YOLOv8CoreML.swift` | `YOLOv8CoreMLDetector` — Vision + CoreML wrapper for the real YOLOv8 cricket-ball model (`best.mlpackage`) | **Real code, model file ready.** The detector, its Vision parsing, and the router wiring (`.yolo` case, YOLO confidence slider, auto prefers YOLO when loaded) are all written, and the `.mlpackage` now exists at `models/best.mlpackage` (5.9 MB, exported 17 Dec ~18:02 EST, `model.mlmodel` + `weight.bin` verified). Add it to the CricketNets target and `isModelLoaded` is true. `best.onnx` (11.7 MB, verified) already exists at `models/best.onnx` for the web side. |
| `INTEGRATION-PATCH.md` | Step-by-step merge, file by file | Instructions only. |
| `README.md` | This file | — |

## How to drop these files in

1. In Xcode, add the four `.swift` files to the `CricketNets` target
   (File → Add Files, or drag into the `CricketNets/` group). No new
   frameworks, no packages, no entitlements: they use only
   AVFoundation / CoreMedia / CoreVideo / SwiftUI / Vision / CoreML,
   which the target already links (Vision + CoreML are Apple
   frameworks, no package needed).
2. Follow `INTEGRATION-PATCH.md` — it is ~15 lines of edits in
   `CameraController.swift` plus adding `DetectorPickerView` to one
   screen. Nothing else in the app changes.
3. Build with ⌘B. There is no `swiftc` on this machine, so the first
   real compile check is Xcode on your Mac (see "Verification" below).

## How the toggle works

```
Camera (120 fps, BGRA)
  → DetectorRouter.detect(sampleBuffer:profile:time:)
      ├─ colourBlob:     BallTracker.track(...)            [M1, unchanged]
      ├─ motionMask:     MotionMasker region → BallDetector.detect(region:)
      ├─ trackNet3Frame: TrackNetLiteDetector (CPU) or CoreML model
      ├─ blurBall3Frame: same, streak-weighted
      ├─ yolo:           YOLOv8CoreMLDetector (best.mlpackage — add the package to the target to load it)
      └─ auto:           colour, unless white ball → motion,
                         unless YOLO loaded → YOLO, unless fast ball → 3-frame
  → same BallDetector.Detection as today
  → CameraController.publish → ShotAssembler → scoring (unchanged)
```

- **Fallback:** any non-colour detector that misses 3 frames in a row
  falls back to colour for that frame. The HUD shows "fell back to
  colour" so a silent model can never be mistaken for an empty net.
- **Auto:** white ball (calibrated saturation < 0.2 — the same
  threshold `BallProfile` already uses) → motion mask. Last measured
  image-plane speed > ~0.9 normalised units/s → 3-frame model.
  Otherwise colour.
- **Persistence:** the mode, motion dials and confidence threshold are
  `@AppStorage`, so the choice survives relaunches like the field and
  calibration already do.

## What is real vs stub (the short version)

- **Real:** toggle, router, fallback, auto logic, MotionMasker
  re-enable (region gating), CPU 3-frame detector, speed table,
  SwiftUI picker.
- **Stub:** the TrackNet CoreML model. `CoreMLTrackNetDetector.load()` returns
  false and `detect` returns nil until a real
  `TrackNetV5Lite.mlmodel` is added — by design, so the router falls
  back to colour instead of hallucinating. Conversion steps are in
  the `TrackNetLite.swift` header: PyTorch checkpoint → coremltools
  (input 3× 320×180) → INT8 quantise → add to target → flip one
  declaration in `DetectorToggle.swift`.
- **Real since 17 Dec ~18:02 EST:** the YOLO model file —
  `models/best.mlpackage` (5.9 MB, `model.mlmodel` + `weight.bin`
  verified). Add it to the target and the `.yolo` mode loads.
- **Not in this merge:** the 10-over match engine. That lives in the
  web prototype (`../app.js`) and is the reference implementation for
  the native repo's ROADMAP "Later" item "Over/innings structure".
  Porting it to Swift is a separate, later step — deliberately not
  bundled here, so this merge stays reviewable.

## Test checklist (on device, in the nets)

Run each row with each detector mode where marked. The funnel
(`CameraController.funnel`) and the picker's active-source readout
tell you which detector actually produced each hit.

| # | Test | Expect |
|---|---|---|
| 1 | Slow ball, red ball, colour mode | Tracked every frame; trail smooth; shot recorded |
| 2 | Fast ball (throwdown, then full pace), colour mode | Note the speed where it starts dropping frames — compare with the speed table (60 fps reliable to ~81 km/h, usable to ~130 km/h over 3 m) |
| 3 | Same fast ball, TrackNet mode | Fewer dropped frames than colour at the same speed; fallback counter stays at 0 |
| 4 | Same fast ball, BlurBall mode | Streaky ball still tracked; check the trail follows the streak axis, not the net |
| 5 | White ball, colour mode | Expect misses / false locks on sightscreen or netting — this is the known failure, record it |
| 6 | White ball, motion-mask mode | Tracked; sightscreen ignored (it does not move). If the mask also fires on the batter moving, tighten contrast up / brightness down from 4.0 / −0.35 |
| 7 | White ball, auto mode | Router picks motion mask automatically; HUD shows the reason |
| 8 | Red ball, auto mode, gentle throw | Router stays on colour; HUD shows "colour first" |
| 9 | Red ball, auto mode, fast throw | Router switches to 3-frame once speed is established; HUD shows the reason |
| 10 | Net background, no ball, any mode | No detections, no phantom shots; funnel `ballSeen` stays ~0 |
| 11 | Model detector with no ball for 10+ frames | After 3 misses it falls back to colour once, then reports misses honestly — it must never invent a detection |
| 12 | Kill the app mid-session, relaunch | Detector mode + motion dials persisted; calibration + field intact (existing persistence, regression check) |

## Verification status

- `swiftc` is **not** available on this machine, so no local
  compile check was possible. The code was written against the
  verified signatures in the repo at commit `b2aac05`:
  `BallDetector.detect(in:profile:region:step:minPixels:preferring:)`,
  `BallDetector.Detection` (center / radiusNormalized / pixelCount /
  totalMatched / scannedPixels / looksLikeABall),
  `BallTracker.track(in:profile:time:) -> Result?`
  (`Result.detection`, `Result.followed`),
  `MotionMasker.maskedSampleBuffer(from:)` / `contrast` /
  `brightness` / `reset()`, `BallProfile.matches` and
  `saturation`. First real check is ⌘B in Xcode, then the checklist
  above on device.
- The web prototype in `../` is the companion demo and was not
  changed by this merge except for its README (see the top-level
  README for the unified layout).
