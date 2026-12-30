// DepthPro2CoreML.swift
//
// Apple Depth Pro 2 (monocular metric depth) for CricketNets — RESEARCH ONLY.
//
// RESEARCH USE ONLY — Apple Machine Learning Research Model license.
// The Depth Pro 2 weights are licensed for non-commercial scientific
// research and academic development. They are NOT in this repo and must
// never be committed. This file loads the model only if it is already in
// the app bundle (exported on a Mac and added to the target locally — see
// docs/depth-pro-2-research.md). If it is absent, isModelLoaded is false
// and nothing runs; it never hallucinates a depth.
//
// What it does: given a captured frame, run the S model (single-frame
// image model, exported with `-w 1`) and sample the metric depth at the
// detected ball position, using the same two-pass patch / minimum-reading
// rule as the LiDAR sampler in DepthTrajectoryTracker. The result is a
// comparison against LiDAR only — it never feeds scoring.
//
// Honest limits — read before trusting it on device:
//   * Apple documents the exported .mlpackage as needing macOS 15 or
//     later, for a Mac demo app. Nothing says it loads on iOS. If
//     MLModel(contentsOf:) fails on the phone, loadError says so and the
//     testing UI shows it; the fallback is the Mac offline harness
//     (scripts/depth-pro-2-offline.py). Do not work around a load failure
//     by vendoring a different export without re-checking the license.
//   * S is ~17 ms/frame at 854x480 on a MacBook Pro M4 Max (Apple's
//     table, single-frame). On an iPhone 16 Pro it is unmeasured — that
//     is the first device measurement to take. Inference runs on a serial
//     queue, latest frame only; frames are skipped while one is in flight.
//   * Depth Pro 2 has no per-pixel confidence map, unlike ARKit scene
//     depth. The reading reports sampled pixels only — a big LiDAR-vs-DP2
//     delta is the only disagreement signal. A confidence proxy (local
//     inverse-depth variance in the patch) is a follow-up, not this pass.
//   * The iPhone reports focal length through ARKit intrinsics, so no
//     focal-length estimator package is needed. A focal length 10% wrong
//     puts everything 10% too far — that error lands directly in the
//     comparison delta.

import CoreGraphics
import CoreML
import CoreVideo
import Foundation
import VideoToolbox

/// Depth Pro 2 (S, single-frame) behind a research gate.
///
/// Session-queue only, like the rest of the depth path — create one
/// instance per tracker and call `predictDepth` only from its queue.
final class DepthPro2CoreML {

    /// Name of the .mlpackage in the target, without extension.
    /// Matches `uv run --extra coreml python -m demo.export stream
    /// -m depthpro2-s -w 1 -s 480x854`, which writes
    /// `depthpro2-s_480x854_w1.mlpackage`; rename the file and this
    /// string follows it.
    static var modelName = "depthpro2-s"

    /// Model input size. Exported with a single size only (`-s 480x854`)
    /// so no MLModelConfiguration function name is needed — without one,
    /// the model loads its first (only) exported size.
    static let modelWidth = 854
    static let modelHeight = 480

    /// True once the model loaded. False until then, and false forever
    /// if depthpro2-s.mlpackage is not in the target.
    private(set) var isModelLoaded = false

    /// Last load / inference error, for the testing UI. Nil on success.
    private(set) var loadError: String?

    /// Milliseconds the last inference took (predict only, not
    /// preprocessing). Nil before the first run.
    private(set) var lastInferenceMs: Double?

    private var model: MLModel?

    init() {
        // Deliberately lazy: loading is ~1.5 GB of memory for S at
        // 854x480, so it happens only when the research toggle is on.
    }

    // MARK: - Loading

    /// Loads depthpro2-s.mlpackage via MLModel. Safe to call again
    /// after a failure — it is idempotent on success.
    @discardableResult
    func loadModel() -> Bool {
        guard !isModelLoaded else { return true }
        guard let url = Bundle.main.url(forResource: Self.modelName, withExtension: "mlpackage") ??
                        Bundle.main.url(forResource: Self.modelName, withExtension: "mlmodelc") else {
            loadError = "Model file '\(Self.modelName).mlpackage' not in app bundle — export it on a Mac (see docs/depth-pro-2-research.md) and add it to the CricketNets target. Research-only: never commit the weights."
            return false
        }
        do {
            let config = MLModelConfiguration()
            config.computeUnits = .cpuAndGPU
            let loaded = try MLModel(contentsOf: url, configuration: config)
            model = loaded
            isModelLoaded = true
            loadError = nil
            return true
        } catch {
            loadError = "Failed to load '\(Self.modelName)': \(error.localizedDescription). Apple's demo documents this package for macOS 15+; if it will not load on iOS, use the Mac offline harness instead (scripts/depth-pro-2-offline.py)."
            return false
        }
    }

    // MARK: - Inference

    /// Runs Depth Pro 2 on one frame. Returns the inverse-depth grid
    /// (row-major, height x width, Float) or nil when the model is not
    /// loaded or inference fails. Synchronous: call only from the
    /// depth queue, never the main thread.
    func predictDepth(pixelBuffer: CVPixelBuffer) -> (grid: [Float], width: Int, height: Int)? {
        guard isModelLoaded, let model else { return nil }
        guard let input = Self.preprocess(pixelBuffer: pixelBuffer) else {
            loadError = "Depth Pro 2 preprocessing failed."
            return nil
        }
        let start = Date()
        do {
            let provider = try MLDictionaryFeatureProvider(dictionary: [
                "frame": MLFeatureValue(multiArray: input)
            ])
            let output = try model.prediction(from: provider)
            lastInferenceMs = Date().timeIntervalSince(start) * 1000
            guard let multiArray = output.featureValue(for: "inverse_depth")?.multiArrayValue else {
                loadError = "Depth Pro 2 output has no 'inverse_depth' feature."
                return nil
            }
            return Self.grid(from: multiArray)
        } catch {
            loadError = "Depth Pro 2 inference failed: \(error.localizedDescription)"
            return nil
        }
    }

    /// Metric depth (metres) at a normalized point (top-left origin) in
    /// an inverse-depth grid, using the two-pass patch rule from the
    /// LiDAR sampler: a tight probe to get within range, then a patch
    /// sized to the ball's apparent radius at that range. Both passes
    /// take the minimum depth in the patch — the ball is in front of
    /// whatever is behind it.
    ///
    /// `focalLengthPx` is the focal length in pixels of the *model*
    /// frame (modelWidth wide), i.e. the camera focal scaled by
    /// modelWidth / capturedWidth.
    func depth(at p: CGPoint,
               grid: [Float], width: Int, height: Int,
               focalLengthPx: Float) -> DepthPro2Reading? {
        Self.sampleDepth(inverseDepth: grid, width: width, height: height,
                         at: p, focalLengthPx: focalLengthPx)
    }

    // MARK: - Pure maths (tested in DepthPro2Tests, no model needed)

    /// What a depth lookup for the ball actually found — the counterpart
    /// to DepthTrajectoryTracker.BallDepthReading, minus confidence:
    /// Depth Pro 2 ships no per-pixel confidence map.
    struct DepthPro2Reading: Equatable {
        let distance: Float      // metres, nearest reading in the patch
        let radiusPx: Int        // patch radius actually used
        let sampledPixels: Int   // pixels inspected
    }

    /// Inverse depth -> metres. Apple's formula: depth = f_px / (W *
    /// inverse_depth), where W is the model input width in pixels.
    /// Nil for a non-positive inverse depth (0 means infinitely far),
    /// a non-positive focal length, or a non-positive width.
    static func depthMeters(inverseDepth: Float, focalLengthPx: Float, modelWidth: Int) -> Float? {
        guard inverseDepth > 0, focalLengthPx > 0, modelWidth > 0 else { return nil }
        return focalLengthPx / (Float(modelWidth) * inverseDepth)
    }

    /// Apparent radius of a cricket ball in model-input pixels at a
    /// given distance. Same pinhole projection as
    /// DepthTrajectoryTracker.ballRadiusPixels: radius_px =
    /// (diameter/2) * focal / distance.
    static func ballRadiusPixels(distance: Float, focalLengthPx: Float) -> Int {
        guard distance > 0, focalLengthPx > 0 else { return 1 }
        let radius = Float(CricketConstants.ballDiameter / 2) * focalLengthPx / distance
        return max(1, Int(radius.rounded()))
    }

    /// Two-pass patch sampler over an inverse-depth grid. Pure: no
    /// model, no pixel buffer — this is what the tests pin down.
    static func sampleDepth(inverseDepth grid: [Float], width: Int, height: Int,
                            at p: CGPoint, focalLengthPx: Float) -> DepthPro2Reading? {
        guard width > 0, height > 0, grid.count == width * height, focalLengthPx > 0 else { return nil }
        // Pass 1 — a tight probe just to get within range.
        guard let probe = nearestDepth(at: p, grid: grid, width: width, height: height,
                                       focalLengthPx: focalLengthPx, radius: 2),
              probe > 0
        else { return nil }
        // Pass 2 — the whole ball, plus one pixel of margin.
        let radius = min(12, ballRadiusPixels(distance: probe, focalLengthPx: focalLengthPx) + 1)
        guard let distance = nearestDepth(at: p, grid: grid, width: width, height: height,
                                          focalLengthPx: focalLengthPx, radius: radius)
        else { return nil }
        let sampled = (2 * radius + 1) * (2 * radius + 1)
        return DepthPro2Reading(distance: distance, radiusPx: radius, sampledPixels: sampled)
    }

    /// Minimum metric depth in a square patch around a normalized
    /// (top-left origin) point. Nil when the patch holds no finite
    /// positive depth.
    static func nearestDepth(at p: CGPoint, grid: [Float], width: Int, height: Int,
                             focalLengthPx: Float, radius: Int) -> Float? {
        let cx = min(max(Int(p.x * CGFloat(width)), 0), width - 1)
        let cy = min(max(Int(p.y * CGFloat(height)), 0), height - 1)
        var nearest: Float?
        for y in max(0, cy - radius)...min(height - 1, cy + radius) {
            for x in max(0, cx - radius)...min(width - 1, cx + radius) {
                guard let d = depthMeters(inverseDepth: grid[y * width + x],
                                          focalLengthPx: focalLengthPx,
                                          modelWidth: width) else { continue }
                guard d.isFinite else { continue }
                if nearest == nil || d < nearest! { nearest = d }
            }
        }
        return nearest
    }

    /// Size gate: does the ball's detected apparent size agree with the
    /// Depth Pro 2 distance? Expected radius (fraction of frame width)
    /// from the pinhole formula, against the detected radius, in the
    /// same 0.4x–2.5x band BallTracker uses for plausible radii.
    /// Nil when any input is invalid — an invalid gate is not a fail.
    static func sizeGatePass(detectedRadiusNormalized: Double,
                             distance: Double,
                             focalLengthPx: Double,
                             frameWidthPx: Double) -> Bool? {
        guard detectedRadiusNormalized > 0, distance > 0,
              focalLengthPx > 0, frameWidthPx > 0 else { return nil }
        let expected = (CricketConstants.ballDiameter / 2 * focalLengthPx / distance) / frameWidthPx
        guard expected > 0 else { return nil }
        return (expected * 0.4)...(expected * 2.5) ~= detectedRadiusNormalized
    }

    // MARK: - Preprocessing

    /// Captured frame -> float16 MLMultiArray (1, 3, 480, 854), RGB in
    /// [0, 1]. Scales the frame to *cover* 854x480 and crops the centre,
    /// the same cover-crop the Apple demo does. The context is flipped
    /// so row 0 of the buffer is the top of the image — the output grid
    /// then shares the detection's top-left origin, and sampling it at
    /// the detection point lands on the ball.
    static func preprocess(pixelBuffer: CVPixelBuffer) -> MLMultiArray? {
        var cgImage: CGImage?
        guard VTCreateCGImageFromCVPixelBuffer(pixelBuffer, options: nil, imageOut: &cgImage) == noErr,
              let cgImage else { return nil }
        let targetW = modelWidth, targetH = modelHeight
        let srcW = cgImage.width, srcH = cgImage.height
        guard srcW > 0, srcH > 0 else { return nil }
        let scale = max(CGFloat(targetW) / CGFloat(srcW), CGFloat(targetH) / CGFloat(srcH))
        let drawW = CGFloat(srcW) * scale, drawH = CGFloat(srcH) * scale
        let drawRect = CGRect(x: (CGFloat(targetW) - drawW) / 2,
                              y: (CGFloat(targetH) - drawH) / 2,
                              width: drawW, height: drawH)
        guard let ctx = CGContext(data: nil, width: targetW, height: targetH,
                                  bitsPerComponent: 8, bytesPerRow: targetW * 4,
                                  space: CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue |
                                              CGBitmapInfo.byteOrder32Big.rawValue),
              let data = ctx.data else { return nil }
        ctx.translateBy(x: 0, y: CGFloat(targetH))
        ctx.scaleBy(x: 1, y: -1)
        ctx.draw(cgImage, in: drawRect)
        // Bytes are RGBA, row-major, row 0 = top of the image.
        guard let array = try? MLMultiArray(shape: [1, 3, NSNumber(value: targetH), NSNumber(value: targetW)],
                                            dataType: .float16) else { return nil }
        let bytes = data.bindMemory(to: UInt8.self, capacity: targetW * targetH * 4)
        let ptr = array.dataPointer.bindMemory(to: Float16.self, capacity: 3 * targetW * targetH)
        for y in 0..<targetH {
            for x in 0..<targetW {
                let i = (y * targetW + x) * 4
                let r = Float16(Float(bytes[i]) / 255)
                let g = Float16(Float(bytes[i + 1]) / 255)
                let b = Float16(Float(bytes[i + 2]) / 255)
                ptr[(0 * targetH + y) * targetW + x] = r
                ptr[(1 * targetH + y) * targetW + x] = g
                ptr[(2 * targetH + y) * targetW + x] = b
            }
        }
        return array
    }

    /// MLMultiArray inverse_depth -> row-major [Float] grid. Handles
    /// both (1, H, W) and (1, 1, H, W) shapes; anything else is a
    /// contract break and returns nil.
    static func grid(from multiArray: MLMultiArray) -> (grid: [Float], width: Int, height: Int)? {
        let shape = multiArray.shape.map { $0.intValue }
        let dims = shape.count == 4 ? Array(shape.dropFirst(2)) : shape.count == 3 ? Array(shape.dropFirst()) : nil
        guard let dims, dims.count == 2 else { return nil }
        let height = dims[0], width = dims[1]
        guard height > 0, width > 0, multiArray.count == height * width else { return nil }
        var grid = [Float](repeating: 0, count: width * height)
        switch multiArray.dataType {
        case .float16:
            let ptr = multiArray.dataPointer.bindMemory(to: Float16.self, capacity: width * height)
            for i in 0..<(width * height) { grid[i] = Float(ptr[i]) }
        case .float32:
            let ptr = multiArray.dataPointer.bindMemory(to: Float32.self, capacity: width * height)
            for i in 0..<(width * height) { grid[i] = ptr[i] }
        case .double:
            let ptr = multiArray.dataPointer.bindMemory(to: Double.self, capacity: width * height)
            for i in 0..<(width * height) { grid[i] = Float(ptr[i]) }
        default:
            return nil
        }
        return (grid, width, height)
    }
}
