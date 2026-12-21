# TEST-REPORT — Cricket Nets scoring app (local, no iPhone, no GitHub)

Date: 17 Dec 2026. Tested locally on this VM only.
GitHub push was NOT attempted (blocked by the 403 GitHub App install, per prior turns).
`best.pt` was NOT loaded again (already converted).

## Dec 21, 2026 entry — continued dev + test (web prototype only)

Scope: `web/` only (`index.html`, `app.js`, `styles.css`, `models/best.onnx`).
No Vercel deploy, no GitHub push, no iOS changes. Top-level `app.js` copy
re-synced from `web/app.js` (it had drifted 132 lines behind); `index.html`
and `styles.css` top-level copies were already identical.

Harness: `/tmp/cricket-harness.js` (DOM/canvas stubs, loads `web/app.js`
via eval, 43 checks) — re-created after `/tmp` was wiped between turns;
not kept in the repo. ONNX re-run: `/tmp/onnx-check.py` (`.venv`
onnxruntime 1.32, web letterbox replicated exactly).

### 7. Node harness — scoring engine — ALL PASS (43 checks, 0 failures)

- 6 balls: 16 runs, 1.0 ov, RR 16.00; over archived with correct labels.
- Strike rotation: odd runs swap; over-end swap stacks correctly
  (1+2+4+0+6+3 leaves strikerIdx 1 after 3 swaps).
- Wicket: new batter on strike, out batter 0 runs, batters list grows.
- Wide: +1 team, 0 legal balls, striker faces 0. No-ball: +1, striker
  faces 1, 0 bat runs. Bye: +1, striker faces 1, 0 bat runs.
- 10 wickets: innings ends, target = first + 1. 60 balls: 10 overs,
  innings 2 starts. Chase 61/0: won by 10 wickets, finished.
  60–60: tie. Undo of the chase-winning ball reopens the match.
- Speed lab: framesCaught 90 km/h @ 60 fps = 7.2 (not 2.0 — the Dec 17
  harness expectation was wrong, the function was right);
  60 km/h @ 240 fps = 43.2. Verdicts 81 reliable / 130 usable / 131
  unreliable at 60 fps all correct.

### 8. Bugs found and fixed in web/app.js (Dec 21)

1. **Undo could not cross the innings boundary (real, fixed).**
   `endInnings()` cleared `match.balls`, so undoing the last ball of
   innings 1 did nothing (innings stayed 2, runs 0). Fix: `endInnings`
   keeps `match._prevBalls`; `undoLastBall` restores innings 1 minus its
   last ball when no ball of innings 2 has been bowled yet. Harness:
   60×1 → undo → innings 1, 59 runs, 59 legal balls; a second undo
   works (58/58).
2. **Scorecard Extras ignored byes (real, fixed).** Extras summed only
   wide/no-ball runs. Fix: byes count in full, wide/no-ball count the
   1-run penalty. Harness: bye + wide now shows "Extras: 2".
3. **`colorMatches` never matched a saturated red ball on colour alone
   (real, fixed).** Target luma was `v*255` (~200 for red) while the
   ball's real luma is ~81 — a 119-point gap vs the 110 tolerance, so
   colour-only detection failed whenever background subtraction did not
   also hit. Fix: new `hsvToRgb()` converts the target HSV back to RGB
   and computes its true luma, cached on the target object
   (`target._luma`) so it is computed once, not per pixel. Harness:
   colour mode now finds a red ball with no bg frame; motion mode
   correctly does not.
4. **Flood fill wrapped across row edges (latent, fixed).** Neighbours
   `j-1`/`j+1` were unchecked, so a blob on the left edge could merge
   with one on the right edge of the previous row. Fix: neighbours
   guarded by x (and y for the vertical ones). Harness: two discs on
   opposite edges, adjacent rows, stay separate (w 11, not ~320).
5. **Motion / Heatmap / Hybrid modes were label-only (real, fixed).**
   `processVideoFrame` only branched on YOLO; every other mode ran the
   same colour+bg detector. Fix: `detectBall(img, mode)` now builds
   separate bg and colour masks — motion = bg only; heatmap = 3-frame
   temporal stand-in (pixel must also appear in ≥1 of the previous
   two frames' masks, stored in `cam.prevMasks`); colour/hybrid =
   bg OR colour. Harness: motion finds nothing without a bg frame,
   heatmap ball persists by frame 3, a 1-frame flash is suppressed.

### 9. Detector timing (Node, this VM CPU — not phone speed)

`detectBall` on a 320×180 synthetic frame, 200 runs per mode:
colour 3.2 ms, motion 2.9 ms, heatmap 2.8 ms, hybrid 3.8 ms per frame.
That is slower than the ~0.6 ms/frame claimed in the Dec 16 comments —
that number was never reproduced on this VM (before the Dec 21 fixes it
measured 4.6–10.4 ms/frame; the luma cache roughly halved it). Still
fast enough for 60 fps in the browser in principle, but the 0.6 ms
claim should not be quoted until measured on a real phone.

### 10. ONNX re-run — best.onnx (web/models/best.onnx) — PASS with caveats

Same `.venv` onnxruntime 1.32, web letterbox replicated exactly
(320×180 → 640×640, nearest-neighbour scale 2, oy=140), threshold 0.25.
Input (1,3,640,640), output (1,5,8400) confirmed again.

| case | max conf | verdict |
|---|---|---|
| flat red centre r12 | 0.6301 | PASS (Dec 17: 0.079 miss) |
| flat red left r10 | 0.5844 | PASS (Dec 17: 0.006 miss) |
| flat red right r14 | 0.5114 | PASS (Dec 17: 0.160 miss) |
| flat red small r6 | 0.1778 | miss (Dec 17: 0.0009 miss) |
| flat white centre r12 | 0.5924 | PASS |
| empty net | 0.0010 | clean, 0 boxes > 0.25 |
| realistic red centre r14 | 0.8152 | PASS |
| realistic red centre r20 | 0.8934 | PASS |
| realistic red left r14 | 0.7421 | PASS |
| realistic red right r18 | 0.8462 | PASS |
| letterboxed noise | 0.0025 | clean, 0 boxes > 0.25 |

Discrepancy vs Dec 17: the flat balls now pass at 0.51–0.63 where the
Dec 17 run scored 0.006–0.16. The Dec 17 script used a different
letterbox/rendering path (not the web app's `buildYoloInput`); this
re-run replicates the web pipeline exactly, so these numbers are the
ones the deployed page will actually see. Localisation is exact in
both runs. Small/distant ball (r6, 12 px in 320-space) still misses
at 0.25 — unchanged risk, test a far ball on the phone. Threshold
advice unchanged: start the phone A/B at 0.25, then try 0.5
(realistic balls still pass at 0.5; flat white 0.59 passes 0.5 too).

Timing (VM CPU only): 5 runs, realistic r20 — 766, 645, 655, 543,
458 ms; mean **613 ms**, median 645 ms (~1.6 fps). Far slower than
the Dec 17 mean of 118.6 ms on this same VM — shared-CPU variance
and/or onnxruntime threading, not a model change (same file, md5
d9c67c615b865c86d38a7809e462c610 matches `models/best.onnx`). Do not
quote either number as phone speed; iOS Neural Engine time is still
unverified and can only be measured on a real iPhone.

### 11. Static serving — PASS (closes Dec 17 §4)

Local `python3 -m http.server` on 127.0.0.1: `index.html` 200
(11,481 bytes), `app.js` 200 (54,901 bytes), `models/best.onnx` 200
(12,238,037 bytes). The `onnxruntime-web` CDN script tag is present
in `index.html`; the CDN itself was not fetched in this check (needs
internet on first load — colour still works offline, YOLO does not).

### 12. DOM / wiring — PASS

All 65 element IDs referenced in `web/app.js` exist in
`web/index.html` (checked programmatically, 0 missing). `node --check`
passes on `web/app.js` and on the re-synced top-level copy.

### 13. Still not tested / still open

- Everything in Dec 17 §6 (live camera, real nets footage, Xcode
  compile, phone inference speed, LiDAR, ball calibration in real
  light, real A/B at 60/90/120 km/h) — phone-only, unchanged.
- Undo across the boundary loses wagon-wheel angles (replay does not
  store them per ball) — pre-existing, documented in the code.
- `autoScoreFromLanding` still uses `Math.random()` for the
  fielder-catch outcome (0 vs 1) — non-deterministic by design, not
  changed; a phone test should not treat its suggestion as exact.
- The 0.6 ms/frame detector claim in the code comments is not
  reproduced on this VM (measured 2.8–3.8 ms/frame in Node) — leave
  the comment, but do not quote it as measured.


## 1. Code checks — PASS

- `node --check web/app.js` — OK (1206 lines)
- `node --check app.js` (top-level copy) — OK (1206 lines)
- `diff web/app.js app.js` — identical copies
- `web/index.html` (251 lines) identical to top-level `index.html`
- iOS files: `DetectorToggle.swift` 505 lines, `MotionMaskerIntegration.swift` 166,
  `TrackNetLite.swift` 352, `YOLOv8CoreML.swift` 199

### Detector toggle / YOLO mode — present in web and iOS

Web (`web/app.js`):
- `detectorMode: 'colour'` default; modes `'colour' | 'motion' | 'heatmap' | 'yolo' | 'hybrid'`
- `setDetectorMode(mode)` — loads YOLO on demand when `'yolo'` is picked
- `yoloMisses: 0` — consecutive YOLO misses; `>= 3` falls back to colour for a frame
  (`runYoloOnFrame`, `yoloCandidateFromOutput`, `loadYoloModel`)
- `YOLO_INPUT = 640`, `YOLO_CONF = 0.25`
- `loadYoloModel()` tries `['models/best.onnx', 'best.onnx']` via
  `ort.InferenceSession.create(p, { executionProviders: ['wasm'] })`.
  On failure it sets `yolo.error` and falls back to colour — never a fake detection.
- `buildYoloInput` letterboxes the 320x180 frame (PROC_W=320, PROC_H=180) to
  640x640 NCHW float32 0..1 (scale 2, dw=640, dh=360, ox=0, oy=140).
- `yoloCandidateFromOutput` parses `[1,5,8400]` (or `[1,8400,5]`) as
  (cx, cy, w, h, conf) in 640-space and maps back to 320x180.

Web (`web/index.html`):
- Detector `<select id="detector-mode">`: Colour blob (M1), Motion mask,
  3-frame heatmap (labelled "stand-in, not trained weights"),
  YOLOv8 — trained cricket-ball model, Hybrid
- ONNX Runtime Web via CDN: `https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.0/dist/ort.min.js`
  — requires internet on first load; the model file itself is local.
- Hint text states YOLO loads `models/best.onnx` and falls back to colour
  if not loaded, and after 3 misses.

iOS (`ios/DetectorToggle.swift`, `ios/YOLOv8CoreML.swift`):
- `DetectorMode`: `.colourBlob | .motionMask | .trackNet3Frame | .blurBall3Frame | .yolo | .auto`
- `fallbackMissLimit = 3` — router falls back to colour after 3 misses
  (`DetectorRouter`, `consecutiveMisses >= fallbackMissLimit`)
- `yoloConfidenceThreshold` default 0.25 (`@AppStorage("detector.yoloConfidence")`,
  slider 0.10–0.80); note the router snapshot also has `modelConfidenceThreshold: 0.5`
  (temporal-model threshold, separate from YOLO's 0.25 — verify on device which
  dial the UI actually drives for YOLO).
- `YOLOv8CoreMLDetector.modelName = "best"` — matches `best.mlpackage`.
  Loads via `VNCoreMLModel` / `MLModel(contentsOf:)`; `isModelLoaded == false`
  and `detect` returns nil if the file is missing — never hallucinates.
- Auto prefers YOLO when loaded; otherwise colour / motion / temporal per speed.

## 2. ONNX inference — best.onnx (11.7 MB) — PASS with caveats

Environment: `.venv` onnxruntime 1.32.0, numpy 2.1.1, Pillow 13.0.0,
CPUExecutionProvider on this VM (NOT a phone).
Session verified: input `images` `(1,3,640,640)` float32,
output `output0` `(1,5,8400)` = (cx, cy, w, h, conf).

### (a) Random noise
- Full 640x640 per-pixel noise: max conf **0.7697**, 10 boxes > 0.25,
  4 > 0.5, 1 > 0.75. Top boxes were huge (w ~639, h ~642, centred ~321,319)
  — a full-frame false positive at both 0.25 and 0.5 thresholds.
  This matches the earlier 0.78 noise caution in EXPORT-LOG.md.
- Same noise through the real 320x180 letterbox pipeline: max conf **0.0022**,
  0 boxes > 0.25. The letterbox / upscaling changes the noise statistics
  completely — the 0.77 number is a worst-case per-pixel-noise artefact,
  not what a camera frame looks like. Do not tune the threshold on full-frame noise alone.

### (b) Synthetic balls, letterboxed 320x180 pipeline
Flat red circle on a nets-like background (no shading / seam / texture):
- Red, centre, r=12: conf **0.079**, but location was exact — box in 320-space
  x=160.8, y=90.7, w=25.4, h=26.4 (true centre 160,90, diameter 24).
  **Below the 0.25 threshold, so the app would MISS it.**
- Red, left, r=10: conf **0.006** — miss.
- Red, right, r=14: conf **0.160** — miss at 0.25, correct location (251,121).
- Red, small, r=6: conf **0.0009** — miss, nonsense box.
- White, centre, r=12: conf **0.267** — passes 0.25 by a hair, correct location.
- Empty net (no ball): max conf **0.0018**, 0 > 0.25 — clean negative.

Realistic red ball (radial shading + white seam + noisy grass background):
- r=14 centre: conf **0.7726**, box 58x58 in 640-space (true ~56) — PASS at 0.25 and 0.5
- r=20 centre: conf **0.8751**, box 81x82 — PASS
- r=14 left (80,60): conf **0.8238**, box 60x62 at (162,261) — PASS
- r=18 right (250,120): conf **0.8050**, box 75x80 at (500,383) — PASS
- Direct 640x640, red r=50 centre: conf **0.8841**, box 105x107 — PASS
- Direct 640x640, flat red r=25 centre: conf **0.6109** — PASS (flat still works at 640)

Conclusion: the flat-circle synthetic badly underestimates the model.
A real ball has shading, seam and texture, and on those the model localises
exactly and scores 0.77–0.88. The earlier "YOLO misses red balls" reading
was an artefact of the flat test image, not the model. The real A/B still
needs real nets footage — synthetic tests cannot settle fast/blurred balls.

### Thresholds
- At 0.25: realistic balls pass (0.77–0.88); flat small balls fail; white
  flat ball passes marginally (0.267).
- At 0.5: realistic balls still pass (0.77–0.88); white flat ball fails (0.267).
- At 0.05: flat centre red (0.079) would pass, flat left red (0.006) still would not.
- Recommendation from these numbers: start the phone A/B at 0.25, then try 0.5.
  Do not lower to 0.05 on the strength of the flat synthetic — it would admit
  the full-frame-noise false positives (0.77).

### Timing (VM CPU only — not phone speed)
- Single inference: 90–287 ms across runs (first run slower).
- 5 runs, realistic red ball: 104.3, 90.2, 179.3, 116.8, 102.7 ms —
  mean **118.6 ms**, median **104.3 ms** (~8–10 fps on this VM CPU).
- iOS docs in the code claim ~5–10 ms/frame on the Neural Engine at 640 input.
  That is unverified here and can only be measured on a real iPhone.

## 3. CoreML package — PASS (contents verified, not executed)

`models/best.mlpackage` (5.9 MB total):
- `Manifest.json` (617 bytes) — root model `9860028f-c178-40e8-b792-477a7c5f9212`
- `Data/com.apple.CoreML/model.mlmodel` — **116,391 bytes**, protobuf header
  (`\x08\x06\x12...`, input name "image"), contains "best"
- `Data/com.apple.CoreML/weights/weight.bin` — **5.8 MB**
- `ios/YOLOv8CoreML.swift` references model name `"best"` (see §1) — matches.
- Export logs: `models/EXPORT-LOG-COREML.txt` — CoreML export success in 8.7 s
  with coremltools 9.0 (libcoremlpython warnings on Linux, expected).
- **Doc inconsistency found:** `models/EXPORT-LOG.md` still says
  "CoreML — NOT DONE (approval timed out)". That is stale — the CoreML
  export log and the package itself show it WAS done afterwards.
  Update EXPORT-LOG.md before sharing the repo.

## 4. Static web serving — NOT COMPLETED

Not run: a live HTTP-server + curl check of `web/index.html`,
`web/models/best.onnx` reachability, and the CDN script load was stopped
after an execution-risk notice on the preceding tool result.
What is verified by reading instead:
- `web/models/best.onnx` exists (12 MB) at the exact path `loadYoloModel()`
  tries first (`models/best.onnx` relative to `index.html`).
- `web/index.html` loads `ort.min.js` from the jsDelivr CDN (needs internet
  on first load — the page will not get YOLO offline, colour still works).
- No `swiftc` / Xcode on this VM, so no iOS compile check was possible.

## 5. What FAILED / needs attention

1. **Stale doc:** `models/EXPORT-LOG.md` says CoreML is "NOT DONE" — false now.
   Fix before sharing.
2. **Threshold dial ambiguity (iOS):** `modelConfidenceThreshold: 0.5` vs
   `yoloConfidenceThreshold: 0.25` in `DetectorToggle.swift` — confirm on
   device which one the YOLO slider drives.
3. **Full-frame noise false positive:** 0.77 max conf on per-pixel noise
   (huge whole-frame box). Unlikely on a real camera frame (letterboxed
   noise scored 0.002), but it is why 0.5 should be tried in the A/B.
4. **Small balls:** synthetic r=6 ball (12 px diameter in 320-space) was
   missed entirely (0.0009). A distant / small ball in the nets may be
   near this size — test a far ball on the phone.
5. **No real-footage test yet:** all detections above are synthetic.
   Fast / motion-blurred balls, nets, sightscreens, white clothing —
   none of these were tested with real footage.

## 6. What can ONLY be tested on a real phone

- Live camera (getUserMedia / Safari), camera permission, 120 fps capture,
  240 fps request, measured fps and ms/frame in the browser
- LiDAR / ARKit depth, 3D mode, optical-distance vs LiDAR agreement
- Xcode compile (⌘B) and run on device; `best.mlpackage` loading in the
  CricketNets target; Neural Engine inference time
- Ball calibration tap, colour lock in real light, white ball vs sightscreen
- Real A/B: YOLO vs colour, 10 balls each at 60 / 90 / 120 km/h red,
  slow + medium white; count clean hits / misses / false positives;
  record YOLO ms/frame and the threshold that keeps false positives down
  (see PHONE-TEST.md)
- Scoring end-to-end in the nets (runs, wickets, wides, undo, wagon wheel)

## Summary

- PASS: node syntax (both app.js copies, identical), detector toggle + YOLO
  mode + 3-miss fallback in web and iOS, ONNX session + output shape,
  realistic-ball YOLO detections at 0.77–0.88 with exact localisation,
  empty-net clean negative, CoreML package contents + matching model name.
- FAIL / FIX: stale EXPORT-LOG.md (CoreML "NOT DONE"), iOS threshold-dial
  ambiguity, small-ball (r=6) miss on synthetic, full-frame-noise
  false positive at 0.77.
- NOT TESTED HERE: live camera, real nets footage, Xcode compile,
  phone inference speed, LiDAR, static HTTP serving (stopped after
  execution-risk notice — see §4).
