// Injects single faults into real libraries and checks whether `howcome why` finds the faulty line.
// usage: node bench/faults/run.mjs [--count 40] [--library name] [--seed 1] [--jobs 3] [--misses] [--keep]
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
import { parseArgs } from 'node:util';
import { recordingEnvironment } from '../../dist/cli/run.js';
import { cache, folder, libraries, prepare, project, testCommand } from '../libraries.mjs';
import { faultsOf, random } from './mutate.mjs';

const { values: options } = parseArgs({
  options: {
    count: { type: 'string', default: '40' },
    library: { type: 'string' },
    seed: { type: 'string', default: '1' },
    jobs: { type: 'string', default: '3' },
    misses: { type: 'boolean', default: false },
    keep: { type: 'boolean', default: false },
  },
});
const TIMEOUT = 30_000;
prepare();

const listFiles = (path) =>
  statSync(path).isFile()
    ? [path]
    : readdirSync(path)
        .sort()
        .flatMap((name) => listFiles(join(path, name)))
        .filter((name) => name.endsWith('.js'));

function run(command, args, cwd, timeout = TIMEOUT, env = process.env) {
  return new Promise((done) => {
    const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'ignore'] });
    let output = '';
    child.stdout.setEncoding('utf8').on('data', (text) => (output += text));
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      done({ code, output, hung: signal === 'SIGKILL' });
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
      return run(process.execPath, testCommand(library, { bail: true, tests, title }), cwd, TIMEOUT, env);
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
    const judge = await run(process.execPath, [heap, script, traces, file, lines.join()], cwd, 4 * TIMEOUT);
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
  queue.push({ library, chosen, results: [], judged: 0, position: 0 });
}

async function work(job) {
  for (;;) {
    const state = queue.find((q) => q.position < q.chosen.length && q.judged < wanted);
    if (!state) return;
    const position = state.position++;
    const entry = state.chosen[position];
    const result = await tryFault(job, position, entry);
    if (result.outcome === 'judged') state.judged++;
    state.results[position] = { ...entry, ...result };
  }
}
await Promise.all(Array.from({ length: Number(options.jobs) }, (_, job) => work(job)));

// Workers overshoot by a few; which ones depends on timing, so only the first ones in order count.
const judged = queue.flatMap((q) => q.results.filter((r) => r?.outcome === 'judged').slice(0, wanted));
const percent = (list, test) =>
  `${((100 * list.filter(test).length) / Math.max(1, list.length)).toFixed(1)} %`;
const median = (numbers) => [...numbers].sort((a, b) => a - b)[Math.floor(numbers.length / 2)] ?? 0;
const row = (name, list) =>
  console.log(
    [
      name.padEnd(18),
      String(list.length).padStart(6),
      percent(list, (r) => r.full).padStart(9),
      percent(list, (r) => r.short).padStart(9),
      percent(list, (r) => r.stack).padStart(9),
      String(median(list.map((r) => r.rows))).padStart(8),
      String(median(list.map((r) => r.slice))).padStart(8),
      String(median(list.map((r) => r.executed))).padStart(9),
    ].join(''),
  );
console.log('                               faulty line is in the        median number of lines');
console.log('                  faults full slice   answer    stack  answer   slice  executed');
for (const q of queue)
  row(
    q.library.name,
    judged.filter((r) => r.library === q.library),
  );
console.log();
for (const kind of [...new Set(judged.map((r) => r.fault.kind))].sort()) {
  row(
    kind,
    judged.filter((r) => r.fault.kind === kind),
  );
}
console.log();
row('all', judged);
const others = queue.flatMap((q) => q.results).filter((r) => r && r.outcome !== 'judged');
const counts = Map.groupBy(others, (r) => r.outcome);
console.log(`\nnot judged: ${[...counts].map(([name, list]) => `${list.length} ${name}`).join(', ')}`);
for (const { outcome, library, path, source, fault } of others) {
  if (outcome !== 'hung when recorded') continue;
  const change = `${source.slice(fault.start, fault.end)} → ${fault.text}`;
  console.log(`${outcome}: ${library.name} ${path}:${lineOf(source, fault.at)}: ${change}`);
}
const seconds = judged.map((r) => r.seconds ?? 0);
console.log(
  `one answer with its full slice: median ${median(seconds).toFixed(1)} s of CPU time; seed ${options.seed}`,
);

const report = judged.map(({ library, path, source, fault, ...result }) => ({
  library: library.name,
  place: `${path}:${lineOf(source, fault.at)}`,
  kind: fault.kind,
  start: fault.start,
  before: source.slice(fault.start, fault.end),
  after: fault.text,
  ...result,
}));
writeFileSync(join(cache, 'faults-result.json'), JSON.stringify(report, null, 1));
if (options.misses) {
  for (const r of report.filter((r) => !r.full)) {
    console.log(`${r.library} ${r.place} ${r.kind}: ${r.before.slice(0, 60)} → ${r.after.slice(0, 60)}`);
    console.log(`    ${r.test}: ${r.message ?? 'no failure was recorded'}`);
  }
}
