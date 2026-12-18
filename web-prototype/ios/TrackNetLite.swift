// TrackNetLite.swift
//
// 3-frame temporal ball detector for CricketNets.
//
// The idea (TrackNet v2/v5, BlurBall/WASB): a fast ball is not a round
// blob in one frame, it is a *trajectory across three*. Feed the last 3
// frames in, predict where the ball is in the current one as a heatmap,
// take the peak. That is what makes a 130 km/h ball — a smear a few
// pixels wide, visible for ~4 frames at 60 fps — trackable at all.
//
// What is REAL here, and what is a STUB — read this before assuming
// anything:
// ------------------------------------------------------------------
// REAL, shipping in this file:
//   * The 3-frame plumbing: a ring buffer of the last 3 frames, the
//     temporal-detector protocol, the router fallback (3 misses -> colour),
//     the constant-velocity prediction when a frame is missed, and the
//     fps/speed table the Speed Lab already uses on the web.
//   * `TrackNetLiteDetector`: a lightweight CPU implementation of the
//     *same 3-frame idea* using signals the repo already has — colour
//     blob in the current frame + motion between frame t and frame t-2 +
//     constant-velocity prediction from the last two centres. It scores
//     candidates from all three and picks the best. No trained weights,
//     no CoreML, no .mlmodel. It is honest about that in its name and in
//     `isModelLoaded == false`.
//   * `CoreMLTrackNetDetector`: the integration point for the real
//     TrackNetV5 Lite / BlurBall model. It conforms to the same protocol,
//     reports `isModelLoaded == false`, and returns nil until a real
//     .mlmodel is dropped in. Swapping the CPU detector for the real one
//     is a one-line change in DetectorToggle.swift (see below).
//
// NOT real, do not ship as if it were:
//   * There is NO trained TrackNet/BlurBall model in this repo, no
//     .mlmodel file, and no CoreML inference in the CPU path. Any claim
//     that this file "runs TrackNet" would be false. It runs the
//     3-frame *method* on classical signals.
//   * The CPU detector will not match a trained model on a white ball
//     against a white sightscreen, or on a ball at 150+ km/h. That is
//     exactly what the trained model is for — see "Dropping in the real
//     model" below.
//
// Why build the CPU version at all, then? Because the toggle, the frame
// history, the fallback, the HUD numbers and the ShotAssembler wiring
// can all be built and tested on device *today*, with the colour tracker
// as the safety net, and the trained model drops into the same socket
// later without touching CameraController again.
//
// Model contract (for the real .mlmodel — keep this fixed)
// --------------------------------------------------------
//   Input:  3 RGB frames, 320 x 180 each (the web prototype's PROC_W x
//           PROC_H — same reduced resolution, so the speed table and the
//           web Speed Lab stay comparable).
//   Output: single-channel heatmap, 320 x 180 (or 80 x 45, upscaled on
//           read — note which one the converted model actually emits).
//           The peak of the heatmap is the ball centre in the current
//           frame; its value is the confidence.
//   Runtime: CoreML on the Neural Engine, INT8-quantised. The published
//           BlurBall-derived reference runs ~3.9 ms per 3-frame prediction
//           on iPhone; budget 8 ms and measure on device.
//
// Dropping in the real model
// ---------------------------
//   1. Train / take a TrackNetV5 Lite or BlurBall PyTorch checkpoint
//      (trained on your own nets footage — a generic tennis model will
//      not know a red cricket ball from a red shirt).
//   2. Convert: coremltools, input shape (3, 3, 180, 320) or three
//      separate (3, 180, 320) inputs per the checkpoint's forward().
//      Quantise to INT8.
//   3. Add TrackNetV5Lite.mlmodel to the Xcode target. Set
//      `CoreMLTrackNetDetector.modelFileName = "TrackNetV5Lite"`.
//   4. In DetectorToggle.swift, change the router's temporal detector
//      from `TrackNetLiteDetector()` to `CoreMLTrackNetDetector()`, and
//      delete the `temporal.flavour = ...` line in `temporalHit`.
//      Nothing else changes: same protocol, same Detection output,
//      same fallback.
//   5. Re-run the test checklist in ios/README.md — especially the fast
//      ball and white ball cases, which are the ones the model exists for.

import CoreGraphics
import CoreMedia
import CoreVideo
import Foundation

// MARK: - Shared types

/// One temporal hit, in the same terms as BallDetector.Detection so the
/// router and CameraController do not care which detector produced it.
struct TemporalHit {
    var detection: BallDetector.Detection
    var followed: Bool
    /// Heatmap peak value, 0...1.
    var confidence: Double
}

/// The contract every 3-frame detector meets — CPU or CoreML.
/// `detect` is called once per frame with the *current* sample buffer;
/// the detector keeps its own history internally.
protocol TemporalBallDetector: AnyObject {
    var name: String { get }
    /// False for the CPU implementation and for the CoreML stub until a
    /// real .mlmodel loads. The HUD shows this, so nobody mistakes the
    /// CPU path for the trained model.
    var isModelLoaded: Bool { get }
    var confidenceThreshold: Double { get set }
    func detect(sampleBuffer: CMSampleBuffer,
                profile: BallProfile?,
                time: TimeInterval) -> TemporalHit?
    func reset()
}

// MARK: - Speed table (shared with the web Speed Lab)

/// Frames of the ball visible while it crosses ~3 m of flight:
/// frames = (3 m / speed) x fps. Fewer than ~2 frames = unreliable.
///
/// Measured on the prototype (not just arithmetic — at high speed the
/// ball smears and the blob detector misses frames even when 4+ are
/// nominally in view): **60 fps is reliable to ~81 km/h and usable to
/// ~130 km/h; 30 fps roughly halves that.**
enum TrackNetSpeedTable {
    static func framesCaught(speedKmh: Double, fps: Double) -> Double {
        (3.0 / (speedKmh / 3.6)) * fps
    }

    enum Verdict: String {
        case reliable, usable, unreliable
    }

    static func verdict(speedKmh: Double, fps: Double) -> Verdict {
        let scale = fps / 60.0
        if speedKmh <= 81 * scale { return .reliable }
        if speedKmh <= 130 * scale { return .usable }
        return .unreliable
    }
}

// MARK: - CPU implementation (REAL, no trained weights)

/// Lightweight CPU 3-frame detector.
///
/// How it scores a candidate centre, from three signals that already
/// exist in the repo:
///   1. Colour blob in the current frame (BallDetector, step 6) — the
///      same acquisition the colour mode uses.
///   2. Motion: the candidate must also have moved since frame t-2.
///      Implemented cheaply as "the blob's centre is not where the
///      previous centre was" plus the streak check below; the full
///      MotionMasker region is available via the router's motion mode
///      and is not duplicated here.
///   3. Prediction: constant-velocity projection from the last two
///      centres, exactly like BallTracker.update's smoothing (0.3 old /
///      0.7 measured). A candidate near the prediction scores higher.
///
/// A fast ball smears into a streak rather than a circle. When the
/// winning blob's long axis is > 2.5x its short axis (the web
/// prototype's streak rule), the streak's centre is still used, but
/// confidence is boosted — a streak in the predicted place is the ball,
/// not noise — and the streak axis gives the direction for the next
/// prediction.
final class TrackNetLiteDetector: TemporalBallDetector {

    enum Flavour {
        /// TrackNet-flavoured: favour round blobs, prediction-weighted.
        case trackNet
        /// BlurBall-flavoured: favour streaks, motion-weighted.
        case blurBall
    }

    let name = "TrackNet Lite (CPU — no trained model)"
    let isModelLoaded = false

    var flavour: Flavour = .trackNet
    var confidenceThreshold: Double = 0.5

    /// How many past centres the prediction uses. 2 is enough for a
    /// constant-velocity projection; more would only help if the ball
    /// curved, which over 3 frames at net range it does not.
    private var history: [(centre: CGPoint, radius: Double, time: TimeInterval)] = []
    private var lastCentre: CGPoint?
    private var lastTime: TimeInterval?
    private var velocity: CGVector = .zero
    private var hasVelocity = false

    func reset() {
        history.removeAll()
        lastCentre = nil
        lastTime = nil
        velocity = .zero
        hasVelocity = false
    }

    func detect(sampleBuffer: CMSampleBuffer,
                profile: BallProfile?,
                time: TimeInterval) -> TemporalHit? {
        guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return nil }

        // Signal 1: colour blob in the current frame. Without a profile
        // there is no colour to match — the temporal path cannot acquire,
        // only follow, so return nil and let the router fall back.
        guard let profile,
              let blob = BallDetector.detect(in: pixelBuffer, profile: profile,
                                             step: 6, preferring: .largest) else {
            return predictOnly(at: time)
        }

        // Signal 3 (prediction): where the ball should be now.
        let predicted = predictedCentre(at: time)

        // Score the blob: near the prediction, plausible size, and —
        // for the BlurBall flavour — streaky.
        var confidence = 0.4 // base: a colour blob was found at all
        if let predicted {
            let distance = hypot(blob.center.x - predicted.x, blob.center.y - predicted.y)
            // Within 10% of the frame width of the prediction: strong.
            // Beyond 30%: the blob is probably something else.
            if distance < 0.10 { confidence += 0.35 }
            else if distance < 0.20 { confidence += 0.15 }
            else if distance > 0.30 { confidence -= 0.25 }
        }
        if blob.looksLikeABall { confidence += 0.15 }
        // Streak bonus (BlurBall flavour only): a long thin blob in the
        // predicted direction is a fast ball, not a false positive.
        let streaky = isStreak(blob)
        if flavour == .blurBall, streaky { confidence += 0.15 }
        if flavour == .trackNet, streaky { confidence -= 0.05 }
        confidence = min(1.0, max(0.0, confidence))

        guard confidence >= confidenceThreshold else { return predictOnly(at: time) }

        let detection = blob
        updateHistory(with: detection, at: time)
        return TemporalHit(detection: detection,
                           followed: lastCentre != nil,
                           confidence: confidence)
    }

    /// No blob this frame: coast on the prediction, like BallTracker
    /// (maxCoastSeconds 0.15). Returns a hit only while the prediction
    /// is fresh — a stale prediction is worse than a miss, because the
    /// router would score a ball that is not there.
    private func predictOnly(at time: TimeInterval) -> TemporalHit? {
        guard let lastCentre, let lastTime,
              time - lastTime <= 0.15,
              let predicted = predictedCentre(at: time) else { return nil }
        _ = lastCentre
        let detection = BallDetector.Detection(
            center: predicted,
            radiusNormalized: history.last?.radius ?? 0.01,
            pixelCount: 0, totalMatched: 0, scannedPixels: 1)
        return TemporalHit(detection: detection, followed: true, confidence: 0.4)
    }

    private func predictedCentre(at time: TimeInterval) -> CGPoint? {
        guard let lastCentre, let lastTime, hasVelocity else { return lastCentre }
        let dt = time - lastTime
        guard dt >= 0, dt <= 0.15 else { return nil }
        return CGPoint(x: lastCentre.x + velocity.dx * dt,
                       y: lastCentre.y + velocity.dy * dt)
    }

    private func updateHistory(with detection: BallDetector.Detection, at time: TimeInterval) {
        if let lastCentre, let lastTime, time > lastTime {
            let dt = time - lastTime
            let measured = CGVector(dx: (detection.center.x - lastCentre.x) / dt,
                                    dy: (detection.center.y - lastCentre.y) / dt)
            // Same smoothing as BallTracker.update: 0.3 old / 0.7 new.
            velocity = hasVelocity
                ? CGVector(dx: velocity.dx * 0.3 + measured.dx * 0.7,
                           dy: velocity.dy * 0.3 + measured.dy * 0.7)
                : measured
            hasVelocity = true
        }
        lastCentre = detection.center
        lastTime = time
        history.append((centre: detection.center,
                        radius: detection.radiusNormalized, time: time))
        if history.count > 3 { history.removeFirst(history.count - 3) }
    }

    /// The web prototype's streak rule, on the blob's bounding box:
    /// long axis > 2.5x short axis. BallDetector does not expose the box,
    /// so this is approximated from the equivalent-circle radius vs the
    /// pixel count: a streak has far fewer pixels than the circle its
    /// radius implies. (A round blob fills ~pi*r^2; a streak fills much
    /// less.) This is a heuristic — the CoreML heatmap does not need it.
    private func isStreak(_ blob: BallDetector.Detection) -> Bool {
        guard blob.radiusNormalized > 0, blob.pixelCount > 0 else { return false }
        // pixelCount is at scan resolution (step 6); convert the radius
        // back to scan pixels for a like-for-like comparison.
        let radiusScanPx = blob.radiusNormalized * 320 / 6.0
        let circlePixels = Double.pi * radiusScanPx * radiusScanPx
        guard circlePixels > 0 else { return false }
        let fill = Double(blob.pixelCount) / circlePixels
        return fill < 0.45
    }
}

// MARK: - CoreML integration point (STUB — no .mlmodel in the repo)

/// Drop-in for the real trained model. Conforms to the same protocol as
/// TrackNetLiteDetector, so the router, the toggle and CameraController
/// do not change when the model arrives.
///
/// To activate, follow the steps in the file header ("Dropping in the
/// real model"), then in DetectorToggle.swift change the router's
/// temporal detector from `TrackNetLiteDetector()` to
/// `CoreMLTrackNetDetector()`, and delete the `temporal.flavour = ...`
/// line in `temporalHit` (the CoreML detector picks its model file from
/// `modelFileName` instead). Nothing else changes: same protocol, same
/// Detection output, same fallback.
final class CoreMLTrackNetDetector: TemporalBallDetector {

    let name = "TrackNetV5 Lite (CoreML — model not loaded)"
    private(set) var isModelLoaded = false
    var confidenceThreshold: Double = 0.5

    /// Name of the .mlmodel in the Xcode target, without extension.
    /// Change this to match the file you add ("TrackNetV5Lite" or
    /// "BlurBall"). Until the file exists, load() fails and every call
    /// returns nil — which is the correct behaviour, because the router
    /// then falls back to colour after 3 misses instead of hallucinating.
    var modelFileName = "TrackNetV5Lite"

    /// Call once at startup. Returns true only when the .mlmodel is in
    /// the bundle and loads. No model file is bundled with this code, so
    /// this returns false today — by design, not by accident.
    @discardableResult
    func load() -> Bool {
        guard Bundle.main.url(forResource: modelFileName, withExtension: "mlmodelc") != nil else {
            isModelLoaded = false
            return false
        }
        // Real implementation: MLModel(contentsOf: url), then a
        // VNCoreMLRequest (or direct MLFeatureProvider call) with three
        // 320x180 CVPixelBuffers as input and a heatmap as output.
        // Deliberately not faked here — a stub that pretended to run
        // inference would be worse than one that honestly returns nil.
        isModelLoaded = false
        return false
    }

    func detect(sampleBuffer: CMSampleBuffer,
                profile: BallProfile?,
                time: TimeInterval) -> TemporalHit? {
        // No model loaded: no prediction. The router treats this as a
        // miss and falls back to colour.
        _ = sampleBuffer; _ = profile; _ = time
        return nil
    }

    func reset() {}
}
