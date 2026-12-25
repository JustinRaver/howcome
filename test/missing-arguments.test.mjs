// An argument that was not passed is undefined, whatever the program has put into the prototype of arrays.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { howcome, temporaryFolder } from './helpers/record.mjs';

for (const [kind, make] of [
  ['an arrow function', '(a, b = 5, { c } = { c: 6 }, ...rest) => [a, b, c, rest.length]'],
  ['a generator', 'function* (a, b = 5, { c } = { c: 6 }, ...rest) { return [a, b, c, rest.length]; }'],
  [
    'a function that declares a parameter again',
    'function (a, b = 5, { c } = { c: 6 }, ...rest) { var a; return [a, b, c, rest.length]; }',
  ],
])
  test(`${kind} gets its default values`, (t) => {
    const source = `let reads = 0;
Object.defineProperty(Array.prototype, 0, { get() { reads++; return 'wrong'; }, configurable: true });
Array.prototype[1] = 'wrong';
const f = ${make};
const results = [f(1), f(1, 2), f(1, undefined, { c: 3 }), f(1, 2, { c: 3 }, 4), f()];
const before = reads;
delete Array.prototype[0];
delete Array.prototype[1];
console.log(JSON.stringify(results.map((one) => (Array.isArray(one) ? one : one.next().value))), before);`;
    const folder = temporaryFolder(t, { 'main.js': source });
    const plain = spawnSync(process.execPath, ['main.js'], { cwd: folder, encoding: 'utf8' });
    const recorded = howcome(folder, '--quiet', 'node', 'main.js');
    assert.equal(plain.stdout, '[[1,5,6,0],[1,2,6,0],[1,5,3,0],[1,2,3,1],[null,5,6,0]] 0\n');
    assert.equal(recorded.stdout, plain.stdout);
  });
