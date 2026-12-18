# Real ball-tracking weights for CricketNets — verified 17 Dec 2026

**Update 17 Dec 2026, ~18:02 EST — YOLOv8 conversion DONE (ONNX + CoreML).**
The user explicitly approved processing `best.pt` at 17:21 EST. The weights
were loaded via Ultralytics YOLO (user-approved pickle load) and verified:
detect task, single class `ball`, 3.01M params, imgsz 640.
- `models/best.onnx` — **11.7 MB**, exported with ultralytics 8.3.78 /
  torch 2.5.1+cpu / onnx 1.23.2, opset 12. SHA-256
  `30e3e0429f5be17b9aa6f1e6fe8aa45076014039f5005bb2204e969ec68cf716`.
  Verified: onnx checker passes, input `(1, 3, 640, 640)`, output
  `(1, 5, 8400)` = (cx, cy, w, h, conf), onnxruntime inference runs.
  Copy also at `web/models/best.onnx` so the web prototype loads it.
  **Caution from verification:** on pure random-noise input the raw
  output's max confidence was 0.78 (max of 8,400 boxes) — the 0.25
  threshold in the web code may be too low on real footage; the A/B
  test below should tune it (try 0.25, then 0.5).
- `models/best.mlpackage` (CoreML) — **DONE, 5.9 MB**, exported 17 Dec
  ~18:02 EST with ultralytics 8.3.78 / torch 2.5.1+cpu / coremltools
  9.0 (`yolo export model=models/best.pt format=coreml imgsz=640`,
  10 s). Contains `model.mlmodel` + `weight.bin`. The
  `libcoremlpython` warnings on Linux are expected (macOS-only
  library) and did not stop the conversion. The iOS
  `YOLOv8CoreMLDetector` can now load it — drop the package into the
  CricketNets target per `ios/INTEGRATION-PATCH.md` Step 5. Full log:
  `models/EXPORT-LOG-COREML.txt`.

**Bottom line: real weights exist and can be used today — but not BlurBall, and not TrackNetV5. The two ready-to-convert options are (1) WASB, the real 3-frame heatmap tracker (MIT, tennis weights on Google Drive), and (2) a cricket-specific YOLOv8 ball detector (MIT, 6.25 MB on Hugging Face) that exports to CoreML in one command. BlurBall has no public weights at all; TrackNetV5's weights are proprietary.**

All URLs below were opened and verified live on 17 Dec 2026. No guessed URLs.

| Model | Weights today? | Size / format | License | Trained on | Honest blocker |
|---|---|---|---|---|---|
| **WASB** (NTT, BMVC 2023) | ✅ Yes, Google Drive via model zoo | ~6 MB est. (1.48M params) / `.pth.tar` | MIT | Soccer/tennis/badminton/volleyball/basketball | Tennis weights only — needs fine-tuning on cricket footage; no published CoreML/ONNX conversion |
| **TrackNetV2** (via WASB zoo) | ✅ Yes, same Drive zoo | `.pth.tar`, size unpublished | None stated for original; WASB reimplementation MIT | Tennis / badminton | Same as WASB, older and slower; original lives on a university GitLab, not GitHub |
| **TrackNetV3** | ✅ Yes, Google Drive zip | Unknown (zip: `TrackNet_best.pt` + `InpaintNet_best.pt`) | MIT (code + checkpoints) | Badminton shuttlecock only | Needs cricket fine-tune; 8-frame input, two-module pipeline (tracking + inpainting) |
| **TrackNetV5** | ❌ No | — | Proprietary, all rights reserved | Tennis | **Weights and training data are proprietary** (README says so). No "Lite" variant found |
| **BlurBall** (Tübingen, CVPRW 2026) | ❌ No | — (1.49M params) | No code/weights repo found | Table tennis | **No public code or weights** — project page hosts only the dataset; CleanBowled's author retrained it privately, weights not public |
| **YOLO cricket — ashishgimekar** | ✅ Yes, Hugging Face | **6.25 MB / `best.pt` (YOLOv8)** | MIT | Cricket ball (Kaggle dataset) | Single-frame box detector, not 3-frame heatmap — no motion-blur modelling; no published metrics |
| **YOLO cricket — dulminaj/crickmax** | ✅ Yes, Hugging Face | **50.5 MB / `yolo26_cricket_v1.pt`** | Apache-2.0 | Cricket (unstated) | Empty README — no training data or metrics; quality unverified |
| **YOLO cricket — ranupthestairs** | ✅ Yes, Hugging Face (`runs/ft_full_v1/weights/best.pt`) | YOLOv8n, ~6 MB est. / `.pt` | **None stated** (base weights from an unlicensed repo) | Hand-labelled cricket-ball frames + fine-tune script | Licence unclear — experiments only, not clean to ship |

## WASB — the real 3-frame heatmap model

- Repo (MIT): https://github.com/nttcom/WASB-SBDT · Paper: https://arxiv.org/abs/2311.05237 · Model zoo: https://github.com/nttcom/WASB-SBDT/blob/main/MODEL_ZOO.md
- Weights, tennis (closest to cricket: small fast ball): https://drive.google.com/file/d/14AeyIOCQ2UaQmbZLNQJa1H_eSwxUXk7z/view?usp=drive_link (`wasb_tennis_best.pth.tar`). Badminton: https://drive.google.com/file/d/17Ac0pO5oryh1JwgwTFQTjOKHY3umbDQu/view?usp=drive_link. (Drive pages return no extractable text, so size is estimated from the 1.48M param count.)
- Input/output: 3 frames in, 3 heatmaps out, 512×288 (repo config `src/configs/model/wasb.yaml`: `frames_in: 3, frames_out: 3`), HRNet backbone, ball = weighted mean of the heatmap. Same 3-frame design as BlurBall — BlurBall is WASB + blur estimation. Paper: tennis F1 94.0 (step 3) / 95.6 (step 1), ~58 FPS on GPU.
- **Conversion: none published.** Manual path only: load `.pth.tar` in PyTorch, trace the HRNet detector, then `coremltools.convert(..., inputs=[ct.TensorType(shape=(1, 9, 288, 512))])` (9 channels = 3 RGB frames) with fp16/int8 quantisation, or `torch.onnx.export(...)` for the web prototype. HRNet's multi-branch fusion is the ANE-compatibility risk, not the size.
- **Blocker:** no cricket weights exist. Tennis weights will fire on a cricket ball sometimes and miss often (different colour/size, nets background, 120 fps vs 25–30 fps training data). Realistic path: fine-tune the tennis checkpoint on labelled nets footage — the repo includes training code, and CleanBowled's author did exactly this for BlurBall on a rented RTX 4090 for ~$4 of compute.

## TrackNet family

- **V2 (official):** no GitHub repo. Original code/dataset: https://gitlab.nol.cs.nycu.edu.tw/open-source/TrackNetv2 (HTTP 200 verified). Dataset is badminton; original TrackNet paper is tennis. Weights only via the WASB zoo, e.g. tennis: https://drive.google.com/file/d/1BCnmvDX-LZpbkk4vlMEXMm-uzCoqJzDx/view?usp=drive_link. No CoreML/ONNX conversion published.
- **V3:** https://github.com/qaz812345/TrackNetV3 (MIT). Checkpoints: https://drive.google.com/file/d/1CfzE87a0f6LhBp0kniSl1-89zaLCZ8cA/view?usp=sharing. Badminton only, F1 98.56, 25 FPS; 8-frame input plus estimated background, two modules.
- **V5:** paper https://arxiv.org/abs/2512.02789 (F1 0.9859 on tennis). SDK: https://github.com/codelancera-offical/TrackNetV5-SDK. README: *"Model weights and training datasets are proprietary assets of the company and are currently not open to the public"*; licence *"proprietary software. All rights reserved."* Architecture is public (V5 takes 3 frames, 13 input channels), weights are not. Dead end for weights.

## BlurBall / CleanBowled

- Paper: https://arxiv.org/abs/2509.18387. Project page https://cogsys-tuebingen.github.io/blurball/ (verified live) hosts only the table-tennis **dataset** — no code or weights link. Spec: HRNet + Squeeze-and-Excitation, 1.49M params, 3-frame input at 512×288, outputs ball position + blur length/orientation; F1 96.5, ~79 FPS on GPU.
- CleanBowled write-up: https://www.whit.com.au/cleanbowled/built-with-python/ — the author **retrained BlurBall himself on his own cricket footage**, converted with `coremltools`, quantised to 8-bit, and runs at **3.9 ms per 3-frame prediction on the iPhone Neural Engine** (vs 18.6 ms unoptimised). That 3.9 ms is his lean retrained model, not stock BlurBall — and his weights are not published.
- **Blocker: there is nothing to download.** The usable takeaway is the recipe (WASB/BlurBall architecture + retrain on cricket + coremltools + int8), not the weights.

## YOLO cricket-ball models — the only cricket-trained weights available

- **ashishgimekar/cricket-ball-yolo** (best first try): https://huggingface.co/ashishgimekar/cricket-ball-yolo/tree/main — `best.pt`, 6.25 MB, MIT, single class `ball`, YOLOv8, trained on the Kaggle cricket-ball dataset. Download: https://huggingface.co/ashishgimekar/cricket-ball-yolo/resolve/main/best.pt
- **dulminaj/crickmax**: https://huggingface.co/dulminaj/crickmax/tree/main — `yolo26_cricket_v1.pt`, 50.5 MB, Apache-2.0. Download: https://huggingface.co/dulminaj/crickmax/resolve/main/yolo26_cricket_v1.pt — README is empty (28 bytes), so verify on his own footage before trusting it.
- **ranupthestairs/cricket_yolo**: https://huggingface.co/ranupthestairs/cricket_yolo — hand-labelled cricket frames + fine-tune script + `runs/ft_full_v1/weights/best.pt` and `ft_full_v2` checkpoints, e.g. https://huggingface.co/ranupthestairs/cricket_yolo/resolve/main/runs/ft_full_v1/weights/best.pt. Most transparent cricket dataset of the three, but no licence — experiment only.
- **Conversion** (verified against Ultralytics docs, https://docs.ultralytics.com/integrations/coreml):
  ```bash
  pip install "ultralytics[export-coreml]"
  yolo export model=best.pt format=coreml imgsz=640   # -> best.mlpackage (ANE-ready)
  yolo export model=best.pt format=onnx imgsz=640     # -> best.onnx (web prototype via ONNX Runtime Web)
  ```
  No TF.js export from Ultralytics; ONNX is the web path.

## The user's repo

Checked 17 Dec 2026 via the GitHub API (`Achyuta-Anandakrishnan/CricketNets`, `main`, full recursive tree): **no model file exists** — no `.mlmodel`, `.mlpackage`, `.pth`, `.onnx`, or `.pt`. Only Swift sources, tests, Xcode project, and Markdown docs. Confirms the earlier check.

## Recommended next step

1. **Today, zero training:** download the ashishgimekar YOLOv8 `best.pt` (6.25 MB, MIT), `yolo export … format=coreml`, drop the `.mlpackage` into CricketNets, and A/B it against the colour-blob detector on real nets footage. It is single-frame, so expect misses on blurred fast balls — that is the honest comparison to run.
   - **Status 17 Dec 18:02 EST: ONNX and CoreML both done.** `best.onnx` (11.7 MB) is exported, verified, and wired into the web prototype as the YOLO detector mode (`web/models/best.onnx`, ONNX Runtime Web, 3-miss fallback to colour). `best.mlpackage` (5.9 MB) is exported and verified (`model.mlmodel` + `weight.bin` present) — drop it into the CricketNets target per `ios/INTEGRATION-PATCH.md` Step 5 and the iOS YOLO mode loads. Log: `models/EXPORT-LOG-COREML.txt`.
2. **The real heatmap upgrade:** download WASB tennis weights from Drive, run the repo's eval on a nets clip for a baseline, then fine-tune on labelled nets footage (the repo's training pipeline and the `ranupthestairs/cricket_yolo` labelled frames are the starting points). Convert with coremltools only after fine-tuning — converting tennis weights first just ships a tennis detector.
3. Do not chase BlurBall or TrackNetV5 weights — neither is public.

## A/B test — YOLO vs colour (run on a real phone, in the nets)

Same session, same balls, same throws. For each mode, throw 10 balls at
each speed and count clean detections (ball circled on the right object)
vs misses vs false positives (circled the wrong thing).

| Throw | YOLO hits / misses / false + | Colour hits / misses / false + |
|---|---|---|
| 10 × slow (~60 km/h), red ball | / / | / / |
| 10 × medium (~90 km/h), red ball | / / | / / |
| 10 × fast (~120 km/h), red ball | / / | / / |
| 10 × slow, white ball | / / | / / |
| 10 × medium, white ball | / / | / / |

Also record: YOLO inference ms/frame (web shows it in the HUD; iOS
measures on device), and the confidence threshold that kept false
positives down without losing real balls (start 0.25, try 0.5 — the
noise test suggests 0.25 may be too low). YOLO is expected to win on
uncalibrated / white balls and lose on fast blurred balls; if it does
not win anywhere, keep colour as the default and revisit WASB.
