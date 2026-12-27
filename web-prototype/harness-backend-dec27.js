// Backend-pass harness — Dec 27, 2026. Loads web/app.js in a vm context
// with DOM/canvas stubs. Async (startCamera + YOLO load are promises).
// Usage: node harness-backend-dec27.js
const fs = require('fs');
const vm = require('vm');

const APP = fs.readFileSync(process.env.HOME + '/workspace/proactivity/cricket-nets-web-prototype/web/app.js', 'utf8');

let now = 1000;
const lsStore = {}; // shared across "reloads" to test persistence
const localStorageStub = {
  getItem: (k) => (k in lsStore ? lsStore[k] : null),
  setItem: (k, v) => { lsStore[k] = String(v); },
  removeItem: (k) => { delete lsStore[k]; },
};

function makeCtxStub() {
  return {
    fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textAlign: '',
    clearRect() {}, beginPath() {}, arc() {}, fill() {}, stroke() {}, fillRect() {},
    fillText() {}, moveTo() {}, lineTo() {}, ellipse() {}, save() {}, restore() {},
  };
}
function makeEl(id) {
  const el = {
    id, textContent: '', innerHTML: '', value: '', disabled: false,
    dataset: {}, style: {},
    classList: { add() {}, remove() {}, toggle() {} },
    _listeners: {},
    addEventListener(type, fn) { (this._listeners[type] = this._listeners[type] || []).push(fn); },
    _dispatch(type, ev) { (this._listeners[type] || []).forEach((fn) => fn(ev)); },
    getContext: () => makeCtxStub(),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 640, height: 360 }),
    width: 640, height: 360, readyState: 4,
    play: async () => {}, click() {},
    srcObject: null,
  };
  return el;
}

// Timer stubs: record created/cleared interval ids, never fire.
let timerSeq = 0;
const timers = {};
const clearedTimers = [];
const timerStubs = {
  setInterval: (fn, ms) => { const id = ++timerSeq; timers[id] = { fn, ms }; return id; },
  clearInterval: (id) => { clearedTimers.push(id); delete timers[id]; },
};

function freshContext(opts) {
  opts = opts || {};
  if (!opts.keepStorage) { for (const k of Object.keys(lsStore)) delete lsStore[k]; }
  const els = {};
  const documentStub = {
    getElementById: (id) => (els[id] = els[id] || makeEl(id)),
    querySelector: (sel) => makeEl('qs:' + sel),
    querySelectorAll: () => [],
    createElement: (tag) => makeEl('created:' + tag),
  };
  const sandbox = {
    console, document: documentStub,
    localStorage: localStorageStub,
    performance: { now: () => now },
    requestAnimationFrame: () => {},
    location: { reload() {} },
    navigator: opts.navigator || {},
    setInterval: timerStubs.setInterval,
    clearInterval: timerStubs.clearInterval,
  };
  if (opts.ort) sandbox.ort = opts.ort;
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(APP, sandbox, { filename: 'app.js' });
  sandbox.__els = els;
  sandbox.__setNow = (t) => { now = t; };
  return sandbox;
}

const M = (c) => vm.runInContext('match', c);
const CAM = (c) => vm.runInContext('cam', c);
const YOLO = (c) => vm.runInContext('yolo', c);
const FIELD = (c) => vm.runInContext('field', c);
let pass = 0, fail = 0;
const failures = [];
function check(name, cond, extra) {
  if (cond) { pass += 1; }
  else { fail += 1; failures.push(name + (extra !== undefined ? ' :: ' + extra : '')); console.log('FAIL: ' + name + (extra !== undefined ? ' :: ' + extra : '')); }
}
function eq(name, got, want) { check(name, got === want, 'got ' + JSON.stringify(got) + ', want ' + JSON.stringify(want)); }
function approx(name, got, want, tol) { check(name, Math.abs(got - want) <= tol, 'got ' + got + ', want ~' + want); }
function scorecardExtras(c) {
  const m = c.__els['scorecard-body'].innerHTML.match(/Extras: (\d+)/);
  return m ? parseInt(m[1], 10) : null;
}
function savedData(c) {
  const key = vm.runInContext('MATCH_STORAGE_KEY', c);
  return JSON.parse(lsStore[key]);
}

(async () => {

// ---------- A. Extras: wide + byes now count in full ----------
{
  const c = freshContext();
  vm.runInContext(`recordBall({runs:3,label:'3wd',legal:false,extra:'wide',batRuns:0});`, c);
  eq('A1 wide+2byes extras = 3 (was 1)', scorecardExtras(c), 3);
  vm.runInContext(`recordBall({runs:5,label:'4nb',legal:false,extra:'noball',batRuns:4});`, c);
  eq('A2 +4nb extras still 4 (3+1 penalty)', scorecardExtras(c), 4);
  vm.runInContext(`recordBall({runs:1,label:'1b',extra:'bye'});`, c);
  eq('A3 +bye extras 5', scorecardExtras(c), 5);
  vm.runInContext(`recordBall({runs:2,label:'2wd',legal:false,extra:'wide',batRuns:0});`, c);
  eq('A4 +wide+1bye extras 7', scorecardExtras(c), 7);
  vm.runInContext(`undoLastBall();`, c);
  eq('A5 undo wide+1bye extras back to 5', scorecardExtras(c), 5);
  vm.runInContext(`redoLastBall();`, c);
  eq('A6 redo wide+1bye extras 7 again', scorecardExtras(c), 7);
}

// ---------- B. Cross-innings undo AFTER reload ----------
{
  const c = freshContext();
  vm.runInContext(`for (let i=0;i<60;i++) recordBall({runs:1,label:'1',wagonAngle:45});`, c);
  eq('B setup inn2', M(c).innings, 2);
  check('B prevBalls saved (60)', savedData(c).prevBalls && savedData(c).prevBalls.length === 60,
    'prevBalls len ' + (savedData(c).prevBalls || []).length);
  const c2 = freshContext({ keepStorage: true });
  eq('B reload still inn2', M(c2).innings, 2);
  eq('B reload runs 0', M(c2).runs, 0);
  vm.runInContext(`undoLastBall();`, c2);
  eq('B undo after reload -> inn1', M(c2).innings, 1);
  eq('B undo after reload 59 runs', M(c2).runs, 59);
  eq('B undo after reload 59 balls', M(c2).legalBalls, 59);
  eq('B wagon survives reload undo', M(c2).wagon.length, 59);
  vm.runInContext(`undoLastBall();`, c2);
  eq('B second undo 58', M(c2).runs, 58);
}

// ---------- C. Redo across the boundary ----------
{
  // C1 auto-end (60 balls)
  const c = freshContext();
  vm.runInContext(`for (let i=0;i<60;i++) recordBall({runs:1,label:'1',wagonAngle:45});`, c);
  vm.runInContext(`undoLastBall();`, c);
  eq('C1 after boundary undo inn1', M(c).innings, 1);
  vm.runInContext(`redoLastBall();`, c);
  eq('C1 redo re-ends inn1 -> inn2', M(c).innings, 2);
  eq('C1 target restored 61', M(c).target, 61);
  eq('C1 first-inn score 60/0', M(c).firstInningsScore.runs, 60);
  eq('C1 inn2 runs 0', M(c).runs, 0);
  // C2 manual End innings (no auto-end condition on redo)
  const c2 = freshContext();
  vm.runInContext(`for (let i=0;i<6;i++) recordBall({runs:1,label:'1'}); endInnings();`, c2);
  eq('C2 manual end -> inn2', M(c2).innings, 2);
  eq('C2 target 7', M(c2).target, 7);
  vm.runInContext(`undoLastBall();`, c2);
  eq('C2 boundary undo -> inn1, 5 runs', M(c2).runs, 5);
  vm.runInContext(`redoLastBall();`, c2);
  eq('C2 redo re-ends manual inn1 -> inn2', M(c2).innings, 2);
  eq('C2 target back to 7', M(c2).target, 7);
  // C3 redo across boundary after a reload (flag rides on the entry)
  const c3 = freshContext();
  vm.runInContext(`for (let i=0;i<60;i++) recordBall({runs:1,label:'1',wagonAngle:45}); undoLastBall();`, c3);
  eq('C3 boundary undo inn1', M(c3).innings, 1);
  const c4 = freshContext({ keepStorage: true });
  eq('C3 reload keeps inn1', M(c4).innings, 1);
  vm.runInContext(`redoLastBall();`, c4);
  eq('C3 redo after reload -> inn2', M(c4).innings, 2);
  eq('C3 target 61 after reload redo', M(c4).target, 61);
  // C4 pending innings-2 redos survive the boundary redo
  const c5 = freshContext();
  vm.runInContext(`
    for (let i=0;i<60;i++) recordBall({runs:1,label:'1'});
    recordBall({runs:1,label:'1'}); recordBall({runs:2,label:'2'}); recordBall({runs:4,label:'4'});
    undoLastBall(); undoLastBall(); undoLastBall(); undoLastBall();
  `, c5);
  eq('C4 all undone -> inn1 59', M(c5).runs, 59);
  eq('C4 inn1 after boundary undo', M(c5).innings, 1);
  vm.runInContext(`redoLastBall();`, c5);
  eq('C4 boundary redo -> inn2', M(c5).innings, 2);
  eq('C4 inn2 runs 0 after boundary redo', M(c5).runs, 0);
  vm.runInContext(`redoLastBall();`, c5);
  eq('C4 redo inn2 ball 1 -> 1 run', M(c5).runs, 1);
  vm.runInContext(`redoLastBall();`, c5);
  eq('C4 redo inn2 ball 2 -> 3 runs', M(c5).runs, 3);
  vm.runInContext(`redoLastBall();`, c5);
  eq('C4 redo inn2 ball 3 -> 7 runs', M(c5).runs, 7);
  vm.runInContext(`redoLastBall();`, c5);
  eq('C4 redo empty -> still 7', M(c5).runs, 7);
}

// ---------- D. loadMatch: rebuild + strict validation ----------
{
  const mkSave = () => {
    const c = freshContext();
    vm.runInContext(`
      recordBall({runs:4,label:'4',wagonAngle:120});
      recordBall({runs:1,label:'1',wagonAngle:30});
      recordBall({runs:0,label:'W',wicket:true});
    `, c);
    return c;
  };
  // D1 corrupt aggregates heal from the balls
  {
    const c = mkSave();
    const d = savedData(c); d.runs = 99; d.wkts = 9; d.legalBalls = 42;
    d.overs = []; d.wagon = []; d.batters[0].runs = 123;
    lsStore[vm.runInContext('MATCH_STORAGE_KEY', c)] = JSON.stringify(d);
    const c2 = freshContext({ keepStorage: true });
    eq('D1 healed runs 5 (not 99)', M(c2).runs, 5);
    eq('D1 healed wkts 1 (not 9)', M(c2).wkts, 1);
    eq('D1 healed legalBalls 3 (not 42)', M(c2).legalBalls, 3);
    eq('D1 healed wagon 2', M(c2).wagon.length, 2);
    eq('D1 healed striker runs 5', M(c2).batters[0].runs, 5);
    eq('D1 healed overs text 0.3', c2.__els['score-overs'].textContent, '0.3');
  }
  // D2 malformed overs / wagon / redo / prevBalls each reject the save
  for (const [name, mutate] of [
    ['overs', (d) => { d.overs = [{ overNo: 'x', runs: 1, balls: [] }]; }],
    ['wagon', (d) => { d.wagon = [{ angleDeg: 'x', runs: 1 }]; }],
    ['redo', (d) => { d.redo = [{ runs: 'x', label: '?' }]; }],
    ['prevBalls', (d) => { d.prevBalls = [{ runs: 1.5, label: '1' }]; }],
    ['extra-value', (d) => { d.balls[0].extra = 'legbye'; }],
    ['non-integer-runs', (d) => { d.balls[0].runs = 1.5; }],
  ]) {
    const c = mkSave();
    const d = savedData(c); mutate(d);
    lsStore[vm.runInContext('MATCH_STORAGE_KEY', c)] = JSON.stringify(d);
    const c2 = freshContext({ keepStorage: true });
    eq('D2 malformed ' + name + ' rejected -> fresh 0', M(c2).runs, 0);
    eq('D2 malformed ' + name + ' rejected -> 0 balls', M(c2).balls.length, 0);
  }
  // D3 innings 2 without a first-innings score / target is rejected
  {
    const c = freshContext();
    vm.runInContext(`for (let i=0;i<6;i++) recordBall({runs:1,label:'1'}); endInnings();`, c);
    const d = savedData(c); d.firstInningsScore = null;
    lsStore[vm.runInContext('MATCH_STORAGE_KEY', c)] = JSON.stringify(d);
    const c2 = freshContext({ keepStorage: true });
    eq('D3 inn2 no first-score rejected', M(c2).innings, 1);
    const c3 = freshContext();
    vm.runInContext(`for (let i=0;i<6;i++) recordBall({runs:1,label:'1'}); endInnings();`, c3);
    const d3 = savedData(c3); d3.target = null;
    lsStore[vm.runInContext('MATCH_STORAGE_KEY', c3)] = JSON.stringify(d3);
    const c4 = freshContext({ keepStorage: true });
    eq('D3 inn2 no target rejected', M(c4).innings, 1);
  }
  // D4 hand-edited over-complete innings 1 recovers by ending it
  {
    const c = freshContext();
    vm.runInContext(`for (let i=0;i<60;i++) recordBall({runs:1,label:'1'});`, c);
    const d = savedData(c); d.innings = 1; d.firstInningsScore = null; d.target = null;
    d.balls = d.prevBalls; d.runs = 60; d.legalBalls = 60;
    lsStore[vm.runInContext('MATCH_STORAGE_KEY', c)] = JSON.stringify(d);
    const c2 = freshContext({ keepStorage: true });
    eq('D4 60-ball inn1 save auto-ends -> inn2', M(c2).innings, 2);
    eq('D4 target 61', M(c2).target, 61);
  }
  // D5 innings 2 finished=false but target already chased -> finished
  {
    const c = freshContext();
    vm.runInContext(`for (let i=0;i<6;i++) recordBall({runs:1,label:'1'}); endInnings(); recordBall({runs:7,label:'6'});`, c);
    const d = savedData(c); d.finished = false;
    lsStore[vm.runInContext('MATCH_STORAGE_KEY', c)] = JSON.stringify(d);
    const c2 = freshContext({ keepStorage: true });
    eq('D5 chased but unfinished save -> finished', M(c2).finished, true);
  }
}

// ---------- E. Deterministic auto-score ----------
{
  const c = freshContext();
  vm.runInContext(`applyPreset('standard');`, c);
  // On top of the keeper (batter position): 0
  eq('E1 on fielder -> 0', vm.runInContext(`autoScoreFromLanding(90, 0, true)`, c), 0);
  // ~30 px from a fielder: single. Fielder placed at (415,335); a 45 deg
  // landing at distance 117 stops ~29 px short of it, at 150 it is on it.
  vm.runInContext(`field.fielders = [{x:415,y:335,role:'X'}];`, c);
  eq('E2 30px from fielder -> 1', vm.runInContext(`autoScoreFromLanding(45, 117, true)`, c), 1);
  eq('E3 on fielder (placed) -> 0', vm.runInContext(`autoScoreFromLanding(45, 150, true)`, c), 0);
  // Same input 20x: identical output (was Math.random)
  let same = true;
  for (let i = 0; i < 20; i++) {
    if (vm.runInContext(`autoScoreFromLanding(45, 117, true)`, c) !== 1) same = false;
  }
  check('E4 deterministic over 20 calls', same);
  vm.runInContext(`applyPreset('standard');`, c);
  eq('E5 boundary in air -> 6', vm.runInContext(`autoScoreFromLanding(90, 300, false)`, c), 6);
  eq('E6 boundary bounced -> 4', vm.runInContext(`autoScoreFromLanding(90, 300, true)`, c), 4);
  eq('E7 gap mid-field -> 2', vm.runInContext(`autoScoreFromLanding(90, 150, true)`, c), 2);
  eq('E8 deep gap -> 3', vm.runInContext(`autoScoreFromLanding(90, 220, true)`, c), 3);
  // No fielders at all: no crash, gap rules apply
  vm.runInContext(`field.fielders = [];`, c);
  eq('E9 empty field -> gap 2', vm.runInContext(`autoScoreFromLanding(90, 150, true)`, c), 2);
}

// ---------- F. suggestAutoScore distance mapping ----------
{
  const c = freshContext();
  vm.runInContext(`applyPreset('standard');`, c);
  // Full-frame diagonal trail -> just over the boundary, in the air -> 6
  vm.runInContext(`cam.track = { trail: [{x:0,y:0},{x:320,y:180}], x:320, y:180, vx:0, vy:0, lastSeen:0 };`, c);
  vm.runInContext(`suggestAutoScore();`, c);
  eq('F1 full-frame trail -> 6', c.__els['auto-suggest'].dataset.runs, 6);
  // Short trail -> gap 2
  vm.runInContext(`cam.track = { trail: [{x:0,y:90},{x:80,y:90}], x:80, y:90, vx:0, vy:0, lastSeen:0 };`, c);
  vm.runInContext(`suggestAutoScore();`, c);
  eq('F2 short trail -> 2', c.__els['auto-suggest'].dataset.runs, 2);
}

// ---------- G. updateTrack: real-dt prediction, sighting velocity ------
{
  const c = freshContext();
  const cand = (x, y) => ({ x, y, w: 8, h: 8, streak: false, axis: 'x', length: 8 });
  vm.runInContext(`updateTrack(${JSON.stringify(cand(100, 90))}, 1000);`, c);
  vm.runInContext(`updateTrack(${JSON.stringify(cand(120, 90))}, 1016.7);`, c);
  approx('G1 displacement speed ~40.4', CAM(c).lastSpeedKmh, 40.4, 1);
  // Miss at 240 fps (4.2 ms later): predict vx*4.2, not vx*16
  vm.runInContext(`updateTrack(null, 1020.9);`, c);
  approx('G2 4.2ms prediction x ~125.0', CAM(c).track.x, 125.0, 0.6);
  vm.runInContext(`updateTrack(null, 1025.1);`, c);
  approx('G3 second miss advances its own 4.2ms ~130.1', CAM(c).track.x, 130.1, 0.6);
  // Next real sighting measures from the last SIGHTING (120), not the
  // predicted 130.1: speed stays ~40.4, not ~30
  vm.runInContext(`updateTrack(${JSON.stringify(cand(140, 90))}, 1033.4);`, c);
  approx('G4 speed after miss still ~40.4', CAM(c).lastSpeedKmh, 40.4, 1);
  const detBefore = CAM(c).detections;
  // Teleport: ignored entirely — track stays, detections don't move
  vm.runInContext(`updateTrack(${JSON.stringify(cand(300, 10))}, 1050);`, c);
  eq('G5 teleport ignored: x stays 140', CAM(c).track.x, 140);
  eq('G5 teleport ignored: detections unchanged', CAM(c).detections, detBefore);
  check('G5 teleport ignored: speed still ~40', Math.abs(CAM(c).lastSpeedKmh - 40.4) < 1, 'got ' + CAM(c).lastSpeedKmh);
  // Stale track (>500 ms gap): fresh start, trail reset, no stale velocity
  vm.runInContext(`updateTrack(${JSON.stringify(cand(50, 90))}, 2000);`, c);
  eq('G6 stale gap resets trail to 1', CAM(c).track.trail.length, 1);
  eq('G6 stale gap resets velocity', CAM(c).track.vx, 0);
}

// ---------- H. YOLO load throttle + consecutive-error drop -------------
{
  // H1: failing create, throttled
  let attempts = 0;
  const failingOrt = {
    InferenceSession: { create: async () => { attempts += 1; throw new Error('fetch failed'); } },
    Tensor: class { constructor(t, d, dims) { this.data = d; this.dims = dims; } },
  };
  const c = freshContext({ ort: failingOrt });
  await vm.runInContext('loadYoloModel()', c);
  eq('H1 first load attempt (2 paths)', attempts, 2);
  check('H1 error recorded', !!YOLO(c).error, YOLO(c).error);
  await vm.runInContext('loadYoloModel()', c);
  eq('H1 immediate retry throttled (still 2)', attempts, 2);
  c.__setNow(7000);
  await vm.runInContext('loadYoloModel()', c);
  eq('H1 retry after 5s (4)', attempts, 4);
  await vm.runInContext('loadYoloModel(true)', c);
  eq('H1 forced retry (6)', attempts, 6);
  // H2: session whose run() throws 3x -> session dropped
  const badSession = {
    inputNames: ['images'], outputNames: ['output0'],
    run: async () => { throw new Error('boom'); },
  };
  const throwingOrt = {
    InferenceSession: { create: async () => badSession },
    Tensor: class { constructor(t, d, dims) { this.data = d; this.dims = dims; } },
  };
  const c2 = freshContext({ ort: throwingOrt });
  await vm.runInContext('loadYoloModel(true)', c2);
  eq('H2 model loads', YOLO(c2).loaded, true);
  const imgData = new Uint8ClampedArray(320 * 180 * 4).fill(128);
  for (let i = 0; i < 3; i++) {
    await vm.runInContext(`runYoloOnFrame({ data: ${JSON.stringify(Array.from(imgData))}, width: 320, height: 180 })`, c2);
  }
  eq('H2 session dropped after 3 inference errors', YOLO(c2).loaded, false);
  eq('H2 session null', YOLO(c2).session, null);
}

// ---------- I. startCamera double-start guard --------------------------
{
  let gumCalls = 0;
  const nav = {
    mediaDevices: {
      getUserMedia: async () => { gumCalls += 1; await new Promise((r) => setTimeout(r, 5)); return { getTracks: () => [] }; },
    },
  };
  const c = freshContext({ navigator: nav });
  const p1 = vm.runInContext('startCamera()', c);
  const p2 = vm.runInContext('startCamera()', c);
  await Promise.all([p1, p2]);
  eq('I1 double start -> one getUserMedia call', gumCalls, 1);
  eq('I2 camera running', CAM(c).running, true);
  eq('I3 camera button disabled after start', c.__els['btn-camera'].disabled, true);
  // startCamera while sim is requested mid-start is ignored, not a crash
  const c2 = freshContext({ navigator: nav });
  const q1 = vm.runInContext('startCamera()', c2);
  vm.runInContext(`enterSimulationMode();`, c2);
  await q1;
  eq('I4 sim-during-start ignored, camera wins', CAM(c2).mode, 'camera');
}

// ---------- J. Field: preset fallback, boundary clamp, drag clear ------
{
  const c = freshContext();
  vm.runInContext(`applyPreset('nope');`, c);
  eq('J1 unknown preset falls back to standard (11)', FIELD(c).fielders.length, 11);
  c.__els['boundary-size']._dispatch('input', { target: { value: '500' } });
  eq('J2 boundary clamped to 90', FIELD(c).boundaryM, 90);
  c.__els['boundary-size']._dispatch('input', { target: { value: '-5' } });
  eq('J3 boundary clamped to 40', FIELD(c).boundaryM, 40);
  c.__els['boundary-size']._dispatch('input', { target: { value: '65' } });
  eq('J4 boundary 65 passes through', FIELD(c).boundaryM, 65);
  // Drag WK (fielders[0] at 320,430; stub rect is 640x360 so clientY 322.5 -> y 430)
  c.__els['field-canvas'].width = 640; c.__els['field-canvas'].height = 480;
  vm.runInContext(`applyPreset('standard');`, c);
  c.__els['field-canvas']._dispatch('pointerdown', { clientX: 320, clientY: 322.5 });
  eq('J5 pointerdown grabs WK (index 0)', FIELD(c).dragging, 0);
  c.__els['field-canvas']._dispatch('pointerleave', {});
  eq('J6 pointerleave clears drag', FIELD(c).dragging, null);
  c.__els['field-canvas']._dispatch('pointerdown', { clientX: 320, clientY: 322.5 });
  c.__els['field-canvas']._dispatch('pointercancel', {});
  eq('J7 pointercancel clears drag', FIELD(c).dragging, null);
}

// ---------- K. Speed lab: overlapping throws cancel --------------------
{
  const c = freshContext();
  vm.runInContext(`runSpeedThrow(90);`, c);
  const t1 = vm.runInContext('speedLab.throwTimer', c);
  check('K1 first throw timer set', t1 != null, 'got ' + t1);
  vm.runInContext(`runSpeedThrow(100);`, c);
  const t2 = vm.runInContext('speedLab.throwTimer', c);
  check('K2 second throw replaces timer', t2 != null && t2 !== t1, 't1 ' + t1 + ' t2 ' + t2);
  check('K3 first throw interval cleared', clearedTimers.includes(t1), 'cleared: ' + clearedTimers.join(','));
  c.__els['btn-throw-burst']._dispatch('click', {});
  const b1 = vm.runInContext('speedLab.burstTimer', c);
  c.__els['btn-throw-burst']._dispatch('click', {});
  check('K4 second burst clears first burst timer', clearedTimers.includes(b1), 'cleared: ' + clearedTimers.join(','));
}

// ---------- L. HTML escaping (team name + ball label) -------------------
{
  const c = freshContext();
  c.__els['team-a-name']._dispatch('input', { target: { value: '<img src=x onerror=alert(1)>' } });
  vm.runInContext(`renderScorecard();`, c);
  const sc = c.__els['scorecard-body'].innerHTML;
  check('L1 team name escaped in scorecard', sc.includes('&lt;img') && !sc.includes('<img src=x'), sc.slice(0, 200));
  vm.runInContext(`recordBall({runs:1,label:'<b>1</b>'});`, c);
  const log = c.__els['over-log-list'].innerHTML;
  check('L2 ball label escaped in over log', log.includes('&lt;b&gt;1&lt;/b&gt;') && !log.includes('<b>1</b>'), log.slice(0, 200));
}

// ---------- M. Detector scratch buffers: same results, faster -----------
{
  const c = freshContext();
  const mk = (paint) => {
    const data = new Uint8ClampedArray(320 * 180 * 4);
    for (let i = 0; i < 320 * 180; i++) { data[i * 4] = 30; data[i * 4 + 1] = 90; data[i * 4 + 2] = 30; data[i * 4 + 3] = 255; }
    paint(data);
    return { data, width: 320, height: 180 };
  };
  const disc = (data, cx, cy, r, rgb) => {
    for (let y = cy - r; y <= cy + r; y++) for (let x = cx - r; x <= cx + r; x++) {
      if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r && x >= 0 && x < 320 && y >= 0 && y < 180) {
        const p = (y * 320 + x) * 4; data[p] = rgb[0]; data[p + 1] = rgb[1]; data[p + 2] = rgb[2];
      }
    }
  };
  const red = [200, 30, 30];
  vm.runInContext(`cam.ballColor = rgbToHsv(200,30,30);`, c);
  const ball = mk((d) => disc(d, 160, 90, 12, red));
  const ballJson = JSON.stringify({ data: Array.from(ball.data), width: 320, height: 180 });
  const hit1 = vm.runInContext(`detectBall(${ballJson})`, c);
  check('M1 colour finds red ball with scratch bufs', hit1 !== null && Math.abs(hit1.x - 160) < 3, JSON.stringify(hit1));
  const hit2 = vm.runInContext(`detectBall(${ballJson})`, c);
  check('M2 second frame same result (bufs reused)', hit2 !== null && Math.abs(hit2.x - 160) < 3, JSON.stringify(hit2));
  // Heatmap history survives buffer reuse (prevMasks are copies)
  const c2 = freshContext();
  vm.runInContext(`cam.ballColor = rgbToHsv(200,30,30);`, c2);
  const flash = mk((d) => disc(d, 100, 60, 10, red));
  const flashJson = JSON.stringify({ data: Array.from(flash.data), width: 320, height: 180 });
  const h1 = vm.runInContext(`detectBall(${flashJson}, 'heatmap')`, c2);
  check('M3 heatmap suppresses 1-frame flash', h1 === null, JSON.stringify(h1));
  vm.runInContext(`detectBall(${ballJson}, 'heatmap')`, c2);
  const h3 = vm.runInContext(`detectBall(${ballJson}, 'heatmap')`, c2);
  check('M4 heatmap ball persists by frame 3', h3 !== null && Math.abs(h3.x - 160) < 3, JSON.stringify(h3));
  // Edge discs stay separate
  const c3 = freshContext();
  vm.runInContext(`cam.ballColor = rgbToHsv(200,30,30);`, c3);
  const edge = mk((d) => { disc(d, 2, 90, 5, red); disc(d, 317, 91, 5, red); });
  const he = vm.runInContext(`detectBall(${JSON.stringify({ data: Array.from(edge.data), width: 320, height: 180 })}, 'colour')`, c3);
  check('M5 edge discs stay separate', he !== null && he.w < 30, JSON.stringify(he));
  // Timing: 200 colour frames, report + generous bound
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < 200; i++) vm.runInContext(`detectBall(${ballJson})`, c);
  const msPerFrame = Number(process.hrtime.bigint() - t0) / 1e6 / 200;
  console.log('   (timing) colour detectBall: ' + msPerFrame.toFixed(2) + ' ms/frame (200 runs, this VM)');
  check('M6 colour < 10 ms/frame on this VM', msPerFrame < 10, msPerFrame.toFixed(2) + ' ms');
}

// ---------- N. setDetectorMode clears heatmap history ------------------
{
  const c = freshContext();
  vm.runInContext(`cam.ballColor = rgbToHsv(200,30,30);`, c);
  const data = new Uint8ClampedArray(320 * 180 * 4).fill(90);
  const j = JSON.stringify({ data: Array.from(data), width: 320, height: 180 });
  vm.runInContext(`detectBall(${j}, 'heatmap'); detectBall(${j}, 'heatmap');`, c);
  eq('N1 prevMasks warm (2)', CAM(c).prevMasks.length, 2);
  vm.runInContext(`setDetectorMode('heatmap');`, c);
  eq('N2 mode switch clears prevMasks', CAM(c).prevMasks.length, 0);
}

console.log(`\nBACKEND HARNESS: ${pass} passed, ${fail} failed`);
if (failures.length) { console.log('FAILURES:'); failures.forEach((f) => console.log(' - ' + f)); }
process.exit(fail ? 1 : 0);
})();
