import assert from 'node:assert/strict';
import { test } from 'node:test';
import { howcome, temporaryFolder } from './helpers/record.mjs';

const program = `const list = [1, 5];
for (const x of list) {
  if (x > 3) break;
}
list.push(7);
let state = 'old';
try {
  if (list.length > 1) throw new Error('no');
} catch {}
if (state === 'none') state = 'new';
const seen = state + list.length;
function first(items) {
  let sum = 0;
  for (const x of items) {
    if (x) continue;
    sum = 1;
  }
  return sum;
}
const none = first(list);`;

test('a jump skips what follows it, up to the end of its loop, its try or its function', (t) => {
  const folder = temporaryFolder(t, { 'main.js': program });
  assert.equal(howcome(folder, '--quiet', 'node', 'main.js').status, 0);
  const why = (...question) => howcome(folder, 'why', ...question).stdout.replace(/\s+/g, ' ');
  const seen = why('main.js:11', 'seen');
  assert.match(seen, /seen is "old3"/);
  assert.match(seen, /main\.js:10 if \(state === 'none'\)/);
  assert.doesNotMatch(seen, /is true, so (list|state) was not changed/);
  assert.match(why('main.js:20', 'none'), /counts as true, so sum was not changed here/);
});
