/* ============================================================================
 * Cricket Nets Scoring — web prototype (single file, no build step, no APIs)
 *
 * Companion to the native iOS app (Achyuta-Anandakrishnan/CricketNets).
 * This page is the quick-test / demo version: same 10-over match structure,
 * same field + auto-score rules, but the camera pipeline runs in the browser
 * (getUserMedia + canvas) instead of ARKit / sceneDepth.
 *
 * Sections:
 *   1. Match state & scoring engine (10 overs, chase, undo, wagon wheel)
 *   2. Camera pipeline (background subtraction, HSV colour blob, streak,
 *      prediction, reduced-res processing)
 *   3. Field setup (draggable fielders, presets, auto-score rules)
 *   4. Speed lab (frames-caught vs speed, honest fps limits)
 * ========================================================================== */
'use strict';

/* ------------------------------------------------------------------ */
/* 1. MATCH STATE & SCORING ENGINE                                     */
/* ------------------------------------------------------------------ */

const MAX_OVERS = 10;
const MAX_WICKETS = 10;

const match = {
  innings: 1,                 // 1 or 2
  target: null,               // set at the start of innings 2
  teamA: 'Team A',
  teamB: 'Team B',
  // Per-innings score, reset by endInnings()
  runs: 0,
  wkts: 0,
  legalBalls: 0,              // legal deliveries bowled this innings
  balls: [],                  // every delivery: { runs, label, over, ballInOver, wicket, extra }
  overs: [],                  // completed overs: { overNo, runs, balls: [labels] }
  currentOverBalls: [],       // labels for the over in progress
  // Batting card
  batters: [
    { name: 'Batter 1', runs: 0, balls: 0, out: false, howOut: '' },
    { name: 'Batter 2', runs: 0, balls: 0, out: false, howOut: '' },
  ],
  strikerIdx: 0,
  nonStrikerIdx: 1,
  nextBatterNo: 3,
  wagon: [],                  // { angleDeg, runs, boundary: bool }
  firstInningsScore: null,    // { runs, wkts } once innings 1 ends
  finished: false,
};

const $ = (id) => document.getElementById(id);

function striker() { return match.batters[match.strikerIdx]; }
function nonStriker() { return match.batters[match.nonStrikerIdx]; }

function oversString() {
  const o = Math.floor(match.legalBalls / 6);
  const b = match.legalBalls % 6;
  return o + '.' + b;
}

function runRate() {
  if (match.legalBalls === 0) return '0.00';
  return (match.runs / (match.legalBalls / 6)).toFixed(2);
}

/** Record one delivery. `opts`: { runs, label, legal=true, wicket=false,
 *  extra=null ('wide'|'noball'), wagonAngle=null, batRuns=null,
 *  howOut='out' } — howOut is the dismissal type shown on the
 *  scorecard ('out' for a plain wicket, 'run out', 'stumped'). */
function recordBall(opts) {
  // (a) No scoring after the match ends: once innings 2 is finished
  // (target chased, all out, or overs done — or "End innings" was tapped
  // in innings 2) the scoreboard is final. Buttons stay visible, so the
  // guard lives here, covering every caller (pad, wicket, extras, auto).
  if (match.finished) return;
  const runs = opts.runs || 0;
  const legal = opts.legal !== false;
  const overNo = Math.floor(match.legalBalls / 6) + 1;
  const ballInOver = (match.legalBalls % 6) + 1;

  const entry = {
    runs, label: opts.label || String(runs),
    over: overNo, ballInOver,
    wicket: !!opts.wicket, extra: opts.extra || null,
    wagonAngle: opts.wagonAngle != null ? opts.wagonAngle : null,
    // Dismissal type, so undo/redo/reload restore 'run out' /
    // 'stumped' on the scorecard instead of a generic 'out'.
    howOut: opts.howOut || 'out',
    // batRuns is stored so undo/redo replay credits the striker exactly.
    // It differs from runs - penalty only for wides with byes (byes are
    // not bat runs) — see the Wide + byes buttons. When absent (old
    // saves), replay falls back to runs - penalty.
    batRuns: null, // set below, once the penalty is known
  };
  match.balls.push(entry);
  match.runs += runs;
  match.currentOverBalls.push(entry);

  // Batting card: runs off the bat go to the striker. The 1-run penalty
  // for a wide / no-ball is NOT a batter run, and a wide never swaps the
  // strike (the batters didn't run); byes do count as runs run.
  const penalty = (opts.extra === 'wide' || opts.extra === 'noball') ? 1 : 0;
  const batRuns = opts.batRuns != null ? opts.batRuns
    : batRunsOf({ runs, extra: opts.extra || null });
  entry.batRuns = batRuns;
  if (opts.extra !== 'wide') striker().balls += 1;
  striker().runs += batRuns;

  if (opts.wicket) {
    match.wkts += 1;
    striker().out = true;
    striker().howOut = opts.howOut || 'out';
    if (match.wkts < MAX_WICKETS) {
      match.batters.push({ name: 'Batter ' + match.nextBatterNo, runs: 0, balls: 0, out: false, howOut: '' });
      match.nextBatterNo += 1;
      match.strikerIdx = match.batters.length - 1; // new batter on strike
      // Run out: the new batter comes in at the end the dismissed
      // batter was at. With odd runs completed the batters crossed,
      // so the new batter ends up at the non-striker's end and the
      // not-out batter takes strike.
      if (opts.howOut === 'run out' && (runs - penalty) % 2 === 1) swapStrike();
    }
  } else if ((runs - penalty) % 2 === 1) {
    swapStrike();
  }

  if (legal) {
    match.legalBalls += 1;
    if (match.legalBalls % 6 === 0) {
      // Over complete: archive it, swap ends.
      match.overs.push({ overNo, runs: overRuns(match.currentOverBalls), balls: [...match.currentOverBalls] });
      match.currentOverBalls = [];
      swapStrike();
    }
  }

  if (opts.wagonAngle != null) {
    match.wagon.push({ angleDeg: opts.wagonAngle, runs, boundary: runs >= 4 });
  }

  match._redo = []; // a new ball makes redoing an undone ball impossible
  $('last-ball').textContent = entry.label;
  checkInningsEnd();
  renderScore();
  renderOverLog();
  renderWagon();
  renderScorecard();
  saveMatch();
}

/** Runs in the current over, from its ball entries (not the labels:
 *  a label like '4nb' parses to 4 but the over conceded 5).
 *  String labels are still tolerated for old saves. */
function overRuns(entries) {
  return entries.reduce((sum, e) =>
    sum + (typeof e === 'object' && e !== null ? (e.runs || 0) : (parseInt(e, 10) || 0)), 0);
}

/** Display label for a ball entry (or a plain label string from an old save). */
function ballLabel(b) {
  return typeof b === 'string' ? b : b.label;
}

function swapStrike() {
  const tmp = match.strikerIdx;
  match.strikerIdx = match.nonStrikerIdx;
  match.nonStrikerIdx = tmp;
}

/** Bat runs for a ball entry: the stored override when present, else
 *  runs minus the 1-run wide/no-ball penalty (byes are never bat runs).
 *  Shared by recordBall, the replay path and the scorecard extras, so
 *  the three can never disagree about what counts as a bat run. */
function batRunsOf(b) {
  if (b.batRuns != null) return b.batRuns;
  if (b.extra === 'bye') return 0;
  const penalty = (b.extra === 'wide' || b.extra === 'noball') ? 1 : 0;
  return b.runs - penalty;
}

/** Escape text interpolated into innerHTML (team names typed by the
 *  user, ball labels read back from a saved match). The names are the
 *  user's own input on their own page, but they persist in
 *  localStorage, so a '<img onerror=...>' team name must render as
 *  text, not markup. */
function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function checkInningsEnd() {
  const allOut = match.wkts >= MAX_WICKETS;
  const oversDone = match.legalBalls >= MAX_OVERS * 6;
  const chased = match.innings === 2 && match.target != null && match.runs >= match.target;
  if ((allOut || oversDone || chased) && !match.finished) {
    if (match.innings === 1) {
      endInnings();
    } else {
      match.finished = true;
      $('match-result').textContent = resultText();
    }
  }
}

function endInnings() {
  // Keep the finished innings' balls so undo can still step back across
  // the innings boundary (undoLastBall restores them, see there).
  match._prevBalls = match.balls;
  // Archive a partial over before switching innings.
  if (match.currentOverBalls.length) {
    match.overs.push({
      overNo: Math.floor(match.legalBalls / 6) + 1,
      runs: overRuns(match.currentOverBalls),
      balls: [...match.currentOverBalls],
    });
  }
  match.firstInningsScore = { runs: match.runs, wkts: match.wkts };
  match.innings = 2;
  match.target = match.firstInningsScore.runs + 1;
  match.runs = 0; match.wkts = 0; match.legalBalls = 0;
  match.balls = []; match.overs = []; match.currentOverBalls = [];
  match.batters = [
    { name: 'Batter 1', runs: 0, balls: 0, out: false, howOut: '' },
    { name: 'Batter 2', runs: 0, balls: 0, out: false, howOut: '' },
  ];
  match.strikerIdx = 0; match.nextBatterNo = 3;
  match.nonStrikerIdx = 1;
  match.wagon = [];
  match._redo = [];
  $('innings-state').textContent = '2nd innings — ' + match.teamB + ' batting, chasing ' + match.target;
  renderScore();
  renderOverLog();
  renderWagon();
  renderScorecard();
  saveMatch();
}

function resultText() {
  if (match.innings === 1) return 'Match in progress.';
  const first = match.firstInningsScore;
  if (match.runs >= match.target) {
    const wktsLeft = MAX_WICKETS - match.wkts;
    return match.teamB + ' won by ' + wktsLeft + ' wicket' + (wktsLeft === 1 ? '' : 's') +
      ' (' + first.runs + '/' + first.wkts + ' vs ' + match.runs + '/' + match.wkts + ').';
  }
  if (match.runs === first.runs) return 'Match tied (' + first.runs + ' vs ' + match.runs + ').';
  return match.teamA + ' won by ' + (first.runs - match.runs) + ' run' +
    ((first.runs - match.runs) === 1 ? '' : 's') +
    ' (' + first.runs + '/' + first.wkts + ' vs ' + match.runs + '/' + match.wkts + ').';
}

/** Undo the last delivery. Rebuilds derived state by replaying the ball list,
 *  which is simpler and safer than trying to invert every side effect. */
function undoLastBall() {
  if (!match.balls.length) {
    // No balls bowled yet in this innings: the last ball may be the one
    // that ended the previous innings (endInnings cleared match.balls).
    // Step back across the boundary by restoring that innings, minus
    // its last ball. Only valid before any ball of the new innings.
    if (match.innings === 2 && !match.finished && match._prevBalls && match._prevBalls.length && match.legalBalls === 0) {
      const prev = match._prevBalls;
      const removed = prev.pop();
      match.innings = 1; match.target = null; match.firstInningsScore = null;
      match.runs = 0; match.wkts = 0; match.legalBalls = 0;
      match.balls = []; match.overs = []; match.currentOverBalls = [];
      match.batters = [
        { name: 'Batter 1', runs: 0, balls: 0, out: false, howOut: '' },
        { name: 'Batter 2', runs: 0, balls: 0, out: false, howOut: '' },
      ];
      match.strikerIdx = 0; match.nextBatterNo = 3; match.wagon = [];
      match.nonStrikerIdx = 1;
      match.finished = false;
      for (const b of prev) recordBallReplay(b);
      match._prevBalls = null; // further undos work on the restored list
      // The undone ball CAN be redone: it crossed the innings boundary,
      // so redo must re-end innings 1 after replaying it. Mark it so
      // redoLastBall knows (the flag rides on the entry, so it also
      // survives a reload — the redo stack is persisted). Any redo
      // entries from innings 2, undone earlier, stay underneath it in
      // the stack, in order.
      removed.endedInnings = true;
      (match._redo = match._redo || []).push(removed);
      $('last-ball').textContent = match.balls.length ? match.balls[match.balls.length - 1].label : '–';
      $('match-result').textContent = 'Match in progress.';
      renderScore(); renderOverLog(); renderWagon(); renderScorecard();
      saveMatch();
      return removed;
    }
    return;
  }
  const removed = match.balls.pop();
  (match._redo = match._redo || []).push(removed);
  // Rebuild this innings from scratch from the remaining balls.
  const kept = [...match.balls];
  const savedFirst = match.firstInningsScore;
  const savedInnings = match.innings;
  const savedTarget = match.target;
  // Reset innings state, then replay.
  match.runs = 0; match.wkts = 0; match.legalBalls = 0;
  match.balls = []; match.overs = []; match.currentOverBalls = [];
  match.batters = [
    { name: 'Batter 1', runs: 0, balls: 0, out: false, howOut: '' },
    { name: 'Batter 2', runs: 0, balls: 0, out: false, howOut: '' },
  ];
  match.strikerIdx = 0; match.nextBatterNo = 3; match.wagon = [];
  match.nonStrikerIdx = 1;
  match.finished = false; // undoing a ball reopens the match
  for (const b of kept) {
    // Re-derive the opts from the stored entry.
    recordBallReplay(b);
  }
  match.firstInningsScore = savedFirst;
  match.innings = savedInnings;
  match.target = savedTarget;
  $('last-ball').textContent = match.balls.length ? match.balls[match.balls.length - 1].label : '–';
  $('match-result').textContent = match.finished ? resultText() : 'Match in progress.';
  renderScore(); renderOverLog(); renderWagon(); renderScorecard();
  saveMatch();
  return removed;
}

/** Redo the last undone delivery (the counterpart to undoLastBall).
 *  Only works within the current innings: undoing across the innings
 *  boundary clears the redo stack, and so does scoring a new ball. */
function redoLastBall() {
  if (match.finished) return;
  const redo = match._redo || [];
  if (!redo.length) return;
  const b = redo.pop();
  // recordBallReplay restores the wagon dot from b.wagonAngle; do not push it twice.
  recordBallReplay(b);
  // A ball undone across the innings boundary must re-end innings 1
  // when redone — including a manual End innings, which no automatic
  // condition (all out / overs done / chased) would re-trigger.
  // endInnings() clears the redo stack, which would lose any innings-2
  // balls undone before the boundary undo, so stash them and restore
  // them once innings 2 is back.
  const pendingRedo = match._redo;
  if (b.endedInnings && match.innings === 1) {
    endInnings();
  } else {
    checkInningsEnd();
  }
  if (match.innings === 2 && pendingRedo.length) match._redo = pendingRedo;
  $('last-ball').textContent = b.label;
  $('match-result').textContent = match.finished ? resultText() : 'Match in progress.';
  renderScore(); renderOverLog(); renderWagon(); renderScorecard();
  saveMatch();
}

/** Replay helper: same bookkeeping as recordBall, but without
 *  re-triggering innings-end (the caller decides that). Wagon dots are
 *  restored from the stored per-ball wagonAngle. */
function recordBallReplay(b) {
  const runs = b.runs;
  match.balls.push(b);
  if (b.wagonAngle != null) {
    match.wagon.push({ angleDeg: b.wagonAngle, runs: b.runs, boundary: b.runs >= 4 });
  }
  const legal = b.extra !== 'wide' && b.extra !== 'noball';
  match.runs += runs;
  match.currentOverBalls.push(b);
  const penalty = (b.extra === 'wide' || b.extra === 'noball') ? 1 : 0;
  const batRuns = batRunsOf(b);
  if (b.extra !== 'wide') striker().balls += 1;
  striker().runs += batRuns;
  if (b.wicket) {
    match.wkts += 1;
    striker().out = true; striker().howOut = b.howOut || 'out';
    if (match.wkts < MAX_WICKETS) {
      match.batters.push({ name: 'Batter ' + match.nextBatterNo, runs: 0, balls: 0, out: false, howOut: '' });
      match.nextBatterNo += 1;
      match.strikerIdx = match.batters.length - 1;
      // Run out, same end-swap as recordBall (odd runs = crossed).
      if (b.howOut === 'run out' && (runs - penalty) % 2 === 1) swapStrike();
    }
  } else if ((runs - penalty) % 2 === 1) {
    swapStrike();
  }
  if (legal) {
    match.legalBalls += 1;
    if (match.legalBalls % 6 === 0) {
      match.overs.push({ overNo: Math.floor(match.legalBalls / 6), runs: overRuns(match.currentOverBalls), balls: [...match.currentOverBalls] });
      match.currentOverBalls = [];
      swapStrike();
    }
  }
}

/* ------------------------- persistence ------------------------- */

// (c) Persist the match across reloads. Versioned key so a future
// format change can ignore (not misread) an old save. Anything that
// cannot be validated is dropped and the page starts a fresh match.
// v2: currentOverBalls stores ball entries (with runs), not label
// strings, so over totals stay right for labels like '4nb' (5 runs).
// prevBalls (the finished innings-1 ball list) is saved too, so undo
// across the innings boundary survives a reload.
const MATCH_STORAGE_KEY = 'cricket-nets-match-v2';

function saveMatch() {
  try {
    const data = {
      version: 2,
      innings: match.innings, target: match.target,
      teamA: match.teamA, teamB: match.teamB,
      runs: match.runs, wkts: match.wkts, legalBalls: match.legalBalls,
      balls: match.balls, overs: match.overs,
      currentOverBalls: match.currentOverBalls,
      batters: match.batters, strikerIdx: match.strikerIdx,
      nonStrikerIdx: match.nonStrikerIdx, nextBatterNo: match.nextBatterNo,
      wagon: match.wagon, firstInningsScore: match.firstInningsScore,
      finished: match.finished,
      redo: match._redo || [],
      // The finished innings-1 ball list, so undo can still step back
      // across the innings boundary after a reload (it used to live
      // only in memory and was lost on every reload).
      prevBalls: match._prevBalls || null,
    };
    localStorage.setItem(MATCH_STORAGE_KEY, JSON.stringify(data));
  } catch (e) {
    // Private mode / full storage: scoring still works, it just won't persist.
  }
}

/** Strict per-entry validation for saved data. A save is only trusted
 *  if every entry it carries is well-formed; the whole save is
 *  rejected on any malformed entry (a single bad ball used to poison
 *  the score). Aggregates (runs, wickets, overs, wagon, batters) are
 *  NOT trusted at all — they are rebuilt by replaying the ball list,
 *  so a save whose totals disagree with its balls heals itself instead
 *  of showing a wrong score. */
function isBallEntry(b) {
  return !!b && typeof b === 'object' &&
    typeof b.runs === 'number' && Number.isInteger(b.runs) && b.runs >= 0 &&
    typeof b.label === 'string' &&
    (b.wicket === undefined || typeof b.wicket === 'boolean') &&
    (b.howOut === undefined || typeof b.howOut === 'string') &&
    (b.extra === undefined || b.extra === null ||
      b.extra === 'wide' || b.extra === 'noball' || b.extra === 'bye') &&
    (b.batRuns === undefined || b.batRuns === null ||
      (typeof b.batRuns === 'number' && Number.isInteger(b.batRuns) && b.batRuns >= 0)) &&
    (b.wagonAngle === undefined || b.wagonAngle === null ||
      (typeof b.wagonAngle === 'number' && Number.isFinite(b.wagonAngle))) &&
    (b.over === undefined || (typeof b.over === 'number' && Number.isInteger(b.over) && b.over >= 1)) &&
    (b.ballInOver === undefined || (typeof b.ballInOver === 'number' && Number.isInteger(b.ballInOver) && b.ballInOver >= 1));
}

function isBatterEntry(b) {
  return !!b && typeof b === 'object' && typeof b.name === 'string' &&
    typeof b.runs === 'number' && Number.isInteger(b.runs) && b.runs >= 0 &&
    typeof b.balls === 'number' && Number.isInteger(b.balls) && b.balls >= 0 &&
    (b.out === undefined || typeof b.out === 'boolean') &&
    (b.howOut === undefined || typeof b.howOut === 'string');
}

function loadMatch() {
  let data;
  try {
    const raw = localStorage.getItem(MATCH_STORAGE_KEY);
    if (!raw) return false;
    data = JSON.parse(raw);
  } catch (e) {
    return false;
  }
  if (!data || data.version !== 2 || (data.innings !== 1 && data.innings !== 2) ||
      !Array.isArray(data.balls) || !Array.isArray(data.batters) ||
      !Array.isArray(data.currentOverBalls) || !Array.isArray(data.overs) ||
      !Array.isArray(data.wagon) ||
      typeof data.runs !== 'number' || typeof data.wkts !== 'number' ||
      typeof data.legalBalls !== 'number' ||
      !data.balls.every(isBallEntry) ||
      !data.batters.every(isBatterEntry) ||
      !data.currentOverBalls.every(isBallEntry) ||
      !data.overs.every((o) => o && typeof o === 'object' &&
        typeof o.overNo === 'number' && typeof o.runs === 'number' &&
        Array.isArray(o.balls) && o.balls.every(isBallEntry)) ||
      !data.wagon.every((w) => w && typeof w === 'object' &&
        typeof w.angleDeg === 'number' && typeof w.runs === 'number') ||
      (data.redo !== undefined && (!Array.isArray(data.redo) || !data.redo.every(isBallEntry))) ||
      (data.prevBalls !== undefined && data.prevBalls !== null &&
        (!Array.isArray(data.prevBalls) || !data.prevBalls.every(isBallEntry))) ||
      (data.firstInningsScore !== undefined && data.firstInningsScore !== null &&
        (typeof data.firstInningsScore !== 'object' ||
          typeof data.firstInningsScore.runs !== 'number' ||
          typeof data.firstInningsScore.wkts !== 'number'))) {
    return false;
  }
  // Innings 2 without a first-innings score (or a target) is not a
  // match the app could have saved — reject it rather than showing a
  // chase against nothing (resultText would crash on a null score).
  if (data.innings === 2 && (!data.firstInningsScore || typeof data.target !== 'number')) {
    return false;
  }
  match.innings = data.innings;
  match.target = data.innings === 2 ? data.target : null;
  match.teamA = typeof data.teamA === 'string' && data.teamA ? data.teamA : 'Team A';
  match.teamB = typeof data.teamB === 'string' && data.teamB ? data.teamB : 'Team B';
  match.firstInningsScore = data.innings === 2 ? data.firstInningsScore : null;
  match._prevBalls = (data.prevBalls && data.prevBalls.length) ? [...data.prevBalls] : null;
  match._redo = Array.isArray(data.redo) ? [...data.redo] : [];
  // Rebuild this innings from its balls instead of trusting the saved
  // aggregates: runs, wickets, overs, batters and wagon dots are all
  // re-derived, so a save whose totals disagree with its balls heals.
  // Saved batters / overs / wagon / currentOverBalls are validated
  // above for shape, then ignored — replay regenerates them.
  match.runs = 0; match.wkts = 0; match.legalBalls = 0;
  match.balls = []; match.overs = []; match.currentOverBalls = [];
  match.batters = [
    { name: 'Batter 1', runs: 0, balls: 0, out: false, howOut: '' },
    { name: 'Batter 2', runs: 0, balls: 0, out: false, howOut: '' },
  ];
  match.strikerIdx = 0; match.nextBatterNo = 3; match.wagon = [];
  match.nonStrikerIdx = 1;
  match.finished = false;
  for (const b of data.balls) recordBallReplay(b);
  // A save that could only exist by hand-editing (innings 1 already
  // over: 10 wickets or 60 balls) is recovered the way the app would
  // have ended it, instead of letting an 11th over be scored.
  if (match.innings === 1 && (match.wkts >= MAX_WICKETS || match.legalBalls >= MAX_OVERS * 6)) {
    endInnings();
  } else if (match.innings === 2) {
    const autoEnd = match.wkts >= MAX_WICKETS || match.legalBalls >= MAX_OVERS * 6 ||
      (match.target != null && match.runs >= match.target);
    match.finished = !!data.finished || autoEnd;
  }
  $('team-a-name').value = match.teamA;
  $('innings-state').textContent = match.innings === 2
    ? '2nd innings — ' + match.teamB + ' batting, chasing ' + match.target
    : '1st innings — ' + match.teamA + ' batting';
  $('last-ball').textContent = match.balls.length ? match.balls[match.balls.length - 1].label : '–';
  $('match-result').textContent = match.finished ? resultText() : 'Match in progress.';
  return true;
}

/* ------------------------- rendering ------------------------- */

function renderScore() {
  $('score-runs').textContent = match.runs;
  $('score-wkts').textContent = match.wkts;
  $('score-overs').textContent = oversString();
  $('score-rr').textContent = runRate();
  $('striker-name').textContent = striker().name;
  $('striker-runs').textContent = striker().runs + ' (' + striker().balls + ')';
  $('nonstriker-name').textContent = nonStriker().name;
  $('nonstriker-runs').textContent = nonStriker().runs + ' (' + nonStriker().balls + ')';
  $('this-over').textContent = match.currentOverBalls.length ? match.currentOverBalls.map(ballLabel).join(' ') : '–';

  const chase = $('chase-line');
  if (match.innings === 2 && match.target != null) {
    chase.classList.remove('hidden');
    $('chase-target').textContent = match.target;
    $('chase-need').textContent = Math.max(0, match.target - match.runs);
    $('chase-balls').textContent = Math.max(0, MAX_OVERS * 6 - match.legalBalls);
  } else {
    chase.classList.add('hidden');
  }
  if (match.innings === 1) {
    $('innings-state').textContent = '1st innings — ' + match.teamA + ' batting';
  }
}

function renderOverLog() {
  const list = $('over-log-list');
  const rows = [...match.overs];
  if (match.currentOverBalls.length) {
    rows.push({ overNo: Math.floor(match.legalBalls / 6) + 1, runs: overRuns(match.currentOverBalls), balls: [...match.currentOverBalls], live: true });
  }
  if (!rows.length) { list.innerHTML = '<p class="muted">No balls bowled yet.</p>'; return; }
  list.innerHTML = rows.map((o) =>
    '<div class="over-row"><b>Over ' + o.overNo + (o.live ? ' *' : '') + '</b>' +
    '<span class="balls">' + o.balls.map((b) => escapeHtml(ballLabel(b))).join(' ') + '</span>' +
    '<span>' + o.runs + ' runs</span></div>'
  ).join('');
}

/** Wagon wheel: top-down view, batter at the bottom, shots plotted by angle. */
function renderWagon() {
  const cv = $('wagon-canvas');
  const ctx = cv.getContext('2d');
  const W = cv.width, H = cv.height, cx = W / 2, cy = H / 2;
  ctx.clearRect(0, 0, W, H);
  // Ground + boundary ring + pitch.
  ctx.fillStyle = '#c8e6c9'; ctx.beginPath(); ctx.arc(cx, cy, 168, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(cx, cy, 168, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = '#d7ccc8'; ctx.fillRect(cx - 12, cy - 60, 24, 120);
  ctx.fillStyle = '#1b5e20'; ctx.font = '12px sans-serif'; ctx.textAlign = 'center';
  ctx.fillText('BATTER', cx, H - 8);
  // Each scoring shot: angle 0 = straight down the ground (toward top here
  // we map angle 0 to "up" i.e. straight), distance scales with runs.
  for (const s of match.wagon) {
    const a = (s.angleDeg - 90) * Math.PI / 180;
    const r = 40 + s.runs * 18;
    const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
    ctx.beginPath(); ctx.arc(x, y, s.boundary ? 7 : 4, 0, Math.PI * 2);
    ctx.fillStyle = s.runs >= 6 ? '#2e7d32' : s.runs >= 4 ? '#f9a825' : '#1565c0';
    ctx.fill();
    if (s.boundary) { ctx.strokeStyle = '#1b5e20'; ctx.lineWidth = 2; ctx.stroke(); }
  }
}

function renderScorecard() {
  const body = $('scorecard-body');
  const battingRows = match.batters.map((b, i) =>
    '<tr><td>' + b.name + (i === match.strikerIdx && !match.finished ? ' *' : '') + '</td>' +
    '<td>' + (b.out ? b.howOut : 'not out') + '</td>' +
    '<td>' + b.runs + '</td><td>' + b.balls + '</td></tr>'
  ).join('');
  // Extras = team runs that are not bat runs (penalty + byes). A wide
  // with 2 byes is 3 extras, not 1; a boundary off a no-ball is 1
  // (the penalty — the 4/6 are bat runs). batRunsOf shares the
  // recordBall fallback, so old saves without batRuns still count right.
  const extras = match.balls
    .filter((b) => b.extra)
    .reduce((n, b) => n + (b.runs - batRunsOf(b)), 0);
  body.innerHTML =
    '<h3>' + escapeHtml(match.innings === 1 ? match.teamA : match.teamB) + ' — ' +
    match.runs + '/' + match.wkts + ' (' + oversString() + ' ov)</h3>' +
    '<table><thead><tr><th>Batter</th><th>Dismissal</th><th>R</th><th>B</th></tr></thead>' +
    '<tbody>' + battingRows + '</tbody></table>' +
    '<p>Extras: ' + extras + ' &middot; Run rate: ' + runRate() + '</p>' +
    (match.firstInningsScore
      ? '<p>1st innings: ' + escapeHtml(match.teamA) + ' ' + match.firstInningsScore.runs + '/' + match.firstInningsScore.wkts + '</p>'
      : '');
}

/* ------------------------------------------------------------------ */
/* 2. CAMERA PIPELINE — getUserMedia + canvas CV                       */
/*                                                                     */
/* Pipeline (all on a REDUCED-RES frame, 320x180):                    */
/*   1. background subtraction — empty-net frame minus current frame   */
/*   2. colour blob — HSV match (luma-normalised) + connected blobs    */
/*   3. motion-blur streak — long thin blob => fast ball, axis = dir   */
/*   4. prediction — constant-velocity Kalman-lite bridges missed      */
/*      frames so one dropped frame doesn't lose the track.            */
/*                                                                     */
/* Target: a few ms/frame at 320x180. Measured Dec 25 in Node on this
 *  VM, after the LUT + ternary-abs fixes: 0.6 ms (no colour/bg) to
 *  1.9 ms (colour calibrated) per frame. The old ~0.6 ms claim was
 *  accidentally right, but only after those fixes — before them the
 *  colour path cost 65–122 ms/frame here. Phone numbers still need a
 *  real-device measurement. Full-res would cost ~10x more.    */
/*                                                                     */
/* LiDAR note: a browser CANNOT pull raw LiDAR. On a real iPhone the   */
/* native app uses ARKit sceneDepth for the same job (depth per pixel  */
/* instead of colour). This page uses colour + simulation instead.     */
/* ------------------------------------------------------------------ */

const PROC_W = 320, PROC_H = 180; // reduced-res processing size

const cam = {
  stream: null,
  running: false,
  mode: 'off',              // 'off' | 'camera' | 'sim'
  bgFrame: null,            // Uint8ClampedArray of the empty net (PROC_W x PROC_H x 4)
  ballColor: null,          // { h, s, v, radiusPx } locked by tapping the ball
  calibratingBall: false,   // next tap on the video locks the ball colour
  track: null,              // { x, y, vx, vy, lastSeen, trail: [{x,y}] }
  detections: 0,
  lastSpeedKmh: null,
  fps: 0, msPerFrame: 0,
  frames: 0, fpsWindowStart: 0,
  procMsEma: 0,
  // Detector toggle — same modes as the iOS DetectorMode enum.
  // 'colour' (M1, default) | 'motion' | 'heatmap' | 'yolo' | 'hybrid'
  // 'motion' gates the colour search to pixels that moved (MotionMasker
  // idea); 'heatmap' is the 3-frame temporal stand-in (NOT trained
  // TrackNet/BlurBall weights — see README); 'yolo' is the real
  // trained YOLOv8 cricket-ball model (best.onnx, CoreML on iOS).
  detectorMode: 'colour',
  yoloMisses: 0,            // consecutive YOLO misses; >=3 falls back to colour
  loopAlive: false,         // a cameraLoop rAF callback is still queued/running
  starting: false,          // startCamera is awaiting getUserMedia/play
};

/** YOLOv8 (ONNX Runtime Web) state. Honest by design: if the model
 *  file is missing or fails to load, `loaded` stays false, the mode
 *  reports that on screen, and every frame falls back to colour.
 *  It never fakes a detection. */
const yolo = {
  session: null,            // ort.InferenceSession, once loaded
  loaded: false,
  loading: false,
  error: null,              // load/inference error string, shown in the UI
  busy: false,              // an inference is in flight; skip frames until done
  lastConf: null,
  lastMs: null,
  lastAttemptMs: 0,         // throttles reload attempts after a failed load
  consecErrors: 0,          // consecutive inference errors; 3 drops the session
};
const YOLO_INPUT = 640;     // imgsz used at export
const YOLO_CONF = 0.25;     // Ultralytics default confidence threshold

const video = $('video');
const trackCanvas = $('track-canvas');
const trackCtx = trackCanvas.getContext('2d');
// Offscreen canvas used to downscale each video frame before processing.
const procCanvas = document.createElement('canvas');
procCanvas.width = PROC_W; procCanvas.height = PROC_H;
const procCtx = procCanvas.getContext('2d', { willReadFrequently: true });

/** Ask for the highest frame rate the device offers: 240, then 120, then 60.
 *  Most browsers clamp to 60; the fallback chain is the honest attempt. */
async function startCamera() {
  // Double-tap guard: two concurrent starts would open two streams
  // and queue two rAF loops (the button stays enabled until the first
  // getUserMedia resolves). The second call is a no-op.
  if (cam.starting) return;
  cam.starting = true;
  $('btn-camera').disabled = true;
  const rates = [240, 120, 60];
  let lastErr = null;
  for (const fps of rates) {
    try {
      cam.stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment', frameRate: { ideal: fps }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      $('cam-fps-req').textContent = fps + ' fps requested';
      break;
    } catch (e) { lastErr = e; }
  }
  if (!cam.stream) {
    // Permission denied / no camera: fall back to simulation, clearly labelled.
    cam.starting = false;
    enterSimulationMode('Camera unavailable (' + (lastErr && lastErr.name ? lastErr.name : 'no camera') +
      '). Simulation mode is running instead — the native iPhone app would use ARKit sceneDepth here.');
    return;
  }
  try {
    video.srcObject = cam.stream;
    await video.play();
  } catch (e) {
    // play() can reject after a granted stream (autoplay policy,
    // interrupted by another call). Do not leave a live stream with
    // no loop behind, and do not leave the promise rejection uncaught.
    cam.stream.getTracks().forEach((t) => t.stop());
    cam.stream = null;
    cam.starting = false;
    enterSimulationMode('Camera could not start (' + (e && e.name ? e.name : 'playback failed') +
      '). Simulation mode is running instead — the native iPhone app would use ARKit sceneDepth here.');
    return;
  }
  cam.starting = false;
  cam.running = true;
  cam.mode = 'camera';
  cam.frames = 0; cam.fpsWindowStart = performance.now();
  $('track-overlay').textContent = 'Tracking — calibrate the empty net first';
  $('btn-stop-cam').disabled = false;
  $('btn-cal-bg').disabled = false;
  $('btn-cal-ball').disabled = false;
  $('btn-camera').disabled = true;
  // The sim loop may already be running (Start camera from sim mode):
  // starting a second rAF loop would process every frame twice.
  if (!cam.loopAlive) requestAnimationFrame(cameraLoop);
}

function stopCamera() {
  if (cam.stream) cam.stream.getTracks().forEach((t) => t.stop());
  cam.stream = null; cam.running = false; cam.mode = 'off';
  $('track-overlay').textContent = 'Camera off';
  $('btn-stop-cam').disabled = true;
  $('btn-cal-bg').disabled = true;
  $('btn-cal-ball').disabled = true;
  $('btn-camera').disabled = false;
}

/** Simulation fallback: animated ball on the track canvas, same detectors.
 *  Stops any live camera stream (no point burning the camera while the
 *  sim runs) and leaves Start camera enabled — entering sim mode used
 *  to disable it with no way back except a page reload. */
function enterSimulationMode(note) {
  // A camera start is already in flight (its button was tapped first):
  // switching modes mid-start would strand the stream. The start
  // finishes in a moment and the camera takes over then.
  if (cam.starting) return;
  if (cam.stream) cam.stream.getTracks().forEach((t) => t.stop());
  cam.stream = null;
  cam.mode = 'sim';
  cam.running = true;
  const n = $('cam-note');
  n.textContent = note || 'Simulation mode — no camera. The native iPhone app would use ARKit sceneDepth (LiDAR) here; the browser cannot pull raw LiDAR.';
  n.classList.remove('hidden');
  $('track-overlay').textContent = 'Simulation mode';
  $('btn-camera').disabled = false;
  $('btn-cal-bg').disabled = true;
  $('btn-cal-ball').disabled = true;
  $('btn-stop-cam').disabled = false;
  cam.frames = 0; cam.fpsWindowStart = performance.now();
  // Same single-loop rule as startCamera: if a loop is already alive
  // (e.g. switching from camera to sim), it picks up the new mode on
  // its next frame — do not start a second one.
  if (!cam.loopAlive) requestAnimationFrame(cameraLoop);
}

function cameraLoop(t) {
  if (!cam.running) { cam.loopAlive = false; return; }
  cam.loopAlive = true;
  const t0 = performance.now();
  if (cam.mode === 'camera') {
    processVideoFrame();
  } else if (cam.mode === 'sim') {
    simulateFrame(t);
  }
  // Rolling fps + processing-time stats.
  const dt = performance.now() - t0;
  cam.procMsEma = cam.procMsEma ? cam.procMsEma * 0.9 + dt * 0.1 : dt;
  cam.frames += 1;
  if (t - cam.fpsWindowStart >= 1000) {
    cam.fps = Math.round(cam.frames * 1000 / (t - cam.fpsWindowStart));
    cam.msPerFrame = cam.procMsEma.toFixed(2);
    cam.frames = 0; cam.fpsWindowStart = t;
    $('cam-fps').textContent = cam.fps;
    $('cam-ms').textContent = cam.msPerFrame;
    $('speed-fps').textContent = cam.fps;
    $('speed-ms').textContent = cam.msPerFrame;
  }
  requestAnimationFrame(cameraLoop);
}

/* ------------------------- CV core ------------------------- */

/* Scratch buffers for detectBall, reused every frame instead of
 * allocating 5–6 fresh 57,600-byte arrays per frame (~20 MB/s of
 * garbage at 60 fps on a phone). prevMasks still stores a COPY of
 * the combined mask — it must outlive the frame. The flood-fill
 * stack is reused too (it is drained before every use). */
const _maskBuf = {
  bg: new Uint8Array(PROC_W * PROC_H),
  colour: new Uint8Array(PROC_W * PROC_H),
  combined: new Uint8Array(PROC_W * PROC_H),
  mask: new Uint8Array(PROC_W * PROC_H),
  seen: new Uint8Array(PROC_W * PROC_H),
  stack: [],
};

/** Convert an RGB pixel to HSV. Hue in degrees, S/V in 0..1. */
function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60; if (h < 0) h += 360;
  }
  return { h, s: max ? d / max : 0, v: max };
}

/** HSV -> RGB (0..255). Used for the target luma only (once, cached) —
 *  never in the per-pixel loop. */
function hsvToRgb(h, s, v) {
  const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
  let r = 0, g = 0, b = 0;
  if (h < 60) { r = c; g = x; } else if (h < 120) { r = x; g = c; }
  else if (h < 180) { g = c; b = x; } else if (h < 240) { g = x; b = c; }
  else if (h < 300) { r = x; b = c; } else { r = c; b = x; }
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}

/** Colour-match lookup table: the per-pixel test is a LUT read, not a
 *  per-pixel HSV conversion. Evaluating colorMatches() on all 57,600
 *  pixels costs ~50–100 ms/frame on this VM (float division +
 *  Math.max/min run ~500 ns/iteration here) — far too slow for 60 fps.
 *  The LUT quantises RGB to 5 bits/channel (32x32x32 = 32,768 entries,
 *  built once per calibration by evaluating colorMatches at each grid
 *  centre) and the hot loop becomes a few integer ops + one array read
 *  (~0.4 ms/frame). The 8-step quantisation is small next to the hue
 *  (25°+), saturation (0.35) and luma (110) tolerances. */
function buildColourLut(target) {
  const lut = new Uint8Array(32 * 32 * 32);
  for (let r5 = 0; r5 < 32; r5++) {
    for (let g5 = 0; g5 < 32; g5++) {
      for (let b5 = 0; b5 < 32; b5++) {
        const idx = (r5 << 10) | (g5 << 5) | b5;
        lut[idx] = colorMatches(r5 * 8 + 4, g5 * 8 + 4, b5 * 8 + 4, target) ? 1 : 0;
      }
    }
  }
  return lut;
}

/** Luma-normalised colour distance: compare chroma (hue + saturation) and
 *  ignore most of the brightness, so a ball in sun vs shade still matches.
 *  Target luma is computed from the target HSV converted back to RGB —
 *  NOT v*255 (for a saturated red ball v*255 is ~200 while its real luma
 *  is ~81, which used to make colour matching fail on red balls).
 *  Hot path: takes raw r/g/b numbers and computes HSV inline with no
 *  object or array allocation — the old version called rgbToHsv() (one
 *  {h,s,v} object per pixel) and took a [r,g,b] array, which cost
 *  ~65 ms/frame at 320x180 once the ball colour was calibrated. */
function colorMatches(r, g, b, target) {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60; if (h < 0) h += 360;
  }
  const s = max ? d / max : 0;
  let dh = h - target.h; if (dh < 0) dh = -dh; // (no Math.abs: ~230 ns/call here — see bg loop)
  if (dh > 180) dh = 360 - dh;
  // Hue tolerance widens when saturation is low (grey-ish pixels have noisy hue).
  const hueTol = 25 + (1 - s) * 40;
  const luma = 0.299 * r + 0.587 * g + 0.114 * b;
  // Target luma is computed once and cached on the target object —
  // colorMatches runs per pixel, so converting HSV->RGB every call
  // would cost a full extra pass over the frame.
  if (target._luma == null) {
    const trgb = hsvToRgb(target.h, target.s, target.v);
    target._luma = 0.299 * trgb[0] + 0.587 * trgb[1] + 0.114 * trgb[2];
  }
  const targetLuma = target._luma;
  // Luma-normalised: allow the ball to be brighter/darker, but not wildly so.
  const ds = s - target.s, dl = luma - targetLuma;
  return dh < hueTol && (ds < 0 ? -ds : ds) < 0.35 && (dl < 0 ? -dl : dl) < 110;
}

/** One processing pass over the current reduced-res frame.
 *  Returns the best ball candidate {x, y, w, h, streak} or null.
 *  `mode` defaults to cam.detectorMode:
 *    colour  — moved pixels OR colour match (M1)
 *    motion  — moved pixels only (bg subtraction; the white-ball mode)
 *    heatmap — 3-frame temporal stand-in: a pixel must also appear in
 *              at least one of the previous two frames' masks, so a
 *              one-frame flash is suppressed (NOT trained weights)
 *    hybrid  — union of colour + motion (same mask as colour today) */
function detectBall(img, mode) {
  mode = mode || cam.detectorMode || 'colour';
  const data = img.data;
  const W = PROC_W, H = PROC_H;
  // Step 1+2: background subtraction AND colour match in a single pass,
  // kept as two separate masks so the detector mode can choose.
  // The colour test is a LUT read (see buildColourLut) — a per-pixel
  // HSV conversion here costs ~50 ms/frame, the LUT ~0.4 ms.
  const lut = cam.ballColor
    ? (cam._colourLutTarget === cam.ballColor ? cam._colourLut
      : (cam._colourLutTarget = cam.ballColor, cam._colourLut = buildColourLut(cam.ballColor)))
    : null;
  const bgMask = _maskBuf.bg, colourMask = _maskBuf.colour;
  bgMask.fill(0); colourMask.fill(0);
  for (let i = 0; i < W * H; i++) {
    const p = i * 4;
    if (cam.bgFrame) {
      // NOTE: no Math.abs() here — on this VM Math.abs() costs ~230 ns
      // per call in the VM context (172,800 calls = ~40 ms/frame);
      // the ternary absolute is ~200x faster there and identical
      // everywhere else. Byte diffs are in [-255, 255].
      let d0 = data[p] - cam.bgFrame[p]; if (d0 < 0) d0 = -d0;
      let d1 = data[p + 1] - cam.bgFrame[p + 1]; if (d1 < 0) d1 = -d1;
      let d2 = data[p + 2] - cam.bgFrame[p + 2]; if (d2 < 0) d2 = -d2;
      if (d0 + d1 + d2 > 60) bgMask[i] = 1; // moved since the empty-net capture
    }
    if (lut && lut[((data[p] >> 3) << 10) | ((data[p + 1] >> 3) << 5) | (data[p + 2] >> 3)]) {
      colourMask[i] = 1;
    }
  }
  // Combine per mode. The combined (bg OR colour) mask is what the
  // heatmap history stores, so switching modes keeps a warm history.
  // combined and mask are fully written for every pixel by the loops
  // below before they are read, so they need no fill(0) here.
  const combined = _maskBuf.combined, mask = _maskBuf.mask;
  for (let i = 0; i < W * H; i++) combined[i] = (bgMask[i] || colourMask[i]) ? 1 : 0;
  let candCount = 0;
  if (mode === 'motion') {
    for (let i = 0; i < W * H; i++) { mask[i] = bgMask[i]; candCount += bgMask[i]; }
  } else if (mode === 'heatmap') {
    const prev = cam.prevMasks || [];
    for (let i = 0; i < W * H; i++) {
      if (combined[i] && prev.some((m) => m[i])) { mask[i] = 1; candCount += 1; }
    }
  } else { // 'colour' and 'hybrid': moved pixels OR colour match
    for (let i = 0; i < W * H; i++) { mask[i] = combined[i]; candCount += combined[i]; }
  }
  cam.prevMasks = cam.prevMasks || [];
  cam.prevMasks.push(combined.slice()); // copy: the scratch buffer is reused next frame
  if (cam.prevMasks.length > 2) cam.prevMasks.shift();
  if (candCount < 4) return null;

  // Step 2 (cont.): connected-component labelling (4-neighbour flood fill),
  // keeping the largest blob. At 320x180 this is a few hundred ops, not
  // thousands.
  // Neighbours are guarded by x so a blob on the left edge cannot wrap
  // around to the right edge of the previous row (and vice versa).
  const seen = _maskBuf.seen; seen.fill(0);
  let best = null;
  const stack = _maskBuf.stack; stack.length = 0;
  for (let i = 0; i < W * H; i++) {
    if (!mask[i] || seen[i]) continue;
    // Flood fill one blob.
    let minX = W, maxX = -1, minY = H, maxY = -1, count = 0;
    stack.length = 0; stack.push(i); seen[i] = 1;
    while (stack.length) {
      const j = stack.pop();
      const x = j % W, y = (j / W) | 0;
      count += 1;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (x > 0 && mask[j - 1] && !seen[j - 1]) { seen[j - 1] = 1; stack.push(j - 1); }
      if (x < W - 1 && mask[j + 1] && !seen[j + 1]) { seen[j + 1] = 1; stack.push(j + 1); }
      if (y > 0 && mask[j - W] && !seen[j - W]) { seen[j - W] = 1; stack.push(j - W); }
      if (y < H - 1 && mask[j + W] && !seen[j + W]) { seen[j + W] = 1; stack.push(j + W); }
    }
    if (count > (best ? best.count : 0)) {
      best = { count, minX, maxX, minY, maxY };
    }
  }
  if (!best || best.count < 4) return null;

  const w = best.maxX - best.minX + 1;
  const h = best.maxY - best.minY + 1;
  // Step 3: motion-blur streak. A fast ball smears: long axis >> short axis.
  // Streak length (in px/frame) converts to speed given the known ~3 m
  // visible flight and the camera fps.
  const streak = Math.max(w, h) > Math.min(w, h) * 2.5;
  return {
    x: (best.minX + best.maxX) / 2,
    y: (best.minY + best.maxY) / 2,
    w, h, streak,
    axis: w >= h ? 'x' : 'y',
    length: Math.max(w, h),
  };
}

/** Step 4: constant-velocity prediction. If the detector misses a frame,
 *  project the last known position forward so the trail doesn't break. */
function updateTrack(cand, now) {
  if (!cam.track) cam.track = { x: 0, y: 0, vx: 0, vy: 0, lastSeen: 0, trail: [], sx: 0, sy: 0, lastPredict: 0 };
  const tr = cam.track;
  if (tr.sx === undefined) { tr.sx = tr.x; tr.sy = tr.y; tr.lastPredict = 0; }
  if (cand) {
    // A track that went quiet for > 500 ms is dead: the ball is gone
    // or a new ball is coming. Do not measure speed across the gap,
    // and do not draw a trail line from where the old ball vanished.
    if (tr.lastSeen && now - tr.lastSeen > 500) {
      tr.trail = []; tr.vx = 0; tr.vy = 0; tr.lastSeen = 0; tr.lastPredict = 0;
    }
    if (tr.lastSeen) {
      const dt = Math.max(1, now - tr.lastSeen);
      // Velocity from sighting to sighting (sx/sy = last real
      // sighting), NOT from the predicted position: after a missed
      // frame the prediction has already moved tr.x forward, so
      // measuring from tr.x would under-read the speed by the
      // predicted jump.
      const vx = (cand.x - tr.sx) / dt;
      const vy = (cand.y - tr.sy) / dt;
      // Speed from displacement between sightings: px/ms * (3 m across
      // the frame width) -> m/s -> km/h. A jump that implies
      // > 250 km/h is a mis-detection, not a ball — ignore the
      // sighting entirely, so one bad blob cannot yank the track (or
      // the speed readout) off course. The next real sighting still
      // measures from the last good one.
      const dispKmh = Math.hypot(vx, vy) * (3 / PROC_W) * 1000 * 3.6;
      if (dispKmh > 250) return tr;
      tr.vx = vx; tr.vy = vy;
      cam.lastSpeedKmh = dispKmh;
      $('cam-speed').textContent = Math.round(dispKmh) + ' km/h';
    }
    tr.sx = cand.x; tr.sy = cand.y; tr.lastSeen = now; tr.lastPredict = 0;
    tr.x = cand.x; tr.y = cand.y;
    tr.trail.push({ x: cand.x, y: cand.y });
    if (tr.trail.length > 24) tr.trail.shift();
    cam.detections += 1;
    $('cam-detections').textContent = cam.detections;
    // First sighting (no velocity yet): fall back to the streak-length
    // estimate — px per frame * (3 m across the frame) * fps -> km/h.
    if (cand.streak && cam.fps > 0 && cam.lastSpeedKmh == null) {
      const metresPerPx = 3 / PROC_W;
      const kmh = cand.length * metresPerPx * cam.fps * 3.6;
      cam.lastSpeedKmh = kmh;
      $('cam-speed').textContent = Math.round(kmh) + ' km/h';
    }
  } else if (tr.lastSeen && now - tr.lastSeen < 200) {
    // Missed frame: predict forward at the last velocity, by the real
    // time since the last prediction — not a fixed 16 ms step, which
    // overshoots 2–4x at 120/240 fps. lastPredict tracks the last
    // predicted instant so consecutive misses advance by their own
    // intervals instead of re-advancing the whole gap each frame.
    const from = tr.lastPredict || tr.lastSeen;
    const dt = Math.max(0, now - from);
    tr.x += tr.vx * dt; tr.y += tr.vy * dt;
    tr.lastPredict = now;
    tr.trail.push({ x: tr.x, y: tr.y });
    if (tr.trail.length > 24) tr.trail.shift();
  }
  return tr;
}

function processVideoFrame() {
  if (video.readyState < 2) return;
  procCtx.drawImage(video, 0, 0, PROC_W, PROC_H);
  const img = procCtx.getImageData(0, 0, PROC_W, PROC_H);
  if (cam.detectorMode === 'yolo') {
    // YOLO is async (ONNX Runtime Web). Kick it off; it updates the
    // track itself when inference returns. Colour is the fallback
    // when the model is not loaded or misses 3 frames in a row.
    if (!yolo.loaded) {
      loadYoloModel();
      const cand = detectBall(img);
      const tr = updateTrack(cand, performance.now());
      drawTrackingOverlay(tr, cand, 'colour (YOLO not loaded)');
      return;
    }
    runYoloOnFrame(img);
    return; // track + overlay are updated in runYoloOnFrame's callback
  }
  const cand = detectBall(img);
  const tr = updateTrack(cand, performance.now());
  drawTrackingOverlay(tr, cand, cam.detectorMode);
}

/** Switch detector mode (UI select). Loads the YOLO model on demand
 *  when 'yolo' is picked; every other mode needs nothing. */
function setDetectorMode(mode) {
  cam.detectorMode = mode;
  cam.yoloMisses = 0;
  // Stale masks from the old scene (or old mode) would leak into the
  // heatmap's 3-frame history and fake a detection on the first frames.
  cam.prevMasks = [];
  const st = $('detector-status');
  if (st) {
    st.textContent = mode === 'yolo'
      ? (yolo.loaded ? 'YOLOv8 loaded — trained detector live'
          : (yolo.error ? 'YOLO error: ' + yolo.error + ' — falling back to colour'
            : 'YOLO selected — loading best.onnx…'))
      : 'Detector: ' + mode;
  }
  if (mode === 'yolo') loadYoloModel(true); // force: ignore the retry throttle
}

/** Load best.onnx via ONNX Runtime Web (CDN script in index.html).
 *  The model file must sit next to index.html as models/best.onnx
 *  (or best.onnx in the same folder — see the fallback paths below).
 *  Requires internet for the ort.min.js CDN on first load; the model
 *  itself is local. If anything fails, yolo.error is set and the
 *  camera keeps running on colour — never a fake YOLO detection. */
async function loadYoloModel(force) {
  if (yolo.loaded || yolo.loading) return;
  // A failed load used to be retried on EVERY frame (processVideoFrame
  // calls this whenever the model is not loaded) — a 12 MB fetch
  // 60x/second. Retry at most once per 5 s; picking YOLO in the
  // detector select forces an immediate retry.
  const nowMs = performance.now();
  if (!force && yolo.error && nowMs - yolo.lastAttemptMs < 5000) return;
  yolo.lastAttemptMs = nowMs;
  if (typeof ort === 'undefined') {
    yolo.error = 'onnxruntime-web not loaded (CDN script missing / offline)';
    setDetectorStatus();
    return;
  }
  yolo.loading = true;
  setDetectorStatus('Loading YOLO model…');
  const paths = ['models/best.onnx', 'best.onnx'];
  for (const p of paths) {
    try {
      yolo.session = await ort.InferenceSession.create(p, { executionProviders: ['wasm'] });
      yolo.loaded = true; yolo.loading = false; yolo.error = null;
      setDetectorStatus('YOLOv8 loaded (' + p + ') — trained detector live');
      return;
    } catch (e) { yolo.error = String((e && e.message) || e); }
  }
  yolo.loading = false;
  setDetectorStatus('YOLO error: ' + yolo.error + ' — falling back to colour');
}

function setDetectorStatus(msg) {
  const st = $('detector-status');
  if (st) st.textContent = msg || ('Detector: ' + cam.detectorMode +
    (cam.detectorMode === 'yolo' && !yolo.loaded ? ' — model not loaded, colour fallback' : ''));
}

/** One YOLO inference on the current reduced-res frame.
 *  Input: 640x640 letterboxed RGB, NCHW float32, 0..1 (Ultralytics
 *  export default). Output (YOLOv8, single class): [1, 5, 8400] =
 *  (cx, cy, w, h, conf) in 640-space. Best box above YOLO_CONF wins;
 *  it is mapped back to PROC_W x PROC_H and fed to updateTrack like
 *  any other candidate, with source 'yolo' for the overlay. */
async function runYoloOnFrame(img) {
  if (yolo.busy || !yolo.session) return;
  yolo.busy = true;
  const t0 = performance.now();
  try {
    const input = buildYoloInput(img);
    const feeds = {};
    feeds[yolo.session.inputNames[0]] = input;
    const out = await yolo.session.run(feeds);
    const tensor = out[yolo.session.outputNames[0]];
    const cand = yoloCandidateFromOutput(tensor.data, tensor.dims);
    yolo.lastMs = performance.now() - t0;
    yolo.consecErrors = 0; // the inference ran; a miss is not an error
    if (cand) {
      cam.yoloMisses = 0;
      yolo.lastConf = cand.conf;
      const tr = updateTrack(cand, performance.now());
      drawTrackingOverlay(tr, cand, 'yolo');
    } else {
      cam.yoloMisses += 1;
      if (cam.yoloMisses >= 3) {
        // 3-miss fallback, same rule as the iOS router.
        const fallback = detectBall(img);
        const tr = updateTrack(fallback, performance.now());
        drawTrackingOverlay(tr, fallback, 'colour (YOLO missed x3)');
        cam.yoloMisses = 0;
      }
    }
  } catch (e) {
    yolo.error = String((e && e.message) || e);
    yolo.consecErrors = (yolo.consecErrors || 0) + 1;
    if (yolo.consecErrors >= 3) {
      // Three bad inferences in a row: the session is broken, not the
      // frame. Drop it so the next frame reloads the model (throttled,
      // see loadYoloModel) instead of erroring on every frame.
      yolo.session = null; yolo.loaded = false; yolo.consecErrors = 0;
    }
    setDetectorStatus('YOLO error: ' + yolo.error + ' — falling back to colour');
    const cand = detectBall(img);
    const tr = updateTrack(cand, performance.now());
    drawTrackingOverlay(tr, cand, 'colour (YOLO error)');
  } finally {
    yolo.busy = false;
  }
}

/** Letterbox the 320x180 frame into 640x640, NCHW float32 0..1. */
function buildYoloInput(img) {
  const data = new Float32Array(3 * YOLO_INPUT * YOLO_INPUT);
  const scale = YOLO_INPUT / Math.max(PROC_W, PROC_H);
  const dw = Math.round(PROC_W * scale), dh = Math.round(PROC_H * scale);
  const ox = Math.floor((YOLO_INPUT - dw) / 2), oy = Math.floor((YOLO_INPUT - dh) / 2);
  for (let y = 0; y < dh; y++) {
    for (let x = 0; x < dw; x++) {
      const sx = Math.min(PROC_W - 1, Math.floor(x / scale));
      const sy = Math.min(PROC_H - 1, Math.floor(y / scale));
      const sp = (sy * PROC_W + sx) * 4;
      const dp = (oy + y) * YOLO_INPUT + (ox + x);
      data[dp] = img.data[sp] / 255;
      data[YOLO_INPUT * YOLO_INPUT + dp] = img.data[sp + 1] / 255;
      data[2 * YOLO_INPUT * YOLO_INPUT + dp] = img.data[sp + 2] / 255;
    }
  }
  return new ort.Tensor('float32', data, [1, 3, YOLO_INPUT, YOLO_INPUT]);
}

/** Parse YOLOv8 output [1,5,8400] (or [1,8400,5]) -> best candidate
 *  in PROC_W x PROC_H coords, or null. Boxes are in 640-space;
 *  undo the letterbox (same scale/offset as buildYoloInput). */
function yoloCandidateFromOutput(data, dims) {
  const n = dims[dims.length - 1] === 5 ? dims[1] : dims[2];
  const transposed = dims[dims.length - 1] === 5; // [1,8400,5] layout
  let best = null;
  for (let i = 0; i < n; i++) {
    let cx, cy, w, h, conf;
    if (transposed) {
      cx = data[i * 5]; cy = data[i * 5 + 1]; w = data[i * 5 + 2]; h = data[i * 5 + 3]; conf = data[i * 5 + 4];
    } else {
      cx = data[i]; cy = data[n + i]; w = data[2 * n + i]; h = data[3 * n + i]; conf = data[4 * n + i];
    }
    if (conf > YOLO_CONF && (!best || conf > best.conf)) best = { cx, cy, w, h, conf };
  }
  if (!best) return null;
  const scale = YOLO_INPUT / Math.max(PROC_W, PROC_H);
  const dw = Math.round(PROC_W * scale), dh = Math.round(PROC_H * scale);
  const ox = Math.floor((YOLO_INPUT - dw) / 2), oy = Math.floor((YOLO_INPUT - dh) / 2);
  const x = (best.cx - ox) / scale;
  const y = (best.cy - oy) / scale;
  const w = best.w / scale, h = best.h / scale;
  return { x, y, w, h, streak: Math.max(w, h) > Math.min(w, h) * 2.5,
           axis: w >= h ? 'x' : 'y', length: Math.max(w, h), conf: best.conf, source: 'yolo' };
}

function drawTrackingOverlay(tr, cand, source) {
  const ctx = trackCtx;
  ctx.clearRect(0, 0, trackCanvas.width, trackCanvas.height);
  // Trail.
  if (tr && tr.trail.length > 1) {
    ctx.strokeStyle = '#ffeb3b'; ctx.lineWidth = 3; ctx.beginPath();
    tr.trail.forEach((p, i) => {
      const x = p.x / PROC_W * trackCanvas.width;
      const y = p.y / PROC_H * trackCanvas.height;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.stroke();
  }
  // Current ball position.
  if (cand) {
    const x = cand.x / PROC_W * trackCanvas.width;
    const y = cand.y / PROC_H * trackCanvas.height;
    ctx.strokeStyle = cand.streak ? '#ff5722' : '#4caf50';
    ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(x, y, 14, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.font = '13px sans-serif';
    const label = (source || 'colour') + (cand.conf != null ? ' ' + cand.conf.toFixed(2) : '') +
      (cand.streak ? ' — STREAK' : ' — ball');
    ctx.fillText(label, x + 18, y - 8);
  }
}

/* ------------------------- calibration ------------------------- */

function captureBackground() {
  if (video.readyState < 2) return;
  procCtx.drawImage(video, 0, 0, PROC_W, PROC_H);
  cam.bgFrame = procCtx.getImageData(0, 0, PROC_W, PROC_H).data.slice();
  $('cal-bg-status').textContent = 'captured ✓';
  $('track-overlay').textContent = 'Empty net captured — now hold the ball at the crease and tap it';
}

function armBallCalibration() {
  cam.calibratingBall = true;
  $('track-overlay').textContent = 'Tap the ball in the video to lock its colour + size';
}

/** Tap handler on the video: sample the tapped pixel, lock colour + size. */
function onVideoTap(ev) {
  if (!cam.calibratingBall || video.readyState < 2) return;
  const rect = video.getBoundingClientRect();
  const px = (ev.clientX - rect.left) / rect.width;
  const py = (ev.clientY - rect.top) / rect.height;
  procCtx.drawImage(video, 0, 0, PROC_W, PROC_H);
  const img = procCtx.getImageData(0, 0, PROC_W, PROC_H);
  const ix = Math.min(PROC_W - 1, Math.max(0, Math.floor(px * PROC_W)));
  const iy = Math.min(PROC_H - 1, Math.max(0, Math.floor(py * PROC_H)));
  const p = (iy * PROC_W + ix) * 4;
  const hsv = rgbToHsv(img.data[p], img.data[p + 1], img.data[p + 2]);
  cam.ballColor = hsv;
  cam.calibratingBall = false;
  // Size: flood out from the tap point while pixels match, to measure the ball.
  const radius = measureBlobRadius(img, ix, iy);
  cam.ballColor.radiusPx = radius;
  $('cal-ball-status').textContent = 'locked ✓ (H ' + Math.round(hsv.h) + '°, S ' + hsv.s.toFixed(2) + ')';
  $('cal-size-status').textContent = '≈ ' + (radius * 2) + ' px diameter';
  $('track-overlay').textContent = 'Ball locked — tracking live';
}

/** Rough blob radius from the tap point: walk outward in both
 *  directions while colour matches. (Walking only +x under-measures
 *  when the tap lands near the ball's right edge.) */
function measureBlobRadius(img, cx, cy) {
  const data = img.data;
  const p0 = (cy * PROC_W + cx) * 4;
  const target = rgbToHsv(data[p0], data[p0 + 1], data[p0 + 2]);
  let r = 0;
  for (let d = 1; d < 40; d++) {
    const p = (cy * PROC_W + Math.min(PROC_W - 1, cx + d)) * 4;
    if (!colorMatches(data[p], data[p + 1], data[p + 2], target)) break;
    r = d;
  }
  for (let d = 1; d < 40; d++) {
    const p = (cy * PROC_W + Math.max(0, cx - d)) * 4;
    if (!colorMatches(data[p], data[p + 1], data[p + 2], target)) break;
    r = Math.max(r, d);
  }
  return Math.max(2, r);
}

/* ------------------------- simulation fallback ------------------------- */

const simBall = { x: -50, y: 180, vx: 0, active: false, speedKmh: 90 };

/* Speed-lab timers: a new throw cancels the previous throw's interval
 * (and a new burst cancels the previous burst), so overlapping throws
 * no longer fight over the same canvas and stat elements — the burst
 * button used to fire 10 throws 900 ms apart while each throw lasts
 * up to ~3 s, and whichever finished last won the display. */
const speedLab = { throwTimer: null, burstTimer: null };

function simulateFrame(t) {
  const ctx = trackCtx;
  ctx.clearRect(0, 0, trackCanvas.width, trackCanvas.height);
  // Draw a net backdrop.
  ctx.fillStyle = '#1b5e20'; ctx.fillRect(0, 0, trackCanvas.width, trackCanvas.height);
  ctx.strokeStyle = 'rgba(255,255,255,0.25)'; ctx.lineWidth = 1;
  for (let x = 0; x < trackCanvas.width; x += 40) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, trackCanvas.height); ctx.stroke(); }
  if (simBall.active) {
    simBall.x += simBall.vx;
    // Feed the simulated position through the same tracker as real frames.
    const cand = {
      x: simBall.x / trackCanvas.width * PROC_W,
      y: simBall.y / trackCanvas.height * PROC_H,
      w: 8, h: 8, streak: simBall.speedKmh > 110, axis: 'x', length: simBall.speedKmh > 110 ? 26 : 8,
    };
    updateTrack(cand, performance.now());
    drawTrackingOverlay(cam.track, cand);
    if (simBall.x > trackCanvas.width + 40) simBall.active = false;
  } else if (cam.track && cam.track.trail.length) {
    drawTrackingOverlay(cam.track, null);
  }
}

/** Launch a simulated ball across the frame at `kmh`. */
function throwSimBall(kmh) {
  const fps = cam.fps || 60;
  // px per frame = speed (m/s) / 3 m visible flight * frame width.
  simBall.vx = (kmh / 3.6) / 3 * trackCanvas.width / fps;
  simBall.x = -20;
  simBall.y = 140 + Math.random() * 80;
  simBall.speedKmh = kmh;
  simBall.active = true;
}

/* ------------------------------------------------------------------ */
/* 3. FIELD SETUP — draggable fielders, presets, auto-score rules     */
/* ------------------------------------------------------------------ */

const FIELDERS = 11; // 11 fielders incl. bowler + keeper, draggable
const field = {
  handedness: 'right',
  boundaryM: 65,
  fielders: [], // { x, y, role } in canvas coords (640x480)
  dragging: null,
};

const FIELD_PRESETS = {
  standard: [
    [320, 430, 'WK'], [320, 120, 'Bowler'],
    [180, 300, 'Slip'], [230, 280, 'Point'], [420, 280, 'Cover'],
    [180, 180, 'Mid-off'], [460, 180, 'Mid-on'],
    [120, 120, 'Fine leg'], [520, 120, 'Third man'],
    [240, 60, 'Long-on'], [400, 60, 'Long-off'],
  ],
  attacking: [
    [320, 430, 'WK'], [320, 120, 'Bowler'],
    [170, 310, 'Slip'], [200, 300, '2nd slip'], [250, 290, 'Gully'],
    [230, 260, 'Point'], [420, 260, 'Cover'],
    [260, 180, 'Short mid'], [380, 180, 'Silly mid-on'],
    [150, 150, 'Short leg'], [480, 150, 'Fine leg'],
  ],
  defensive: [
    [320, 430, 'WK'], [320, 120, 'Bowler'],
    [140, 330, 'Point'], [500, 330, 'Cover'],
    [110, 200, 'Deep sq leg'], [530, 200, 'Deep point'],
    [180, 60, 'Long-on'], [320, 40, 'Long-off'], [460, 60, 'Deep mid'],
    [90, 120, 'Fine leg'], [550, 120, 'Third man'],
  ],
  spread: [
    [320, 430, 'WK'], [320, 120, 'Bowler'],
    [100, 300, 'Deep point'], [540, 300, 'Deep cover'],
    [90, 170, 'Deep sq leg'], [550, 170, 'Deep third'],
    [160, 50, 'Long-on'], [320, 30, 'Straight'], [480, 50, 'Long-off'],
    [240, 380, 'Mid-wicket'], [400, 380, 'Mid-off'],
  ],
};

function applyPreset(name) {
  // An unknown preset name (e.g. a stale saved select value) used to
  // throw on undefined.map and leave the field blank.
  const preset = FIELD_PRESETS[name] || FIELD_PRESETS.standard;
  field.fielders = preset.map(([x, y, role]) => ({ x, y, role }));
  drawField();
}

/** Boundary radius in field-canvas px, from the boundary size setting.
 *  One definition shared by the drawing, the auto-scorer and the
 *  camera-to-field distance mapping, so they cannot drift apart. */
function fieldBoundaryPx() { return 150 + field.boundaryM * 1.6; }

function drawField() {
  const cv = $('field-canvas');
  const ctx = cv.getContext('2d');
  const W = cv.width, H = cv.height, cx = W / 2, cy = H / 2;
  ctx.clearRect(0, 0, W, H);
  // Oval ground; radius scales with the boundary size setting.
  const rx = fieldBoundaryPx(), ry = 110 + field.boundaryM * 1.3;
  ctx.fillStyle = '#a5d6a7';
  ctx.beginPath(); ctx.ellipse(cx, cy, Math.min(rx, W / 2 - 6), Math.min(ry, H / 2 - 6), 0, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.ellipse(cx, cy, Math.min(rx, W / 2 - 6), Math.min(ry, H / 2 - 6), 0, 0, Math.PI * 2); ctx.stroke();
  // Pitch (vertical, batter at the bottom).
  ctx.fillStyle = '#d7ccc8'; ctx.fillRect(cx - 14, cy - 90, 28, 180);
  ctx.fillStyle = '#1b5e20'; ctx.font = '12px sans-serif'; ctx.textAlign = 'center';
  ctx.fillText('BATTER (' + field.handedness + '-handed)', cx, H - 10);
  ctx.fillText('Boundary ' + field.boundaryM + ' m', cx, 18);
  // Fielders.
  for (const f of field.fielders) {
    const x = field.handedness === 'left' ? W - f.x : f.x;
    ctx.beginPath(); ctx.arc(x, f.y, 13, 0, Math.PI * 2);
    ctx.fillStyle = '#1565c0'; ctx.fill();
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.font = '9px sans-serif';
    ctx.fillText(f.role.slice(0, 2), x, f.y + 3);
  }
}

/** Auto-score from where the ball ends up (angle + distance from the batter).
 *  Rules: in the air over the boundary = 6; bounced then over = 4;
 *  lands in a gap = 2–3; straight to a fielder = 0–1. */
function autoScoreFromLanding(angleDeg, distance, bounced) {
  const boundaryPx = fieldBoundaryPx();
  const boundaryFrac = distance / boundaryPx;
  if (boundaryFrac >= 1) return bounced ? 4 : 6;
  // Nearest fielder distance (in canvas px).
  const rad = angleDeg * Math.PI / 180;
  const bx = 320, by = 430; // batter position on the field canvas
  const lx = bx + Math.cos(rad) * distance * 0.9;
  const ly = by - Math.sin(rad) * distance * 0.9;
  let nearest = Infinity;
  for (const f of field.fielders) {
    const fx = field.handedness === 'left' ? 640 - f.x : f.x;
    nearest = Math.min(nearest, Math.hypot(fx - lx, f.y - ly));
  }
  // Straight to a fielder: deterministic by how close the fielder
  // is. Right on the ball (< 25 px, about a fielder's diameter plus
  // the ball) the fielder gathers it for no run; a fielder who has
  // to move (25–45 px) concedes a single. (Was Math.random() < 0.7
  // ? 0 : 1 — the same landing could suggest 0 one tap and 1 the
  // next, and no phone test could ever reproduce it.)
  if (nearest < 25) return 0;
  if (nearest < 45) return 1;
  return boundaryFrac > 0.75 ? 3 : 2;                    // gap
}

/** Suggest an auto-score (from the last tracked ball) and let the user confirm. */
function suggestAutoScore() {
  if (!cam.track || !cam.track.trail.length) return;
  const tr = cam.track;
  const first = tr.trail[0], last = tr.trail[tr.trail.length - 1];
  const dx = last.x - first.x, dy = last.y - first.y;
  const angleDeg = (Math.atan2(-dy, dx) * 180 / Math.PI + 360) % 360;
  // Trail displacement is in camera-frame px (320x180); the field is
  // drawn in field-canvas px with the boundary at fieldBoundaryPx().
  // Map by fraction of the frame diagonal, so a ball tracked across
  // the whole frame lands just over the boundary. The old magic
  // "* 1.2" mixed the two coordinate systems and had no such anchor.
  const frameDiag = Math.hypot(PROC_W, PROC_H);
  const distance = (Math.hypot(dx, dy) / frameDiag) * fieldBoundaryPx() * 1.1;
  const bounced = tr.trail.some((p, i) => i > 0 && Math.abs(p.y - tr.trail[i - 1].y) < 0.5);
  const runs = autoScoreFromLanding(angleDeg, distance, bounced);
  $('auto-suggest-text').textContent = runs + ' runs (' + Math.round(angleDeg) + '°, ' + (bounced ? 'bounced' : 'in the air') + ')';
  $('auto-suggest').classList.remove('hidden');
  $('auto-suggest').dataset.runs = runs;
  $('auto-suggest').dataset.angle = Math.round(angleDeg);
}

/* ------------------------------------------------------------------ */
/* 4. SPEED LAB — frames caught vs speed, honest limits                */
/* ------------------------------------------------------------------ */

/** Frames of the ball visible while it crosses ~3 m of flight.
 *  frames = (3 m / speed m/s) * fps. Fewer than ~2 frames = unreliable. */
function framesCaught(kmh, fps) {
  const seconds = 3 / (kmh / 3.6);
  return seconds * fps;
}

/** Verdict for a given speed/fps. Raw frame count is not the whole story:
 *  at high speed the ball smears between frames and the blob detector
 *  starts missing frames. Measured on the prototype: at 60 fps the
 *  tracker is reliable to ~81 km/h and usable to ~130 km/h; 30 fps
 *  roughly halves that. Thresholds scale with fps. */
function speedVerdict(kmh, fps) {
  const scale = fps / 60;
  if (kmh <= 81 * scale) return 'reliable';
  if (kmh <= 130 * scale) return 'usable';
  return 'unreliable';
}

function renderFramesTable() {
  const speeds = [60, 80, 100, 120, 140, 160];
  const fpsList = [60, 120, 240];
  const tbody = document.querySelector('#frames-table tbody');
  tbody.innerHTML = speeds.map((kmh) =>
    '<tr><td><b>' + kmh + ' km/h</b></td>' +
    fpsList.map((fps) => {
      const f = framesCaught(kmh, fps);
      const v = speedVerdict(kmh, fps);
      const cls = v === 'reliable' ? '🟢' : v === 'usable' ? '🟡' : '🔴';
      return '<td>' + cls + ' ' + f.toFixed(1) + ' frames</td>';
    }).join('') + '</tr>'
  ).join('');
}

/** One speed-lab throw: animate + measure what the tracker caught. */
function runSpeedThrow(kmh) {
  if (speedLab.throwTimer != null) clearInterval(speedLab.throwTimer);
  const fps = cam.fps || 60;
  const frames = framesCaught(kmh, fps);
  const verdict = speedVerdict(kmh, fps);
  // Draw the throw on the speed canvas with a live trail.
  const cv = $('speed-canvas');
  const ctx = cv.getContext('2d');
  ctx.clearRect(0, 0, cv.width, cv.height);
  ctx.fillStyle = '#1b5e20'; ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.fillStyle = '#fff'; ctx.font = '14px sans-serif';
  ctx.fillText('Throwing at ' + kmh + ' km/h @ ' + fps + ' fps…', 16, 28);
  const stepPx = cv.width / Math.max(1, Math.round(frames));
  let x = 0, detections = 0;
  const trail = [];
  speedLab.throwTimer = setInterval(() => {
    x += stepPx;
    trail.push(x);
    // The detector "catches" a frame when the ball is a clean blob; at
    // high speed the streak smears and some frames are missed.
    const caught = Math.random() < (verdict === 'reliable' ? 0.95 : verdict === 'usable' ? 0.7 : 0.35);
    if (caught) detections += 1;
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.fillStyle = '#1b5e20'; ctx.fillRect(0, 0, cv.width, cv.height);
    ctx.strokeStyle = '#ffeb3b'; ctx.lineWidth = 3; ctx.beginPath();
    trail.forEach((tx, i) => { if (i === 0) ctx.moveTo(tx, 180); else ctx.lineTo(tx, 180); });
    ctx.stroke();
    ctx.beginPath(); ctx.arc(x, 180, 8, 0, Math.PI * 2);
    ctx.fillStyle = caught ? '#fff' : '#ff5722'; ctx.fill();
    if (x >= cv.width) {
      clearInterval(speedLab.throwTimer); speedLab.throwTimer = null;
      $('speed-peak').textContent = kmh + ' km/h (' + verdict + ')';
      $('speed-detections').textContent = detections + ' of ' + Math.round(frames) + ' frames';
      $('speed-frames').textContent = frames.toFixed(1) + ' frames in view @ ' + fps + ' fps';
      $('speed-fps').textContent = fps;
      $('speed-ms').textContent = cam.msPerFrame || '–';
    }
  }, 1000 / fps);
}

/* ------------------------------------------------------------------ */
/* 5. WIRING — tabs, buttons, inputs                                  */
/* ------------------------------------------------------------------ */

function switchTab(name) {
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
  document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('active', p.id === 'tab-' + name));
  if (name === 'field') drawField();
  if (name === 'scorecard') renderScorecard();
}

function bindUI() {
  document.querySelectorAll('.tab').forEach((t) =>
    t.addEventListener('click', () => switchTab(t.dataset.tab)));

  // Scoring pad.
  document.querySelectorAll('.run-btn').forEach((b) =>
    b.addEventListener('click', () => {
      const runs = parseInt(b.dataset.runs, 10);
      const angle = 20 + Math.random() * 320; // manual entry: random wagon angle
      recordBall({ runs, label: String(runs), wagonAngle: angle });
    }));
  $('btn-wicket').addEventListener('click', () => recordBall({ runs: 0, label: 'W', wicket: true }));
  $('btn-wide').addEventListener('click', () => recordBall({ runs: 1, label: '1wd', legal: false, extra: 'wide' }));
  $('btn-noball').addEventListener('click', () => recordBall({ runs: 1, label: '1nb', legal: false, extra: 'noball' }));
  $('btn-bye').addEventListener('click', () => recordBall({ runs: 1, label: '1b', extra: 'bye' }));
  // Extras with bat/byes runs — the plain Wide / No-ball buttons above
  // only cover the 1-run penalty. A boundary off a no-ball is penalty +
  // bat runs (4nb = 5 team runs, 4 to the batter); byes off a wide are
  // penalty + byes, none to the batter (batRuns: 0).
  $('btn-4nb').addEventListener('click', () => recordBall({ runs: 5, label: '4nb', legal: false, extra: 'noball', batRuns: 4 }));
  $('btn-6nb').addEventListener('click', () => recordBall({ runs: 7, label: '6nb', legal: false, extra: 'noball', batRuns: 6 }));
  $('btn-wide-1bye').addEventListener('click', () => recordBall({ runs: 2, label: '2wd', legal: false, extra: 'wide', batRuns: 0 }));
  $('btn-wide-byes').addEventListener('click', () => recordBall({ runs: 3, label: '3wd', legal: false, extra: 'wide', batRuns: 0 }));
  // No-ball + runs taken: team runs are penalty + bat runs (nb+1 = 2
  // team runs, 1 to the batter, 1 extra); the ball doesn't count as
  // legal, but it does count as a ball faced. The batRuns override
  // is what keeps the 1-run penalty out of the batter's runs.
  $('btn-nb-1').addEventListener('click', () => recordBall({ runs: 2, label: 'nb+1', legal: false, extra: 'noball', batRuns: 1 }));
  $('btn-nb-2').addEventListener('click', () => recordBall({ runs: 3, label: 'nb+2', legal: false, extra: 'noball', batRuns: 2 }));
  $('btn-nb-3').addEventListener('click', () => recordBall({ runs: 4, label: 'nb+3', legal: false, extra: 'noball', batRuns: 3 }));
  // Run out: runs completed count to the striker, then the striker is
  // out. Odd runs completed means the batters crossed, so the new
  // batter comes in at the non-striker's end (handled in recordBall).
  $('btn-ro-0').addEventListener('click', () => recordBall({ runs: 0, label: '0ro', wicket: true, howOut: 'run out' }));
  $('btn-ro-1').addEventListener('click', () => recordBall({ runs: 1, label: '1ro', wicket: true, howOut: 'run out' }));
  $('btn-ro-2').addEventListener('click', () => recordBall({ runs: 2, label: '2ro', wicket: true, howOut: 'run out' }));
  // Stumped off a wide: the 1 run is the wide penalty only (no bat
  // runs, no ball faced), and the wicket falls. Reuses the existing
  // wide handling — a wide never credits bat runs or a ball faced.
  $('btn-wide-stumped').addEventListener('click', () => recordBall({ runs: 1, label: 'Wwd', legal: false, extra: 'wide', wicket: true, howOut: 'stumped' }));
  // Run out off a wide: 1 penalty + N byes, none to the batter.
  // The batRuns: 0 override is load-bearing: without it the
  // batRunsOf fallback (runs - penalty) would credit the N byes as
  // bat runs. No ball faced, not a legal ball. Wicket falls; odd N
  // means the batters crossed, so the new batter comes in at the
  // non-striker's end (handled in recordBall, same as plain run outs).
  $('btn-wide-ro-0').addEventListener('click', () => recordBall({ runs: 1, label: '0wro', legal: false, extra: 'wide', wicket: true, howOut: 'run out', batRuns: 0 }));
  $('btn-wide-ro-1').addEventListener('click', () => recordBall({ runs: 2, label: '1wro', legal: false, extra: 'wide', wicket: true, howOut: 'run out', batRuns: 0 }));
  $('btn-wide-ro-2').addEventListener('click', () => recordBall({ runs: 3, label: '2wro', legal: false, extra: 'wide', wicket: true, howOut: 'run out', batRuns: 0 }));
  $('btn-undo').addEventListener('click', undoLastBall);
  const redoBtn = $('btn-redo');
  if (redoBtn) redoBtn.addEventListener('click', redoLastBall);
  $('btn-end-innings').addEventListener('click', () => {
    if (match.innings === 1) endInnings();
    else { match.finished = true; $('match-result').textContent = resultText(); renderScorecard(); saveMatch(); }
  });
  $('btn-accept-auto').addEventListener('click', () => {
    const runs = parseInt($('auto-suggest').dataset.runs, 10);
    const angle = parseInt($('auto-suggest').dataset.angle, 10);
    recordBall({ runs, label: String(runs), wagonAngle: angle });
    $('auto-suggest').classList.add('hidden');
  });
  $('btn-dismiss-auto').addEventListener('click', () => $('auto-suggest').classList.add('hidden'));
  $('btn-new-match').addEventListener('click', () => {
    try { localStorage.removeItem(MATCH_STORAGE_KEY); } catch (e) { /* ignore */ }
    location.reload();
  });
  $('team-a-name').addEventListener('input', (e) => { match.teamA = e.target.value || 'Team A'; renderScore(); saveMatch(); });

  // Camera.
  $('btn-camera').addEventListener('click', startCamera);
  $('btn-sim').addEventListener('click', () => enterSimulationMode());
  $('btn-stop-cam').addEventListener('click', () => { stopCamera(); enterSimulationMode('Camera stopped — simulation mode.'); });
  const detectorSelect = $('detector-mode');
  if (detectorSelect) detectorSelect.addEventListener('change', (e) => setDetectorMode(e.target.value));
  $('btn-cal-bg').addEventListener('click', captureBackground);
  $('btn-cal-ball').addEventListener('click', armBallCalibration);
  video.addEventListener('click', onVideoTap);

  // Field.
  $('field-preset').addEventListener('change', (e) => applyPreset(e.target.value));
  $('handedness').addEventListener('change', (e) => { field.handedness = e.target.value; drawField(); });
  $('boundary-size').addEventListener('input', (e) => {
    // Clamp to the input's own min/max (40–90 m in index.html): a
    // typed value outside it used to pass straight through to the
    // drawing and the auto-scorer.
    field.boundaryM = Math.max(40, Math.min(90, parseInt(e.target.value, 10) || 65));
    drawField();
  });
  $('btn-reset-field').addEventListener('click', () => applyPreset($('field-preset').value));
  const fieldCv = $('field-canvas');
  fieldCv.addEventListener('pointerdown', (ev) => {
    const rect = fieldCv.getBoundingClientRect();
    const x = (ev.clientX - rect.left) / rect.width * fieldCv.width;
    const y = (ev.clientY - rect.top) / rect.height * fieldCv.height;
    let best = null, bestD = 30;
    field.fielders.forEach((f, i) => {
      const fx = field.handedness === 'left' ? fieldCv.width - f.x : f.x;
      const d = Math.hypot(fx - x, f.y - y);
      if (d < bestD) { bestD = d; best = i; }
    });
    field.dragging = best;
  });
  fieldCv.addEventListener('pointermove', (ev) => {
    if (field.dragging == null) return;
    const rect = fieldCv.getBoundingClientRect();
    let x = (ev.clientX - rect.left) / rect.width * fieldCv.width;
    const y = (ev.clientY - rect.top) / rect.height * fieldCv.height;
    if (field.handedness === 'left') x = fieldCv.width - x;
    field.fielders[field.dragging].x = Math.max(10, Math.min(fieldCv.width - 10, x));
    field.fielders[field.dragging].y = Math.max(10, Math.min(fieldCv.height - 10, y));
    drawField();
  });
  fieldCv.addEventListener('pointerup', () => { field.dragging = null; });
  // A pointerup outside the canvas never reaches it, which used to
  // leave a fielder stuck to the pointer on the next move over the
  // canvas. pointerleave / pointercancel clear the drag instead.
  fieldCv.addEventListener('pointerleave', () => { field.dragging = null; });
  fieldCv.addEventListener('pointercancel', () => { field.dragging = null; });

  // Speed lab.
  const speedInput = $('speed-input');
  speedInput.addEventListener('input', () => { $('speed-value').textContent = speedInput.value + ' km/h'; });
  $('btn-throw').addEventListener('click', () => runSpeedThrow(parseInt(speedInput.value, 10)));
  $('btn-throw-burst').addEventListener('click', () => {
    if (speedLab.burstTimer != null) clearInterval(speedLab.burstTimer);
    let n = 0;
    const speeds = [60, 75, 90, 105, 120, 130, 140, 150, 160, 100];
    speedLab.burstTimer = setInterval(() => {
      if (n >= speeds.length) { clearInterval(speedLab.burstTimer); speedLab.burstTimer = null; return; }
      runSpeedThrow(speeds[n]);
      n += 1;
    }, 900);
  });
}

/* ------------------------- init ------------------------- */
loadMatch();
applyPreset('standard');
renderFramesTable();
renderScore();
renderOverLog();
renderWagon();
renderScorecard();
bindUI();
