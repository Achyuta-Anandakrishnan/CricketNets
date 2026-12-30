import XCTest
import CoreVideo
@testable import CricketNets

/// Depth Pro 2 maths, pinned without the model file: the conversion,
/// the two-pass sampler, and the size gate are pure, so they are tested
/// here. The loader itself is only pinned for its missing-model path —
/// the weights are research-licensed and never in the repo, so no test
/// may depend on them being present.
final class DepthPro2Tests: XCTestCase {

    // MARK: Depth conversion

    func testDepthMetersRoundTrips() {
        // inverse_depth = f / (W * depth) by definition, so feeding the
        // inverse of a known depth must give that depth back.
        for depth: Float in [0.5, 2.0, 3.5, 5.0, 20.0] {
            let f: Float = 1200, w = 854
            let inv = f / (Float(w) * depth)
            XCTAssertEqual(DepthPro2CoreML.depthMeters(inverseDepth: inv, focalLengthPx: f, modelWidth: w) ?? -1,
                           depth, accuracy: 0.001, "depth \(depth) m should round-trip")
        }
    }

    func testDepthMetersRejectsNonPositiveInputs() {
        XCTAssertNil(DepthPro2CoreML.depthMeters(inverseDepth: 0, focalLengthPx: 1200, modelWidth: 854),
                     "0 inverse depth means infinitely far, not 0 m")
        XCTAssertNil(DepthPro2CoreML.depthMeters(inverseDepth: -1, focalLengthPx: 1200, modelWidth: 854))
        XCTAssertNil(DepthPro2CoreML.depthMeters(inverseDepth: 0.5, focalLengthPx: 0, modelWidth: 854))
        XCTAssertNil(DepthPro2CoreML.depthMeters(inverseDepth: 0.5, focalLengthPx: 1200, modelWidth: 0))
    }

    // MARK: Sampler

    /// A grid where every pixel is the same depth: the sampler must
    /// return that depth, whatever the patch size.
    private func flatGrid(width: Int, height: Int, depth: Float, focal: Float) -> [Float] {
        [Float](repeating: focal / (Float(width) * depth), count: width * height)
    }

    func testSamplerReturnsFlatDepth() {
        let grid = flatGrid(width: 854, height: 480, depth: 3.0, focal: 1200)
        let reading = DepthPro2CoreML.sampleDepth(inverseDepth: grid, width: 854, height: 480,
                                                  at: CGPoint(x: 0.5, y: 0.5), focalLengthPx: 1200)
        XCTAssertEqual(reading?.distance ?? -1, 3.0, accuracy: 0.01)
    }

    func testSamplerTakesNearestInPatch() {
        // Background at 10 m everywhere, one nearer pixel (the ball) at
        // 3 m inside the probe patch: the min rule must pick the ball,
        // not average toward the background.
        var grid = flatGrid(width: 854, height: 480, depth: 10.0, focal: 1200)
        let cx = 854 / 2, cy = 480 / 2
        grid[cy * 854 + cx] = 1200 / (854 * 3.0)
        let reading = DepthPro2CoreML.sampleDepth(inverseDepth: grid, width: 854, height: 480,
                                                  at: CGPoint(x: 0.5, y: 0.5), focalLengthPx: 1200)
        XCTAssertEqual(reading?.distance ?? -1, 3.0, accuracy: 0.01,
                       "nearest confident read is the ball, not the background")
    }

    func testSamplerReturnsNilOnEmptyGrid() {
        // All zeros = infinitely far everywhere: no depth to report.
        let grid = [Float](repeating: 0, count: 854 * 480)
        XCTAssertNil(DepthPro2CoreML.sampleDepth(inverseDepth: grid, width: 854, height: 480,
                                                 at: CGPoint(x: 0.5, y: 0.5), focalLengthPx: 1200))
    }

    func testSamplerHandlesEdgeOfFrame() {
        // A ball at the corner must not read out of bounds.
        let grid = flatGrid(width: 854, height: 480, depth: 2.5, focal: 1200)
        let reading = DepthPro2CoreML.sampleDepth(inverseDepth: grid, width: 854, height: 480,
                                                  at: CGPoint(x: 0.0, y: 0.0), focalLengthPx: 1200)
        XCTAssertEqual(reading?.distance ?? -1, 2.5, accuracy: 0.01)
    }

    // MARK: Size gate

    func testSizeGatePassesForConsistentBall() {
        // Ball at 3.5 m, focal 1200 px, frame 1920 wide: expected
        // radius = 0.036 * 1200 / 3.5 / 1920 of the frame width.
        let expected = (0.036 * 1200 / 3.5) / 1920
        let pass = DepthPro2CoreML.sizeGatePass(detectedRadiusNormalized: expected,
                                                distance: 3.5, focalLengthPx: 1200, frameWidthPx: 1920)
        XCTAssertEqual(pass, true)
    }

    func testSizeGateFailsForWrongSize() {
        // Same ball, but the detection is 4x too big — a different
        // object that happens to be the right colour.
        let expected = (0.036 * 1200 / 3.5) / 1920
        let pass = DepthPro2CoreML.sizeGatePass(detectedRadiusNormalized: expected * 4,
                                                distance: 3.5, focalLengthPx: 1200, frameWidthPx: 1920)
        XCTAssertEqual(pass, false)
    }

    func testSizeGateIsNilNotFailOnInvalidInput() {
        XCTAssertNil(DepthPro2CoreML.sizeGatePass(detectedRadiusNormalized: 0.01,
                                                  distance: 0, focalLengthPx: 1200, frameWidthPx: 1920),
                     "an invalid gate is not a fail")
        XCTAssertNil(DepthPro2CoreML.sizeGatePass(detectedRadiusNormalized: -0.01,
                                                  distance: 3.5, focalLengthPx: 1200, frameWidthPx: 1920))
    }

    // MARK: Loader — missing model only

    func testLoaderReportsMissingModel() {
        // The weights are research-licensed and never in the repo, so a
        // fresh loader pointed at a name that does not exist must report
        // not loaded, with an error that says how to add the model.
        let previous = DepthPro2CoreML.modelName
        DepthPro2CoreML.modelName = "does-not-exist-depthpro2"
        defer { DepthPro2CoreML.modelName = previous }
        let loader = DepthPro2CoreML()
        XCTAssertFalse(loader.loadModel())
        XCTAssertFalse(loader.isModelLoaded)
        XCTAssertNotNil(loader.loadError)
        XCTAssertNil(loader.predictDepth(pixelBuffer: {
            // predictDepth needs a pixel buffer; with no model it must
            // return nil before touching it — pass a dummy via a 1x1
            // buffer created here.
            var pb: CVPixelBuffer?
            CVPixelBufferCreate(kCFAllocatorDefault, 1, 1, kCVPixelFormatType_32BGRA, nil, &pb)
            return pb!
        }()))
    }
}
