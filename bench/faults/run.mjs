// Injects single faults into real libraries and checks whether `howcome why` finds the faulty line.
// usage: node bench/faults/run.mjs [--count 40] [--library name] [--seed 1] [--jobs 3] [--misses] [--keep]
//        [--part 1/10] [--json file]
import { spawn } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, relative } from 'node:path';
import { recordingEnvironment } from '../../dist/cli/run.js';
import { cache, folder, libraries, prepare, project, testCommand } from '../libraries.mjs';
import { measurement } from '../parts.mjs';
import { figures } from './figures.mjs';
import { faultsOf, random } from './mutate.mjs';

const {
  values: options,
  share,
  save,
} = measurement('faults', {
  count: { type: 'string', default: '40' },
  library: { type: 'string' },
  seed: { type: 'string', default: '1' },
  jobs: { type: 'string', default: '3' },
  misses: { type: 'boolean', default: false },
  keep: { type: 'boolean', default: false },
});
/** A program may use so much CPU time: a limit that does not depend on what else the computer does. */
const CPU_SECONDS = 60;
/** For a program that waits for something that never comes. */
const TIMEOUT = 300_000;
/** The faults of a library are dealt out to hands, and so many are judged in each. */
const PER_HAND = 5;
prepare(libraries.filter(({ faults }) => faults !== false));

const listFiles = (path) =>
  statSync(path).isFile()
    ? [path]
    : readdirSync(path)
        .sort()
        .flatMap((name) => listFiles(join(path, name)))
        .filter((name) => name.endsWith('.js'));

function run(command, args, cwd, limit = CPU_SECONDS, env = process.env) {
  return new Promise((done) => {
    const limited = ['-c', `ulimit -t ${limit}; exec "$@"`, 'bash', command, ...args];
    const child = spawn('bash', limited, { cwd, env, stdio: ['ignore', 'pipe', 'ignore'] });
    let output = '';
    child.stdout.setEncoding('utf8').on('data', (text) => (output += text));
    const timer = setTimeout(() => child.kill('SIGKILL'), TIMEOUT);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      done({ code, output, hung: signal === 'SIGKILL' || signal === 'SIGXCPU' });
    });
  });
}

/** The first failed test of a mocha run: its file and the stack of its error. */
function firstFailure(output) {
  const start = output.search(/^\{$/m);
  if (start < 0) return null;
  const { failures } = JSON.parse(output.slice(start));
  return failures.length
    ? { file: failures[0].file, stack: failures[0].err.stack ?? '', title: failures[0].fullTitle }
    : null;
}

const lineOf = (source, offset) => source.slice(0, offset).split('\n').length;

/** Lines that count as the place of a fault. For a dropped statement these are its neighbours too. */
function faultyLines(source, fault) {
  const line = lineOf(source, fault.at);
  if (fault.kind !== 'dropped statement') return [line];
  const all = source.split('\n');
  const isCode = (n) => /\w/.test((all[n - 1] ?? '').replace(/^\s*(\/\/|\*|\/\*).*/, ''));
  let before = line - 1;
  while (before > 0 && !isCode(before)) before--;
  let after = lineOf(source, fault.end) + 1;
  while (after <= all.length && !/\S/.test(all[after - 1])) after++;
  return [before, line, after];
}

const works = join(cache, 'faults');
mkdirSync(works, { recursive: true });

// Two runs at once would change the same copies of the libraries.
const lock = join(works, 'running');
if (existsSync(lock) && isAlive(Number(readFileSync(lock, 'utf8')))) {
  console.error(`Another run is active (process ${readFileSync(lock, 'utf8')}).`);
  process.exit(1);
}
writeFileSync(lock, String(process.pid));
process.on('exit', () => rmSync(lock, { force: true }));

function isAlive(pid) {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

const restored = new Set();
function workFolder(job, library) {
  const target = join(works, String(job), library.name);
  if (!existsSync(target)) {
    mkdirSync(join(works, String(job)), { recursive: true });
    const tools = join(works, String(job), 'node_modules');
    if (!existsSync(tools)) symlinkSync(join(folder, 'node_modules'), tools);
    cpSync(join(folder, library.name), target, {
      recursive: true,
      verbatimSymlinks: true,
      filter: (path) => !/\/(\.git|\.howcome)$/.test(path),
    });
  }
  // A run that was killed can have left a fault behind.
  if (!restored.has(target)) {
    restored.add(target);
    for (const source of library.sources) {
      cpSync(join(folder, library.name, source), join(target, source), { recursive: true, force: true });
    }
  }
  return target;
}

async function tryFault(job, position, { library, path, source, fault }) {
  const cwd = workFolder(job, library);
  const file = join(cwd, path);
  writeFileSync(file, source.slice(0, fault.start) + fault.text + source.slice(fault.end));
  try {
    const plain = await run(
      process.execPath,
      testCommand(library, { bail: true, tests: library.faultTests ?? library.tests }),
      cwd,
    );
    if (plain.hung) return { outcome: 'hung' };
    if (plain.code === 0) return { outcome: 'not noticed' };
    const failure = firstFailure(plain.output);
    if (!failure) return { outcome: 'did not start' };
    const tests = failure.file ? [failure.file] : library.tests;
    // The same as `howcome node …`, without a process that only waits.
    let traces = join(works, String(job), 'traces');
    const env = recordingEnvironment(cwd, traces, { include: [], events: 16e6 });
    const record = (title) => {
      rmSync(traces, { recursive: true, force: true });
      mkdirSync(traces);
      return run(process.execPath, testCommand(library, { bail: true, tests, title }), cwd, CPU_SECONDS, env);
    };
    let recorded = await record(failure.title);
    // A few tests only fail after the ones before them.
    if (recorded.code === 0) recorded = await record();
    if (recorded.hung) return { outcome: 'hung when recorded' };
    const lines = faultyLines(source, fault);
    if (options.keep) {
      const kept = join(works, 'traces', `${library.name}-${position}`);
      rmSync(kept, { recursive: true, force: true });
      cpSync(traces, kept, { recursive: true });
      traces = kept;
    }
    const heap = '--max-old-space-size=8000';
    const script = join(project, 'bench/faults/judge.mjs');
    const judge = await run(
      process.execPath,
      [heap, script, traces, file, lines.join()],
      cwd,
      10 * CPU_SECONDS,
    );
    const answer = judge.code === 0 ? JSON.parse(judge.output) : { failure: false, broken: true };
    const stack = lines.some((line) => failure.stack.includes(`${path}:${line}:`));
    return { outcome: 'judged', ...answer, stack, test: failure.title, traces, file, lines };
  } finally {
    writeFileSync(file, source);
  }
}

// The faults are chosen before anything runs, so that the seed alone decides which ones are tried.
const wanted = Number(options.count);
const queue = [];
for (const library of libraries.filter(
  (l) => l.faults !== false && (!options.library || l.name === options.library),
)) {
  const root = join(folder, library.name);
  const next = random(Number(options.seed));
  const byKind = new Map();
  for (const path of library.sources.flatMap((s) => listFiles(join(root, s)))) {
    const source = readFileSync(path, 'utf8');
    for (const fault of faultsOf(source)) {
      const entry = { library, path: relative(root, path), source, fault };
      byKind.has(fault.kind) ? byKind.get(fault.kind).push(entry) : byKind.set(fault.kind, [entry]);
    }
  }
  const pools = [...byKind.values()];
  const chosen = [];
  // Faults that no test notices do not count, so more are lined up than needed.
  for (let i = 0; chosen.length < wanted * 4 && pools.some((p) => p.length); i++) {
    const pool = pools[i % pools.length];
    if (pool.length) chosen.push(...pool.splice(Math.floor(next() * pool.length), 1));
  }
  const hands = Math.ceil(wanted / PER_HAND);
  for (let hand = 0; hand < hands; hand++) {
    const own = chosen
      .map((entry, position) => ({ ...entry, position }))
      .filter((_, i) => i % hands === hand);
    queue.push({ entries: own, wanted: Math.min(PER_HAND, wanted - hand * PER_HAND) });
  }
}
const open = share(queue);
const results = [];

/** One hand after the other, so that the seed alone decides which faults are judged, and not the time that each takes. */
async function work(job) {
  for (let hand = open.shift(); hand; hand = open.shift()) {
    let judged = 0;
    for (const entry of hand.entries) {
      if (judged === hand.wanted) break;
      const result = await tryFault(job, entry.position, entry);
      if (result.outcome === 'judged') judged++;
      results.push({ ...entry, ...result });
    }
  }
}
await Promise.all(Array.from({ length: Number(options.jobs) }, (_, job) => work(job)));

const report = results
  .sort((x, y) =>
    x.library === y.library ? x.position - y.position : x.library.name < y.library.name ? -1 : 1,
  )
  .map(({ library, path, source, fault, traces, file, lines, ...result }) => ({
    library: library.name,
    place: `${path}:${lineOf(source, fault.at)}`,
    kind: fault.kind,
    before: source.slice(fault.start, fault.end),
    after: fault.text,
    ...result,
  }));
save({ count: wanted, seed: Number(options.seed), library: options.library ?? null }, report);
writeFileSync(join(cache, 'faults-result.json'), JSON.stringify(report, null, 1));

const judged = report.filter(({ outcome }) => outcome === 'judged');
const row = (name, list) => {
  const { all, full, short, stack, rows, slice, executed } = figures(list);
  const shares = [full, short, stack].map((share) => `${share.toFixed(1)} %`.padStart(9));
  console.log(
    [
      name.padEnd(18),
      String(all).padStart(6),
      ...shares,
      String(rows).padStart(8),
      String(slice).padStart(8),
      String(executed).padStart(9),
    ].join(''),
  );
};
console.log('                               faulty line is in the        median number of lines');
console.log('                  faults full slice   answer    stack  answer   slice  executed');
for (const key of ['library', 'kind']) {
  for (const [name, list] of [...Map.groupBy(judged, (r) => r[key])].sort()) row(name, list);
  console.log();
}
row('all', judged);
const others = report.filter(({ outcome }) => outcome !== 'judged');
const counts = Map.groupBy(others, ({ outcome }) => outcome);
console.log(`\nnot judged: ${[...counts].map(([name, list]) => `${list.length} ${name}`).join(', ')}`);
for (const { outcome, library, place, before, after } of others)
  if (outcome === 'hung when recorded') console.log(`${outcome}: ${library} ${place}: ${before} → ${after}`);
console.log(
  `one answer with its full slice: median ${figures(judged).seconds.toFixed(1)} s of CPU time; seed ${options.seed}`,
);
if (options.misses) {
  for (const r of judged.filter((r) => !r.full)) {
    console.log(`${r.library} ${r.place} ${r.kind}: ${r.before.slice(0, 60)} → ${r.after.slice(0, 60)}`);
    console.log(`    ${r.test}: ${r.message ?? 'no failure was recorded'}`);
  }
}
