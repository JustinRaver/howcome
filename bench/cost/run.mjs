// Slowdown, memory and trace size on five programs. Times are CPU time, the smallest of three runs.
// usage: node bench/cost/run.mjs [program] [--part 1/5] [--json file]
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openTrace } from '../../dist/trace/folder.js';
import { cache, folder, howcome, prepare } from '../libraries.mjs';
import { measurement, timed } from '../parts.mjs';

const { positionals, share, save } = measurement('cost');
const [wanted = null] = positionals;
const programs = fileURLToPath(new URL('programs', import.meta.url));
const own = share(
  readdirSync(programs)
    .sort()
    .filter((file) => !wanted || basename(file, '.cjs') === wanted),
);
prepare();
const cwd = join(cache, 'cost');
mkdirSync(cwd, { recursive: true });
const MEMORY = fileURLToPath(new URL('memory.cjs', import.meta.url));

function run(args, env = {}) {
  const command = [process.execPath, ...args];
  const result = timed(command, { cwd, env: { ...process.env, LIBRARIES: folder, ...env } });
  if (result.status !== 0) throw new Error(`${args.join(' ')} failed:\n${result.stderr}`);
  return result;
}

/** The best of three runs. The memory comes from one more, so that measuring it takes no time from them. */
function measure(...args) {
  const runs = [run(args), run(args), run(args)];
  const { stdout, seconds } = runs.reduce((x, y) => (y.seconds < x.seconds ? y : x));
  const file = join(cwd, 'memory.txt');
  rmSync(file, { force: true });
  run(args, { NODE_OPTIONS: `--require "${MEMORY}"`, MEMORY_FILE: file });
  const memory = Math.max(...readFileSync(file, 'utf8').trim().split('\n').map(Number)) / 1e6;
  return { stdout, seconds, memory };
}

const found = {};
console.log('program       without       with  slowdown   memory without → with     events   trace');
for (const file of own) {
  const name = basename(file, '.cjs');
  const program = join(programs, file);
  const plain = measure(program);
  const recorded = measure(howcome, 'node', program);
  if (recorded.stdout !== plain.stdout) throw new Error(`${file} prints something else under howcome`);
  const last = join(cwd, '.howcome', 'last');
  const trace = readdirSync(last).find((entry) => entry.endsWith('.trace'));
  const { header, end } = openTrace(join(last, trace));
  const megabytes = statSync(join(last, trace)).size / 1e6;
  found[name] = {
    seconds: [plain.seconds, recorded.seconds],
    memory: [plain.memory, recorded.memory],
    events: end,
    isFull: header.firstEvent > 1,
    megabytes,
  };
  console.log(
    [
      name.padEnd(12),
      `${plain.seconds.toFixed(2)} s`.padStart(8),
      `${recorded.seconds.toFixed(2)} s`.padStart(10),
      `${(recorded.seconds / plain.seconds).toFixed(1)} ×`.padStart(9),
      `${plain.memory.toFixed(0)} → ${recorded.memory.toFixed(0)} MB`.padStart(23),
      `${(end / 1e6).toFixed(2)} M`.padStart(10),
      `${megabytes.toFixed(0)} MB`.padStart(7),
    ].join(' ') + (found[name].isFull ? ' (oldest dropped)' : ''),
  );
}
save({ wanted }, found);
