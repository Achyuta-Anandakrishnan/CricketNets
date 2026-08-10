# ROADMAP.md — what's next, in dependency order

> **Purpose.** What is done, what is being worked on now, and what comes after — ordered by what
> unblocks what, not by wishlist. **Update this file in the same commit as any change that completes,
> reorders, or blocks an item.**

Each item: what it is · why it matters · what blocks it.

---

## Done

- **Live 2D tracking.** AVFoundation capture at a target 120 fps, per-frame colour detection,
  on-screen ring and trail.
- **Frame-to-frame following.** Predicted search window with a loosened colour gate and size
  continuity, so a motion-blurred ball doesn't drop out between frames.
- **Colour matching in luma-normalised chroma.** The same ball in sun and in shade lands on the same
  point; HSV remains selectable for comparison.
- **Calibration.** LiDAR scene calibration (distance + metric scale) and ball-colour calibration.
- **Launch vectors.** 2D (speed, elevation) and 3D (speed, elevation, **measured azimuth**), both
  gravity-corrected and driven by real timestamps rather than an assumed frame interval.
- **Scoring.** Time-stepped simulation with drag, multi-bounce and roll; catch reach that grows with
  hang time; ground fielding. Deterministic and unit-tested.
- **Field setup.** Four presets, left/right hand, boundary size, drag any fielder, tunable match
  conditions.
- **Stats.** Wagon wheel, session tiles, ball-by-ball list, undo, reset.
- **Persistence.** Field, shots, ball profile, scoring params, phone placement and ground offset.
- **3D (LiDAR) mode** as a first-class alternative to the fast path, with a resolve-rate readout so
  its failure modes are visible rather than mysterious.
- **Diagnostics.** Ball tracker, Testing (2D funnel), 3D testing, Accuracy (measures gravity),
  Limits (probes what the device can actually deliver).
- **Vision's trajectory detector removed** from both paths, so the two paths share one detector and
  a fix to either lands on both.
- **Accuracy validated end to end.** Measured gravity ≈9.81 m/s² on device, which can only happen if
  detection, depth, unprojection scale and frame timing are all correct.

---

## Now

**1. Measure the overlay latency before changing anything else about it.**
Add a per-frame detect-duration and detection-rate readout to the diagnostic screens.
*Why:* the ~5-frame lag is the most visible defect in the app, and there is currently **no
instrumentation at all** — every explanation is a hypothesis. Detection rate versus capture rate
gives the overlay's minimum age directly.
*Blocked by:* nothing.

**2. Carry the latency fixes from the Ball Tracker screen to the two live paths.**
The working tree fixes drop-latest publishing, per-frame view invalidation, and per-pixel matcher
rebuilds — but only in `BallTrackerView`. `CameraController` and `DepthTrajectoryTracker` still post
an unbounded main-queue hop per frame and still invalidate their whole screen.
*Why:* those two are the paths used in an actual match; the fixed one is a diagnostic screen.
*Blocked by:* item 1, to confirm the fixes actually move the number.

**3. Prove a struck shot on device.**
Watch **% followed** and samples-per-shot while someone actually hits, on both paths.
*Why:* everything verified so far was verified on a dropped ball, which gives ~30 clean frames. A
struck shot gives 3–6 blurred ones. That gap is the central unknown of the whole product.
*Blocked by:* items 1–2 — a lagging overlay makes it impossible to judge by eye whether the ring is
on the ball.

**4. Answer the Limits question.**
Read the Limits screen on the target device: does AVFoundation's `builtInLiDARDepthCamera` offer a
depth-capable format faster than ARKit's ceiling?
*Why:* it decides whether the 3D path can ever have enough frames for a hard shot, and therefore
whether the next item is worth building.
*Blocked by:* nothing — it is a read-only probe.

**5. Confirm LiDAR resolves a ball at net range.**
Compare the LiDAR distance and the ball-size distance in the Ball tracker as the ball moves.
*Why:* a cricket ball covers very few pixels of a 256×192 depth map. If depth is really reading the
net, the entire 3D path is measuring the wrong thing while looking healthy.
*Blocked by:* nothing.

---

## Next

**6. Move the depth path onto AVFoundation's LiDAR camera.**
*Why:* roughly doubles the sightings per shot if a faster format exists. The only thing lost is
camera pose, which a tripod does not need — azimuth is already measured against a user-set direction.
*Blocked by:* item 4 saying yes.

**7. Allow landscape.**
*Why:* the portrait lock makes the capture's short axis span the world horizontally, costing field of
view and therefore frames per shot.
*Blocked by:* nothing technical; `project.yml` pins the orientation and the overlays' aspect handling
needs re-checking.

**8. Drop `minSamplesPerShot` to 2 with a velocity-only fit.**
*Why:* over the ~0.08 s a hard shot is in view, the gravity correction is negligible, and two
sightings is one fewer chance to miss. The 2D fit already accepts 2; the assembler is what asks for 3.
*Blocked by:* item 3 — do this only if frames stay scarce after the latency work.

**9. Draw the ring extrapolated by the tracked velocity.**
*Why:* the tracker already estimates velocity to aim its search window, but the overlay draws the raw
measured centre. Once the residual latency is known, drawing at `centre + v·Δt` cancels most of it.
*Blocked by:* item 1 — extrapolating by an unmeasured amount trades lag for overshoot.

**10. Verify the metric scale against a tape measure.**
*Why:* the LiDAR calibration pass runs in ARKit's landscape image space while tracking runs portrait.
The scale should be orientation-agnostic, and the gravity result implies it is, but it is the one
number worth checking directly once.
*Blocked by:* nothing.

**11. Wire up manual reference calibration.**
`SceneCalibration.fromReference` exists and is correct — mark two stumps a known distance apart.
*Why:* it is the only route to real speeds on a phone without LiDAR, and it is currently unreachable.
*Blocked by:* nothing; it needs a UI.

**12. Release the capture arbiter in `CameraController.stop()`.**
*Why:* every other camera owner releases; the fast path doesn't, so the reported owner goes stale.
Small, but it is the kind of thing that makes a black-preview bug hard to read.
*Blocked by:* nothing.

**13. Tune scoring against real shots.**
*Why:* the physics is plausible and deterministic, but "does a 40° 90 km/h shot *feel* like a four"
can only be settled with real data.
*Blocked by:* item 3 — tuning against mis-tracked shots tunes the wrong thing.

---

## Later

**14. White-ball support.**
Needs some combination of motion masking (`MotionMasker` exists but is unreferenced) and a size gate
against depth (not built). Predicted-window tracking, which is the third leg, already exists.
*Why:* a white ball has almost no chroma, so colour cannot separate it from a sightscreen or pale
netting. This is asserted by a test, not a guess.
*Blocked by:* actually switching to a white ball — which of the three legs is needed is empirical, so
building them in advance is speculative.

**15. Delete or revive `MotionMasker` / `SampleBuffer`.**
Both exist only to feed `CMSampleBuffer`s to the Vision request that has been removed. A
colour-tracking version would difference pixel buffers directly.
*Blocked by:* item 14 deciding whether motion masking is the answer.

**16. Save and name custom fields.** Beyond the four built-in presets.

**17. Replay a past shot's tracked path.** Requires storing per-shot samples, which are currently
discarded after scoring.

**18. Session history across days, and export/share a wagon wheel.**

**19. Over and innings structure.** Group balls into overs; end an innings on a wicket.

**20. Bowling-machine mode.** Score a whole simulated over.

**21. Multi-batter profiles.**

---

## Testing

- `CricketNetsTests/` holds **121 XCTest functions in 12 classes**, covering the pure logic:
  physics fits, detection against synthetic buffers, tracker follow/acquire, colour spaces and pixel
  formats, the shot-assembly state machine, calibration geometry, scoring, field and stats.
- **Untested:** `CameraController`, the `DepthTrajectoryTracker` ARKit path, `LiDARCalibrator`,
  `AppState`, `CaptureArbiter`, `CaptureCapabilities`, and every SwiftUI view. There is no UI-test
  target.
- The camera and AR layers need on-device manual testing. The five diagnostic screens are that
  checklist — see `TRACKING.md` §7 for what each one proves.
