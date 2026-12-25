// The target of a Proxy is put into an object that JSON.parse made, and then changed through the Proxy.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { howcome, temporaryFolder } from './helpers/record.mjs';

test('a change through a Proxy', (t) => {
  const folder = temporaryFolder(t, {
    'main.js': `const target = { c: 2 };
const made = JSON.parse('{"a":[1]}', (key, x) => x);
const proxy = new Proxy(target, {});
made.inside = target;
proxy.port = 5;
const { port } = target;`,
  });
  howcome(folder, '--quiet', 'node', 'main.js');
  const { stdout } = howcome(folder, 'why', 'main.js:6');
  assert.match(stdout, /"port" is 5: it was changed\s+through the Proxy/);
});
