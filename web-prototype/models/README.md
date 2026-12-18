# YOLOv8 cricket-ball models

Single-class (`ball`) YOLOv8n, trained by ashishgimekar on the Kaggle cricket-ball dataset (MIT).
Source weights: https://huggingface.co/ashishgimekar/cricket-ball-yolo

## Files

- `best.pt` (6.0 MB) — original PyTorch weights, source for both exports below.
- `best.onnx` (11.7 MB) — ONNX export, opset 12, input (1,3,640,640), output (1,5,8400). Used by the web prototype (`web/models/best.onnx`, loaded via ONNX Runtime Web).
- `best.mlpackage/` (5.9 MB) — CoreML export. Drop the whole `.mlpackage` folder into the CricketNets Xcode target; iOS code loads it as model name `best` (see `ios/YOLOv8CoreML.swift`).
- `EXPORT-LOG.md` — export log, SHA-256 hashes, and verification notes.

## Threshold

Start A/B testing at confidence 0.25, then try 0.5. On pure random-noise input the ONNX model hit 0.78 max confidence (max of 8,400 boxes), so 0.25 may be too low on real footage. Realistic synthetic balls scored 0.77-0.88; empty net scored 0.0018.
