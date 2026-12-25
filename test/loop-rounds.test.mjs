// What an answer says about a loop that ended: whether its rounds had changed the value before.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { howcome, temporaryFolder } from './helpers/record.mjs';

const source = `const sizes = new Map(), empty = [], user = { age: 1 };
let rare = 4;
for (const x of [1, 2]) {
  sizes.set(x, x);
  user.age = x;
  if (x > 5) empty.push(x);
  if (x > 6) rare = x;
}
let count = 0;
while (count < 2) count++;
const found = sizes.get(9);
console.log(found, empty.length, user.age, rare, count);`;

test('a loop that has changed something says that it did not do it again', (t) => {
  const folder = temporaryFolder(t, { 'main.js': source });
  howcome(folder, '--quiet', 'node', 'main.js');
  const why = (...question) => howcome(folder, 'why', ...question).stdout.replace(/\s+/g, ' ');
  assert.match(why('main.js:11'), /the loop ends after 2 elements, so sizes was not changed again/);
  assert.match(why('main.js:12', 'user.age'), /the loop ends after 2 elements, so age was not changed again/);
  assert.match(why('main.js:12', 'empty.length'), /so empty was not changed here/);
  for (const question of ['found', 'empty.length', 'user.age', 'rare', 'count'])
    assert.doesNotMatch(why('main.js:12', question), /so (sizes|age|count) was not changed here/);
});
