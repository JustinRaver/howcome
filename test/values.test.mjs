// Shown values must have existed, and nothing may be blamed on unrecorded code that recorded code did.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { investigate, temporaryFolder } from './helpers/record.mjs';
import { check } from '../bench/truth/check.mjs';

/** One statement per line; the comment is what the variable (or the named one) must be said to be. */
const PROGRAM = `const { merge } = require('change');
const parsed = JSON.parse('{"list":[1,2,3],"name":"n"}');
const { name, ...others } = parsed; // others: { list: [1, 2, 3] }
const second = [...'k=v'.split('=')][1]; // "v"
const value = Object.values(parsed)[0]; // [1, 2, 3]
const sliced = parsed.list.slice(1)[0]; // 2
const joined = [].concat(parsed.list)[0]; // 1
const sorted = parsed.list.sort((a, b) => b - a)[0]; // 3
const built = Object.fromEntries([['a', parsed.list[0]]]); // { a: 3 }
const more = [...'k=v'.split('='), 'x']; // ["k", "v", "x"]
let calls = 0;
const source = { get id() { return ++calls; }, b: 2 };
const spread = { ...source }; // { id: 1, b: 2 }
const { b, ...rest } = source; // rest: { id: 2 }
const seen = new Set(['a', 'b']);
seen.delete('a');
seen.add('c');
const members = seen; // Set { "b", "c" }
const size = seen.size; // 2
const key = { k: 1 };
const map = new Map([[key, 1], [1, 'one'], ['1', 'text']]);
const entries = map; // Map { { k: 1 } → 1, 1 → "one", "1" → "text" }
const queue = [1, 2, 3];
queue.length = 0;
queue.push(9);
const waiting = queue; // [9]
const frozen = Object.freeze({ a: 1 });
frozen.a = 2;
const unchanged = frozen; // { a: 1 }
const bytes = new Uint8Array(2);
bytes[0] = 300;
const byte = bytes[0]; // 44
bytes.set([7, 8]);
const copied = bytes; // Uint8Array [7, 8]
const settings = { region: 'EU' };
merge(settings, { region: 'US' });
const merged = settings; // { region: "US" }
const date = new Date(Date.UTC(2020, 0, 1));
date.setUTCMonth(1);
const moved = date; // Date 2020-02-01T00:00:00.000Z
const point = { x: 1, y: 2 };
Reflect.deleteProperty(point, 'x');
const reflected = point; // { y: 2 }
delete point.y;
const empty = point; // {}
const holes = [1, , 3, , ]; // [1, empty, 3, empty]
const emitter = new (require('events'))();
emitter.on('x', () => {});
const count = emitter.listenerCount('x'); // 1
const callbacks = [];
callbacks.push(() => 1);
const kept = callbacks; // [() => 1]
class Shape { get sides() { return 4; } }
const shape = Object.defineProperty(new Shape(), 'sides', { value: 3, configurable: true });
delete shape.sides;
const sides = shape.sides; // 4
const nested = { a: { b: { c: 1 } } }; // { a: { b: {…} } }
`;

/** Records a program and answers questions about it. */
function record(t, files) {
  const { investigation, status, stderr } = investigate(temporaryFolder(t, files), 'node', 'main.js');
  assert.equal(status, 0, stderr);
  const [file] = investigation.files('main.js');
  const at = (line) => ({ path: 'main.js', line, column: null });
  return {
    why: (line, name = null) => investigation.at(file, at(line), name),
    values: (line, name) => investigation.values(file, at(line), name, 100).values.map(({ value }) => value),
  };
}

const notes = ({ steps }) => steps.flatMap((step) => step.notes).join('\n');

test('values after every kind of change', async (t) => {
  const { why } = record(t, {
    'main.js': PROGRAM,
    'node_modules/change/index.js':
      'exports.merge = (target, extra) => {\n  for (const key in extra) target[key] = extra[key];\n};',
  });
  const lines = PROGRAM.split('\n');
  const lineOf = (text) => lines.findIndex((line) => line.startsWith(text)) + 1;
  lines.forEach((line, i) => {
    const [, declared, comment] = /^const (\w+)?.* \/\/ (.*)$/.exec(line) ?? [];
    if (!comment) return;
    const [, other, shown] = /^(?:(\w+): )?(.*)$/.exec(comment);
    const variable = other ?? declared;
    const answer = why(i + 1, variable);
    assert.equal(answer.summary, `${variable} is ${shown}`);
    if (variable !== 'merged' && variable !== 'count')
      assert.doesNotMatch(notes(answer), /by code that is not recorded/, line);
  });
  const about = (name) => why(lineOf(`const ${name} =`), name);
  const showsLine = (name, text) =>
    assert.ok(
      about(name).steps.some((step) => step.line === lineOf(text)),
      name,
    );
  await t.test('the line that changed the object is part of the answer', () => {
    showsLine('size', "seen.delete('a')");
    showsLine('waiting', 'queue.push(9)');
    showsLine('merged', 'merge(settings');
    showsLine('moved', 'date.setUTCMonth');
    showsLine('reflected', 'Reflect.deleteProperty');
  });
  await t.test('an assignment that did nothing or something else', () => {
    const value = why(lineOf('frozen.a = 2'));
    assert.match(value.summary, /assignment of 2 to frozen\.a has no effect: the property cannot be changed/);
    assert.match(notes(about('byte')), /becomes 44, because it cannot hold 300/);
  });
  await t.test('a change by a package', () => {
    assert.match(notes(about('merged')), /"region" is "US": it was changed by code that is not recorded/);
  });
  await t.test('a change by a builtin', () => {
    assert.match(notes(about('copied')), /"0" is 7 after bytes\.set\(\[7, 8\]\)/);
  });
});

test('the element that a loop had in its hands', (t) => {
  const { why, values } = record(t, {
    'main.js': `const zero = Number('0');
const one = Number('1');
const other = Number('-0') + 0;
const map = new Map();
map.set('a', zero);
map.set('b', one);
map.set('c', other);
for (const [key, value] of map) {
  if (key === 'a') map.delete('a');
  if (key === 'c') value.nope;
  const now = value;
}
(async () => {
  const list = [zero, one, other];
  for await (const item of list) {
    const got = item;
  }
})();
const equal = [zero, one, other].sort((x, y) => x - y);`,
  });
  const lines = (answer) => answer.steps.map(({ line }) => line);
  assert.deepEqual(values(11, 'now'), ['0', '1', '0']);
  assert.deepEqual(lines(why(11, 'now')).slice(0, 4), [11, 8, 7, 3]);
  assert.deepEqual(values(16, 'got'), ['0', '1', '0']);
  assert.ok(lines(why(16, 'got')).includes(3) && !lines(why(16, 'got')).includes(1));
  // The comparison got one of two equal elements, and nobody can tell which.
  assert.ok(!lines(why(19, 'x')).includes(1) && !lines(why(19, 'x')).includes(3));
});

test('generated programs: every answer agrees with a plain run', (t) => {
  const { answers, wrong } = check(
    join(temporaryFolder(t), 'truth'),
    Array.from({ length: 12 }, (_, i) => 700001 + i),
  );
  assert.deepEqual(wrong, []);
  assert.ok(answers > 1000, `only ${answers} answers`);
});
