import assert from 'node:assert/strict';
import { test } from 'node:test';
import { howcome, temporaryFolder } from './helpers/record.mjs';

test('a variable that never got a value is undefined', (t) => {
  const folder = temporaryFolder(t, {
    'main.js': `let next;
if (next !== 1) throw new Error('not 1');`,
  });
  const { stderr } = howcome(folder, 'node', 'main.js');
  assert.match(stderr, /undefined !== 1 is true/);
  assert.match(stderr, /next is declared without a value/);
});
