// Every damage of a trace gives the same clear message, wherever it is.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { openTrace } from '../dist/trace/folder.js';
import { howcome, temporaryFolder } from './helpers/record.mjs';

const SOURCE = `const list = [1, 'two', { three: 3n }];
list.push(new Map([['key', list]]));
function longest(texts) { return texts.map(String).sort((x, y) => y.length - x.length)[0]; }
console.log(longest(list), 'x'.repeat(5000).length);`;

function recorded(t) {
  const folder = temporaryFolder(t, { 'main.js': SOURCE });
  howcome(folder, '--quiet', 'node', 'main.js');
  const last = join(folder, '.howcome', 'last');
  return {
    folder,
    path: join(
      last,
      readdirSync(last).find((name) => name.endsWith('.trace')),
    ),
  };
}

const isRefused = (path) =>
  assert.throws(() => openTrace(path), {
    name: 'Error',
    message: /\.trace (is damaged or was cut off|was written by another version of howcome)$/,
  });

test('one wrong bit anywhere', (t) => {
  const { path } = recorded(t);
  const data = readFileSync(path);
  assert.ok(openTrace(path).end > 1);
  // A prime number, so that all columns and all positions inside a number have their turn.
  for (let at = 0; at < data.length; at += 97) {
    const wrong = Buffer.from(data);
    wrong[at] ^= 1 << (at % 8);
    writeFileSync(path, wrong);
    isRefused(path);
  }
});

test('a part that was never written, or is missing', (t) => {
  const { path } = recorded(t);
  const data = readFileSync(path);
  for (const at of [0, 8, 100, data.length >> 1, data.length - 100, data.length - 9, data.length - 1]) {
    writeFileSync(path, data.subarray(0, at));
    isRefused(path);
    writeFileSync(path, Buffer.concat([data.subarray(0, at), Buffer.alloc(data.length - at)]));
    isRefused(path);
    writeFileSync(path, Buffer.concat([data.subarray(0, at), data.subarray(at + 8)]));
    isRefused(path);
  }
});

test('the question says it in one line', (t) => {
  const { folder, path } = recorded(t);
  const data = readFileSync(path);
  data[data.length >> 1] ^= 4;
  writeFileSync(path, data);
  const { status, stdout, stderr } = howcome(folder, 'why', 'main.js:4');
  assert.equal(stdout, '');
  assert.equal(status, 3);
  assert.match(stderr, /^[^\n]*is damaged or was cut off[^\n]*\n$/);
});

test('a trace of the first format', (t) => {
  const { path } = recorded(t);
  const data = readFileSync(path);
  data.write('HOWCOME1', 'latin1');
  writeFileSync(path, data);
  assert.throws(() => openTrace(path), /was written by another version of howcome/);
});
