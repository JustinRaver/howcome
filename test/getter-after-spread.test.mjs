// A getter that is written after a spread replaces the copied property, which nobody has changed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { howcome, temporaryFolder } from './helpers/record.mjs';

test('a getter after a spread', (t) => {
  const folder = temporaryFolder(t, {
    'main.js': `const from = JSON.parse('{"port":1,"host":"a"}');
const both = { ...from, get port() { return 300; } };
const has = [both].includes(1);`,
  });
  howcome(folder, '--quiet', 'node', 'main.js');
  const { stdout } = howcome(folder, 'why', 'main.js:3', 'has');
  assert.match(stdout, /has is false/);
  assert.match(stdout, /port: \[Getter\]/);
  assert.doesNotMatch(stdout, /not recorded|"port" is undefined/);
});
