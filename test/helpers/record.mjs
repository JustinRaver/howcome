import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Investigation, loadTraces } from '../../dist/answer/questions.js';

export const CLI = fileURLToPath(new URL('../../dist/cli/main.js', import.meta.url));

/** A folder that is removed when the test ends. */
export function temporaryFolder(t, files = {}) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'howcome-')));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), text);
  }
  return folder;
}

export function howcome(folder, ...args) {
  const env = { ...process.env, NO_COLOR: '1' };
  // Set by `node --test`; a test runner inside a test would stay silent.
  delete env.NODE_TEST_CONTEXT;
  const { status, stdout, stderr } = spawnSync(process.execPath, [CLI, ...args], {
    cwd: folder,
    encoding: 'utf8',
    env,
  });
  return { status, stdout, stderr };
}

/** Runs a file under howcome and opens the trace. */
export function investigate(folder, ...command) {
  const result = howcome(folder, '--quiet', ...command);
  const [trace] = loadTraces(join(folder, '.howcome', 'last'));
  return { ...result, investigation: new Investigation(trace) };
}
