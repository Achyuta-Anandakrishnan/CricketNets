// MotionMaskerIntegration.swift
//
// Re-enables the existing MotionMasker in CameraController's pipeline.
//
// What already exists (do not rewrite it): MotionMasker in the repo is a
// final class that differ­ences each frame against the previous one
// (CIDifferenceBlendMode, then CIColorControls with saturation 0) and
// returns a bright-on-black motion-mask CMSampleBuffer with the source
// frame's timing preserved. Its defaults are contrast 4.0, brightness
// -0.35. It is currently unreferenced — TRACKING.md and ROADMAP.md both
// say so, and both name it as the fix for the white ball, which has
// almost no chroma for BallDetector to match on.
//
// The wiring mistake to avoid
// ----------------------------
// The masked buffer is DESATURATED. Colour-matching it with BallDetector
// would find nothing, ever — there is no colour left in it. The mask's
// job is to say *where* something moved, not *what* it is. So this file
// does region gating, not detection on the mask:
//
//   raw frame ──► MotionMasker ──► bright-on-black mask
//        │                              │
//        │                         bounding box of bright pixels
//        │                              │  (expanded, clamped to frame)
//        ▼                              ▼
//   BallDetector.detect(in: raw frame, region: motionRegion)
//
// Colour still identifies the ball; motion only narrows where to look.
// That is also why this helps a white ball: inside a small moving region,
// a white blob with the right size is the ball, even though the same
// white blob in a full-frame scan is indistinguishable from a
// sightscreen. The size gate (Detection.looksLikeABall) does the rest.
//
// Cost: one extra pass over a stride-8 sample of the mask per frame, on
// the session queue. The mask itself is rendered by Core Image, same as
// before.
//
// Threading: session queue only, like MotionMasker itself. Not thread-safe.

import CoreGraphics
import CoreMedia
import CoreVideo
import Foundation

/// Thin, explicit wrapper around the repo's existing MotionMasker.
final class MotionMaskerIntegration {

    /// Set false to bypass the mask entirely (colour-only, M1 behaviour).
    /// The DetectorToggle binds this to DetectorSettings.motionMaskEnabled.
    var isEnabled: Bool = false

    /// Passthrough to MotionMasker. ROADMAP defaults: 4.0 / -0.35.
    /// Higher contrast + more negative brightness = only stronger motion
    /// survives; fainter background shimmer is pushed to black.
    var contrast: Double = 4.0 {
        didSet { masker.contrast = contrast }
    }
    var brightness: Double = -0.35 {
        didSet { masker.brightness = brightness }
    }

    /// Sampling stride (pixels) when scanning the mask for bright pixels.
    /// 8 matches BallDetector's global scan stride: cheap, and a ball is
    /// far larger than 8 px at net range.
    var scanStep: Int = 8

    /// Luma (0...255) above which a mask pixel counts as "moving".
    /// The mask is bright-on-black after CIColorControls, so 40 is
    /// deliberately low — the contrast/brightness dials, not this
    /// threshold, are the tuning controls.
    var motionThreshold: UInt8 = 40

    /// Fewest bright samples for a region to count. Below this the mask
    /// is noise, not a ball.
    var minMotionPixels: Int = 4

    /// How much to grow the motion bounding box, as a fraction of frame
    /// size. The ball's leading edge moves between the differenced frames,
    /// so the box must cover where it is *now*, not only where the
    /// difference was brightest.
    var regionMargin: CGFloat = 0.08

    private let masker = MotionMasker()

    func updateSettings(contrast: Double, brightness: Double) {
        self.contrast = contrast
        self.brightness = brightness
    }

    /// Forget the previous frame (call when tracking restarts, and from
    /// CameraController.stop() / armNow(), alongside tracker.reset()).
    func reset() {
        masker.reset()
    }

    /// The raw masked sample buffer, for callers that still want it
    /// (diagnostics, the Testing screen's mask preview). Nil on the very
    /// first frame — there is nothing to difference against yet — or on
    /// failure; the caller skips that frame.
    func maskedSampleBuffer(from sample: CMSampleBuffer) -> CMSampleBuffer? {
        masker.maskedSampleBuffer(from: sample)
    }

    /// Bounding box of the moving pixels in this frame, in normalised
    /// coordinates with a top-left origin — the same space
    /// BallDetector.detect(region:) expects. Nil when the mask is off,
    /// empty, or too small to be a ball. The caller then falls back to a
    /// full-frame scan (or records a miss, per the router's rules).
    func motionRegion(from sample: CMSampleBuffer) -> CGRect? {
        guard isEnabled else { return nil }
        guard let masked = masker.maskedSampleBuffer(from: sample),
              let buffer = CMSampleBufferGetImageBuffer(masked) else { return nil }
        return motionRegion(in: buffer)
    }

    /// Same as above, for a buffer that is already a mask (tests, previews).
    func motionRegion(in buffer: CVPixelBuffer) -> CGRect? {
        // The mask is rendered as 32BGRA by MotionMasker.makeBuffer.
        // Read it defensively: any other format returns nil rather than
        // a confidently wrong region.
        guard CVPixelBufferGetPixelFormatType(buffer) == kCVPixelFormatType_32BGRA else {
            return nil
        }
        CVPixelBufferLockBaseAddress(buffer, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(buffer) else { return nil }

        let width = CVPixelBufferGetWidth(buffer)
        let height = CVPixelBufferGetHeight(buffer)
        let rowBytes = CVPixelBufferGetBytesPerRow(buffer)
        let ptr = base.assumingMemoryBound(to: UInt8.self)

        var minX = width, maxX = -1, minY = height, maxY = -1
        var count = 0
        var y = 0
        while y < height {
            let row = y * rowBytes
            var x = 0
            while x < width {
                // BGRA: luma from the colour channels. The mask is
                // desaturated, so R == G == B; reading one channel is
                // enough, but the average is free and format-proof.
                let p = row + x * 4
                let luma = (Int(ptr[p]) + Int(ptr[p + 1]) + Int(ptr[p + 2])) / 3
                if luma > Int(motionThreshold) {
                    count += 1
                    if x < minX { minX = x }
                    if x > maxX { maxX = x }
                    if y < minY { minY = y }
                    if y > maxY { maxY = y }
                }
                x += scanStep
            }
            y += scanStep
        }

        guard count >= minMotionPixels, maxX >= minX, maxY >= minY else { return nil }

        // Normalised, expanded by the margin, clamped into the frame.
        let x0 = max(0, CGFloat(minX) / CGFloat(width) - regionMargin)
        let y0 = max(0, CGFloat(minY) / CGFloat(height) - regionMargin)
        let x1 = min(1, CGFloat(maxX + 1) / CGFloat(width) + regionMargin)
        let y1 = min(1, CGFloat(maxY + 1) / CGFloat(height) + regionMargin)
        return CGRect(x: x0, y: y0, width: x1 - x0, height: y1 - y0)
    }
}
