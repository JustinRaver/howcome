// The answer about an object shows what has changed it since the name or the expression got it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { howcome, temporaryFolder } from './helpers/record.mjs';

const source = `const o = { a: 1 };
o.a = 2;
const items = ['b', 'c', 'a'];
items.sort();
const user = { name: 'x', prefs: { theme: 'light' } };
user.prefs.theme = 'dark';
user.name = 'y';
console.log(o, items, user);
user.name = 'z';
o.a = 3;`;

test('changes of an object are causes, the newest one first', (t) => {
  const folder = temporaryFolder(t, { 'main.js': source });
  howcome(folder, '--quiet', 'node', 'main.js');
  const lines = (...question) =>
    JSON.parse(howcome(folder, 'why', '--json', ...question).stdout).steps.map(({ line }) => line);
  assert.deepEqual(lines('main.js:8', 'o'), [1, 2]);
  assert.deepEqual(lines('main.js:8', 'items'), [3, 4]);
  assert.deepEqual(lines('main.js:8', 'user'), [5, 7, 6]);
  // At the line that made it, nothing had changed it yet.
  assert.deepEqual(lines('main.js:1', 'o'), [1]);
});
