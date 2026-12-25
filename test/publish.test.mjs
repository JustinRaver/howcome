// A recording that cannot be stored must not change what the program did.
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { howcome, temporaryFolder } from './helpers/record.mjs';

test('something else has the name of the last recording', (t) => {
  const folder = temporaryFolder(t, { 'main.js': 'process.exitCode = 5;' });
  mkdirSync(join(folder, '.howcome', 'last', 'files'), { recursive: true });
  const { status, stderr } = howcome(folder, 'node', 'main.js');
  assert.equal(status, 5);
  assert.match(stderr, /the recording cannot be written to .*\.howcome \(E\w+\)/);
  assert.doesNotMatch(stderr, /\n\s+at /);
  assert.deepEqual(
    readdirSync(join(folder, '.howcome')).filter((name) => name.startsWith('last-')),
    [],
  );
});
