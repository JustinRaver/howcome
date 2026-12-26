// The work for the comparison of two lists grows with their length, and not faster. It is counted and not measured,
// so that a slow computer changes nothing.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Elements } from '../dist/answer/elements.js';
import { Trace } from '../dist/trace/read.js';
import { investigate, temporaryFolder } from './helpers/record.mjs';

const LENGTH = 1500;
const GROWTH = 4;
const MOST = 1.5 * GROWTH;
/** Everything that goes over many events, elements or properties looks at them with one of these. */
const COUNTED = [
  [Trace.prototype, ['kind', 'decision', 'list', 'value']],
  [Map.prototype, ['get']],
  [Set.prototype, ['add']],
];

const all = (n) => `const all = Array.from({ length: ${n} }, (_, i) => i);`;
const loop = (n, body) => `const [found, all] = [[], []];
for (let i = 0; i < ${n}; i++) {
  all.push(i);
  ${body}
}`;
const compare = (list) => `assert.deepEqual(${list}, all);`;

const PROGRAMS = {
  'half of the elements': (n) => [all(n), 'const found = all.filter((x) => x % 2);', compare('found')],
  'other elements': (n) => [all(n), 'const found = all.map((x) => x + 0.5);', compare('found')],
  objects: (n) => [
    `const all = Array.from({ length: ${n} }, (_, i) => ({ i }));`,
    'const found = all.filter(({ i }) => i % 100).map((x) => ({ ...x }));',
    compare('found'),
  ],
  'a loop': (n) => [loop(n, 'if (i % 100) found.push(i);'), compare('found')],
  'elements in front': (n) => [loop(n, 'found.unshift(i);'), compare('found')],
  'elements that were taken away': (n) => [
    loop(n, 'found.push(i);'),
    `for (let i = 0; i < ${n / 2}; i++) found.shift();`,
    compare('found'),
  ],
  'two halves': (n) => [
    all(n),
    `const found = all.slice(${n / 2}).concat(all.slice(0, ${n / 2}));`,
    compare('found'),
  ],
  'another order': (n) => [
    `const mixed = Array.from({ length: ${n} }, (_, i) => (i * 7919) % ${n});`,
    'const all = mixed.toSorted((x, y) => x - y);',
    'const found = mixed.toSorted((x, y) => y - x);',
    compare('found'),
  ],
  'names of properties': (n) => [
    'const map = {};',
    `for (let i = 0; i < ${n}; i++) if (i % 100) map['k' + i] = i;`,
    `const all = Array.from({ length: ${n} }, (_, i) => 'k' + i);`,
    compare('Object.keys(map)'),
  ],
  Sets: (n) => [
    loop(n, 'if (i % 100) found.push(i);'),
    'const [some, whole] = [new Set(), new Set()];',
    'for (const x of found) some.add(x);',
    'for (const x of all) whole.add(x);',
    'assert.deepEqual(some, whole);',
  ],
};

function workOf(run) {
  let work = 0;
  const originals = COUNTED.flatMap(([prototype, names]) =>
    names.map((name) => [prototype, name, prototype[name]]),
  );
  for (const [prototype, name, original] of originals)
    prototype[name] = function (x, y) {
      work++;
      return original.call(this, x, y);
    };
  try {
    run();
  } finally {
    for (const [prototype, name, original] of originals) prototype[name] = original;
  }
  return work;
}

for (const [name, program] of Object.entries(PROGRAMS))
  test(name, (t) => {
    const [few, many] = [LENGTH, LENGTH * GROWTH].map((n) => {
      const source = ["const assert = require('node:assert');", ...program(n)].join('\n');
      const folder = temporaryFolder(t, { 'main.js': source });
      const { investigation } = investigate(folder, 'node', 'main.js');
      const { event } = investigation.trace.header.failures[0];
      return workOf(() => assert.ok(investigation.explainer.slice([event]).events.size > 1));
    });
    assert.ok(many <= MOST * few, `from ${few} to ${many} steps`);
  });

/** How many values `splice` has to move to other places. */
function movesOf(run) {
  const { splice } = Array.prototype;
  let moves = 0;
  Array.prototype.splice = function (start, ...rest) {
    moves += Math.max(0, this.length - start);
    return splice.call(this, start, ...rest);
  };
  try {
    run();
  } finally {
    Array.prototype.splice = splice;
  }
  return moves;
}

for (const [name, removed, added] of [
  ['put in front', 0, [null]],
  ['taken from the front', 1, []],
])
  test(`elements that are ${name} move few others, forwards and backwards`, () => {
    const length = 100_000;
    const steps = 2000;
    const list = Elements.of(Array.from({ length }, () => null));
    const moves = movesOf(() => {
      const changes = Array.from({ length: steps }, () => list.replace(0, removed, added));
      for (const gone of changes.reverse()) list.replace(0, added.length, gone);
    });
    assert.equal(list.length, length);
    assert.ok(moves < steps * 10_000, `${moves} moves`);
  });
