# CLAUDE.md

iOS app that scores cricket net practice: the camera tracks a ball, measures its launch, simulates
the rest of the flight, and scores it against a field. Swift + SwiftUI, iOS 17, portrait only.
Target device iPhone 16 Pro.

## Orientation

Read `PRODUCT.md` (what exists and its status), `TRACKING.md` (how tracking works, tuning
parameters, known blockers), `ROADMAP.md` (what's next), `README.md` (build + layout) before
proposing changes. They are kept accurate — trust them, and fix them when they go wrong.

- `CricketNets/` — 30 Swift files, flat. `CricketNetsTests/` — 12 files, 121 XCTest functions.
- **The Xcode project is generated from `project.yml` by XcodeGen.** Put build settings there, not
  in the `.xcodeproj`, which gets rewritten by `xcodegen generate`.
- Two capture paths that cannot run at once: `CameraController` (AVFoundation, ~120 fps, no depth)
  and `DepthTrajectoryTracker` (ARKit scene depth, measures azimuth). `CaptureArbiter` enforces one
  camera owner.
- Both share three components: `BallDetector` → `BallTracker` → `ShotAssembler`. A change to any of
  them lands on both paths — check both.
- Camera and ARKit code is device-only. The Field and Stats tabs run in the Simulator.

## Conventions

- Comments explain *why*, especially why an obvious alternative was rejected. Match that register;
  don't strip it.
- Threading: per-frame work stays on the capture queue; anything `@Published` is main-thread only.
  Cross-queue state uses an `NSLock`ed mirror. Don't reach for main-actor state from a frame
  callback.
- Tolerances scale only through `BallProfile.loosened(by:)`. Hand-scaling the HSV fields silently
  does nothing, because chroma is the default space.
- Samples carry real timestamps. Never assume frames are evenly spaced — the detector drops frames
  it can't find the ball in.
- Coordinate spaces are easy to confuse; `TRACKING.md` §3 lists them and where each conversion
  happens. `radiusNormalized` is a fraction of frame *width*, detection origin is *top-left*.
- Prefer adding a test over adding a diagnostic screen; there are already five.

## Keep the docs current

**Update the docs in the same commit as the code change that invalidates them.**

| Changed | Update |
|---|---|
| build, layout, where things live | `README.md` |
| a feature's behaviour, scope, or status | `PRODUCT.md` (feature inventory + Current State) |
| what's blocked / next / shipped | `ROADMAP.md` |
| detection, tracking, calibration, physics, overlays | `TRACKING.md` |
| a bug found, diagnosed, or fixed | `TRACKING.md` §6 + the blocker summary in `PRODUCT.md` |

Rules:

- **Never state a number you haven't verified** in source, a test, or an on-device measurement.
  Write "unverified" instead. A wrong number gets designed against.
- `TRACKING.md` cites `file:line`. Moving code means fixing those citations in the same commit.
- Feature status in `PRODUCT.md` is Working / Partial / Stubbed / Not started. Downgrade honestly
  when something regresses.
- No marketing language, no emoji, no invented metrics.
