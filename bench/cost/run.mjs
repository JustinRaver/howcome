// Slowdown and trace size on five programs. Times are CPU time, the smallest of three runs.
// usage: node bench/cost/run.mjs
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openTrace } from '../../dist/trace/folder.js';
import { cache, folder, howcome, prepare } from '../libraries.mjs';

prepare();
const programs = fileURLToPath(new URL('programs', import.meta.url));
const cwd = join(cache, 'cost');
mkdirSync(cwd, { recursive: true });

function run(...args) {
  const command = ['-lp', process.execPath, ...args];
  const env = { ...process.env, LIBRARIES: folder };
  const { status, stdout, stderr } = spawnSync('/usr/bin/time', command, { cwd, env, encoding: 'utf8' });
  if (status !== 0) throw new Error(`${args.join(' ')} failed:\n${stderr}`);
  const number = (pattern) => Number(pattern.exec(stderr)[1]);
  return {
    stdout,
    seconds: number(/^user +([\d.]+)$/m) + number(/^sys +([\d.]+)$/m),
    memory: number(/(\d+) +maximum resident set size/) / 1e6,
  };
}

/** The best of three runs. */
function measure(...args) {
  const runs = [run(...args), run(...args), run(...args)];
  return runs.reduce((x, y) => (y.seconds < x.seconds ? y : x));
}

console.log('program       without       with  slowdown   memory without → with     events   trace');
for (const file of readdirSync(programs)) {
  const program = join(programs, file);
  const plain = measure(program);
  const recorded = measure(howcome, 'node', program);
  if (recorded.stdout !== plain.stdout) throw new Error(`${file} prints something else under howcome`);
  const last = join(cwd, '.howcome', 'last');
  const trace = readdirSync(last).find((name) => name.endsWith('.trace'));
  const { header, end } = openTrace(join(last, trace));
  const kept = header.firstEvent > 1 ? ' (oldest dropped)' : '';
  console.log(
    [
      basename(file, '.cjs').padEnd(12),
      `${plain.seconds.toFixed(2)} s`.padStart(8),
      `${recorded.seconds.toFixed(2)} s`.padStart(10),
      `${(recorded.seconds / plain.seconds).toFixed(1)} ×`.padStart(9),
      `${plain.memory.toFixed(0)} → ${recorded.memory.toFixed(0)} MB`.padStart(23),
      `${(end / 1e6).toFixed(2)} M`.padStart(10),
      `${(statSync(join(last, trace)).size / 1e6).toFixed(0)} MB`.padStart(7),
    ].join(' ') + kept,
  );
}
