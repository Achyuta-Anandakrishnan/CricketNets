import CoreVideo
import CoreGraphics

/// What the ball looks like, learned from a calibration sample. A detected trajectory is only
/// accepted if the pixels at the ball's position match this color — that's what rejects hands,
/// the bat, players moving in the background, etc.
struct BallProfile: Equatable, Codable {
    var hue: Double          // 0...1
    var saturation: Double   // 0...1
    var brightness: Double   // 0...1

    // Tolerances — how far a pixel can drift from the sample and still count as "the ball".
    // Deliberately tight so the tracker locks onto the ball's color and rejects everything else.
    // NOT persisted (see CodingKeys) so tuning them here applies to already-saved calibrations too.
    var hueTol: Double = 0.04
    var satTol: Double = 0.20
    var valTol: Double = 0.28

    // Apparent-size gate for the trajectory request (normalized radius). Broad by default because
    // the ball is small and far during play even though it's held close during calibration.
    var minRadius: Double = 0.005
    var maxRadius: Double = 0.06

    /// Which space a pixel is judged in. Not persisted — it's a tuning choice, like the tolerances.
    var space: ColourSpace = .chroma
    /// Chroma-space match radius. One number instead of HSV's three boxes.
    ///
    /// Sized against measured separations: for a blue ball, grey sits ~1.17 away and grass ~1.37,
    /// so 0.35 absorbs shading and mild glare with plenty of margin before anything else matches.
    var chromaTol: Double = 0.35

    // Persist only the measured color + size gate; tolerances always come from the current defaults.
    enum CodingKeys: String, CodingKey {
        case hue, saturation, brightness, minRadius, maxRadius
    }

    /// How a pixel is compared with the calibrated ball.
    enum ColourSpace: String, CaseIterable, Identifiable, Codable {
        /// Hue/saturation/brightness with a box tolerance on each.
        case hsv
        /// Blue- and red-difference chroma, with a single distance tolerance.
        case chroma

        var id: String { rawValue }
        var label: String { self == .hsv ? "HSV" : "Chroma" }
        var blurb: String {
            switch self {
            case .hsv:    return "Hue, saturation and brightness, each within its own tolerance."
            case .chroma: return "Colour independent of brightness. Handles shade and glare on a shiny ball better."
            }
        }
    }

    /// The calibrated colour as blue/red-difference chroma.
    ///
    /// Derived from the stored HSV rather than persisted separately, so old calibrations keep
    /// working and there's a single source of truth for what the ball looks like.
    var chroma: (cb: Double, cr: Double) {
        let rgb = BallColor.hsvToRGB(hue, saturation, brightness)
        return BallColor.rgbToChroma(rgb.0, rgb.1, rgb.2)
    }

    /// Judge a pixel in whichever space is selected.
    ///
    /// Takes RGB rather than HSV because chroma matching doesn't need the HSV conversion at all —
    /// on a frame with tens of thousands of samples, skipping it is worth having.
    ///
    /// Convenient for one-off checks and tests. Anything scanning a frame should build a `Matcher`
    /// once and use that instead — see below for why.
    func matches(r: Double, g: Double, b: Double) -> Bool {
        matcher.matches(r: r, g: g, b: b)
    }

    /// The profile flattened into the handful of numbers a pixel test actually needs.
    ///
    /// `matches(r:g:b:)` reads as cheap and is not. In `.chroma` it evaluates `chroma`, which
    /// converts the calibrated HSV to RGB and then to chroma — on every call, to arrive at the same
    /// two constants. The detector calls it once per sampled pixel, so a single frame redoes that
    /// conversion tens of thousands of times. Hoisting it out of the loop is the difference between
    /// the scan costing a few milliseconds and costing tens.
    struct Matcher {
        private let space: ColourSpace
        // Chroma: the reference point, and the tolerance pre-squared.
        private let refCb, refCr, chromaTolSquared: Double
        // HSV: the calibrated colour and its per-channel tolerances.
        private let hue, saturation, brightness, hueTol, satTol, valTol: Double
        /// A near-grey ball has no stable hue, so the hue test is dropped rather than failed.
        private let ignoreHue: Bool

        init(_ profile: BallProfile) {
            space = profile.space
            let reference = profile.chroma
            refCb = reference.cb
            refCr = reference.cr
            chromaTolSquared = profile.chromaTol * profile.chromaTol
            hue = profile.hue
            saturation = profile.saturation
            brightness = profile.brightness
            hueTol = profile.hueTol
            satTol = profile.satTol
            valTol = profile.valTol
            ignoreHue = profile.saturation < 0.2
        }

        @inline(__always)
        func matches(r: Double, g: Double, b: Double) -> Bool {
            switch space {
            case .chroma:
                // `rgbToChroma` inlined, then a squared distance against the squared tolerance.
                // Comparing squares asks exactly the same question as comparing lengths and skips a
                // square root on every pixel in the frame.
                //
                // Brightness is deliberately absent: it's what shade, glare and motion blur all
                // change, and none of them change the ball's colour.
                let y = 0.299 * r + 0.587 * g + 0.114 * b
                let denominator = max(y, 0.04)
                let dcb = (b - y) * 0.564 / denominator - refCb
                let dcr = (r - y) * 0.713 / denominator - refCr
                return dcb * dcb + dcr * dcr <= chromaTolSquared

            case .hsv:
                let hsv = BallColor.rgbToHSV(r, g, b)
                if !ignoreHue {
                    var dh = abs(hsv.h - hue)
                    if dh > 0.5 { dh = 1 - dh }   // hue is a circle
                    guard dh <= hueTol else { return false }
                }
                return abs(hsv.s - saturation) <= satTol && abs(hsv.v - brightness) <= valTol
            }
        }
    }

    /// Build once per scan, not once per pixel.
    var matcher: Matcher { Matcher(self) }

    func matches(h: Double, s: Double, v: Double) -> Bool {
        // For a near-grey/white ball, hue is unstable — match on saturation + brightness instead.
        let hueOK: Bool
        if saturation < 0.2 {
            hueOK = true
        } else {
            var dh = abs(h - hue)
            if dh > 0.5 { dh = 1 - dh }   // hue is a circle
            hueOK = dh <= hueTol
        }
        return hueOK && abs(s - saturation) <= satTol && abs(v - brightness) <= valTol
    }

    var displayRGB: (Double, Double, Double) { BallColor.hsvToRGB(hue, saturation, brightness) }
}

/// Color sampling from a `CVPixelBuffer`.
///
/// Two pixel formats reach this code and they are not interchangeable:
/// - **BGRA**, which `CameraController` explicitly requests for the fast 2D path.
/// - **Bi-planar YCbCr**, which is what ARKit hands out in `ARFrame.capturedImage` — it cannot be
///   configured, so the 3D path has no choice about it.
///
/// Treating the second as the first is not a near miss. A bi-planar buffer's `CVPixelBufferGetBaseAddress`
/// returns a non-null pointer to planar *metadata* rather than pixels, so a BGRA reader sails past the
/// nil check and then strides `x * 4` through a row that doesn't exist — reading well out of bounds and
/// returning noise. Every trajectory then fails the color gate and the 3D path silently tracks nothing.
enum BallColor {

    /// Average RGB (0...1) over a square patch centered on a pixel, whatever the buffer's format.
    static func averageRGB(_ buffer: CVPixelBuffer, cx: Int, cy: Int, r: Int) -> (Double, Double, Double)? {
        CVPixelBufferLockBaseAddress(buffer, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }

        switch CVPixelBufferGetPixelFormatType(buffer) {
        case kCVPixelFormatType_32BGRA:
            return averageBGRA(buffer, cx: cx, cy: cy, r: r)
        case kCVPixelFormatType_420YpCbCr8BiPlanarFullRange:
            return averageYCbCr(buffer, cx: cx, cy: cy, r: r, videoRange: false)
        case kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange:
            return averageYCbCr(buffer, cx: cx, cy: cy, r: r, videoRange: true)
        default:
            return nil   // better no reading than a confidently wrong one
        }
    }

    /// Packed 8-bit BGRA, one plane.
    private static func averageBGRA(_ buffer: CVPixelBuffer, cx: Int, cy: Int, r: Int) -> (Double, Double, Double)? {
        guard !CVPixelBufferIsPlanar(buffer), let base = CVPixelBufferGetBaseAddress(buffer) else { return nil }
        let w = CVPixelBufferGetWidth(buffer), h = CVPixelBufferGetHeight(buffer)
        let rowBytes = CVPixelBufferGetBytesPerRow(buffer)
        let ptr = base.assumingMemoryBound(to: UInt8.self)

        let x0 = max(0, cx - r), x1 = min(w - 1, cx + r)
        let y0 = max(0, cy - r), y1 = min(h - 1, cy + r)
        guard x0 <= x1, y0 <= y1 else { return nil }

        var rs = 0.0, gs = 0.0, bs = 0.0, n = 0.0
        var y = y0
        while y <= y1 {
            let row = y * rowBytes
            var x = x0
            while x <= x1 {
                let p = row + x * 4          // BGRA
                bs += Double(ptr[p]); gs += Double(ptr[p + 1]); rs += Double(ptr[p + 2])
                n += 1; x += 1
            }
            y += 1
        }
        guard n > 0 else { return nil }
        return (rs / n / 255, gs / n / 255, bs / n / 255)
    }

    /// Bi-planar YCbCr 4:2:0 — plane 0 is full-resolution luma, plane 1 is half-resolution
    /// interleaved chroma, so each 2x2 block of luma shares one Cb/Cr pair.
    private static func averageYCbCr(_ buffer: CVPixelBuffer, cx: Int, cy: Int, r: Int,
                                     videoRange: Bool) -> (Double, Double, Double)? {
        guard CVPixelBufferGetPlaneCount(buffer) >= 2,
              let lumaBase = CVPixelBufferGetBaseAddressOfPlane(buffer, 0),
              let chromaBase = CVPixelBufferGetBaseAddressOfPlane(buffer, 1)
        else { return nil }

        let w = CVPixelBufferGetWidthOfPlane(buffer, 0)
        let h = CVPixelBufferGetHeightOfPlane(buffer, 0)
        let lumaRow = CVPixelBufferGetBytesPerRowOfPlane(buffer, 0)
        let chromaW = CVPixelBufferGetWidthOfPlane(buffer, 1)
        let chromaH = CVPixelBufferGetHeightOfPlane(buffer, 1)
        let chromaRow = CVPixelBufferGetBytesPerRowOfPlane(buffer, 1)

        let luma = lumaBase.assumingMemoryBound(to: UInt8.self)
        let chroma = chromaBase.assumingMemoryBound(to: UInt8.self)

        let x0 = max(0, cx - r), x1 = min(w - 1, cx + r)
        let y0 = max(0, cy - r), y1 = min(h - 1, cy + r)
        guard x0 <= x1, y0 <= y1 else { return nil }

        var rs = 0.0, gs = 0.0, bs = 0.0, n = 0.0
        var y = y0
        while y <= y1 {
            let cRow = min(y / 2, chromaH - 1) * chromaRow
            var x = x0
            while x <= x1 {
                var yy = Double(luma[y * lumaRow + x])
                let cIndex = cRow + min(x / 2, chromaW - 1) * 2
                var cb = Double(chroma[cIndex]) - 128
                var cr = Double(chroma[cIndex + 1]) - 128

                // Video-range packs luma into 16...235 and chroma into 16...240; stretch to full.
                if videoRange {
                    yy = (yy - 16) * 255 / 219
                    cb *= 255 / 224
                    cr *= 255 / 224
                }

                // BT.601, the matrix these 4:2:0 camera formats are encoded with.
                rs += yy + 1.402 * cr
                gs += yy - 0.344136 * cb - 0.714136 * cr
                bs += yy + 1.772 * cb
                n += 1; x += 1
            }
            y += 1
        }
        guard n > 0 else { return nil }
        func clamp(_ v: Double) -> Double { min(max(v / n / 255, 0), 1) }
        return (clamp(rs), clamp(gs), clamp(bs))
    }

    /// Sample HSV at a Vision-normalized point (origin bottom-left) — used to color-check a detection.
    static func sampleHSV(_ buffer: CVPixelBuffer, atNormalized p: CGPoint, radiusPx: Int) -> (h: Double, s: Double, v: Double)? {
        let w = CVPixelBufferGetWidth(buffer), h = CVPixelBufferGetHeight(buffer)
        let cx = Int(p.x * CGFloat(w))
        let cy = Int((1 - p.y) * CGFloat(h))     // bottom-left (Vision) → top-left (buffer)
        guard let rgb = averageRGB(buffer, cx: cx, cy: cy, r: radiusPx) else { return nil }
        return rgbToHSV(rgb.0, rgb.1, rgb.2)
    }

    /// Build a profile from a patch centered in the buffer (used by the calibration reticle).
    static func sampleProfile(_ buffer: CVPixelBuffer, centerNormalized c: CGPoint, radiusNormalized rn: CGFloat) -> BallProfile? {
        let w = CVPixelBufferGetWidth(buffer), h = CVPixelBufferGetHeight(buffer)
        let cx = Int(c.x * CGFloat(w)), cy = Int(c.y * CGFloat(h))
        let r = max(2, Int(rn * CGFloat(min(w, h))))
        guard let rgb = averageRGB(buffer, cx: cx, cy: cy, r: r) else { return nil }
        let hsv = rgbToHSV(rgb.0, rgb.1, rgb.2)
        return BallProfile(hue: hsv.h, saturation: hsv.s, brightness: hsv.v)
    }

    // MARK: Bulk scanning

    /// Reads single pixels as RGB without re-locking the buffer. Only valid inside
    /// `withPixelReader`, which owns the lock.
    struct PixelReader {
        let width: Int
        let height: Int
        fileprivate let kind: Kind

        fileprivate enum Kind {
            case bgra(ptr: UnsafePointer<UInt8>, rowBytes: Int)
            case ycbcr(luma: UnsafePointer<UInt8>, lumaRow: Int,
                       chroma: UnsafePointer<UInt8>, chromaRow: Int,
                       chromaW: Int, chromaH: Int, videoRange: Bool)
        }

        func rgb(x: Int, y: Int) -> (Double, Double, Double) {
            switch kind {
            case let .bgra(ptr, rowBytes):
                let p = y * rowBytes + x * 4
                return (Double(ptr[p + 2]) / 255, Double(ptr[p + 1]) / 255, Double(ptr[p]) / 255)

            case let .ycbcr(luma, lumaRow, chroma, chromaRow, chromaW, chromaH, videoRange):
                var yy = Double(luma[y * lumaRow + x])
                let ci = min(y / 2, chromaH - 1) * chromaRow + min(x / 2, chromaW - 1) * 2
                var cb = Double(chroma[ci]) - 128
                var cr = Double(chroma[ci + 1]) - 128
                if videoRange {
                    yy = (yy - 16) * 255 / 219
                    cb *= 255 / 224
                    cr *= 255 / 224
                }
                func clamp(_ v: Double) -> Double { min(max(v / 255, 0), 1) }
                return (clamp(yy + 1.402 * cr),
                        clamp(yy - 0.344136 * cb - 0.714136 * cr),
                        clamp(yy + 1.772 * cb))
            }
        }
    }

    /// Lock the buffer once and scan many pixels inside `body`.
    ///
    /// Sampling a whole frame through `averageRGB` would lock and unlock per pixel, which at tens of
    /// thousands of pixels a frame is far too slow to run live.
    static func withPixelReader<T>(_ buffer: CVPixelBuffer, _ body: (PixelReader) -> T) -> T? {
        CVPixelBufferLockBaseAddress(buffer, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }

        switch CVPixelBufferGetPixelFormatType(buffer) {
        case kCVPixelFormatType_32BGRA:
            guard !CVPixelBufferIsPlanar(buffer), let base = CVPixelBufferGetBaseAddress(buffer) else { return nil }
            let reader = PixelReader(
                width: CVPixelBufferGetWidth(buffer),
                height: CVPixelBufferGetHeight(buffer),
                kind: .bgra(ptr: UnsafePointer(base.assumingMemoryBound(to: UInt8.self)),
                            rowBytes: CVPixelBufferGetBytesPerRow(buffer)))
            return body(reader)

        case kCVPixelFormatType_420YpCbCr8BiPlanarFullRange,
             kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange:
            guard CVPixelBufferGetPlaneCount(buffer) >= 2,
                  let lumaBase = CVPixelBufferGetBaseAddressOfPlane(buffer, 0),
                  let chromaBase = CVPixelBufferGetBaseAddressOfPlane(buffer, 1)
            else { return nil }
            let videoRange = CVPixelBufferGetPixelFormatType(buffer) == kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
            let reader = PixelReader(
                width: CVPixelBufferGetWidthOfPlane(buffer, 0),
                height: CVPixelBufferGetHeightOfPlane(buffer, 0),
                kind: .ycbcr(luma: UnsafePointer(lumaBase.assumingMemoryBound(to: UInt8.self)),
                             lumaRow: CVPixelBufferGetBytesPerRowOfPlane(buffer, 0),
                             chroma: UnsafePointer(chromaBase.assumingMemoryBound(to: UInt8.self)),
                             chromaRow: CVPixelBufferGetBytesPerRowOfPlane(buffer, 1),
                             chromaW: CVPixelBufferGetWidthOfPlane(buffer, 1),
                             chromaH: CVPixelBufferGetHeightOfPlane(buffer, 1),
                             videoRange: videoRange))
            return body(reader)

        default:
            return nil
        }
    }

    /// Blue- and red-difference chroma (BT.601), **divided by luma**.
    ///
    /// The division is the whole point and easy to leave out. Raw Cb/Cr are differences from luma,
    /// so they scale with it: halve the light on a ball and its raw chroma halves too, which reads
    /// as a different colour. Only the *direction* survives scaling, not the magnitude. Dividing by
    /// luma keeps both, so a ball in shade and the same ball in sun land on the same point.
    ///
    /// The floor stops near-black pixels — where the ratio is all noise — from exploding.
    static func rgbToChroma(_ r: Double, _ g: Double, _ b: Double) -> (cb: Double, cr: Double) {
        let y = 0.299 * r + 0.587 * g + 0.114 * b
        let denominator = max(y, 0.04)
        return (cb: (b - y) * 0.564 / denominator,
                cr: (r - y) * 0.713 / denominator)
    }

    static func rgbToHSV(_ r: Double, _ g: Double, _ b: Double) -> (h: Double, s: Double, v: Double) {
        let mx = max(r, g, b), mn = min(r, g, b), d = mx - mn
        var h = 0.0
        if d != 0 {
            if mx == r { h = ((g - b) / d).truncatingRemainder(dividingBy: 6) }
            else if mx == g { h = (b - r) / d + 2 }
            else { h = (r - g) / d + 4 }
            h /= 6
            if h < 0 { h += 1 }
        }
        let s = mx == 0 ? 0 : d / mx
        return (h, s, mx)
    }

    static func hsvToRGB(_ h: Double, _ s: Double, _ v: Double) -> (Double, Double, Double) {
        if s == 0 { return (v, v, v) }
        let sextant = h * 6
        let i = Int(sextant) % 6
        let f = sextant - Double(Int(sextant))
        let p = v * (1 - s), q = v * (1 - f * s), t = v * (1 - (1 - f) * s)
        switch i {
        case 0: return (v, t, p)
        case 1: return (q, v, p)
        case 2: return (p, v, t)
        case 3: return (p, q, v)
        case 4: return (t, p, v)
        default: return (v, p, q)
        }
    }
}
