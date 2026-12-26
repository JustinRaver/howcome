import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Run } from '../../dist/answer/run.js';
import { lastRun, readRecording } from '../../dist/trace/folder.js';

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
  const env = { ...process.env, NO_COLOR: '1', COLUMNS: '118' };
  // Set by `node --test`; a test runner inside a test would stay silent.
  delete env.NODE_TEST_CONTEXT;
  // Set by `npm test`; howcome would print its hints with `npx` in front.
  delete env.npm_command;
  const { status, stdout, stderr } = spawnSync(process.execPath, [CLI, ...args], {
    cwd: folder,
    encoding: 'utf8',
    env,
  });
  return { status, stdout, stderr };
}

/**
 * Runs a program that fails, and asks questions about it. Each ask is a question, a pattern for the answer in one line,
 * and one that must not be in it.
 */
export function checkAnswers(t, source, asks) {
  const folder = temporaryFolder(t, { 'main.mjs': source });
  assert.equal(howcome(folder, '--quiet', 'node', 'main.mjs').status, 1);
  for (const [question, pattern, never] of asks) {
    const { stdout } = howcome(folder, 'why', ...question.split(' ').filter(Boolean));
    const answer = stdout.replace(/\s+/g, ' ');
    if (pattern) assert.match(answer, pattern, question);
    if (never) assert.doesNotMatch(answer, never, question);
  }
}

export const openLastRun = (folder) => new Run(readRecording(lastRun(folder)));

/** Runs a file under howcome and opens the trace. */
export function investigate(folder, ...command) {
  const result = howcome(folder, '--quiet', ...command);
  return { ...result, investigation: openLastRun(folder).all[0] };
}
