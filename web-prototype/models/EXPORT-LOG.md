# YOLOv8 export log — 17 Dec 2026

Weights: `best.pt`, 6,245,802 bytes, SHA-256
2ce15e3ef8dd81f55de08dc0497fdd2d9cad4eb85d00d7d608095aaad6bee18e
Source: https://huggingface.co/ashishgimekar/cricket-ball-yolo/resolve/main/best.pt
YOLOv8, single class `ball`, MIT. User explicitly approved processing
the pickle-based .pt at 17:21 EST, 17 Dec 2026.

Verified on load (Ultralytics YOLO): task=detect, names={0:'ball'},
3,005,843 params (YOLOv8n), imgsz 640, 73 layers, 8.1 GFLOPs.

Environment: Python 3.12.3, venv at `.venv/`, torch 2.5.1+cpu,
ultralytics 8.3.78, torchvision 0.20.1, onnx 1.23.2, coremltools 9.0,
onnxruntime 1.32.0, numpy 2.1.1. Notes: PyPI torch 2.16 wheel is a
CUDA build (needs libcudart, not on this VM) and its 547 MB download
stalls via pip — the CPU wheel (torch 2.5.1+cpu, 166 MB, from
download.pytorch.org/whl/cpu) was used instead. The venv was created
with --system-site-packages, so the system matplotlib (numpy-1-built)
had to be shadowed by a venv matplotlib 3.9.2 install.

## ONNX — DONE 17 Dec 22:40 EST
`yolo export model=models/best.pt format=onnx imgsz=640 opset=12`
-> `models/best.onnx`, 11.7 MB. (onnxslim/onnxruntime were not installed
at export time; the export still succeeded, simplifier skipped.)
SHA-256: 30e3e0429f5be17b9aa6f1e6fe8aa45076014039f5005bb2204e969ec68cf716
Verified: onnx checker passes, input (1,3,640,640), output (1,5,8400)
= (cx,cy,w,h,conf), onnxruntime CPU inference runs.
Copy at `web/models/best.onnx` for the web prototype.
Caution: on random-noise input the raw output max confidence was 0.78
(max of 8,400 boxes) — tune the 0.25 threshold on real footage (try 0.5).

## CoreML — DONE 17 Dec 18:02 EST
`yolo export model=models/best.pt format=coreml imgsz=640`
-> `models/best.mlpackage`, 5.9 MB (`model.mlmodel` 114 KB + `weight.bin` 5.8 MB).
Exported with coremltools 9.0 in ~10 seconds; libcoremlpython warnings on Linux are expected/harmless.
Verified: `model.mlmodel` + `weight.bin` present, Manifest.json present, model name `best` matches `ios/YOLOv8CoreML.swift`.
iOS YOLO mode is fully wired, not a stub — drop the `.mlpackage` into the CricketNets target per Step 5 in `ios/README.md`.
