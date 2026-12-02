#!/usr/bin/env node
/* The answer box accepts typing and refuses blocks of text put in without a paste event.   Run:  node tools/test-typed-only.js */
'use strict';
const { isBulkInsert } = require('./lib-app-harness.js')().__X;
const long = 'Tourism earns foreign exchange, creates jobs for local people and supports handicrafts.';
const cases = [
  ['one letter', 'Touris', 'Tourism', false],
  ['autocomplete word', 'The popul', 'The population ', false],
  ['autocorrect in the middle', 'teh cat sat', 'the cat sat', false],
  ['new line', 'Point one.', 'Point one.\n', false],
  ['new line in the middle', 'ab', 'a\nb', false],
  ['Hindi word', 'भारत ', 'भारत महान ', false],
  ['short voice phrase', '', 'tourism gives many jobs ', false],
  ['deleting everything', long, '', false],
  ['whole answer at once', '', long, true],
  ['block appended', 'My answer: ', 'My answer: ' + long, true],
  ['block replacing the answer', 'tourism good', long, true],
  ['two short lines at once', '', '1. Jobs\n2. Money', true]
];
let bad = 0;
cases.forEach(([name, a, b, want]) => { if (isBulkInsert(a, b) !== want) { bad++; console.log('FAIL ' + name + ': expected ' + (want ? 'refused' : 'accepted')); } });
console.log(`typed-only: ${cases.length - bad}/${cases.length} passed`);
process.exit(bad ? 1 : 0);
