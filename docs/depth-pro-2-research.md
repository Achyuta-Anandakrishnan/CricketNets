# Depth Pro 2 in CricketNets — research note

Branch: `research/depth-pro-2`, off main `e6e86fc9c7c3eb311279ef98d114395ba84dcb0a`
(28 Dec 2026, "Scoring pad: run out off wide (0/1/2 byes)").
Status: research only. No merge, no PR, no deploy. Nothing here touches scoring.

## Purpose

Use Apple Depth Pro 2 (monocular metric depth, metres per pixel, from one
camera frame) as a second depth source for ball tracking, and compare it
against the LiDAR depth the 3D path already uses. Two questions, both
research for NCSU Club Cricket:

1. At the detected ball position, does Depth Pro 2 agree with LiDAR?
2. Does the ball's apparent size agree with its Depth Pro 2 distance
   (the size gate)? A ball that looks too big/small for its depth is
   probably a false detection, or a depth read on the background.

## License — read this first

Depth Pro 2's weights are under Apple's Machine Learning Research Model
license: **research use only** — non-commercial scientific research and
academic development. The code is under Apple's sample-code license; the
weights are what decide whether you can ship, and you cannot ship these
weights in a commercial product.

So this is a research project for NCSU Club Cricket, and it stays one:

- The model weights are **not in this repo** and must never be committed.
  They are downloaded on the Mac that exports the Core ML package (see
  "Getting the model" below) and added to the Xcode target locally.
- The integration is behind a research toggle that defaults to off, lives
  only on the 3D testing screen, and is labelled RESEARCH ONLY in the UI
  and in code.
- Depth Pro 2 never feeds scoring. World samples, speed, launch angle and
  azimuth still come from LiDAR only. Depth Pro 2 produces a comparison
  readout and nothing else.
- If this ever stops being a university-club research project, this
  integration comes out first — or is replaced by a permissively licensed
  depth model (e.g. Depth Anything V2, Apache-2.0).

## Which surface, and why

**iOS Swift app, 3D (LiDAR) path.** That is the only surface with a real
path:

- The 3D path already samples a depth map at the detected ball position
  (`DepthTrajectoryTracker.ballDepth`, two-pass patch, nearest-confident
  read) and already has a testing screen that shows the patch, the
  confident-pixel share and the LiDAR-vs-expected comparison. Depth Pro 2
  plugs into the same point, with the same patch logic, so LiDAR and
  Depth Pro 2 are compared on the same frame, at the same ball.
- The iPhone camera reports its focal length through ARKit intrinsics, so
  no focal-length estimator package is needed. Depth Pro 2's metric depth
  is `depth = f_px / (W * inverse_depth)`; `f_px` comes from the frame.
- The web prototype was rejected: there is no published Depth Pro 2 ONNX
  export, and the model keeps temporal state across frames, so a browser
  port would mean exporting and validating a new runtime yourself. Do not
  fake it with the simulated depth the web prototype already has.

## What the integration does

`CricketNets/DepthPro2CoreML.swift` — loader + inference + pure maths:

- Loads `depthpro2-s.mlpackage` (S model, 24M params, ~97 MB weights,
  exported with `-w 1` as a single-frame image model — no temporal state
  to manage) from the app bundle, if present. If it is absent,
  `isModelLoaded` is false and nothing runs; the UI says how to add it.
  It never hallucinates a depth.
- Input is a float16 `MLMultiArray` (1, 3, 480, 854), RGB in [0, 1],
  centre-cropped to cover 854x480 from the captured frame. Output is
  `inverse_depth` (1, 480, 854); metres come from the focal-length
  formula above.
- Sampling mirrors the LiDAR sampler: a tight probe (radius 2) to get
  within range, then a patch sized to the ball's apparent radius at that
  range (pinhole: radius_px = (0.072/2) * focal / distance, capped at
  12 + 1 margin). Both passes take the **minimum** depth in the patch —
  the ball is in front of whatever is behind it. Difference from LiDAR:
  Depth Pro 2 has no per-pixel confidence map, so the reading reports
  sampled pixels only, no confidence share.
- Size gate: expected apparent radius at the Depth Pro 2 distance vs the
  detected radius, same 0.4x–2.5x band `BallTracker` already uses for
  plausible radii. Pass/fail is published, never enforced.
- Throttling: inference runs on a serial queue, latest frame only, and a
  frame is skipped while one is in flight. On a MacBook Pro M4 Max the S
  model is ~17 ms/frame at 854x480 single-frame; on an iPhone it is
  unmeasured — that is the first thing to measure on device.

`DepthTrajectoryTracker` wiring (comparison only):

- `setDepthPro2Enabled(_:)` — research toggle, off by default. Enabling
  loads the model (once) and starts the comparison; disabling stops it.
- Per resolved LiDAR frame, when enabled and the model is loaded, the
  captured frame is sent to Depth Pro 2 on its queue. The published
  `lastDepthComparison` carries LiDAR distance, Depth Pro 2 distance,
  delta, and the size-gate result, with a timestamp. Scoring is untouched:
  `WorldSample`s are still built from LiDAR alone.

`DepthTestingView` — a "Depth Pro 2 (research)" section in the testing
panel: toggle, model status / load error, and the live LiDAR-vs-DP2
comparison. Testing screen only — nothing in the live scoring HUD.

`CricketNetsTests/DepthPro2Tests.swift` — pure-function tests, no model
file needed: depth conversion round-trip, the two-pass sampler on a
synthetic inverse-depth grid (including the min rule picking the nearest
pixel), and the size gate (pass / fail / invalid input). The missing-model
path is also pinned: a fresh loader with no model in the bundle reports
not loaded.

`scripts/depth-pro-2-offline.py` — Mac fallback harness. If the Core ML
package will not load on iPhone (see open questions), the same comparison
can be run offline on the Mac: it runs the published PyTorch model on a
recorded nets clip, samples depth at ball positions from a CSV, and writes
a comparison CSV against the LiDAR readings logged in the same session.

## Getting the model (on his Mac — not in this repo)

```sh
git clone https://github.com/apple-aiml-research/ml-depth-pro-2
cd ml-depth-pro-2
uv run --extra coreml python -m demo.export stream -m depthpro2-s -w 1 -s 480x854
# writes depthpro2-s_480x854_w1.mlpackage
```

Add the `.mlpackage` to the CricketNets target in Xcode (it compiles to
`.mlmodelc` in the bundle). Do not commit it. The loader looks for
`depthpro2-s.mlpackage` / `depthpro2-s.mlmodelc` in the bundle.

## What is NOT done

- No default scoring change. No Depth Pro 2 value reaches `ShotAssembler`,
  `ScoringEngine`, or the HUD's scoring numbers.
- No web prototype change. No model weights in the repo. No merge, PR,
  or deploy.
- No temporal (`-w 4`) model. The S model runs single-frame; temporal
  consistency is a follow-up if single-frame comparison looks good.
- No focal-length estimator package. The iPhone reports focal length; the
  estimator is only needed for cameras that do not.

## Verification status (honest)

- **Not run on device.** No Xcode build, no `xcodebuild`, no iPhone run
  has happened in this environment — there is no Mac/iPhone here. The
  Swift compiles by inspection against the patterns already in the repo
  (`YOLOv8CoreML.swift` for the CoreML/Vision loading shape,
  `DepthTrajectoryTracker` for the depth sampling shape), but that is not
  a build.
- **Gate to run on his Mac:** `xcodebuild -scheme CricketNets
  -destination 'platform=iOS Simulator,name=iPhone 16 Pro' build` will
  fail the ARKit path in the Simulator (scene depth is device-only) — the
  real gate is `xcodebuild test -scheme CricketNets` for
  `DepthPro2Tests` (pure, runs anywhere) plus a device build/install and
  a nets session with the model added locally.
- **First device measurement:** S-model latency per frame on iPhone 16
  Pro at 854x480, and whether the package loads at all on iOS.

## Open questions

1. **iOS load is unproven.** Apple's demo documents the exported model
   as needing macOS 15 or later, for a Mac app. Nothing in the repo says
   the `.mlpackage` loads on iOS. If `MLModel(contentsOf:)` fails on the
   phone, the loader surfaces the error in the testing UI and the work
   falls back to the Mac offline harness — do not work around it by
   vendoring a different export without checking the license again.
2. **Latency on iPhone is unknown.** If S at 854x480 is too slow to run
   alongside ARKit, the dials are: run every 2nd/3rd frame, drop to
   640x360, or run Depth Pro 2 only in the testing screen (already the
   case — it never runs during live scoring).
3. **Depth Pro 2 has no confidence map.** The LiDAR sampler gates on
   ARKit confidence; the Depth Pro 2 sampler cannot. A low-agreement
   frame is currently just a big delta — a confidence proxy (e.g. local
   inverse-depth variance in the patch) is a follow-up, not this pass.
4. **Temporal model later?** `-w 4` should steady the depth across
   frames, at the cost of `MLState` management and ~1.5x latency. Only
   if single-frame comparison is promising.
