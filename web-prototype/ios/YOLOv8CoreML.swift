// YOLOv8CoreML.swift
//
// YOLOv8 cricket-ball detector for CricketNets (CoreML / Vision).
//
// REAL model — not a stub, once the converted weights are in the target:
//   * Weights: ashishgimekar/cricket-ball-yolo on Hugging Face, `best.pt`,
//     YOLOv8, single class "ball", MIT, 6,245,802 bytes, SHA-256
//     2ce15e3ef8dd81f55de08dc0497fdd2d9cad4eb85d00d7d608095aaad6bee18e.
//     Trained on the Kaggle cricket-ball dataset.
//   * Converted on 17 Dec 2026 (user-approved, pickle-based .pt load):
//     `yolo export model=best.pt format=coreml imgsz=640` -> best.mlpackage
//     (see models/EXPORT-LOG.md for exact sizes / logs).
//     `yolo export model=best.pt format=onnx imgsz=640` -> best.onnx
//     (web prototype, ONNX Runtime Web).
//
// How it works
// ------------
// The .mlpackage is loaded with Vision (VNCoreMLRequest), not raw
// CoreML, so the YOLOv8 output (boxes + confidence, NMS included in
// the exported model) arrives as VNRecognizedObjectObservation values.
// The best observation above the confidence threshold becomes a
// BallDetector.Detection, in exactly the terms the router already
// returns, so ShotAssembler / scoring / the HUD do not care which
// detector produced it.
//
//   * boundingBox is normalised, bottom-left origin (Vision). It is
//     flipped to the top-left origin BallDetector uses.
//   * radiusNormalized is half the box width (a ball is round; the
//     box is square-ish when the detection is clean).
//   * pixelCount / totalMatched are estimated from the box area at
//     scan resolution, so `looksLikeABall` (frameCoverage < 0.25,
//     concentration > 0.3) still applies and rejects a box that
//     covers half the frame.
//   * Confidence is the observation confidence, 0...1.
//
// Fallback: the router already falls back to colour after 3 misses
// (DetectorRouter.fallbackMissLimit). This detector adds its own
// guard: if the model file is missing, `isModelLoaded == false` and
// `detect` returns nil immediately — it never hallucinates a ball,
// and the router's fallback then saves the frame. The HUD shows
// "YOLO: model not loaded" in that case (see DetectorPickerView).
//
// Wiring (see ios/INTEGRATION-PATCH.md, Step 2b):
//   1. Add best.mlpackage to the CricketNets Xcode target.
//      The generated class is named after the model file — if Xcode
//      generates `best` (the default for best.mlpackage), set
//      `YOLOv8CoreMLDetector.modelName = "best"`. If you rename the
//      model file, change this one string.
//   2. In DetectorToggle.swift the router already owns
//      `private var yolo = YOLOv8CoreMLDetector()` and routes
//      `.yolo` through `yoloHit(...)`. Nothing else to wire.
//   3. The model runs on the Neural Engine via Vision; budget
//      ~5-10 ms per frame at 640 input and measure on device.
//      If it is too slow at 120 fps, run it every 2nd frame and let
//      the constant-velocity prediction bridge the gap (the temporal
//      detector already does this — see TrackNetLite.swift).
//
// Honest limits — read before trusting it on device:
//   * Single-frame box detector, NOT a 3-frame heatmap. It has no
//     motion-blur modelling, so a fast ball that smears between
//     frames is exactly where it will miss — that is the A/B test
//     to run against colour (see REAL-MODELS.md / PHONE-TEST.md).
//   * No published precision/recall for this checkpoint. The
//     Hugging Face page gives no metrics; treat the first nets
//     session as the evaluation, not a victory lap.
//   * It was trained on generic cricket-ball photos, not nets
//     footage. Netting, sightscreens and white clothing are the
//     likely false positives — the confidence threshold (default
//     0.25) and the `looksLikeABall` gate are the dials.

import CoreGraphics
import CoreMedia
import CoreML
import CoreVideo
import Foundation
import Vision

/// YOLOv8 ball detector, Vision + CoreML.
///
/// Session-queue only, like DetectorRouter — call only from
/// CameraController.captureOutput via the router.
final class YOLOv8CoreMLDetector {

    /// Name of the .mlpackage in the target, without extension.
    /// Default "best" matches the file produced by
    /// `yolo export model=best.pt format=coreml imgsz=640`.
    static var modelName = "best"

    /// Minimum observation confidence to count as a hit.
    /// YOLOv8n on a small ball: 0.25 is the Ultralytics default
    /// and the right starting point; raise it if the nets fire
    /// false positives, lower it if real balls are missed.
    var confidenceThreshold: Double = 0.25

    /// True once the model loaded. False until then, and false
    /// forever if best.mlpackage is not in the target.
    private(set) var isModelLoaded = false

    /// Last load error, for the HUD / debugging. Nil on success.
    private(set) var loadError: String?

    private var request: VNCoreMLRequest?
    private var lastObservation: VNRecognizedObjectObservation?

    init() {
        loadModel()
    }

    // MARK: - Loading

    /// Loads best.mlpackage via VNCoreMLModel. Safe to call again
    /// after a failure (e.g. the model was added to the target
    /// after first launch) — it is idempotent on success.
    @discardableResult
    func loadModel() -> Bool {
        guard !isModelLoaded else { return true }
        guard let url = Bundle.main.url(forResource: Self.modelName, withExtension: "mlpackage") ??
                        Bundle.main.url(forResource: Self.modelName, withExtension: "mlmodelc") else {
            loadError = "Model file '\(Self.modelName).mlpackage' not in app bundle — add it to the CricketNets target."
            return false
        }
        do {
            let model = try MLModel(contentsOf: url)
            let vnModel = try VNCoreMLModel(for: model)
            let req = VNCoreMLRequest(model: vnModel)
            // The exported YOLOv8 model already applies NMS; Vision
            // returns the surviving boxes as observations.
            req.imageCropAndScaleOption = .scaleFit
            request = req
            isModelLoaded = true
            loadError = nil
            return true
        } catch {
            loadError = "Failed to load '\(Self.modelName)': \(error.localizedDescription)"
            return false
        }
    }

    func reset() {
        lastObservation = nil
    }

    // MARK: - Detection

    /// Runs YOLO on one frame. Returns a BallDetector.Detection in
    /// the router's terms, or nil when there is no confident ball.
    /// Synchronous: Vision runs the request on the calling
    /// (session-queue) thread, on the Neural Engine.
    func detect(sampleBuffer: CMSampleBuffer) -> BallDetector.Detection? {
        guard isModelLoaded, let request else { return nil }
        guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return nil }
        let handler = VNImageRequestHandler(cvPixelBuffer: pixelBuffer, options: [:])
        do {
            try handler.perform([request])
        } catch {
            loadError = "YOLO inference failed: \(error.localizedDescription)"
            return nil
        }
        guard let observations = request.results as? [VNRecognizedObjectObservation],
              let best = observations
                .filter({ $0.confidence >= Float(confidenceThreshold) })
                .max(by: { $0.confidence < $1.confidence }) else {
            return nil
        }
        lastObservation = best
        return detection(from: best, frameWidth: CVPixelBufferGetWidth(pixelBuffer),
                         frameHeight: CVPixelBufferGetHeight(pixelBuffer))
    }

    /// Last YOLO confidence, for the HUD. Nil when nothing was seen.
    var lastConfidence: Double? {
        lastObservation.map { Double($0.confidence) }
    }

    // MARK: - Conversion

    /// Vision box (normalised, bottom-left origin) ->
    /// BallDetector.Detection (normalised centre, top-left origin).
    private func detection(from obs: VNRecognizedObjectObservation,
                           frameWidth: Int, frameHeight: Int) -> BallDetector.Detection {
        let box = obs.boundingBox
        // Flip y: Vision origin is bottom-left, BallDetector is top-left.
        let center = CGPoint(x: box.midX, y: 1.0 - box.midY)
        // Ball is round: radius is half the box width, in frame-width units.
        let radiusNormalized = Double(box.width) / 2.0
        // Estimate pixel counts at the detector's scan resolution so
        // looksLikeABall still gates absurd boxes.
        let areaPx = Double(box.width) * Double(frameWidth) * Double(box.height) * Double(frameHeight)
        let pixelCount = max(4, Int(areaPx / 64.0)) // / step^2, step = 8
        let scannedPixels = (frameWidth / 8) * (frameHeight / 8)
        return BallDetector.Detection(
            center: center,
            radiusNormalized: radiusNormalized,
            pixelCount: pixelCount,
            totalMatched: pixelCount,
            scannedPixels: max(1, scannedPixels)
        )
    }
}
