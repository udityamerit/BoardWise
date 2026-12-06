#!/usr/bin/env node
/* The test page going out of view: a screen that turned off is told apart from another app or tab, and nothing is submitted
   for the first.   Run:  node tools/test-away.js
   awayVerdict(timeAway, timeAwake, earlierWarnings): both times in ms, "awake" being the clock that stops while the phone sleeps. */
'use strict';
const { awayVerdict, awayStats, AWAY } = require('./lib-app-harness.js')().__X;
const S = 1000, M = 60 * S;
const cases = [
  // name, away, awake, warned before, expected
  ['a swipe and back (2 s)', 2 * S, 2 * S, 0, 'blink'],
  ['screen timed out for 2 minutes, phone slept after 5 s', 2 * M, 5 * S, 0, 'off'],
  ['screen off 30 s, slept after 12 s', 30 * S, 12 * S, 0, 'off'],
  ['screen off 10 minutes, still awake the first 20 s', 10 * M, 20 * S, 0, 'off'],
  ['screen off again and again: never a warning', 3 * M, 8 * S, AWAY.times, 'off'],
  ['another app for 90 s, phone awake the whole time', 90 * S, 90 * S, 0, 'warn'],
  ['another tab for 20 s', 20 * S, 20 * S, 0, 'warn'],
  ['a clock that cannot tell it slept (away = awake)', 5 * M, 5 * M, 1, 'warn'],
  ['app for 1 min, then the phone locked for 4 min (awake 60 s)', 5 * M, 60 * S, 0, 'off'],
  ['app for 90 s, then locked for 4 min (awake 90 s: too long awake)', 5.5 * M, 90 * S, 0, 'warn'],
  ['asleep only a little of the time away', 60 * S, 40 * S, 0, 'warn'],
  ['first time: a warning', 90 * S, 90 * S, 0, 'warn'],
  ['second time: a warning', 90 * S, 90 * S, 1, 'warn'],
  ['third time: submitted', 90 * S, 90 * S, AWAY.times - 1, 'left'],
  ['a short look the third time: still submitted', 20 * S, 20 * S, AWAY.times - 1, 'left'],
  ['awake clock a little ahead of the wall clock', 40 * S, 41 * S, 0, 'warn'],
  ['a page killed in the background (no awake clock: awake = away)', 8 * M, 8 * M, 0, 'warn'],
  ['clock set back while away', -5 * S, 0, 0, 'blink']
];
let bad = 0;
cases.forEach(([name, away, awake, warned, want]) => {
  const got = awayVerdict(away, awake, warned);
  if (got !== want) { bad++; console.log(`FAIL ${name}: expected ${want}, got ${got}`); }
});
/* the totals shown on the result and in the report */
const st = awayStats({ aw: [{ k: 'off', s: 120 }, { k: 'off', s: 60 }, { k: 'blink', s: 2 }, { k: 'warn', s: 45 }, { k: 'left', s: 30 }] });
const ok = st.off === 2 && st.offS === 180 && st.bad === 2 && st.badS === 75;
if (!ok) { bad++; console.log('FAIL awayStats: ' + JSON.stringify(st)); }
const none = awayStats({});
if (none.off || none.bad) { bad++; console.log('FAIL awayStats of a test with no record'); }
console.log(`away: ${cases.length + 2 - bad}/${cases.length + 2} passed`);
process.exit(bad ? 1 : 0);
