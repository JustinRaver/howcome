// The first sentence of an answer about a line is about the value of its code, and never of a part of it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { investigate, temporaryFolder } from './helpers/record.mjs';

const LINES = [
  [`const list = [];`, 'list is []'],
  [`list.push('a');`, `list.push('a') is 1`],
  [`list.push(...[2, 3]);`, 'list.push(...[2, 3]) is 3'],
  [`console.log('hi');`, `console.log('hi') prints "hi"`],
  [`const map = new Map();`, 'map is Map {}'],
  [`map.set('k', 1);`, `map.set('k', 1) is Map { "k" → 1 }`],
  [`new Set().add(2);`, 'new Set().add(2) is Set { 2 }'],
  [`[1].forEach((v) => v);`, '[1].forEach((v) => v) is undefined'],
  [`[3, 4].map((v) => v * 2);`, '[3, 4].map((v) => v * 2) is [6, 8]'],
  [`try { JSON.parse('{'); } catch {}`, 'JSON.parse("{") threw'],
  [`let n = 1;`, 'n is 1'],
  [`n++;`, 'n is 2'],
  [`const o = { a: 1 };`, 'o is { a: 1 }'],
  [`o.a++;`, 'o.a is 2'],
  [`o.a += 5;`, 'o.a is 7'],
  [`n > 1 ? 'more' : 'less';`, `n > 1 ? 'more' : 'less' is "more"`],
  [`for (const x of [5, 6]) list.includes(x);`, 'x is 6 (the last of 2 values)'],
  [`const twice = (x) => { return 2 * x; };`, 'the function returns 8 (the last of 2 values)'],
  [`twice(3) + twice(4);`, 'twice(3) + twice(4) is 14'],
];

test('the headline about a line', (t) => {
  const folder = temporaryFolder(t, { 'main.mjs': LINES.map(([code]) => code).join('\n') });
  const { investigation } = investigate(folder, 'node', 'main.mjs');
  const [file] = investigation.files('main.mjs');
  const said = LINES.map(
    (_, i) => investigation.at(file, { path: 'main.mjs', line: i + 1, column: null }, null).summary,
  );
  assert.deepEqual(
    said,
    LINES.map(([, headline]) => headline),
  );
});
