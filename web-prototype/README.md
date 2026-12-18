# Cricket Nets Scoring — Web Prototype + iOS Merge

A standalone, single-page web prototype for scoring a 10-over cricket match in
the nets, using the phone camera to track the ball and auto-score where it goes,
**plus the iOS merge** that wires the same detector ideas into the native
Swift app — with a toggle to switch detectors.

**No build step. No APIs. No keys. No accounts. No data leaves the page.**
Open `index.html` and it works — offline included.

## Unified structure

```
cricket-nets-web-prototype/
  index.html      — web prototype (open it, it works)
  app.js          — web match engine + camera pipeline + speed lab
  styles.css      — plain CSS, no frameworks
  README.md       — this file
  PUSH-PLAN.md    — how to get it onto GitHub (two options, nothing done yet)
  ios/            — NEW: drop-in Swift files for the native app
    DetectorToggle.swift         — detector toggle + router + SwiftUI picker
    MotionMaskerIntegration.swift — re-enables the repo's MotionMasker
    TrackNetLite.swift            — 3-frame temporal detector (CPU real,
                                    CoreML model = honest stub)
    README.md                     — why merge beats restart, how to add the
                                    files, test checklist
    INTEGRATION-PATCH.md          — step-by-step merge, no deletions
```

The files have **not** been moved into `web/` yet — the layout above is
conceptual, so the prototype still opens exactly as before. When the
repo decision lands (new private repo vs `web-prototype/` inside
CricketNets), the web files go under `web/` and `ios/` stays as-is;
nothing in either side needs rewriting for that move.

Shared between web and iOS:

- **Detector modes** — colour blob, motion mask, TrackNet (3-frame),
  BlurBall (3-frame), **YOLOv8 (trained, new Dec 17)**, auto. The web
  prototype runs colour + background subtraction + motion-streak +
  prediction; the iOS side adds the toggle, the MotionMasker re-enable,
  and the 3-frame detector, all feeding the same
  `BallDetector.Detection` downstream.
- **YOLOv8 status (17 Dec 2026, ~22:40 EST)** — real weights, converted:
  `models/best.pt` (6.25 MB, MIT, SHA-256 `2ce15e3e…bee18e`) ->
  `models/best.onnx` (11.7 MB, opset 12, verified: checker passes,
  input `(1,3,640,640)`, output `(1,5,8400)`, onnxruntime inference
  runs; copy at `web/models/best.onnx`). Web mode is live: pick YOLO
  in the Camera tab detector select; if the model fails to load it
  says so and falls back to colour, and after 3 YOLO misses it falls
  back to colour for a frame. iOS mode (`ios/YOLOv8CoreML.swift`,
  `.yolo` case in `DetectorToggle`) is wired and the model file now
  exists: `models/best.mlpackage` (5.9 MB, exported 17 Dec ~18:02 EST,
  coremltools 9.0). Drop it into the CricketNets target per
  `ios/INTEGRATION-PATCH.md` Step 5 and YOLO loads instead of falling
  back to colour. Full detail + A/B test: `REAL-MODELS.md`.
- **Scoring rules** — boundary in the air 6, bounced then over 4,
  gap 2–3, straight to a fielder 0–1; wickets, wides and no-balls
  always manual. The web 10-over engine (innings, chase, undo, over
  log) is the reference implementation for the native repo's ROADMAP
  "Later" item, "Over/innings structure".
- **Speed limits** — same frames-caught table on both sides: 60 fps
  is reliable to ~81 km/h and usable to ~130 km/h over 3 m of flight;
  30 fps roughly halves that. Full-pace bowling needs the native
  high-frame-rate build, not the browser.

## What it is

- **10-over match** — ball-by-ball scoring, wickets, run rate, strike rotation,
  second-innings chase with target / runs-needed / balls-left, undo, and an
  over-by-over log.
- **Camera ball tracking** — `getUserMedia` frames go to a canvas. Calibrate in
  two taps: capture the empty net, then hold the ball at the crease and tap it
  to lock its exact colour + size.
- **Field setup** — draggable fielders on a top-down oval, presets
  (standard / attacking / defensive / spread), left/right-hander flip, boundary
  size. Auto-score from where the ball ends up.
- **Speed lab** — throw simulated balls at 60–160 km/h and see what the tracker
  actually catches, with a frames-caught table per frame rate.
- **Wagon wheel + scorecard** — every scoring shot plotted by angle; full
  batting card with runs, balls, and dismissals.

## How to run

Option 1 — just open it:

```
open index.html        # macOS
```

Option 2 — serve it statically (needed for camera access on some browsers,
which require a secure context):

```
python3 -m http.server 8000
# then open http://localhost:8000
```

Camera permission is requested only when you press **Start camera**. If the
camera is unavailable or permission is denied, the app falls back to
**simulation mode** and says so on screen.

## The CV pipeline, explained

Everything runs on a **reduced-resolution frame (320×180)**, which is why the
target is ~0.6 ms/frame instead of ~10 ms at full resolution.

1. **Background subtraction** — you capture the empty net first. Each new frame
   is differenced against it, so only things that moved (the ball, a fielder
   shifting) light up. This is what makes the tracker robust to a busy net
   backdrop.
2. **Colour blob** — the ball's colour is locked by tapping it in the video.
   Pixels are matched in HSV with **luma normalisation**: hue and saturation
   are compared, brightness mostly ignored, so the same ball in sun and shade
   still matches. Matching pixels are grouped into connected blobs
   (4-neighbour flood fill); the biggest plausible blob is the ball.
3. **Motion-blur streak** — a fast ball doesn't look like a circle, it smears
   into a streak. When a blob's long axis is >2.5× its short axis it's treated
   as a streak: the axis gives direction, the length gives speed.
4. **Prediction** — a constant-velocity predictor projects the last known
   position forward when a frame is missed, so one dropped frame doesn't lose
   the track. The trail is capped at 24 points.

Speed is estimated from streak length: pixels per frame × (3 m of visible
flight across the frame width) × fps → m/s → km/h.

## Honest fps / speed limits

The ball is only visible for ~3 m of flight in the nets. Frames caught =
(3 m / speed) × fps. Fewer than ~2 frames in view = unreliable.

| Speed | 60 fps | 120 fps | 240 fps |
|------:|-------:|--------:|--------:|
| 60 km/h | ~10.8 frames — 🟢 reliable | ~21.6 — 🟢 reliable | ~43.2 — 🟢 reliable |
| 80 km/h | ~8.1 — 🟢 reliable | ~16.2 — 🟢 reliable | ~32.4 — 🟢 reliable |
| 100 km/h | ~6.5 — 🟡 usable | ~13.0 — 🟢 reliable | ~25.9 — 🟢 reliable |
| 120 km/h | ~5.4 — 🟡 usable | ~10.8 — 🟢 reliable | ~21.6 — 🟢 reliable |
| 140 km/h | ~4.6 — 🔴 unreliable | ~9.3 — 🟢 reliable | ~18.5 — 🟢 reliable |
| 160 km/h | ~4.1 — 🔴 unreliable | ~8.1 — 🟢 reliable | ~16.2 — 🟢 reliable |

The frame counts are raw maths — frames = (3 m / speed) × fps — but the
verdict is practical, not just arithmetic: at high speed the ball smears
between frames and the blob detector starts missing frames even when 4+
frames are nominally in view. In practice, from the prototype's testing:
**60 fps is reliable to ~81 km/h and usable to ~130 km/h; 30 fps roughly
halves that.** The app requests 240 fps, then 120, then 60 — but most
browsers clamp camera capture to 60 fps, so **full-pace bowling needs the
native high-frame-rate build**, not the browser.

The speed lab shows the same table live, computed from the measured camera
fps, so the numbers on screen are the ones that apply to your device.

## Auto-score rules

Where the ball ends up, relative to the field and the boundary:

| Outcome | Runs |
|---|---:|
| Crosses the boundary in the air | 6 |
| Bounces, then crosses the boundary | 4 |
| Lands in a gap between fielders | 2–3 |
| Goes straight to a fielder | 0–1 |

Wickets, wides, and no-balls are always manual buttons — the camera doesn't
decide those. Every camera suggestion appears as a confirm/dismiss prompt;
nothing is scored without the tap.

## LiDAR note

A browser **cannot pull raw LiDAR**. On a real iPhone the native app uses
ARKit `sceneDepth` for depth per pixel. This web version uses colour +
background subtraction + simulation instead, which is good enough to test the
scoring logic and the field setup, but not a substitute for the native depth
path.

## How it relates to the native Swift repo

The native iOS app lives at
[`Achyuta-Anandakrishnan/CricketNets`](https://github.com/Achyuta-Anandakrishnan/CricketNets)
(Swift, started July 2026):

- **M1** — live colour-blob tracking at 120 fps
- **M2** — LiDAR / reference calibration
- **M3** — field + physics scoring engine, stats + wagon wheel

This web prototype is the **quick-test / demo companion**: the same ideas,
runnable in any browser with zero setup, so the scoring rules, field presets,
and speed limits can be tried and shown to people without building the app.
The native app is the real build.

One direct link between the two: the **10-over match structure in this
prototype implements the native repo's ROADMAP "Later" item, "Over/innings
structure"** — the match engine here (innings, chase, undo, over log) is the
reference implementation that item can be built from.

## Files

```
index.html      — structure: score, camera, field, speed lab, scorecard tabs
app.js          — match engine, CV pipeline, field logic, speed lab
styles.css      — plain CSS, no frameworks
README.md       — this file
PUSH-PLAN.md    — how to get it onto GitHub (two options, nothing done yet)
.gitignore      — node_modules, .DS_Store
ios/            — iOS merge: DetectorToggle.swift, MotionMaskerIntegration.swift,
                  TrackNetLite.swift, README.md, INTEGRATION-PATCH.md
                  (drop into the CricketNets Xcode target — see ios/README.md)
```

## iOS merge — what is real vs stub

- **Real:** the detector toggle + router (colour / motion-mask /
  TrackNet / BlurBall / auto, with fallback to colour after 3 misses),
  the MotionMasker re-enable as a search-region gate, and the CPU
  3-frame detector in `ios/TrackNetLite.swift`.
- **Stub:** the trained TrackNet CoreML model only. `CoreMLTrackNetDetector`
  honestly returns nil until a TrackNet/BlurBall model file is added
  (conversion steps in `ios/TrackNetLite.swift`). The router falls back
  to colour instead of hallucinating. The YOLO model file is NOT a stub
  any more — `models/best.mlpackage` (5.9 MB) exists since 17 Dec
  ~18:02 EST; see the YOLOv8 status above.
- **Not restarted from scratch:** M1 (120 fps colour tracking),
  M2 (LiDAR calibration) and M3 (field + physics scoring) in the
  native repo are untouched — see `ios/README.md` for why merging
  beats deleting, and `ios/INTEGRATION-PATCH.md` for the merge steps.
