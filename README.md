# CricketNets

> **Purpose.** Orientation: what this repo is, how to build and run it, where everything lives.
> **Update this file in the same commit as any change to the build, the project layout, or the docs
> set.**

An iOS app that scores cricket net practice. The phone tracks the ball off the bat, measures the
launch, simulates the rest of the flight, and scores it against a field you set — six, four, caught,
or runs — with a wagon wheel and session stats.

- **What the product is, and the status of every feature** → [`PRODUCT.md`](PRODUCT.md)
- **What's next and what blocks it** → [`ROADMAP.md`](ROADMAP.md)
- **How ball tracking actually works, and its known failure modes** → [`TRACKING.md`](TRACKING.md)

Target device: **iPhone 16 Pro** (high-frame-rate capture + LiDAR). Deployment target iOS 17.0,
portrait only.

---

## Build and run

The Xcode project is **generated from `project.yml` by [XcodeGen](https://github.com/yonaskolb/XcodeGen)**.
`CricketNets.xcodeproj` is committed, but `project.yml` is the source of truth — anything you change
in Xcode's project settings will be lost the next time it is regenerated. Put build settings in
`project.yml`.

```sh
brew install xcodegen          # once
xcodegen generate              # rewrites CricketNets.xcodeproj from project.yml
open CricketNets.xcodeproj
```

Then **⌘R** to run and **⌘U** to test.

Signing: `project.yml` pins `DEVELOPMENT_TEAM: 6W6R7FTLUS` project-wide, so **both** targets are
signed — the test bundle needs signing too, or running tests on a real device fails even though the
app itself builds. Change that value to your own team.

**Run on a device.** Camera capture, high-frame-rate formats and ARKit scene depth do not exist in
the Simulator. The **Field** and **Stats** tabs do work in the Simulator and are the way to tune
scoring without a camera.

### Command line

Verified present in this environment: XcodeGen 2.46.0, Xcode 26.6, one scheme (`CricketNets`) with
targets `CricketNets` and `CricketNetsTests`.

```sh
xcodebuild -project CricketNets.xcodeproj -scheme CricketNets \
  -destination 'platform=iOS Simulator,name=iPhone 16 Pro' build

xcodebuild -project CricketNets.xcodeproj -scheme CricketNets \
  -destination 'platform=iOS Simulator,name=iPhone 16 Pro' test
```

*(These commands are the correct shape for this project; a full build/test run has not been executed
against the current working tree, so a clean result is unverified.)*

### Versioning

Bump `MARKETING_VERSION` per release and `CURRENT_PROJECT_VERSION` per build you install, both in
`project.yml` (currently 0.5 / 14). Both are shown on the idle screens, so you can confirm what is
actually on the phone — two builds look identical from the home screen otherwise.

---

## First run

1. **Nets** tab → **Ball**: hold the ball inside the ring and capture its colour. Nothing is tracked
   until this is done, deliberately — the alternative is tracking whatever moves, which finds nets
   and clothing.
2. **Depth**: aim at the ball's flight plane and calibrate, so speeds are metric rather than rough.
   (Device only; this borrows the camera, so live capture pauses while the sheet is open.)
3. Phone on a **tripod**, side-on to the net, in even light. A moving camera drags the whole frame
   past the detector and breaks the between-frames prediction.
4. **Start match**, and hit some balls.

If nothing is being found, don't guess — the diagnostic screens isolate one stage each. See
[`TRACKING.md` §7](TRACKING.md).

---

## Project layout

```
project.yml                 XcodeGen spec — the source of truth for the Xcode project
CricketNets/                app sources (30 Swift files)
CricketNetsTests/           unit tests (12 files, 121 XCTest functions)
CricketNets.xcodeproj/      generated; do not hand-edit
```

### Where to find things

**Tracking pipeline** — the shared core of both capture paths:

| File | Role |
|---|---|
| `BallDetector.swift` | Where is the ball in *this* frame? Colour blob detection, choosing between blobs |
| `BallTracker.swift` | Follow it from the last frame instead of re-scanning; all the search-window tuning |
| `BallProfile.swift` | What the ball looks like; colour spaces (chroma / HSV) and pixel-format readers |
| `ShotAssembler.swift` | Which run of sightings was a struck shot |
| `Calibration.swift` | `SceneCalibration`, `CricketConstants`, and the image→metres conversion |
| `BallPhysics.swift` | Launch vectors (2D and 3D), gravity measurement, landing-point projection |

**Capture paths** — these cannot run at the same time:

| File | Role |
|---|---|
| `CameraController.swift` | Fast 2D path: AVCaptureSession, target 120 fps, no depth |
| `DepthTrajectoryTracker.swift` | 3D path: ARKit scene depth, unprojection to world space, measured azimuth |
| `LiDARCalibrator.swift` | Short LiDAR calibration pass + the unprojection helpers |
| `CaptureArbiter.swift` | Exactly one camera owner at a time |
| `CaptureCapabilities.swift` | Probes what the device can actually deliver, and budgets frames per shot |

**Scoring and state:**

| File | Role |
|---|---|
| `AppState.swift` | Shared across tabs: field, calibration, ball profile, session, persistence |
| `ScoringEngine.swift` | Flight + bounce + roll simulation → six / four / caught / runs |
| `FieldModel.swift` | `Field`, `Fielder`, and the four presets |
| `PhonePlacement.swift` | Where the phone stands, and the rotation to "down the ground" |

**UI:**

| File | Role |
|---|---|
| `CricketNetsApp.swift` | Entry point; three tabs — Nets, Field, Stats |
| `ContentView.swift` | Nets tab, fast 2D mode; the ball overlay and preview mapping |
| `DepthNetsView.swift` | Nets tab, 3D mode |
| `ShotHUD.swift` | Shared readouts: mini field, metric pills, badges, tuning sliders |
| `FieldView.swift` | Field tab — draggable field and the Simulator-testable scoring demo |
| `StatsView.swift` | Stats tab — wagon wheel, tiles, ball-by-ball |
| `BallCalibrationView.swift`, `CalibrationView.swift` | The two calibration steps |
| `TestingView.swift`, `DepthTestingView.swift`, `BallTrackerView.swift`, `AccuracyTestView.swift`, `CapabilitiesView.swift` | The five diagnostic screens |

**Unreferenced** (kept deliberately, see `TRACKING.md` §5): `MotionMasker.swift`,
`SampleBuffer.swift`.

---

## Doc maintenance

`README.md`, `PRODUCT.md`, `ROADMAP.md` and `TRACKING.md` are **updated in the same commit as the
code change that invalidates them.** Not afterwards, not in a follow-up.

Which doc to touch:

| If you change… | Update |
|---|---|
| the build, the layout, or where something lives | `README.md` |
| a feature's behaviour, scope, or status | `PRODUCT.md` |
| what's blocked, what's next, or what just shipped | `ROADMAP.md` |
| detection, tracking, calibration, physics, or an overlay | `TRACKING.md` |
| a known bug — found, diagnosed, or fixed | `TRACKING.md` §6, and the summary in `PRODUCT.md` |

Two standing rules:

- **No unverified numbers.** Every figure in these docs should be traceable to source, a test, or a
  measurement on device. If it isn't, write "unverified" — a wrong number is worse than no number,
  because it gets designed against.
- **Line references go stale.** `TRACKING.md` cites `file:line`. When you move code, fix the
  citations in the same commit.

`CLAUDE.md` carries the same instruction for coding agents.
