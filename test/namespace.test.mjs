// The exports of a module change without an assignment to its namespace object, so an answer must not list them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { howcome, temporaryFolder } from './helpers/record.mjs';

test('a namespace object', (t) => {
  const folder = temporaryFolder(t, {
    'main.mjs': `import * as own from './main.mjs';
const before = own;
export let later = 1;
later = 2;
const after = [before.later, own];
const wrong = own.latter;`,
  });
  howcome(folder, '--quiet', 'node', 'main.mjs');
  const why = (line) => howcome(folder, 'why', `main.mjs:${line}`).stdout;
  assert.match(why(2), /before is the exports of a module/);
  assert.match(why(5), /after is \[2, the exports of a module\]/);
  assert.match(why(6), /own\.latter is undefined/);
  assert.doesNotMatch(why(6), /nothing was ever stored|has no/);
});
