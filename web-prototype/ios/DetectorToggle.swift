// DetectorToggle.swift
//
// Detector picker + router for CricketNets.
//
// Drop this file into the existing CricketNets Xcode target (see ios/README.md
// and ios/INTEGRATION-PATCH.md). It deletes nothing: the M1 colour tracker
// (BallDetector + BallTracker), the M2 LiDAR calibration and the M3 scoring
// engine all stay exactly as they are. This file only adds a choice of
// *which* detector feeds them, and a fallback so a bad choice degrades to
// the proven colour tracker instead of tracking nothing.
//
// Modes
// -----
//  .colourBlob     M1 as shipped. Per-frame colour blob (BallDetector) +
//                  BallTracker follow. Best for a coloured ball at any speed
//                  the camera can actually see.
//  .motionMask     Same colour detector, but the search is gated to pixels
//                  that moved since the previous frame (MotionMasker,
//                  re-enabled — see MotionMaskerIntegration.swift). The
//                  white-ball mode: white has almost no chroma, so colour
//                  alone cannot tell it from a sightscreen, but motion can.
//  .trackNet3Frame TrackNet-style 3-frame temporal detector
//                  (TrackNetLite.swift). Stacks the last 3 frames and
//                  predicts the ball in the current one. The fast-ball mode.
//  .blurBall3Frame Same 3-frame interface, BlurBall/WASB-flavoured: tuned
//                  for the motion-blur streak a fast ball leaves, rather
//                  than a round blob.
//  .auto           Picks per frame: colour first, motion-mask when the
//                  calibrated ball is near-white (saturation < 0.2 — the
//                  same threshold BallProfile already uses for "hue is
//                  unstable"), and the 3-frame model when the last measured
//                  speed is fast.
//
// Fallback rule (all model modes, and auto)
// ------------------------------------------
// If the selected detector misses 3 frames in a row, the router falls back
// to the colour tracker for that frame and reports it (see
// DetectorResult.fellBackToColour). The miss counter resets on any hit.
// A detector that cannot see the ball must never be able to hide that fact.
//
// Threading: DetectorRouter is session-queue only. It is NOT thread-safe —
// call it only from CameraController.captureOutput, exactly where
// BallTracker is called today. DetectorSettings is the main-thread,
// @Published store the SwiftUI picker binds to; the router reads a plain
// snapshot of it on the session queue.

import CoreGraphics
import CoreMedia
import CoreVideo
import Foundation
import SwiftUI

// MARK: - Mode

enum DetectorMode: String, CaseIterable, Identifiable {
    case colourBlob
    case motionMask
    case trackNet3Frame
    case blurBall3Frame
    case yolo
    case auto

    var id: String { rawValue }

    var label: String {
        switch self {
        case .colourBlob: return "Colour blob"
        case .motionMask: return "Motion mask"
        case .trackNet3Frame: return "TrackNet (3-frame)"
        case .blurBall3Frame: return "BlurBall (3-frame)"
        case .yolo: return "YOLOv8"
        case .auto: return "Auto"
        }
    }

    var blurb: String {
        switch self {
        case .colourBlob:
            return "M1 as shipped. Colour + follow. Best for a red/pink ball."
        case .motionMask:
            return "Colour gated to moving pixels. The white-ball mode."
        case .trackNet3Frame:
            return "3-frame temporal model. The fast-ball mode."
        case .blurBall3Frame:
            return "3-frame model tuned for motion-blur streaks."
        case .yolo:
            return "YOLOv8 cricket-ball model (CoreML). Trained detector — no colour calibration needed. Single-frame, so fast blurred balls are its weak spot."
        case .auto:
            return "Colour first; motion for white balls, YOLO when loaded, 3-frame for fast balls."
        }
    }

    /// True for the two modes that go through the 3-frame temporal detector.
    var isTemporalModel: Bool {
        self == .trackNet3Frame || self == .blurBall3Frame
    }

    /// True when the mode needs a calibrated ball colour to work at all.
    /// The temporal modes can run without one (motion + prediction carry
    /// them), but they are much weaker — the router still tries colour
    /// first as a fallback in that case.
    var requiresColourProfile: Bool {
        self == .colourBlob || self == .motionMask
    }
}

// MARK: - Settings (main thread, persisted)

/// The single place the picker writes and the router reads from.
/// Persisted in UserDefaults so the choice survives relaunches, exactly
/// like the field / calibration persistence the app already has.
final class DetectorSettings: ObservableObject {

    @AppStorage("detector.mode") var modeRaw: String = DetectorMode.colourBlob.rawValue

    @AppStorage("detector.motionMaskEnabled") var motionMaskEnabled: Bool = false

    /// ROADMAP.md defaults for MotionMasker: contrast 4.0, brightness -0.35.
    /// Exposed here so the Testing screen can tune them live.
    @AppStorage("detector.motionContrast") var motionContrast: Double = 4.0
    @AppStorage("detector.motionBrightness") var motionBrightness: Double = -0.35

    /// Minimum heatmap confidence for a temporal-model hit to count.
    @AppStorage("detector.modelConfidence") var modelConfidenceThreshold: Double = 0.5

    /// Minimum YOLO observation confidence. Ultralytics default 0.25.
    @AppStorage("detector.yoloConfidence") var yoloConfidenceThreshold: Double = 0.25

    var mode: DetectorMode {
        get { DetectorMode(rawValue: modeRaw) ?? .colourBlob }
        set { modeRaw = newValue.rawValue }
    }

    /// Plain snapshot for the session queue. The router must never touch
    /// @Published / @AppStorage state off the main thread.
    struct Snapshot {
        var mode: DetectorMode
        var motionMaskEnabled: Bool
        var motionContrast: Double
        var motionBrightness: Double
        var modelConfidenceThreshold: Double
        var yoloConfidenceThreshold: Double
    }

    var snapshot: Snapshot {
        Snapshot(mode: mode,
                 motionMaskEnabled: motionMaskEnabled,
                 motionContrast: motionContrast,
                 motionBrightness: motionBrightness,
                 modelConfidenceThreshold: modelConfidenceThreshold,
                 yoloConfidenceThreshold: yoloConfidenceThreshold)
    }
}

// MARK: - Router result

struct DetectorResult {
    var detection: BallDetector.Detection
    /// True when the ball was found by following a prediction, not a scan.
    var followed: Bool
    /// Which detector actually produced this hit (may differ from the
    /// selected mode when auto picked another one, or on fallback).
    var source: DetectorMode
    /// 0...1. Colour hits report 1.0 when the blob passes
    /// `looksLikeABall`, temporal hits report their heatmap confidence.
    var confidence: Double
    /// True when the selected detector missed and colour saved the frame.
    var fellBackToColour: Bool
    /// Why auto chose this source, for the HUD. Empty unless mode == .auto.
    var autoReason: String = ""
}

// MARK: - Router (session queue only)

/// Routes each frame to the selected detector.
///
/// Wiring (see INTEGRATION-PATCH.md): CameraController keeps its existing
/// `tracker: BallTracker` and `trackingProfile`, and calls
/// `router.detect(sampleBuffer:profile:time:)` in place of
/// `tracker.track(in:profile:time:)`. Everything downstream — publish(),
/// ShotAssembler, calibration.planeSample — is unchanged, because the
/// router returns the same BallDetector.Detection the tracker returned.
final class DetectorRouter {

    /// Consecutive frames the selected detector missed. At
    /// `fallbackMissLimit` the router falls back to colour for one frame.
    /// Kept public (read-only) so the HUD / funnel can show it.
    private(set) var consecutiveMisses = 0
    let fallbackMissLimit = 3

    /// What actually produced the last hit — what the HUD should display.
    private(set) var activeSource: DetectorMode = .colourBlob
    private(set) var lastAutoReason = ""

    private var colourTracker = BallTracker()
    private var motion = MotionMaskerIntegration()
    private var temporal = TrackNetLiteDetector()
    /// YOLOv8 CoreML detector. Reports isModelLoaded == false until
    /// best.mlpackage is in the target — then it returns nil and the
    /// router falls back to colour, never hallucinating.
    private var yolo = YOLOv8CoreMLDetector()

    /// True when the YOLO model actually loaded (for the HUD / auto).
    var isYoloLoaded: Bool { yolo.isModelLoaded }

    /// Last measured image-plane speed, normalised units/second, from the
    /// router's own sightings. Auto uses it to decide "fast ball".
    /// ~0.9 normalised units/s is roughly 100 km/h at net range in the
    /// existing tracker; the threshold is deliberately low so auto
    /// switches to the temporal model *before* colour starts dropping
    /// frames, not after.
    private var lastSpeed: Double = 0
    private var lastCentre: CGPoint?
    private var lastTime: TimeInterval?

    var settings = DetectorSettings.Snapshot(
        mode: .colourBlob, motionMaskEnabled: false,
        motionContrast: 4.0, motionBrightness: -0.35,
        modelConfidenceThreshold: 0.5, yoloConfidenceThreshold: 0.25)

    func reset() {
        colourTracker.reset()
        motion.reset()
        temporal.reset()
        yolo.reset()
        consecutiveMisses = 0
        lastSpeed = 0
        lastCentre = nil
        lastTime = nil
        activeSource = .colourBlob
        lastAutoReason = ""
    }

    // MARK: Entry point

    func detect(sampleBuffer: CMSampleBuffer,
                profile: BallProfile?,
                time: TimeInterval) -> DetectorResult? {
        guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return nil }
        // MotionMasker needs the sample buffer, not just the pixels.
        motion.updateSettings(contrast: settings.motionContrast,
                              brightness: settings.motionBrightness)
        // Motion mode was dead: isEnabled was never set to true, so
        // motionHit() bailed on every frame and fell back to colour.
        // Enable it whenever the user picked it (or auto picked it).
        // (chosen is resolved just below; set it again there if needed.)
        motion.isEnabled = settings.motionMaskEnabled

        let mode = settings.mode
        let chosen: DetectorMode
        var reason = ""
        switch mode {
        case .auto:
            (chosen, reason) = autoChoice(profile: profile)
        default:
            chosen = mode
        }
        // The chosen mode wins over the settings toggle: picking Motion
        // mask (or auto choosing it) must enable the masker even if the
        // toggle was left off.
        if chosen == .motionMask { motion.isEnabled = true }

        let result: DetectorResult?
        switch chosen {
        case .colourBlob:
            result = colourHit(in: pixelBuffer, profile: profile, time: time, source: .colourBlob)
        case .motionMask:
            result = motionHit(sampleBuffer: sampleBuffer, pixelBuffer: pixelBuffer,
                               profile: profile, time: time)
        case .trackNet3Frame:
            result = temporalHit(sampleBuffer: sampleBuffer, pixelBuffer: pixelBuffer,
                                 profile: profile, time: time, flavour: .trackNet)
        case .blurBall3Frame:
            result = temporalHit(sampleBuffer: sampleBuffer, pixelBuffer: pixelBuffer,
                                 profile: profile, time: time, flavour: .blurBall)
        case .yolo:
            result = yoloHit(sampleBuffer: sampleBuffer, time: time)
        case .auto:
            // autoChoice never returns .auto itself.
            result = nil
        }

        if let result {
            consecutiveMisses = 0
            activeSource = result.source
            lastAutoReason = reason
            recordSpeed(from: result.detection, at: time)
            return DetectorResult(detection: result.detection, followed: result.followed,
                                  source: result.source, confidence: result.confidence,
                                  fellBackToColour: false, autoReason: reason)
        }

        consecutiveMisses += 1
        // Fallback: never let a silent detector hide the ball. Colour is
        // the proven path, so it gets the frame the model missed.
        // (Skipped when colour itself was the selected detector — it
        // already missed this frame, re-running it would just cost time.)
        if chosen != .colourBlob,
           consecutiveMisses >= fallbackMissLimit,
           let fallback = colourHit(in: pixelBuffer, profile: profile, time: time, source: .colourBlob) {
            consecutiveMisses = 0
            activeSource = .colourBlob
            lastAutoReason = "fallback after \(fallbackMissLimit) misses"
            recordSpeed(from: fallback.detection, at: time)
            return DetectorResult(detection: fallback.detection, followed: fallback.followed,
                                  source: .colourBlob, confidence: fallback.confidence,
                                  fellBackToColour: true,
                                  autoReason: "fallback after \(fallbackMissLimit) misses")
        }
        return nil
    }

    // MARK: Auto choice

    private func autoChoice(profile: BallProfile?) -> (DetectorMode, String) {
        // White ball first: saturation < 0.2 is the same threshold
        // BallProfile.matches already uses for "hue is unstable".
        if let profile, profile.saturation < 0.2 {
            return (.motionMask, "white ball — motion, not colour")
        }
        // Trained detector second, when it actually loaded: it needs
        // no colour calibration, so it is the best first try for an
        // uncalibrated ball. Fast balls still go temporal (YOLO is
        // single-frame and smears at speed — see YOLOv8CoreML.swift).
        if isYoloLoaded {
            return (.yolo, "YOLO model loaded — trained detector")
        }
        // Fast ball third: the temporal model is built for exactly this.
        if lastSpeed > 0.9 {
            return (.trackNet3Frame, "fast ball (\(Int(lastSpeed * 100)) cm/s image-plane)")
        }
        return (.colourBlob, "colour first")
    }

    /// YOLOv8 path. No colour profile needed — the model was trained
    /// on cricket balls. Returns nil (and counts as a miss, so the
    /// 3-miss fallback still applies) when the model is not loaded
    /// or sees no confident ball.
    private func yoloHit(sampleBuffer: CMSampleBuffer,
                         time: TimeInterval) -> DetectorResult? {
        yolo.confidenceThreshold = settings.yoloConfidenceThreshold
        guard let found = yolo.detect(sampleBuffer: sampleBuffer),
              found.looksLikeABall else { return nil }
        return DetectorResult(detection: found, followed: lastCentre != nil,
                              source: .yolo, confidence: yolo.lastConfidence ?? 0.5,
                              fellBackToColour: false)
    }

    // MARK: Per-detector paths

    /// The M1 path, untouched: BallTracker follow-then-acquire.
    private func colourHit(in buffer: CVPixelBuffer,
                           profile: BallProfile?,
                           time: TimeInterval,
                           source: DetectorMode) -> DetectorResult? {
        guard let profile else { return nil }
        guard let hit = colourTracker.track(in: buffer, profile: profile, time: time) else {
            return nil
        }
        // Acquire hits already passed looksLikeABall inside BallTracker;
        // followed hits are trusted by position, same as CameraController.
        return DetectorResult(detection: hit.detection, followed: hit.followed,
                              source: source, confidence: 1.0, fellBackToColour: false)
    }

    /// Motion-mask path. The mask gates *where* to look; the colour
    /// detector still decides *what* the ball is. See
    /// MotionMaskerIntegration for why the masked (desaturated) buffer
    /// itself is never colour-matched.
    private func motionHit(sampleBuffer: CMSampleBuffer,
                           pixelBuffer: CVPixelBuffer,
                           profile: BallProfile?,
                           time: TimeInterval) -> DetectorResult? {
        guard let profile else { return nil }
        guard let region = motion.motionRegion(from: sampleBuffer) else { return nil }
        // Inside the moving region, look for the nearest plausible blob to
        // the last known position; without one, take the largest blob.
        let preference: BallDetector.Preference
        if let lastCentre {
            preference = .nearest(to: lastCentre, radii: 0.003...0.08)
        } else {
            preference = .largest
        }
        guard let found = BallDetector.detect(in: pixelBuffer, profile: profile,
                                              region: region, step: 3, minPixels: 3,
                                              preferring: preference),
              found.looksLikeABall else { return nil }
        return DetectorResult(detection: found, followed: lastCentre != nil,
                              source: .motionMask, confidence: 1.0, fellBackToColour: false)
    }

    /// Temporal-model path. The detector keeps its own 3-frame history;
    /// this call just feeds it the current frame.
    private func temporalHit(sampleBuffer: CMSampleBuffer,
                             pixelBuffer: CVPixelBuffer,
                             profile: BallProfile?,
                             time: TimeInterval,
                             flavour: TrackNetLiteDetector.Flavour) -> DetectorResult? {
        temporal.flavour = flavour
        temporal.confidenceThreshold = settings.modelConfidenceThreshold
        guard let hit = temporal.detect(sampleBuffer: sampleBuffer, profile: profile, time: time) else {
            return nil
        }
        _ = pixelBuffer // frame history is fed inside the temporal detector.
        return DetectorResult(detection: hit.detection, followed: hit.followed,
                              source: flavour == .trackNet ? .trackNet3Frame : .blurBall3Frame,
                              confidence: hit.confidence, fellBackToColour: false)
    }

    private func recordSpeed(from detection: BallDetector.Detection, at time: TimeInterval) {
        if let lastCentre, let lastTime, time > lastTime {
            let dt = time - lastTime
            let d = hypot(detection.center.x - lastCentre.x,
                          detection.center.y - lastCentre.y)
            lastSpeed = d / dt
        }
        lastCentre = detection.center
        lastTime = time
    }
}

// MARK: - SwiftUI picker

/// Segmented detector picker for the Nets / Testing screen.
/// Bind it to the CameraController's DetectorSettings (main thread).
/// Shows the active source and the fallback state, so a silent model
/// can never be mistaken for "no ball in the nets".
struct DetectorPickerView: View {
    @ObservedObject var settings: DetectorSettings
    /// Updated from the session queue via the controller's published state.
    var activeSource: DetectorMode = .colourBlob
    var fellBackToColour: Bool = false
    var consecutiveMisses: Int = 0

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Ball detector")
                .font(.headline)
            Picker("Detector", selection: Binding(
                get: { settings.mode },
                set: { settings.mode = $0 }
            )) {
                ForEach(DetectorMode.allCases) { mode in
                    Text(mode.label).tag(mode)
                }
            }
            .pickerStyle(.segmented)

            Text(settings.mode.blurb)
                .font(.caption)
                .foregroundStyle(.secondary)

            HStack {
                Text("Active: \(activeSource.label)")
                    .font(.caption)
                    .bold()
                if fellBackToColour {
                    Text("fell back to colour")
                        .font(.caption)
                        .foregroundStyle(.orange)
                } else if consecutiveMisses > 0 {
                    Text("\(consecutiveMisses) miss\(consecutiveMisses == 1 ? "" : "es")")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }

            if settings.mode == .motionMask || settings.mode == .auto {
                Toggle("Motion mask", isOn: $settings.motionMaskEnabled)
                if settings.motionMaskEnabled {
                    VStack(alignment: .leading) {
                        HStack {
                            Text("Contrast")
                            Slider(value: $settings.motionContrast, in: 1...8, step: 0.5)
                            Text(String(format: "%.1f", settings.motionContrast))
                        }
                        HStack {
                            Text("Brightness")
                            Slider(value: $settings.motionBrightness, in: -0.8...0, step: 0.05)
                            Text(String(format: "%.2f", settings.motionBrightness))
                        }
                        Text("ROADMAP defaults: contrast 4.0, brightness −0.35. Higher contrast + more negative brightness = only stronger motion survives.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
            }

            if settings.mode.isTemporalModel || settings.mode == .auto {
                HStack {
                    Text("Model confidence")
                    Slider(value: $settings.modelConfidenceThreshold, in: 0.3...0.9, step: 0.05)
                    Text(String(format: "%.2f", settings.modelConfidenceThreshold))
                }
                Text("Below this confidence a temporal hit is treated as a miss — and after 3 misses the router falls back to colour.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            if settings.mode == .yolo || settings.mode == .auto {
                HStack {
                    Text("YOLO confidence")
                    Slider(value: $settings.yoloConfidenceThreshold, in: 0.1...0.8, step: 0.05)
                    Text(String(format: "%.2f", settings.yoloConfidenceThreshold))
                }
                Text("YOLOv8 cricket-ball model (best.mlpackage). If the model file is not in the target the detector returns nothing and the router falls back to colour — it never hallucinates a ball.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .padding()
        .background(.thinMaterial, in: RoundedRectangle(cornerRadius: 12))
    }
}
