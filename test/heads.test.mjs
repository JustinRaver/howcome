// The first line of a function is not "did not run" when only a default on it was not needed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { howcome, temporaryFolder } from './helpers/record.mjs';

test('a default that was not needed', (t) => {
  const folder = temporaryFolder(t, {
    'main.js': `function area(width, height = 1) {
  return width * height;
}
function never(a = 1) {
  return a;
}
area(2, 3);
area(4, 5);`,
  });
  howcome(folder, '--quiet', 'node', 'main.js');
  assert.match(howcome(folder, 'why-not', 'main.js:1').stdout, /was called \(2 times\)/);
  assert.match(howcome(folder, 'why-not', 'main.js:4').stdout, /was never called/);
});
