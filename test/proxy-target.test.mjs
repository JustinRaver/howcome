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

test('an object is looked at again after it was only seen inside of another one', (t) => {
  const folder = temporaryFolder(t, {
    'main.js': `const target = { c: [1, 2] };
const owners = new Map([[target, 'eu']]);
const proxy = new Proxy(target, {});
const outer = [[owners, []]];
proxy.c = 7;
const again = outer;
for (const [key, owner] of owners.entries()) { }`,
  });
  howcome(folder, '--quiet', 'node', 'main.js');
  const { stdout } = howcome(folder, 'values', 'main.js:7', 'owners');
  assert.match(stdout, /Map \{ \{ c: 7 \} → "eu" \}/);
});
