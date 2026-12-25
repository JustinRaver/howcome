// A recorded program prints the same, fails with the same messages and ends with the same code.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { CLI, temporaryFolder } from './helpers/record.mjs';

const PROGRAMS = fileURLToPath(new URL('behaviour', import.meta.url));

function run(folder, ...args) {
  const env = { ...process.env, NO_COLOR: '1' };
  delete env.NODE_TEST_CONTEXT;
  const { status, stdout, stderr } = spawnSync(process.execPath, args, {
    cwd: folder,
    encoding: 'utf8',
    env,
  });
  return { status, stdout, stderr };
}

for (const program of readdirSync(PROGRAMS)) {
  test(program, (t) => {
    const folder = temporaryFolder(t);
    cpSync(PROGRAMS, folder, { recursive: true });
    assert.deepEqual(run(folder, CLI, '--quiet', 'node', program), run(folder, program));
  });
}
