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

---

## Dec 25, 2026 entry — thorough audit + build (web + iOS read, web fixed)

Scope: `web/` (`index.html`, `app.js`, `styles.css`, `models/best.onnx`),
`ios/` (all four Swift files, read-only), and GitHub main + the live
Vercel deployment. No GitHub push, no Vercel deploy, no iOS file changes.
Harness: `harness-dec25.js` in the repo root (DOM/canvas stubs, vm
context, 88 checks); ONNX script: `onnx-check-dec25.py` (onnxruntime
1.32). All local files were first synced FROM GitHub main — see §14.

### 14. Drift: local was behind GitHub main, and the shared Vercel URL is stale

- GitHub main HEAD is `30e1b586` (Dec 23, by the user): "Integrate YOLO
  detector into CricketNets target + web fixes (match-end guard, redo,
  persistence, wagon-wheel phone overflow)". Local files were still the
  Dec 21 state (app.js 1280 lines vs 1388 on main). Synced local from
  main before auditing (app.js/index.html/styles.css + top-level copies).
- The Dec 23 commit also integrated the four detector Swift files into
  the real target (`CricketNets/DetectorToggle.swift` etc. at repo root);
  `web-prototype/ios/` copies are byte-identical to the target copies.
- **Vercel drift — the URL the user was given is stale.** The shared
  link `cricket-nets-scoring-ixbkxdht0-achyuta-anandakrishnans-projects.vercel.app`
  is a deployment-specific URL pinned to the FIRST deployment: its
  `app.js` (fetched Dec 25, 15:29 UTC) is the Dec 17 code — no match-end
  guard, no redo, no persistence, no wagonAngle per ball, old extras
  formula, old undo, no `hsvToRgb`/`prevMasks`. The production alias
  `cricket-nets-scoring.vercel.app` serves the current Dec 23 code
  (guard + redo + persistence confirmed in the fetched file, 15:30 UTC).
  **Share the production alias, not the ix… URL, until a redeploy
  re-points it.** The Dec 21 + Dec 23 + Dec 25 fixes are NOT in the
  ix… deployment.

### 15. Node harness — 88 checks, 0 failures after fixes

Rebuilt from scratch (`harness-dec25.js`; the Dec 21 harness was in
/tmp and got wiped). Covers scoring core, wickets/innings/chase, undo
across the boundary (incl. wagon survival), redo, match-end guard,
undo-after-manual-end, persistence round-trip + malformed-save
rejection + team-rename persistence, sim-mode camera button,
extras-with-runs, displacement speed, detector modes (colour/motion/
heatmap, flood-fill edge wrap), DOM IDs, and new-button presence.
Before fixes: 73 pass / 15 fail; every failure traced to a real bug
below (§16). After fixes: **88/88**.

### 16. Bugs found and fixed in web/app.js (+ index.html / styles.css)

Severity: H = breaks tracking/scoring in normal use, M = wrong
behaviour in a real flow, L = edge case / polish.

1. **[H] Colour detection cost 65–122 ms/frame once calibrated.**
   `detectBall` called `rgbToHsv()` (one `{h,s,v}` object per pixel)
   plus a `[r,g,b]` array per pixel — 57,600 allocations/frame. With
   the ball colour locked, colour mode measured 65.7 ms, colour+bg
   121.9 ms on this VM. Fix: `buildColourLut()` — a 32×32×32 RGB LUT
   built once per calibration (35 ms one-time), hot loop is one LUT
   read (~0.4 ms). `colorMatches()` is now allocation-free (raw r/g/b
   args, inline HSV) and is only used to build the LUT and in
   `measureBlobRadius`.
2. **[H] `Math.abs()` costs ~230 ns/call in this VM's vm context**
   (172,800 calls = ~40 ms/frame). The bg-subtraction loop was
   42–44 ms with `Math.abs`, 0.4 ms with a ternary absolute.
   Fix: ternary absolute in the bg loop and in `colorMatches()`.
   This is an environment quirk (plain V8 inlines Math.abs), but the
   ternary is identical everywhere else, so it stays.
3. **[M] Entering sim mode disabled Start camera forever.**
   `enterSimulationMode()` set `btn-camera.disabled = true` and
   nothing re-enabled it (Stop camera re-disabled it right after
   `stopCamera()` enabled it). Fix: sim mode stops any live stream
   and leaves Start camera enabled. Guarded against the double-rAF
   loop this re-enables: `cam.loopAlive` tracks a live loop, and
   `startCamera`/`enterSimulationMode` only start a loop when none
   is alive.
4. **[M] Tap-to-calibrate sampled the wrong pixel on 4:3 cameras.**
   Video used `object-fit: cover` in a 16:9 box (crops a 4:3 stream)
   while `onVideoTap` and the processing frame use the full stretched
   frame. Fix: video `object-fit: fill` (display = processing frame);
   canvas keeps cover (640×360 is exactly 16:9).
5. **[M] Undo after manually ending innings 2 with 0 balls resurrected
   innings 1.** The boundary-undo branch fired whenever innings 2 had
   0 balls and `_prevBalls` existed, even after a manual End innings
   (finished=true). Fix: boundary branch now requires `!match.finished`.
6. **[M] `loadMatch()` accepted malformed saves.** Only version/shape
   of the top level was checked; a ball entry `{runs:'x'}` loaded
   and poisoned the score (runs 99 in the harness). Fix: per-entry
   validation of balls/batters/currentOverBalls; the whole save is
   rejected on any malformed entry. Storage bumped to v2 (see 8).
7. **[L] Team rename was not persisted.** The name input handler
   called `renderScore()` but not `saveMatch()`. Fix: one line.
8. **[M] Over totals were computed from labels, not runs.**
   `overRuns()` used `parseInt(label)` — correct for all existing
   labels, but '4nb' parses to 4 while the over conceded 5. Fix:
   `currentOverBalls` now stores ball entries (not label strings);
   `overRuns()` sums `entry.runs`; renderers map entries via
   `ballLabel()` (strings still tolerated). Storage key bumped to
   `cricket-nets-match-v2` / version 2 because the saved format
   changed; v1 saves are ignored (fresh match), as the key comment
   anticipates.
9. **[M] Extras with bat/byes runs could not be scored.**
   No-ball + boundary (5/7 team runs) and wide + byes (2/3 runs)
   had no buttons, and `recordBall` credited `runs - penalty` to the
   striker — wrong for wide + byes (byes are not bat runs). Fix:
   `opts.batRuns` override (stored per entry, honoured by replay,
   so undo/redo stay exact) + four buttons: 4 off no-ball, 6 off
   no-ball, Wide + 1 bye, Wide + 2 byes.
10. **[M] Speed came from streak length, not displacement.**
    `updateTrack` estimated speed as streak-px × fps, which assumes
    the exposure lasts a whole frame — wrong at high fps. Fix: speed
    is now measured from displacement between sightings
    (px/ms × 3 m / 320 px → km/h), with the streak estimate kept
    only for the first sighting and a 250 km/h sanity cap so a
    mis-detection jump cannot report an absurd speed. Harness:
    20 px in 16.7 ms → ~40 km/h; teleport ignored.
11. **[L] "Capture empty net" worked with no camera.** `btn-cal-bg`
    was enabled on page load and silently no-op'd before the video
    played. Fix: disabled until the camera is running.
12. **[L] Dead trackCanvas click listener.** `.camera-wrap canvas`
    has `pointer-events: none`, so the overlay tap handler never
    fired (taps reach the video underneath instead). Removed the dead
    listener; added `pointer-events: none` to `.track-overlay` so
    taps on the overlay text also reach the video.
13. **[L] Hybrid label overclaimed.** The select said "Hybrid (colour
    + motion + heatmap)" but the implementation is colour + motion
    only. Relabelled "Hybrid (colour + motion)".
14. **[L] `measureBlobRadius` walked only +x.** A tap near the ball's
    right edge under-measured the radius. Now walks both directions
    and takes the max.
15. **[L] Stale `recordBallReplay` comment** said wagon angles "are
    not stored per ball" — they are since Dec 23. Comment corrected.
16. **[L] The ~0.6 ms/frame claim was unmeasured in the UI.**
    The camera tab and pipeline notes stated ~0.6 ms/frame as fact;
    Dec 21 measured 2.8–3.8 ms and this audit measured 65–122 ms
    before fixes. Copy softened to "a few ms/frame"; the code comment
    now cites the Dec 25 measurement (§17).

### 17. Detector timing after fixes (Node, this VM — not phone speed)

200 runs/mode, 320×180 synthetic frame with a red ball, colour
calibrated (LUT built once, 35 ms one-time at first colour frame):

| mode | ms/frame | before fix |
|---|---|---|
| no colour, no bg | 0.60 | 0.84–1.92 |
| colour (LUT) | 1.92 | 65.7 |
| colour + bg (LUT) | 1.61 | 121.9 |
| motion (bg only) | 0.95 | 42.5 |
| heatmap (LUT) | 1.79 | ~48 |
| hybrid (LUT) | 1.02 | 62.2 |

The old ~0.6 ms claim is now roughly true here (0.6–1.9 ms). Phone
speed still unverified — Safari/JSC will differ, measure on device.
`detectBall` still allocates 5–6 Uint8Arrays (57,600 B each) per frame;
at these timings that is not the bottleneck, left as is.

### 18. ONNX re-run — best.onnx — PASS, unchanged

Same file (md5 `d9c67c615b865c86d38a7809e462c610`), onnxruntime 1.32,
web letterbox replicated exactly, threshold 0.25. Flat red 0.55–0.64
PASS (centre/left/right), flat white 0.59 PASS, small r6 0.199 miss
(unchanged — distant ball risk stands), realistic red 0.54–0.85 PASS,
empty net 0.001 clean, letterboxed noise 0.002 clean, full-frame noise
0.81 (worst-case artefact, unchanged). Timing on VM CPU: mean
163.5 ms/inference (5 runs: 116–215 ms) — variance across runs is
large (118.6 Dec 17, 613 Dec 21, 163.5 today); none of these is phone
speed. Realistic r14 scored 0.54 today vs 0.82 Dec 21 — the synthetic
rendering differs slightly between runs, not the model (same md5).

### 19. Static serving — PASS

Local http.server on 127.0.0.1: `index.html` 200 (11,825 bytes),
`app.js` 200 (66,161 bytes), `styles.css` 200 (7,271 bytes),
`models/best.onnx` 200 (12,238,037 bytes). CDN `ort.min.js` tag
present; YOLO still needs internet on first load.

### 20. iOS — read-only audit (no files changed)

Consistency with the web logic: detector cases match (colour /
motion / 3-frame ×2 / YOLO / auto on iOS vs colour / motion /
3-frame / YOLO / hybrid on web — web has no auto mode, by design);
`fallbackMissLimit = 3` both sides; YOLO model name `"best"` both
sides; YOLO threshold 0.25 both sides. Two findings, listed for the
Xcode pass, NOT fixed here:

1. **[M, iOS] Motion mode is dead — `MotionMaskerIntegration.isEnabled`
   is never set to true.** `DetectorRouter` calls
   `motion.updateSettings(...)` every frame but nothing ever sets
   `motion.isEnabled`, and nothing propagates
   `settings.motionMaskEnabled` (the picker toggle) into it.
   `motionRegion(from:)` returns nil when disabled, so `.motionMask`
   misses every frame and falls back to colour after 3 misses — the
   white-ball mode never actually runs. Fix (one line in
   `DetectorToggle.swift`, in `detect()` before routing):
   `motion.isEnabled = settings.motionMaskEnabled || chosen == .motionMask`.
   Verify on device after applying.
2. **[L, iOS] Threshold-dial ambiguity (from Dec 17, still open):**
   `modelConfidenceThreshold: 0.5` (temporal) vs
   `yoloConfidenceThreshold: 0.25` (YOLO) — the picker shows both
   sliders in the right modes; confirm on device that the YOLO
   slider drives YOLO and the model slider drives the temporal
   modes, not vice versa.
3. **[Check, iOS] `YOLOv8CoreMLDetector.loadModel`** looks up
   `.mlpackage` first, then `.mlmodelc`, then `MLModel(contentsOf:)`.
   Xcode compiles a bundled .mlpackage to .mlmodelc, so the fallback
   path is the one that will actually run — verify the model loads
   on device (HUD shows "YOLO: model not loaded" if not).
4. **[Check, iOS] `TrackNetLiteDetector.predictOnly`** returns a
   Detection with `pixelCount: 0, totalMatched: 0, scannedPixels: 1`.
   It is only used when `followed == true`, so the router's
   `looksLikeABall` guard passes on `followed` — but confirm
   `ShotAssembler` never divides by `pixelCount` for a coasted hit.
5. Web/iOS wording drift: the web heatmap is honestly labelled a
   "stand-in, not trained weights"; iOS `TrackNetLite` is equally
   honest in its header. No drift.

### 21. Still open / phone-only (unchanged from Dec 17/21, plus new)

- Live camera, real nets footage, Xcode ⌘B compile (no swiftc on
  this VM), Neural Engine timing, LiDAR, ball calibration in real
  light, real A/B at 60/90/120 km/h, white vs red ball.
- Small/distant ball (r6, 12 px in 320-space) still misses YOLO at
  0.25 (ONNX 0.199) — test a far ball on the phone.
- `autoScoreFromLanding` still uses `Math.random()` for the
  fielder-catch outcome (0 vs 1) — non-deterministic by design;
  its suggestion is approximate, and the landing-distance scale
  (PROC px vs field-canvas px) is uncalibrated.
- Speed from displacement needs real two-frame sightings to be
  trusted; the streak fallback is still an approximation.
- The Dec 23 persistence still cannot undo across the innings
  boundary after a reload (`_prevBalls` is deliberately not saved).
- Vercel: the shared ix… URL serves the Dec 17 build (§14) — the
  Dec 21/23/25 fixes are live only on the production alias until a
  redeploy. Not fixed here (no deploy in this task).

### 22. Files changed (Dec 25, local only — NOT pushed, NOT deployed)

- `web/app.js` (1388 → ~1500 lines) + top-level `app.js` re-synced
  (identical copies, verified by diff).
- `web/index.html` + top-level `index.html` re-synced (4 new extras
  buttons, btn-cal-bg disabled by default, hybrid label, ~0.6 ms
  copy softened).
- `web/styles.css` + top-level `styles.css` re-synced (video
  object-fit fill, overlay pointer-events none).
- `harness-dec25.js`, `onnx-check-dec25.py` added at repo root
  (harness + ONNX scripts, so they survive /tmp wipes).
- iOS files: unchanged. `models/`: unchanged (same best.onnx md5).

## UI pass — Dec 27, 2026 (local only — NOT pushed, NOT deployed)

Goal: look/feel like a real product on a phone. No logic touched.

### 23. What changed

`web/styles.css` — full rewrite, same class names (the app.js contract):
- Mobile-first: 44px minimum tap targets on all buttons/tabs, 64px run
  buttons, press states (scale 0.96–0.97), focus-visible rings, safe-area
  insets (notch + home indicator).
- Tabs are now sticky at the top (always reachable); header stays simple.
- Scoreboard is a dark-green hero card: white 3.25rem score, striker
  marked with a green dot (first batter row), chase target as a
  full-width gold banner so it can't be missed mid-chase. On phones the
  Undo/Redo/End-innings buttons wrap into a row under the score.
- Scoring pad: extras are now a 2-column grid on phones (4 columns on
  wider screens) instead of a wrapping flex row; Wicket is red-tinted;
  4 stays gold, 6 stays green.
- Camera: status pill (track-overlay) restyled as a rounded chip that
  wraps instead of clipping; calibration status is now 2-column stat
  cards (3 on wider screens); camera controls flex to full width.
  Landscape + short screens: the 16:9 camera box caps at 62vh so the
  controls stay visible when the phone is rotated.
- Field: canvas gets `touch-action: none` so dragging a fielder on touch
  no longer scrolls the page.
- Speed lab: range slider has a fat 32px hit area; stats are a 2-column
  grid; frames table scrolls horizontally inside a wrapper instead of
  forcing page overflow.
- Scorecard tables scroll horizontally inside their container.
- Dark mode via `prefers-color-scheme` (same green/gold system, dark
  surfaces); reduced-motion disables the panel animation and press
  transforms.
- All fixed px widths audited: team-name input has max-width 100%,
  tables' min-widths (340/420px) live inside horizontal-scroll
  containers — no page-level horizontal overflow by construction.

`web/index.html` — 3 small edits only, no IDs added/removed/renamed:
- `<meta name="theme-color" content="#14532d">` (browser chrome matches).
- Title "Cricket Nets — Scoring" and header sub drops "web prototype"
  (the footer still discloses it is a prototype + the LiDAR/browser
  limitation; honest-limits copy in Speed lab untouched).
- Frames-caught table wrapped in `<div class="table-scroll">`.

`web/app.js` — UNCHANGED (0 lines). No scoring, detector, or ID changes.

Top-level `index.html` / `styles.css` re-synced identical to `web/`
(diff-verified), matching the repo's existing convention.

### 24. Tests (Dec 27)

- `node --check web/app.js` — PASS.
- `node harness-dec25.js` — **88 passed, 0 failed** (unchanged from Dec 25).
- HTML parsed with python html.parser — no unclosed/stray tags.
- Static layout audit (Node): all 47 classes used in index.html are
  defined in styles.css; all 70 `$()` IDs in app.js exist in index.html;
  sticky tabs / safe-area / landscape cap / dark mode / field
  touch-action all present in the stylesheet.
- Visual check: NO headless browser exists on this VM (no chromium,
  firefox, or playwright), so no rendered screenshot was possible.
  Layout was verified statically only — a real phone render is still
  owed (see §25).

### 25. Still needs a phone to verify

- Render on a real iPhone at 390px width: scoreboard, scoring pad, and
  tabs for overflow/clipping; dark-mode appearance; sticky tabs while
  scrolling the Score tab.
- Camera tab in portrait AND landscape: overlay pill position, controls
  reachable, tap-to-calibrate still samples the right pixel
  (object-fit: fill unchanged).
- Field dragging on touch (touch-action: none) — does a fielder drag
  actually move without scrolling?
- Speed-lab slider thumb size on iOS Safari; extras grid tap targets
  with real thumbs.
- Nothing in this pass changes detector/scoring behaviour, so the
  Dec 25 phone-only list (live camera, real nets, A/B at 60/90/120,
  small ball) is unchanged.

## Backend pass — Dec 27, 2026 (local only — NOT pushed, NOT deployed)

Scope: `web/app.js` only (the backend here — scoring engine, detector
pipeline, state/persistence) + the top-level `app.js` re-sync. The UI
pass (commit ae76b443) touched only styles.css + index.html; app.js
was untouched by it. No index.html / styles.css changes in this pass,
no iOS files, no models/. Harness: new `harness-backend-dec27.js`
(113 checks, async — startCamera + YOLO load are promises); the Dec 25
harness still runs as the regression suite (88 checks).

### 26. Node harness — 113 checks, 0 failures after fixes

Before fixes (first run of the new harness): 104 pass / 9 fail. Of
the 9, 1 was a real bug (E3, see §27.3) and 8 were harness errors
(dataset stores a raw number in the stub, one load tries 2 model
paths, stub canvas height 360 vs the real 480, scorecard re-renders
on tab switch not on rename). All fixed in the harness except E3,
which was fixed in app.js. After fixes: **113/113**. Dec 25 harness:
**88/88** (unchanged).

### 27. Bugs found and fixed in web/app.js

Severity: H = wrong score/behaviour in a real flow, M = real flow
breaks or misleads, L = edge case / polish.

1. **[H] Scorecard Extras undercounted wide + byes.** Wide + 2 byes
   showed Extras: 1 (the penalty) instead of 3 (penalty + 2 byes).
   Fix: extras = team runs minus bat runs per extra ball, via a new
   shared `batRunsOf()` helper now used by recordBall, the replay
   path and the scorecard, so the three can never disagree. 4 off a
   no-ball still counts 1 extra (the penalty — the 4 are bat runs).
2. **[H] `loadMatch()` trusted saved aggregates.** Runs, wickets,
   overs, wagon and batters were copied straight from the save, so a
   hand-edited save (runs 99, 3 balls) showed a wrong score. Fix:
   per-entry validation of balls/batters/currentOverBalls/overs/
   wagon/redo/prevBalls (new `isBallEntry`/`isBatterEntry`; unknown
   extra values and non-integer runs reject the whole save), then the
   innings is REBUILT by replaying its balls — aggregates are
   re-derived, so inconsistent saves heal instead of lying. A save
   that is already over in innings 1 (10 wkts / 60 balls) is
   recovered by ending the innings on load instead of allowing an
   11th over; an innings-2 save whose target is already chased but
   finished=false is marked finished. Innings 2 without a
   first-innings score or target is rejected (resultText would crash
   on a null score).
3. **[H] Redo across the innings boundary was impossible — and the
   boundary undo threw the ball away.** `undoLastBall` cleared the
   redo stack when stepping back across the boundary. Fix: the
   undone ball is pushed onto the redo stack with an `endedInnings`
   flag (the flag rides on the entry, so it survives a reload —
   the redo stack is persisted); `redoLastBall` replays it and
   re-ends innings 1, including a manual End innings, which no
   automatic condition would re-trigger. `endInnings()` clears the
   redo stack, so redo stashes any innings-2 balls undone before
   the boundary undo and restores them once innings 2 is back —
   the full sequence (undo 3 inn-2 balls, undo across, redo ×4)
   replays all 4 balls in order.
4. **[H] Cross-innings undo was lost on reload (the Dec 25 open
   item).** `_prevBalls` lived only in memory. Fix: saved as
   `prevBalls` in `saveMatch` (same v2 key, additive field — old
   v2 saves load fine with prevBalls null) and restored in
   `loadMatch` (validated per entry). Undo after a reload now steps
   back to innings 1, 59 runs, wagon intact.
5. **[M] `autoScoreFromLanding` used `Math.random()` for the
   fielder-catch outcome (the Dec 25 open item).** The same landing
   could suggest 0 one tap and 1 the next, and no phone test could
   reproduce it. Fix: deterministic by fielder distance — < 25 px
   (fielder right on the ball) = 0, 25–45 px (fielder has to move)
   = 1. Verified identical over 20 calls.
6. **[M] `suggestAutoScore` mixed coordinate systems.** Trail
   displacement in camera-frame px (320×180) was multiplied by a
   magic 1.2 and compared against the field-canvas boundary (~254
   px). Fix: distance = fraction of the frame diagonal ×
   `fieldBoundaryPx()` × 1.1, so a ball tracked across the whole
   frame lands just over the boundary. New shared `fieldBoundaryPx()`
   (150 + boundaryM × 1.6) is now used by the drawing, the
   auto-scorer and this mapping, so they cannot drift apart.
7. **[M] Tracker speed was measured from the predicted position.**
   After a missed frame the prediction had already moved `tr.x`
   forward, so the next sighting under-read speed by the predicted
   jump. Fix: velocity is sighting-to-sighting (new `sx`/`sy` =
   last real sighting). A > 250 km/h jump is now a mis-detection
   and the sighting is ignored entirely (old code updated the
   velocity first, so one bad blob yanked the track off course).
   Prediction now advances by the real time since the last
   prediction (`lastPredict`), not a fixed 16 ms step — the old
   step overshot 2–4x at 120/240 fps. A track quiet for > 500 ms
   resets (no speed measured across the gap, no trail line from
   where the old ball vanished).
8. **[M] YOLO model load was retried on every frame.** When the
   model was not loaded, `processVideoFrame` called
   `loadYoloModel()` 60×/s — a 12 MB fetch per frame after a
   failure. Fix: retry at most once per 5 s (throttle via
   `yolo.lastAttemptMs`); picking YOLO in the detector select
   forces an immediate retry. Also: 3 consecutive inference
   errors now drop the session (it reloads once, throttled)
   instead of erroring on every frame.
9. **[M] Double-tapping Start camera opened two streams + two rAF
   loops.** The button stayed enabled until the first
   `getUserMedia` resolved. Fix: `cam.starting` guard + button
   disabled at entry; `video.play()` is now in try/catch (it can
   reject after a granted stream — the old code left an uncaught
   rejection and a live stream with no loop). `enterSimulationMode`
   during a start is ignored instead of stranding the stream.
10. **[M] Speed-lab burst throws overlapped.** 10 throws 900 ms
    apart while each throw lasts up to ~3 s fought over the same
    canvas and stat elements. Fix: a new throw cancels the
    previous throw's interval, a new burst cancels the previous
    burst (`speedLab.throwTimer` / `burstTimer`).
11. **[M] `detectBall` allocated 5–6 fresh 57,600-byte arrays per
    frame (~20 MB/s of garbage at 60 fps on a phone).** Fix:
    module-level scratch buffers (`_maskBuf`) reused every frame;
    `prevMasks` stores a copy of the combined mask so the heatmap
    history outlives the frame. Same detection results (colour /
    motion / heatmap / edge-disc checks all pass unchanged).
12. **[L] Team names / ball labels were interpolated into innerHTML
    unescaped.** A team name like `<img onerror=...>` persists in
    localStorage and would render as markup in the scorecard and
    over log. Fix: `escapeHtml()` on team names (scorecard) and
    ball labels (over log). Self-XSS only, but free to fix.
13. **[L] Heatmap history leaked across mode switches.** `prevMasks`
    survived `setDetectorMode`, so switching to heatmap could fake
    a detection from the old scene's masks. Fix: cleared on mode
    switch.
14. **[L] Field drag could stick.** A pointerup outside the canvas
    never reached it, leaving a fielder glued to the pointer on
    the next move over the canvas. Fix: `pointerleave` /
    `pointercancel` clear the drag.
15. **[L] `applyPreset` threw on an unknown preset name**
    (undefined.map, blank field). Fix: falls back to standard.
16. **[L] Boundary input was unclamped in JS.** A typed value
    outside the input's 40–90 m min/max passed straight through
    to the drawing and auto-scorer. Fix: clamped 40–90 in the
    handler.

### 28. Detector timing after fixes (Node, this VM — not phone speed)

Colour `detectBall`, 200 runs, red ball, colour calibrated: **2.48
ms/frame on one run, 4.12 ms/frame on a second run of the same code**
— the spread is VM noise, not a regression (Dec 25 measured 1.92).
The scratch buffers remove allocation churn, which matters more on
a phone than in this Node timing; no phone measurement exists yet.
Harness bound is a generous < 10 ms/frame.

### 29. Deliberately left alone

- `Math.random()` remains in three places, all deliberate: the
  sim-ball's random y position, the speed lab's per-frame catch
  probability (a Monte-Carlo demo — determinism would
  misrepresent it), and the manual scoring pad's random wagon
  angle (a tap has no measured angle; the camera path supplies a
  real one). Only the auto-score randomness was a bug, and it is
  gone (§27.5).
- No-ball + 1/2/3 runs taken (batters run off a no-ball without a
  boundary) has no pad button — the engine supports it via
  `batRuns`, the pad does not. Adding it needs new buttons
  (index.html), out of scope for this app.js-only pass; flag for
  the next UI pass if wanted.
- Run-outs with runs, and wickets on wides/no-balls, are not
  modelled — the pad has no such buttons and the engine's wicket
  path assumes 0 runs. Same flag as above.
- `detectBall` hybrid is still colour + motion only (same as
  colour today) — the label already says so after Dec 25; no
  behaviour change made.
- Field setup (fielder positions, preset, boundary size,
  handedness) is still not persisted across reloads — only the
  match is. Same as before; a separate decision.
- `bgFrame` is kept across camera restarts (user re-captures the
  empty net if the light changed) — unchanged.
- The bounce heuristic in `suggestAutoScore` (a trail step with
  < 0.5 px vertical change = bounced) is still a heuristic; the
  camera looks down the net, so there is no clean bounce signal
  in 2D. Left as is, labelled approximate.

### 30. Still needs a phone to verify

- Everything in Dec 25 §21 (live camera, real nets footage, Xcode
  ⌘B, Neural Engine timing, LiDAR, calibration in real light,
  real A/B at 60/90/120 km/h, white vs red ball, small/distant
  ball) — unchanged, none of it testable here.
- The new deterministic auto-score (0 vs 1 at a fielder) and the
  recalibrated trail-to-field distance want a real throw in the
  nets: does a ball stopped by a fielder suggest 0, and does a
  full-frame tracked ball suggest a boundary?
- The YOLO 5 s retry throttle and the 3-error session drop only
  matter when the model fails to load or inference errors — hard
  to trigger on a good connection; on a flaky one, confirm the
  page keeps scoring on colour instead of stalling.
- Tracker prediction at 120/240 fps (real-dt fix) and the
  teleport ignore need fast real balls, not the sim.
- Cross-innings undo/redo after reload wants a real two-innings
  match played on the phone, saved, reloaded, undone.

### 31. Files changed (Dec 27, local only — NOT pushed, NOT deployed)

- `web/app.js` (1505 → 1735 lines) + top-level `app.js` re-synced
  (identical copies, verified by diff).
- `harness-backend-dec27.js` added at repo root (113 checks).
- `web/index.html`, `web/styles.css`, top-level copies of those,
  `ios/`, `models/`: unchanged.

## Dec 28 — iOS motion-mode fix (one line, Dec 25 audit item)

`ios/DetectorToggle.swift` `detect()` now sets `motion.isEnabled =
settings.motionMaskEnabled`, and forces it true when the chosen mode is
`.motionMask` (including auto choosing it). Before this, `isEnabled` was
never set to true, so `MotionMaskerIntegration.motionRegion()` returned
nil on every frame and motion mode silently fell back to colour — the
white-ball mode never ran on iOS. No compile check possible here (no
swiftc/Xcode on the VM); first check is ⌘B in Xcode on Mac, then pick
Motion mask on device with a white ball and confirm detections come
from the motion source, not colour fallback.

## Dec 28 — scoring pad: no-ball + runs, run outs, stumped off wide

The three gaps the Dec 27 backend pass left open. All seven new
buttons live in the existing extras grid (2-column on phones,
4-column wider — no CSS change; `.btn` class reused, 44px tap
targets from the UI pass).

### New buttons (`web/index.html`, extras grid)

- No-ball + 1/2/3 runs (`btn-nb-1/2/3`): team runs are penalty +
  bat runs (nb+1 = 2 team runs, 1 to the batter, 1 extra); the
  ball doesn't count as legal but does count as a ball faced.
  No engine change needed — the per-entry `batRuns` override
  already handled this. Labels `nb+1/2/3` (not `1nb/2nb/3nb`:
  the plain no-ball button already uses `1nb` for penalty-only).
- Run out (0/1/2) (`btn-ro-0/1/2`): runs completed count to the
  striker, then the striker is out. Labels `0ro/1ro/2ro`.
- Stumped off wide (`btn-wide-stumped`): the 1 run is the wide
  penalty only — no bat runs, no ball faced, no legal ball.
  Reuses the existing wide handling. Label `Wwd`.

### Engine changes (`web/app.js`, minimal)

- `howOut` dismissal type, carried on each ball entry
  (`recordBall` opts, stored on the entry, honoured by
  `recordBallReplay`, validated in `isBallEntry`): `'out'` for a
  plain wicket, `'run out'`, `'stumped'`. The scorecard already
  renders `b.howOut`, so dismissals now read correctly instead
  of every wicket showing 'out'. Survives undo/redo and reload
  (the flag rides on the entry, same as `endedInnings`).
- Run-out end-swap, in both `recordBall` and `recordBallReplay`:
  with odd runs completed the batters crossed, so the new
  batter comes in at the non-striker's end and the not-out
  batter takes strike. Even runs (or 0) put the new batter on
  strike, as before. The over-end swap still applies after it,
  so a run out on the 6th ball still ends with the right batter
  facing next over.

### Checks

- New `harness-scoring-dec28.js`: **87 passed, 0 failed**.
  Buttons are exercised by clicking the stub elements, so the
  `bindUI` wiring is tested, not just `recordBall` directly.
  Covers per button: team runs, extras, striker runs/balls,
  strike position, legal-ball count, label, over totals from
  entries, undo/redo round-trips, save/reload/redo persistence
  of `howOut`, and the match-end guard (10 wickets in innings 2,
  then all three new buttons + a plain 4 — nothing scores).
  Mixed-over check: nb+1 + ro-1 + stumped wide + dot + 4 + 3 dots
  = 8-run over, labels `nb+1 1ro Wwd 0 4 0 0 0`, extras 2.
- Regression: `harness-dec25.js` **88 passed, 0 failed**;
  `harness-backend-dec27.js` **113 passed, 0 failed**.
- Two harness bugs of mine caught while writing it (a commented-out
  section opener, a wrong batter index in one assertion) — fixed in
  the harness, not the app; no app bug was found by the new checks.

### Deliberately left alone

- Run out off a wide (wide + byes run + wicket): the remaining
  combination. Not requested; it would need another button plus a
  runs-taken choice, and the wide `batRuns` override would have to
  be set to 0 (byes off a wide are not bat runs — `batRunsOf`
  would otherwise credit them). Flagged for the next pad pass if
  wanted.
- No run-out-of-non-striker option: the buttons assume the
  striker is run out. The engine's wicket path always dismisses
  the striker.
- No buttons for no-ball + 4/6 (already exist as `4nb`/`6nb`),
  no-ball + 0 runs taken (the plain No-ball button), or wicket
  on a no-ball (a batter cannot be out bowled/LBW on a no-ball;
  a run out on a no-ball would be `btn-ro-*` with the no-ball
  penalty missing — same gap class as run-out-off-wide).
- `web/styles.css`, top-level `styles.css`, `ios/`, `models/`:
  unchanged.

### Still needs a phone to verify

- The seven buttons on a real phone: tap targets with real
  thumbs, the 15-button extras grid not feeling crowded at 390px,
  labels (`nb+1`, `1ro`, `Wwd`) reading clearly in the over log.
- A real run out called mid-match: the end-swap (odd runs) is
  harness-verified but the scorecard dismissal text (`run out` /
  `stumped`) wants one live look.
- All earlier phone-only items still open (live camera, Xcode
  ⌘B, Neural Engine timing, YOLO A/B, white vs red ball).

### Files changed (Dec 28, local only — NOT pushed, NOT deployed)

- `web/app.js` + top-level `app.js` re-synced (identical copies,
  verified by diff).
- `web/index.html` + top-level `index.html` re-synced (7 buttons).
- `harness-scoring-dec28.js` added at repo root (87 checks).
- `TEST-REPORT.md` (this entry).

## Dec 28 — Run out off a wide (3 buttons)

Closes the last flagged scoring-pad gap. Three buttons in the extras
grid: Wide RO (0/1/2) — `btn-wide-ro-0/1/2`, labels `0wro`/`1wro`/`2wro`.
Semantics: team runs = 1 wide penalty + N byes; NO bat runs, no ball
faced, not a legal ball; wicket falls, howOut 'run out'; odd N means
the batters crossed, so the new batter comes in at the non-striker's
end (same rule as plain run outs).

No engine change was needed: the buttons call recordBall with
`extra: 'wide', wicket: true, howOut: 'run out', batRuns: 0` and the
existing wide + run-out handling does the rest. The `batRuns: 0`
override is load-bearing — without it the batRunsOf fallback
(runs - penalty) would credit the N byes as bat runs. The stored
override also makes replay correct (batRunsOf returns the stored 0),
and isBallEntry already accepts the entry shape, so undo/redo/reload
carry howOut and batRuns through unchanged. The match-end guard in
recordBall covers the new buttons automatically.

Checks: harness-scoring-dec28.js grew 87 → 145 checks (58 new, §H–K:
per-button runs/extras/striker runs-balls/legal count/label/stored
batRuns + batRunsOf, end-swap for odd/even byes, undo/redo, mixed-over
totals from entries, match-end guard, save/reload/redo persistence of
howOut + batRuns). Regression: harness-dec25.js 88/88,
harness-backend-dec27.js 113/113. Total 346 checks green.

Files changed (Dec 28, local only — NOT pushed, NOT deployed):
- `web/index.html` + top-level `index.html` re-synced (3 buttons).
- `web/app.js` + top-level `app.js` re-synced (3 bindUI lines only).
- `harness-scoring-dec28.js` (87 → 145 checks).
- `TEST-REPORT.md` (this entry).

Still phone-only: the three buttons at 390px with real thumbs, the
18-button extras grid not feeling crowded, labels (`0wro`/`1wro`/`2wro`)
reading clearly in the over log, a live wide run out called mid-match.
