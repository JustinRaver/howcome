// How long it takes to record a program with many rounds, and to explain its failure. Times are CPU time. `all causes`
// is the full slice of the failure, which `bench/faults` uses.
// usage: node bench/answers/run.mjs [rounds, separated by commas] [part of the name of a program]
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openTrace } from '../../dist/trace/folder.js';
import { SHAPES } from './programs.mjs';

const CLI = fileURLToPath(new URL('../../dist/cli/main.js', import.meta.url));
const SLICE = fileURLToPath(new URL('./slice.mjs', import.meta.url));
const allRounds = (process.argv[2] ?? '125000,500000').split(',').map(Number);
const wanted = process.argv[3] ?? '';
/** An answer that takes longer is given up, in milliseconds. */
const PATIENCE = 60_000;
const cwd = mkdtempSync(join(tmpdir(), 'howcome-answers-'));

/** Null when it took too long. */
function measure(...args) {
  // `time` would not pass a signal on, so the limit is one of the process itself.
  const limit = ['-c', `ulimit -t ${PATIENCE / 1000}; exec "$@"`, 'sh', process.execPath, ...args];
  const { stdout, stderr } = spawnSync('/usr/bin/time', ['-lp', '/bin/sh', ...limit], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
  });
  const number = (pattern) => Number(pattern.exec(stderr)[1]);
  const seconds = number(/^user +([\d.]+)$/m) + number(/^sys +([\d.]+)$/m);
  if (seconds >= PATIENCE / 1000 - 1) return null;
  return { stdout, seconds, memory: number(/(\d+) +maximum resident set size/) / 1e6 };
}

const cells = (...texts) => texts.map((text, i) => (i === 0 ? text.padEnd(20) : text.padStart(12))).join('');
const time = (result) => (result ? `${result.seconds.toFixed(2)} s` : 'too long');
console.log(cells('program', 'rounds', 'events', 'recording', 'answer', 'memory', 'all causes'));
for (const [name, source] of Object.entries(SHAPES)) {
  if (!name.includes(wanted)) continue;
  for (const rounds of allRounds) {
    writeFileSync(join(cwd, 'program.js'), source(rounds));
    const recording = measure(CLI, '--quiet', 'node', 'program.js');
    const last = join(cwd, '.howcome', 'last');
    const path = join(
      last,
      readdirSync(last).find((file) => file.endsWith('.trace')),
    );
    const events = `${((openTrace(path).end - 1) / 1e6).toFixed(2)} M`;
    const answer = measure(CLI, 'why');
    if (answer && !answer.stdout.includes('program.js:')) throw new Error(`${name} has no answer`);
    const memory = answer ? `${answer.memory.toFixed(0)} MB` : '';
    const slice = measure(SLICE, path);
    console.log(cells(name, String(rounds), events, time(recording), time(answer), memory, time(slice)));
  }
}
rmSync(cwd, { recursive: true, force: true });
