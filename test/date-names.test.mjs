import assert from 'node:assert/strict';
import { test } from 'node:test';
import { howcome, temporaryFolder } from './helpers/record.mjs';

test('what is inside of a date or an expression is not named as a property', (t) => {
  const folder = temporaryFolder(t, {
    'main.js': `const date = new Date(5);
const a = date.port;
const pattern = /x/;
const b = pattern.port;`,
  });
  assert.equal(howcome(folder, '--quiet', 'node', 'main.js').status, 0);
  const why = (...question) => howcome(folder, 'why', ...question).stdout.replace(/\s+/g, ' ');
  for (const answer of [why('main.js:2', 'a'), why('main.js:4', 'b')]) {
    assert.match(answer, /port is undefined/);
    assert.doesNotMatch(answer, /"time"|"source"/);
  }
});
