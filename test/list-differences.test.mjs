// Why an element is in a list, why it is missing, and why it is at another place.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { howcome, temporaryFolder } from './helpers/record.mjs';

function stepsOf(t, program) {
  const folder = temporaryFolder(t, { 'main.js': `const assert = require('node:assert');\n${program}` });
  assert.equal(howcome(folder, '--quiet', 'node', 'main.js').status, 1);
  return JSON.parse(howcome(folder, 'why', '--json').stdout).steps;
}

/**
 * Name, program, start of the line that decided it, and what the answer says there. The deciding line is among the
 * first three steps, and the step for the comparison tells the difference.
 */
const CASES = [
  [
    'filter kept an element',
    `const limit = Number('2');
const found = [1, 2, 3]
  .filter((x) => x >= limit);
assert.deepEqual(found, [3]);`,
    '.filter(',
    /filter\(\) kept 2 \(element 1\).*2 >= 2 is true/,
    /only the first list has 2 \(element 0\)/,
  ],
  [
    'filter left out an element of a list of objects',
    `const rows = [{ id: 1, n: 5 }, { id: 2, n: 1 }, { id: 3, n: 7 }];
const ids = rows
  .filter((row) => row.n > 4)
  .map((row) => row.id);
assert.deepEqual(ids, [1, 2, 3]);`,
    '.filter(',
    /filter\(\) left out \{ id: 2, n: 1 \} \(element 1\).*1 > 4 is false/,
    /only the second list has 2 \(element 1\)/,
  ],
  [
    'a loop skipped an element',
    `const found = [];
for (const x of [4, 5, 6, 7]) {
  if (x % 2 === 0 || x > 6)
    found.push(x);
}
assert.deepEqual(found, [4, 5, 6, 7]);`,
    'if (x % 2',
    /condition is false/,
    /only the second list has 5 \(element 1\)/,
  ],
  [
    'a loop ended too early',
    `const found = [];
for (const x of [4, 5, 6, 7]) {
  if (x > 5) break;
  found.push(x);
}
assert.deepEqual(found, [4, 5, 6]);`,
    'if (x > 5) break;',
    /6 > 5 is true/,
    /only the second list has 6 \(element 2\)/,
  ],
  [
    'an element was pushed that does not belong there',
    `const found = [1];
found.push(2);
found.push(3);
found.push(4);
assert.deepEqual(found, [1, 2, 4]);`,
    'found.push(3);',
    /3/,
    /only the first list has 3 \(element 2\)/,
  ],
  [
    'an element was taken away',
    `const queue = [1, 2, 3];
const first = queue.shift();
queue.push(4);
assert.deepEqual(queue, [1, 2, 3, 4]);`,
    'const first = queue.shift();',
    /shift/,
    /only the second list has 1 \(element 0\)/,
  ],
  [
    'an element was cut off',
    `const all = [1, 2, 3, 4];
const size = Number('2');
const page = all.slice(0, size);
const copy = [...page].map((x) => x);
assert.deepEqual(copy, [1, 2, 3]);`,
    'const page = all.slice(0, size);',
    /slice/,
    /only the second list has 3 \(element 2\)/,
  ],
  [
    'the elements were spread, joined and reversed',
    `const small = [1, 2, 3, 4]
  .filter((x) => x < 4);
const all = [0, ...small].concat([9]).toReversed();
assert.deepEqual(all, [9, 2, 1, 0]);`,
    '.filter(',
    /filter\(\) kept 3 \(element 2\)/,
    /only the first list has 3 \(element 1\)/,
  ],
  [
    'a nested list',
    `const user = { name: 'Ada', roles: ['admin', 'guest'] };
user.roles.push('root');
assert.deepEqual(user, { name: 'Ada', roles: ['admin', 'guest'] });`,
    "user.roles.push('root');",
    /root/,
    /in \.roles, only the first list has "root" \(element 2\)/,
  ],
  [
    'a Set',
    `const seen = new Set();
for (const x of [1, 2, 3])
  if (x !== 2) seen.add(x);
assert.deepEqual(seen, new Set([1, 2, 3]));`,
    'if (x !== 2)',
    /2 !== 2 is false/,
    /only the second Set has 2/,
  ],
  [
    'sorted as text',
    `const sizes = [10, 9, 1];
sizes.sort();
assert.deepEqual(sizes, [1, 9, 10]);`,
    'sizes.sort();',
    /text/,
    /the same elements in another order: element 1 is 10 in the first list and 9 in the second/,
  ],
  [
    'sorted by a boolean',
    `const sizes = [3, 1, 2];
const sorted = sizes
  .toSorted((a, b) => a > b);
assert.deepEqual(sorted, [1, 2, 3]);`,
    '.toSorted(',
    /the function gave (true|false) for .*it counts as [01], and only a number below 0/,
    /same elements in another order/,
  ],
];

for (const [name, program, line, note, difference] of CASES)
  test(name, (t) => {
    const steps = stepsOf(t, program);
    const shown = steps.map(({ rank, code, notes }) => `${rank} ${code} | ${notes.join('; ')}`).join('\n');
    const comparison = steps.find(({ code }) => code.startsWith('assert.deepEqual'));
    assert.match(comparison.notes[0], difference, shown);
    const step = steps.find(({ code }) => code.startsWith(line));
    assert.ok(step && step.rank <= 3, shown);
    assert.match(step.notes.join('; '), note, shown);
  });

test('a rejection for another reason is no cause', (t) => {
  const steps = stepsOf(
    t,
    `const bills = [{ id: 1, isPaid: false, days: 40 }, { id: 2, isPaid: true, days: 50 }, { id: 3, isPaid: false, days: 30 }];
const open = bills
  .filter((bill) => !bill.isPaid)
  .filter((bill) => bill.days > 30);
assert.deepEqual(open.map((bill) => bill.id), [1, 3]);`,
  );
  const notes = steps.flatMap((step) => step.notes).join('\n');
  assert.match(notes, /filter\(\) left out \{ id: 3/);
  assert.doesNotMatch(notes, /filter\(\) left out \{ id: 2/);
});

test('nothing is said about elements that differ in a way that is not known', (t) => {
  const [first] = stepsOf(
    t,
    `const [a, b] = [Symbol('x'), Symbol('x')];
assert.deepEqual([a, a], [a, b]);`,
  );
  assert.doesNotMatch(first.notes.join('; '), /list has|same elements/);
});
