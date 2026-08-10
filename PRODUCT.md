# PRODUCT.md — what CricketNets is

> **Purpose.** What the product is, who it's for, the journeys it supports, and the honest status of
> every feature. **Update this file in the same commit as any change to features, scope, or status.**

---

## What it is

CricketNets turns net practice into **scored** practice. You set a field, the phone tracks the ball
off the bat, and every shot is scored against that field — six, four, caught, or runs — with a
running wagon wheel and session stats.

Nets only show a metre or two of ball flight. The app measures the **launch** (speed, angle, and on
the LiDAR path direction) and **simulates the rest** — flight with air drag, bounce, and roll — then
scores it. Results are a good estimate, not Hawk-Eye. That is the deliberate scope.

## Who it's for

- **Batters** practising alone or in nets who want feedback, not just reps.
- **Coaches** who want a shot map and simple metrics from a session.
- **Casual players** who want a competitive layer on a net session.

**Target device: iPhone 16 Pro** — high-frame-rate capture plus LiDAR. Deployment target is iOS 17.0
(`project.yml`), portrait only. Non-LiDAR iPhones can run the fast 2D mode and the Field/Stats tabs;
every LiDAR screen shows an explicit "LiDAR unavailable" state instead of failing quietly.

## The core idea

*Given where the ball left the bat, what happens against your field?*

The promise is that **field placement genuinely changes the score**: the same shot is a catch or a
four depending on where you put the fielders. The scoring engine is a time-stepped simulation
(quadratic air drag, multi-bounce with restitution, rolling friction, catch reach that grows with
hang time), not a lookup table — `ScoringEngine.swift`.

---

## Core user journeys

**1. Set up (once per session).**
Nets tab → **Ball**: hold the ball in the ring, capture its colour. Nothing is tracked at all until
this is done — deliberately, rather than tracking whatever moves. → **Depth**: aim at the ball's
flight plane and tap Calibrate, so speeds are metric rather than rough. Put the phone on a tripod,
side-on, in even light.

**2. Hit a ball.**
Tap **Start match**. A ring locks onto the ball with a trail of the frames it was actually seen in.
Once movement clears the shot-speed gate the badge reads TRACKING; when the ball goes quiet the shot
is fitted, scored, and shown as a banner (SIX / OUT / runs) with speed and launch angle. A 10-second
cooldown lets you retrieve the ball without registering a second shot.

**3. Set the field.**
Field tab: pick a preset (Standard / Attacking / Defensive / Spread), a batting hand, a boundary
size, drag any fielder anywhere. Match conditions (outfield pace, catching difficulty) are sliders.
The field you drag here is the field the camera scores against — one shared `AppState.field`.

**4. Review the session.**
Stats tab: wagon wheel coloured by outcome, runs / balls / strike rate / 4s / 6s / wickets / dots /
boundary % / top speed, ball-by-ball list, undo, reset.

**5. Diagnose when it isn't working.**
Fast mode → **Testing mode**. 3D mode → **Ball tracker**, **3D testing**, **Accuracy**, **Limits**.
Each isolates one stage; see `TRACKING.md` §7.

**6. Try it with no camera.**
Field and Stats work fully in the Simulator. Dial a shot with the sliders, tap **Record shot**, and
it appears on the wagon wheel. This is how scoring is tuned before the camera is involved.

---

## Feature inventory

Status key: **Working** = implemented and exercised end to end · **Partial** = implemented but with a
known gap or unverified on device · **Stubbed** = code exists, not reachable by a user ·
**Not started** = no implementation.

### Tracking and capture

| Feature | Status | Notes |
|---|---|---|
| Fast 2D tracking (AVFoundation, target 120 fps) | Working | `CameraController`. Azimuth not observable — reported as straight. |
| 3D LiDAR tracking (ARKit scene depth) | Partial | `DepthTrajectoryTracker`. Wired end to end; whether LiDAR resolves a ball at net range is unverified — watch the resolve rate. |
| Per-frame colour ball detection | Working | `BallDetector`, luma-normalised chroma by default. |
| Frame-to-frame following | Working | `BallTracker`. Predicted window, loosened gate, size continuity. |
| Shot detection from sightings | Working | `ShotAssembler`. Speed gate + settle timer. |
| Live overlay (ring + trail) | Partial | Draws in the right place; **lags the ball** — see `TRACKING.md` B1. |
| Post-shot cooldown | Working | 10 s, skippable. |
| One-camera-at-a-time arbitration | Working | `CaptureArbiter`. Minor leak: the fast path never releases (B6). |
| Vision `VNDetectTrajectoriesRequest` | Removed | Deleted in `674522f`. Answered the wrong question and could not distinguish "can't see the ball" from "ball isn't flying". |
| Motion masking (for a white ball) | Not started | `MotionMasker` compiles but is unreferenced. |
| Size gate against depth | Not started | Expected apparent size is computable from diameter + LiDAR distance. |

### Calibration

| Feature | Status | Notes |
|---|---|---|
| Ball colour calibration | Working | `BallCalibrationView`; persisted. |
| LiDAR scene calibration | Working | `LiDARCalibrator` + `CalibrationView`. Device only. Not persisted — recalibrate each session. |
| Manual reference calibration (mark two stumps) | Stubbed | `SceneCalibration.fromReference` exists and is correct; **no UI reaches it**. Would let non-LiDAR phones get real speeds. |
| Colour tolerance / colour space tuning | Working | Live sliders on three screens; all scaling via `loosened(by:)`. |
| Phone placement + "down the ground" offset | Working | `PhonePlacement`; persisted. Tunable live against a straight ball. |

### Physics and scoring

| Feature | Status | Notes |
|---|---|---|
| 2D launch vector (speed, elevation) | Working | Gravity-corrected least-squares fit. Speed is a lower bound — image-plane projection only. |
| 3D launch vector (speed, elevation, **azimuth**) | Working | Azimuth measured relative to the aimed ground direction. |
| Landing-point projection | Working | `BallPhysics.land`. Gravity only — no drag at this stage. |
| Scoring simulation | Working | `ScoringEngine`: drag, multi-bounce, roll, catch reach ∝ hang time, ground fielding. Deterministic (tested). |
| Tunable match conditions | Working | Outfield pace, catching difficulty; persisted. |

### App surface

| Feature | Status | Notes |
|---|---|---|
| Nets tab with mode picker | Working | Fast 2D / 3D LiDAR, trade-off stated on screen. |
| Field tab (presets, hand, boundary, drag, test shot) | Working | Fully usable in the Simulator. |
| Stats tab (wagon wheel, tiles, ball-by-ball, undo, reset) | Working | Simulator-usable via **Record shot**. |
| Persistence across launches | Working | Field, shots, ball profile, scoring params, placement, offset. Scene calibration deliberately excluded. |
| Testing mode (fast 2D funnel) | Working | Funnel counters + live sliders. |
| 3D testing (funnel, depth patch, live azimuth) | Working | |
| Ball tracker (detection + two distance estimates) | Working | LiDAR vs ball-size distance, side by side. |
| Accuracy check (measures gravity) | Working | The only ground truth available without instrumenting the net. |
| Device limits probe | Working | Enumerates ARKit vs AVFoundation depth formats and budgets frames per shot. |
| Build/version badge on idle screens | Working | Tells a stale install from a fresh one. |
| Save/name custom fields | Not started | |
| Replay a past shot's tracked path | Not started | |
| Session history across days / export | Not started | |
| Over/innings structure | Not started | |
| Bowling-machine mode, multi-batter profiles | Not started | |

---

## Current state

**The whole chain is connected and runs**: camera → detection → following → shot assembly →
calibration → launch vector → scoring → wagon wheel, on both tracking paths, sharing the same three
tracking components.

**What is verified on a real device:** per-frame detection locks onto a blue ball, and the Accuracy
screen measures gravity at ≈9.81 m/s². That second result is strong — it can only come out right if
detection is on the real ball, depth is the ball's distance, the pixel-to-metre unprojection is
correctly scaled, and the frame timestamps are real. **The geometry and physics are right.**

**What is verified only by unit test:** 121 XCTest functions covering the pure logic. Everything
camera-, ARKit- and SwiftUI-facing is untested. Whether the suite currently passes against this
working tree is unverified.

**What is not yet proven on a device:** that a *struck* shot (as opposed to a dropped ball) produces
enough sightings to score reliably, and that LiDAR resolves a cricket ball at net range.

---

## Known blockers / open issues

Ordered by what blocks the most. Full technical detail and file:line citations in `TRACKING.md` §6.

1. **The tracking overlay lags the ball by ~5 frames** (reported 2026-08-10). The drawn ring visibly
   trails the real ball; it is nowhere near instantaneous. Partially addressed in the working tree
   for the Ball Tracker screen only — the two paths used in an actual match still lag. This is the
   most visible correctness problem in the app: if the ring doesn't sit on the ball, nothing built on
   top of it can be trusted by eye. → `TRACKING.md` B1.
2. **Frame budget at shot speed.** A hard shot is in view for ~0.08 s; three sightings is the minimum
   for a fit. Whether a faster depth-capable capture path exists on this device is the open question,
   and the Limits screen answers it. → B2.
3. **LiDAR resolution at net range is unproven.** A cricket ball covers very few pixels of a 256×192
   depth map. → B4.
4. **Portrait lock costs field of view**, which costs frames. → B3.
5. **Manual (non-LiDAR) calibration is unreachable**, so non-LiDAR phones cannot get real speeds even
   though the maths exists.
6. **A white ball cannot be tracked by colour.** Recorded as a test, not a surprise. → B7.

---

## Non-goals

- **Officiating.** No LBW, no no-balls, no umpiring decisions. Outcomes are an estimate for practice.
- **Broadcast accuracy.** This is one phone on a tripod, not a multi-camera Hawk-Eye rig. Speed on
  the 2D path is explicitly a lower bound; azimuth on that path is not measured at all, and is
  reported as straight rather than guessed.
- **Bowling analysis.** The product measures what happens *off the bat*.
- **Video recording, sharing, or highlight export.**
- **Accounts, cloud sync, or multiplayer.**
- **Android or web.**
- **Coaching advice.** The app reports what a shot would have done; it does not tell you how to bat.
- **Swing and spin modelling.** Flight uses gravity plus quadratic drag; lateral aerodynamics are
  out of scope.
