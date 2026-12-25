// Objects with very many elements or changes: the program decides how many, and no call can have so many arguments.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { howcome, temporaryFolder } from './helpers/record.mjs';

/** Records a program and answers a question about it. */
function answered(t, source, ...question) {
  const folder = temporaryFolder(t, { 'main.js': source });
  const { status, stderr } = howcome(folder, '--quiet', 'node', 'main.js');
  assert.equal(status, 0, stderr);
  const answer = howcome(folder, 'why', ...question);
  assert.equal(answer.status, 0, answer.stderr);
  return answer.stdout.replace(/\s+/g, ' ');
}

test('an object that one call has given very many elements', (t) => {
  const source = `const all = Array.from({ length: 30_000 }, (_, i) => i);
const holder = { list: [] };
const same = holder.list;
same.push(...all);
const count = holder.list.length;
console.log(count);`;
  assert.match(answered(t, source, 'main.js:6', 'count'), /holder\.list\.length is 30000/);
});

test('an object that was changed very often before the question', (t) => {
  const source = `const o = { v: 0 };
for (let i = 0; i < 150_000; i++) o.v = i;
console.log(o);`;
  assert.match(answered(t, source, 'main.js:3', 'o'), /o\.v becomes 149999/);
});

test('an array of 400,000,000 places that got more elements in a loop over itself', (t) => {
  const source = `const list = [1, 2, 3];
const outer = { list };
list.length = 400_000_000;
for (const x of list) {
  list.push(x);
  if (x === 3) break;
}
console.log(outer);`;
  assert.match(answered(t, source, 'main.js:8', 'outer'), /the array becomes \[1, 2, 3, empty/);
});
