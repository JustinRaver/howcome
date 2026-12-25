import assert from 'node:assert/strict';
import { test } from 'node:test';
import { howcome, temporaryFolder } from './helpers/record.mjs';

test('a chain of causes can be longer than the stack', (t) => {
  const folder = temporaryFolder(t, {
    'deep.js': `let x = 1;
for (const i of Array(6000).fill(1)) x = -(-(-(-(x + i) - i) + 1) - 1);
console.log(x);
`,
  });
  assert.equal(howcome(folder, '--quiet', 'node', 'deep.js').stdout, '24001\n');
  const { status, stdout, stderr } = howcome(folder, 'why', 'deep.js:3', 'x');
  assert.equal(status, 0, stderr);
  assert.match(stdout, /x is 24001/);
});
