# Real phone test — Cricket Nets Scoring
Ready-to-test checklist. Do this on iPhone, in the nets, with a real ball.

## Before you go
- [ ] Web: open the prototype link in Safari (iPhone), Add to Home Screen
- [ ] iOS: open CricketNets in Xcode on Mac, ⌘B builds, run on iPhone (not simulator)
- [ ] Ball: red ball first, then white ball. Bring both.
- [ ] Phone mount: behind stumps, steady, landscape, nets fully in frame

## Web test (5 min)
1. Start camera, allow permission. If denied, it falls back to simulation — note that.
2. Calibrate: capture empty net, hold ball at crease, tap it.
3. Detector toggle: try Colour first, then Motion, then 3-frame Heatmap, then Hybrid.
4. Throwdowns at ~60, 80, 100 km/h. Note fps shown, detection count, peak km/h.
5. Score 6 balls: check runs, wicket button, wide/no-ball, undo.

## iOS test (10 min)
1. In Xcode, drop ios/DetectorToggle.swift, ios/MotionMaskerIntegration.swift, ios/TrackNetLite.swift into CricketNets target (see ios/INTEGRATION-PATCH.md — 3 files + ~15 lines in CameraController.swift).
2. Run on device, 120fps 2D mode first, then 3D LiDAR mode.
3. Same detector toggle test as web. Watch HUD: fallback to colour should be reported.
4. White ball test: Motion mode should beat Colour. If not, note contrast/brightness.
5. Fast ball: note where tracking drops — that is the real speed limit.

## What to record
- Mode that held best (Colour / Motion / Heatmap / Hybrid)
- Red vs white result
- Measured fps on device, detection count per throw
- Any freeze (calibration screen? tab switch? background?)
- Score errors: a 4 called a 2, etc.

## Known limits (honest)
- Web 60fps reliable to ~81 km/h, usable to ~130 km/h over 3m. Full pace needs native 120/240fps.
- Real TrackNet/BlurBall weights are NOT in this build — 3-frame mode is temporal heatmap. Real weights to try next: WASB tennis weights (MIT, Google Drive) and YOLOv8 cricket best.pt 6.25MB MIT on Hugging Face — see REAL-MODELS.md. Do not chase BlurBall / TrackNetV5 weights, neither is public.
- GitHub push is blocked until the Muse GitHub App is installed — see PUSH-PLAN.md. Local merged folder is ready to push the moment that is done.
