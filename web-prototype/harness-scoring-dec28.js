// Scoring-pad harness — Dec 28, 2026. Loads web/app.js in a vm context
// with DOM/canvas stubs (same setup as harness-backend-dec27.js).
// Covers the new buttons: no-ball + runs, run outs with runs, stumped
// off a wide. Buttons are exercised by clicking the stub elements, so
// the wiring in bindUI is tested, not just recordBall directly.
// Usage: node harness-scoring-dec28.js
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

let timerSeq = 0;
const timers = {};
const timerStubs = {
  setInterval: (fn, ms) => { const id = ++timerSeq; timers[id] = { fn, ms }; return id; },
  clearInterval: (id) => { delete timers[id]; },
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
    navigator: {},
    setInterval: timerStubs.setInterval,
    clearInterval: timerStubs.clearInterval,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(APP, sandbox, { filename: 'app.js' });
  sandbox.__els = els;
  return sandbox;
}

const M = (c) => vm.runInContext('match', c);
const run = (c, code) => vm.runInContext(code, c);
const click = (c, id) => c.__els[id]._dispatch('click');
let pass = 0, fail = 0;
const failures = [];
function check(name, cond, extra) {
  if (cond) { pass += 1; }
  else { fail += 1; failures.push(name + (extra !== undefined ? ' :: ' + extra : '')); console.log('FAIL: ' + name + (extra !== undefined ? ' :: ' + extra : '')); }
}
function eq(name, got, want) { check(name, got === want, 'got ' + JSON.stringify(got) + ', want ' + JSON.stringify(want)); }
function scorecardExtras(c) {
  const m = c.__els['scorecard-body'].innerHTML.match(/Extras: (\d+)/);
  return m ? parseInt(m[1], 10) : null;
}

// ---------- A. No-ball + runs taken ----------
// nb+1 = 2 team runs (1 penalty + 1 bat), nb+2 = 3 (1+2), nb+3 = 4 (1+3).
// None counts as a legal ball; each counts as a ball faced.
{
  const c = freshContext();
  click(c, 'btn-nb-1');
  eq('A1 nb+1 team runs 2', M(c).runs, 2);
  eq('A1 nb+1 extras 1 (penalty only)', scorecardExtras(c), 1);
  eq('A1 nb+1 striker runs 1', M(c).batters[0].runs, 1);
  eq('A1 nb+1 striker balls 1', M(c).batters[0].balls, 1);
  eq('A1 nb+1 not a legal ball', M(c).legalBalls, 0);
  eq('A1 nb+1 label', M(c).balls[0].label, 'nb+1');
  eq('A1 nb+1 striker on strike (1 bat run = swap)', run(c, 'striker().name'), 'Batter 2');
  click(c, 'btn-nb-2');
  eq('A2 nb+2 team runs 5', M(c).runs, 5);
  eq('A2 nb+2 extras 2', scorecardExtras(c), 2);
  eq('A2 nb+2 striker (Batter 2) runs 2', M(c).batters[1].runs, 2);
  eq('A2 nb+2 striker balls 1', M(c).batters[1].balls, 1);
  eq('A2 nb+2 no swap (2 bat runs even)', run(c, 'striker().name'), 'Batter 2');
  eq('A2 still 0 legal balls', M(c).legalBalls, 0);
  click(c, 'btn-nb-3');
  eq('A3 nb+3 team runs 9', M(c).runs, 9);
  eq('A3 nb+3 extras 3', scorecardExtras(c), 3);
  eq('A3 nb+3 striker runs 3', M(c).batters[1].runs, 5);
  eq('A3 nb+3 swap (3 bat runs odd)', run(c, 'striker().name'), 'Batter 1');
  eq('A3 over total from entries = 9', run(c, 'overRuns(match.currentOverBalls)'), 9);
  run(c, 'undoLastBall();');
  eq('A4 undo nb+3 -> 5 runs', M(c).runs, 5);
  eq('A4 undo nb+3 extras 2', scorecardExtras(c), 2);
  eq('A4 undo nb+3 striker back to Batter 2', run(c, 'striker().name'), 'Batter 2');
  run(c, 'redoLastBall();');
  eq('A5 redo nb+3 -> 9 runs', M(c).runs, 9);
  eq('A5 redo nb+3 extras 3', scorecardExtras(c), 3);
  eq('A5 redo nb+3 striker Batter 1', run(c, 'striker().name'), 'Batter 1');
}

// ---------- B. Run outs with runs ----------
// Striker is run out after completing the runs; new batter comes in
// at the end the dismissed batter was at (odd runs = crossed).
{
  const c = freshContext();
  click(c, 'btn-ro-0');
  eq('B1 ro-0 runs 0', M(c).runs, 0);
  eq('B1 ro-0 wkts 1', M(c).wkts, 1);
  eq('B1 ro-0 batter out', M(c).batters[0].out, true);
  eq('B1 ro-0 howOut run out', M(c).batters[0].howOut, 'run out');
  eq('B1 ro-0 new batter on strike (0 runs)', run(c, 'striker().name'), 'Batter 3');
  eq('B1 ro-0 legal ball', M(c).legalBalls, 1);
  eq('B1 ro-0 label', M(c).balls[0].label, '0ro');
  click(c, 'btn-ro-1');
  eq('B2 ro-1 runs 1', M(c).runs, 1);
  eq('B2 ro-1 wkts 2', M(c).wkts, 2);
  eq('B2 ro-1 dismissed batter runs 1', M(c).batters[2].runs, 1);
  eq('B2 ro-1 dismissed batter balls 1', M(c).batters[2].balls, 1);
  eq('B2 ro-1 howOut run out', M(c).batters[2].howOut, 'run out');
  eq('B2 ro-1 odd run: not-out batter on strike', run(c, 'striker().name'), 'Batter 2');
  eq('B2 ro-1 odd run: new batter non-striker', run(c, 'nonStriker().name'), 'Batter 4');
  click(c, 'btn-ro-2');
  eq('B3 ro-2 runs 3', M(c).runs, 3);
  eq('B3 ro-2 wkts 3', M(c).wkts, 3);
  eq('B3 ro-2 even runs: new batter on strike', run(c, 'striker().name'), 'Batter 5');
  eq('B3 ro-2 dismissed batter (Batter 2) runs 2', M(c).batters[1].runs, 2);
  eq('B3 ro-2 no extras from run outs', scorecardExtras(c), 0);
  eq('B3 ro-2 over total 3 from entries', run(c, 'overRuns(match.currentOverBalls)'), 3);
  eq('B3 ro-2 3 legal balls', M(c).legalBalls, 3);
  run(c, 'undoLastBall();');
  eq('B4 undo ro-2 -> 1 run, 2 wkts', M(c).runs === 1 && M(c).wkts === 2, true);
  eq('B4 undo ro-2 striker back to Batter 2', run(c, 'striker().name'), 'Batter 2');
  run(c, 'redoLastBall();');
  eq('B5 redo ro-2 -> 3 runs, 3 wkts', M(c).runs === 3 && M(c).wkts === 3, true);
  eq('B5 redo ro-2 striker Batter 5', run(c, 'striker().name'), 'Batter 5');
  eq('B5 redo ro-2 howOut restored', M(c).batters[1].howOut, 'run out');
  check('B6 scorecard shows run out', c.__els['scorecard-body'].innerHTML.includes('run out'));
}

// ---------- C. Stumped off a wide ----------
// 1 run = the wide penalty only: no bat runs, no ball faced, no legal ball.
{
  const c = freshContext();
  click(c, 'btn-wide-stumped');
  eq('C1 stumped runs 1', M(c).runs, 1);
  eq('C1 stumped extras 1', scorecardExtras(c), 1);
  eq('C1 stumped wkts 1', M(c).wkts, 1);
  eq('C1 stumped howOut', M(c).batters[0].howOut, 'stumped');
  eq('C1 stumped batter runs 0', M(c).batters[0].runs, 0);
  eq('C1 stumped batter balls 0 (wide not faced)', M(c).batters[0].balls, 0);
  eq('C1 stumped not a legal ball', M(c).legalBalls, 0);
  eq('C1 stumped label', M(c).balls[0].label, 'Wwd');
  eq('C1 stumped new batter on strike', run(c, 'striker().name'), 'Batter 3');
  check('C1 scorecard shows stumped', c.__els['scorecard-body'].innerHTML.includes('stumped'));
  run(c, 'undoLastBall();');
  eq('C2 undo stumped -> 0/0', M(c).runs === 0 && M(c).wkts === 0, true);
  run(c, 'redoLastBall();');
  eq('C3 redo stumped -> 1/1', M(c).runs === 1 && M(c).wkts === 1, true);
  eq('C3 redo stumped howOut restored', M(c).batters[0].howOut, 'stumped');
}

// ---------- D. Mixed over: over totals from entries, not labels ----------
// nb+1 (2) + ro-1 (1) + stumped wide (1) + dot + 4 + dot + dot + dot
// = 8 runs, 6 legal balls, over completes.
{
  const c = freshContext();
  click(c, 'btn-nb-1');
  click(c, 'btn-ro-1');
  click(c, 'btn-wide-stumped');
  run(c, `recordBall({runs:0,label:'0'}); recordBall({runs:4,label:'4',wagonAngle:90});`);
  run(c, `recordBall({runs:0,label:'0'}); recordBall({runs:0,label:'0'}); recordBall({runs:0,label:'0'});`);
  eq('D1 mixed over completed', M(c).overs.length, 1);
  eq('D1 mixed over total 8', M(c).overs[0].runs, 8);
  eq('D1 mixed over labels', M(c).overs[0].balls.map((b) => b.label).join(' '), 'nb+1 1ro Wwd 0 4 0 0 0');
  eq('D1 mixed over extras 2 (nb penalty + wide)', scorecardExtras(c), 2);
  eq('D1 mixed over 6 legal balls', M(c).legalBalls, 6);
}

// ---------- E. Match-end guard covers the new buttons ----------
// 10 wickets in innings 2 finishes the match; no new button may score.
{
  const c = freshContext();
  run(c, 'endInnings();');
  run(c, 'for (let i=0;i<10;i++) recordBall({runs:0,label:\'W\',wicket:true});');
  eq('E setup finished', M(c).finished, true);
  eq('E setup 0/10', M(c).runs === 0 && M(c).wkts === 10, true);
  click(c, 'btn-nb-1'); click(c, 'btn-ro-1'); click(c, 'btn-wide-stumped');
  run(c, `recordBall({runs:4,label:'4'});`);
  eq('E guard: runs still 0', M(c).runs, 0);
  eq('E guard: wkts still 10', M(c).wkts, 10);
  eq('E guard: no balls added', M(c).balls.length, 10);
}

// ---------- F. howOut survives save / reload / redo ----------
{
  const c = freshContext();
  click(c, 'btn-ro-1');
  click(c, 'btn-wide-stumped');
  const c2 = freshContext({ keepStorage: true });
  eq('F1 reload runs 2', M(c2).runs, 2);
  eq('F1 reload wkts 2', M(c2).wkts, 2);
  eq('F1 reload howOut run out', M(c2).batters[0].howOut, 'run out');
  eq('F1 reload howOut stumped', M(c2).batters[1].howOut, 'stumped');
  eq('F1 reload extras 1', scorecardExtras(c2), 1);
  run(c2, 'undoLastBall();');
  eq('F2 undo stumped after reload -> 1/1', M(c2).runs === 1 && M(c2).wkts === 1, true);
  const c3 = freshContext({ keepStorage: true });
  eq('F2 reload keeps undone state', M(c3).runs === 1 && M(c3).wkts === 1, true);
  run(c3, 'redoLastBall();');
  eq('F2 redo after reload -> 2/2', M(c3).runs === 2 && M(c3).wkts === 2, true);
  eq('F2 redo howOut stumped restored', M(c3).batters[1].howOut, 'stumped');
}

// ---------- G. Regression: plain Wicket still shows 'out' ----------
{
  const c = freshContext();
  click(c, 'btn-wicket');
  eq('G1 plain wicket wkts 1', M(c).wkts, 1);
  eq('G1 plain wicket howOut out', M(c).batters[0].howOut, 'out');
  eq('G1 plain wicket runs 0', M(c).runs, 0);
  run(c, 'undoLastBall();');
  eq('G2 undo plain wicket -> 0/0', M(c).runs === 0 && M(c).wkts === 0, true);
}

// ---------- H. Run out off a wide ----------
// 1 penalty + N byes, none to the batter (batRuns: 0 — the batRunsOf
// fallback would credit runs - 1 = N as bat runs without the override).
// No ball faced, not a legal ball. Wicket falls, howOut 'run out'.
{
  const c = freshContext();
  click(c, 'btn-wide-ro-0');
  eq('H1 wro-0 runs 1', M(c).runs, 1);
  eq('H1 wro-0 extras 1', scorecardExtras(c), 1);
  eq('H1 wro-0 wkts 1', M(c).wkts, 1);
  eq('H1 wro-0 howOut run out', M(c).batters[0].howOut, 'run out');
  eq('H1 wro-0 batter runs 0', M(c).batters[0].runs, 0);
  eq('H1 wro-0 batter balls 0 (wide not faced)', M(c).batters[0].balls, 0);
  eq('H1 wro-0 not a legal ball', M(c).legalBalls, 0);
  eq('H1 wro-0 label', M(c).balls[0].label, '0wro');
  eq('H1 wro-0 batRuns override stored 0', M(c).balls[0].batRuns, 0);
  eq('H1 wro-0 batRunsOf 0, not the byes', run(c, 'batRunsOf(match.balls[0])'), 0);
  eq('H1 wro-0 new batter on strike (0 byes)', run(c, 'striker().name'), 'Batter 3');
  click(c, 'btn-wide-ro-1');
  eq('H2 wro-1 runs 3', M(c).runs, 3);
  eq('H2 wro-1 extras 3', scorecardExtras(c), 3);
  eq('H2 wro-1 wkts 2', M(c).wkts, 2);
  eq('H2 wro-1 dismissed batter (Batter 3) runs 0', M(c).batters[2].runs, 0);
  eq('H2 wro-1 dismissed batter balls 0', M(c).batters[2].balls, 0);
  eq('H2 wro-1 howOut run out', M(c).batters[2].howOut, 'run out');
  eq('H2 wro-1 odd bye: not-out batter on strike', run(c, 'striker().name'), 'Batter 2');
  eq('H2 wro-1 odd bye: new batter non-striker', run(c, 'nonStriker().name'), 'Batter 4');
  eq('H2 wro-1 batRuns override stored 0', M(c).balls[1].batRuns, 0);
  click(c, 'btn-wide-ro-2');
  eq('H3 wro-2 runs 6', M(c).runs, 6);
  eq('H3 wro-2 extras 6', scorecardExtras(c), 6);
  eq('H3 wro-2 wkts 3', M(c).wkts, 3);
  eq('H3 wro-2 even byes: new batter on strike', run(c, 'striker().name'), 'Batter 5');
  eq('H3 wro-2 dismissed batter (Batter 2) runs 0', M(c).batters[1].runs, 0);
  eq('H3 wro-2 dismissed batter balls 0', M(c).batters[1].balls, 0);
  eq('H3 wro-2 label', M(c).balls[2].label, '2wro');
  eq('H3 wro-2 0 legal balls', M(c).legalBalls, 0);
  check('H3 scorecard shows run out', c.__els['scorecard-body'].innerHTML.includes('run out'));
  run(c, 'undoLastBall();');
  eq('H4 undo wro-2 -> 3/2', M(c).runs === 3 && M(c).wkts === 2, true);
  eq('H4 undo wro-2 striker back to Batter 2', run(c, 'striker().name'), 'Batter 2');
  run(c, 'redoLastBall();');
  eq('H5 redo wro-2 -> 6/3', M(c).runs === 6 && M(c).wkts === 3, true);
  eq('H5 redo wro-2 striker Batter 5', run(c, 'striker().name'), 'Batter 5');
  eq('H5 redo wro-2 howOut restored', M(c).batters[1].howOut, 'run out');
  eq('H5 redo wro-2 batRuns still 0', M(c).balls[2].batRuns, 0);
}

// ---------- I. Mixed over with wide run outs: totals from entries ----------
// wro-0 (1) + wro-1 (2) + 4 + 5 dots = 7 runs, 6 legal balls, over completes.
{
  const c = freshContext();
  click(c, 'btn-wide-ro-0');
  click(c, 'btn-wide-ro-1');
  run(c, `recordBall({runs:4,label:'4',wagonAngle:90});`);
  run(c, `recordBall({runs:0,label:'0'}); recordBall({runs:0,label:'0'}); recordBall({runs:0,label:'0'}); recordBall({runs:0,label:'0'}); recordBall({runs:0,label:'0'});`);
  eq('I1 mixed over completed', M(c).overs.length, 1);
  eq('I1 mixed over total 7', M(c).overs[0].runs, 7);
  eq('I1 mixed over labels', M(c).overs[0].balls.map((b) => b.label).join(' '), '0wro 1wro 4 0 0 0 0 0');
  eq('I1 mixed over extras 3 (wide penalties + byes)', scorecardExtras(c), 3);
  eq('I1 mixed over 6 legal balls', M(c).legalBalls, 6);
  eq('I1 mixed over 2 wkts', M(c).wkts, 2);
}

// ---------- J. Match-end guard covers the wide run-out buttons ----------
{
  const c = freshContext();
  run(c, 'endInnings();');
  run(c, 'for (let i=0;i<10;i++) recordBall({runs:0,label:\'W\',wicket:true});');
  eq('J setup finished', M(c).finished, true);
  click(c, 'btn-wide-ro-0'); click(c, 'btn-wide-ro-1'); click(c, 'btn-wide-ro-2');
  eq('J guard: runs still 0', M(c).runs, 0);
  eq('J guard: wkts still 10', M(c).wkts, 10);
  eq('J guard: no balls added', M(c).balls.length, 10);
}

// ---------- K. Wide run-out howOut + batRuns survive save / reload / redo ----------
{
  const c = freshContext();
  click(c, 'btn-wide-ro-1');
  click(c, 'btn-wide-ro-2');
  const c2 = freshContext({ keepStorage: true });
  eq('K1 reload runs 5', M(c2).runs, 5);
  eq('K1 reload wkts 2', M(c2).wkts, 2);
  eq('K1 reload howOut run out (Batter 1)', M(c2).batters[0].howOut, 'run out');
  eq('K1 reload howOut run out (Batter 2)', M(c2).batters[1].howOut, 'run out');
  eq('K1 reload batRuns 0 on both', M(c2).balls[0].batRuns === 0 && M(c2).balls[1].batRuns === 0, true);
  eq('K1 reload extras 5', scorecardExtras(c2), 5);
  eq('K1 reload dismissed batters 0 runs', M(c2).batters[0].runs === 0 && M(c2).batters[1].runs === 0, true);
  eq('K1 reload dismissed batters 0 balls', M(c2).batters[0].balls === 0 && M(c2).batters[1].balls === 0, true);
  run(c2, 'undoLastBall();');
  eq('K2 undo wro-2 after reload -> 2/1', M(c2).runs === 2 && M(c2).wkts === 1, true);
  const c3 = freshContext({ keepStorage: true });
  eq('K2 reload keeps undone state', M(c3).runs === 2 && M(c3).wkts === 1, true);
  run(c3, 'redoLastBall();');
  eq('K2 redo after reload -> 5/2', M(c3).runs === 5 && M(c3).wkts === 2, true);
  eq('K2 redo howOut run out restored', M(c3).batters[1].howOut, 'run out');
  eq('K2 redo batRuns still 0', M(c3).balls[1].batRuns, 0);
}

console.log('\nSCORING HARNESS: ' + pass + ' passed, ' + fail + ' failed');
if (fail) { console.log('Failures:'); failures.forEach((f) => console.log(' - ' + f)); process.exit(1); }
