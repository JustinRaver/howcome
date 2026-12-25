// Values that are wrong because something did not happen: the skipped code and its condition belong to the answer.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { howcome, temporaryFolder } from './helpers/record.mjs';

/** Whether the line with the comment `// cause` is in the answer to why the program failed. */
function findsCause(t, program) {
  const folder = temporaryFolder(t, { 'main.js': program });
  assert.equal(howcome(folder, '--quiet', 'node', 'main.js').status, 1);
  const { steps } = JSON.parse(howcome(folder, 'why', '--json').stdout);
  const line = program.split('\n').findIndex((text) => text.includes('// cause')) + 1;
  assert.ok(line > 0);
  const lines = steps.map((step) => step.line);
  assert.ok(lines.includes(line), `line ${line} is not in ${lines}`);
}

test('an earlier round of a loop that did not end it', (t) =>
  findsCause(
    t,
    `const checks = [
  (text) => text === String('y'), // cause
  (text) => text === 'b',
  (text) => text === 'c',
];
function any(text) {
  for (const check of checks) {
    const found = check(text);
    if (found) return found;
  }
  return false;
}
if (!any('x')) throw new Error('no match');`,
  ));

test('a value that was not added to a Set', (t) =>
  findsCause(
    t,
    `const assert = require('node:assert');
function pick(list, isGood) {
  const found = new Set();
  for (const item of list) if (isGood(item)) found.add(item);
  return [...found];
}
const isGood = (item) => item === String('A'); // cause
assert.deepStrictEqual(pick(['a', 'b'], isGood), ['a']);`,
  ));

test('a property that was not copied with a computed key', (t) =>
  findsCause(
    t,
    `const allowed = new Set(['name']); // cause
function copy(from) {
  const to = Object.create(null);
  for (const key in from) {
    if (allowed.has(key)) to[key] = from[key];
  }
  return to;
}
const { size } = copy({ name: 'a', size: 3 });
if (size !== 3) throw new Error('no size');`,
  ));

test('a spread array that is empty', (t) =>
  findsCause(
    t,
    `const all = [];
if (Number('1') > 1) all.push('a'); // cause
const copy = [...all];
if (copy.length !== 1) throw new Error('empty');`,
  ));

test('a call that was skipped, by what the function would have changed', (t) =>
  findsCause(
    t,
    `const state = { output: '' };
const append = (text) => {
  state.output += text;
};
for (const part of ['a', 'b']) {
  if (part === String('A')) append(part); // cause
}
if (state.output !== 'a') throw new Error('empty');`,
  ));

test('an error that came back through code that is not recorded', (t) =>
  findsCause(
    t,
    `const names = { first: 'a' };
const read = (key) => names[key].length;
const wrap = new Function('read', 'fail', 'try { return read("last"); } catch (error) { fail(error); }'); // cause
wrap(read, (error) => {
  throw new Error('wrapped: ' + error.message);
});`
      .replace(' // cause', '')
      .replace('names[key].length;', 'names[key].length; // cause'),
  ));
