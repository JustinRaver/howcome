// Random programs, also asynchronous ones and ones that die, print the same with howcome. `bench/behaviour` has more.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const CHECK = fileURLToPath(new URL('../bench/behaviour/run.mjs', import.meta.url));

test('random programs behave the same', () => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [CHECK, '3001', '50', '12'], {
    encoding: 'utf8',
  });
  assert.equal(status, 0, stdout + stderr);
});
