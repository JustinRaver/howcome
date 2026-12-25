// How long it takes to record a program with many rounds, and to explain its failure. Times are CPU time. `all causes`
// is the full slice of the failure, which `bench/faults` uses.
// usage: node bench/answers/run.mjs [rounds, separated by commas] [part of the name of a program]
//        [--part 1/2] [--json file]
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openTrace } from '../../dist/trace/folder.js';
import { measurement, timed } from '../parts.mjs';
import { SHAPES } from './programs.mjs';

const CLI = fileURLToPath(new URL('../../dist/cli/main.js', import.meta.url));
const SLICE = fileURLToPath(new URL('slice.mjs', import.meta.url));
const MEMORY = fileURLToPath(new URL('../cost/memory.cjs', import.meta.url));
const { positionals, share, save } = measurement('answers');
const [allRounds = '125000,500000', wanted = ''] = positionals;
/** An answer that takes longer is given up, in seconds of CPU time. */
const PATIENCE = 60;
const cwd = mkdtempSync(join(tmpdir(), 'howcome-answers-'));

/** Null when it took too long. */
function measure(...args) {
  const file = join(cwd, 'memory.txt');
  rmSync(file, { force: true });
  const env = { ...process.env, NO_COLOR: '1', NODE_OPTIONS: `--require "${MEMORY}"`, MEMORY_FILE: file };
  const limited = ['bash', '-c', `ulimit -t ${PATIENCE}; exec "$@"`, 'bash', process.execPath, ...args];
  const { stdout, stderr, seconds } = timed(limited, { cwd, env });
  if (seconds >= PATIENCE - 1) return null;
  const memory = readFileSync(file, 'utf8').trim().split('\n').map(Number);
  return { stdout, stderr, seconds, memory: Math.max(...memory) / 1e6 };
}

const cells = (...texts) => texts.map((text, i) => (i === 0 ? text.padEnd(26) : text.padStart(12))).join('');
const time = (result) => (result ? `${result.seconds.toFixed(2)} s` : 'too long');
console.log(cells('program', 'rounds', 'events', 'recording', 'answer', 'memory', 'all causes'));
const found = [];
const units = Object.keys(SHAPES)
  .filter((name) => name.includes(wanted))
  .flatMap((name) => allRounds.split(',').map((rounds) => ({ name, rounds: Number(rounds) })));
for (const { name, rounds } of share(units)) {
  writeFileSync(join(cwd, 'program.js'), SHAPES[name](rounds));
  const recording = measure(CLI, '--quiet', 'node', 'program.js');
  const last = join(cwd, '.howcome', 'last');
  const trace = readdirSync(last).find((file) => file.endsWith('.trace'));
  const events = openTrace(join(last, trace)).end - 1;
  const answer = measure(CLI, 'why');
  if (answer && !answer.stdout.includes('program.js:'))
    throw new Error(`${name} has no answer:\n${answer.stderr}`);
  const slice = measure(SLICE, join(last, trace));
  found.push({
    ...{ name, rounds, events, recording: recording?.seconds ?? null, answer: answer?.seconds ?? null },
    ...{ memory: answer?.memory ?? null, slice: slice?.seconds ?? null },
  });
  const memory = answer ? `${answer.memory.toFixed(0)} MB` : '';
  const size = `${(events / 1e6).toFixed(2)} M`;
  console.log(cells(name, String(rounds), size, time(recording), time(answer), memory, time(slice)));
}
rmSync(cwd, { recursive: true, force: true });
save({ rounds: allRounds, wanted }, found);
