// Runs test262 with and without instrumentation and lists every test whose result differs.
// usage: node bench/test262/run.mjs [path filter] [--jobs 8] [--verbose]
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const project = join(here, '..', '..');
const cache = join(project, 'bench', '.cache');
const suite = join(cache, 'test262');
const REVISION = 'main';

const FOLDERS = [
  'language',
  ...[
    'Array',
    'ArrayIteratorPrototype',
    'AsyncFunction',
    'AsyncGeneratorFunction',
    'AsyncGeneratorPrototype',
  ],
  ...['Error', 'Function', 'GeneratorFunction', 'GeneratorPrototype', 'JSON', 'Map', 'MapIteratorPrototype'],
  ...['Object', 'Promise', 'Reflect', 'Set', 'SetIteratorPrototype', 'String', 'WeakMap', 'WeakSet'],
].map((name) => (name === 'language' ? name : `built-ins/${name}`));

const args = process.argv.slice(2);
const option = (name, otherwise) => {
  const at = args.indexOf(name);
  return at < 0 ? otherwise : args.splice(at, 2)[1];
};
const jobs = Number(option('--jobs', Math.min(8, cpus().length)));
const verbose = args.includes('--verbose');
const filter = args.find((a) => !a.startsWith('--')) ?? '';

if (!existsSync(suite)) {
  mkdirSync(cache, { recursive: true });
  execFileSync('git', [
    'clone',
    '-q',
    '--depth',
    '1',
    '-b',
    REVISION,
    'https://github.com/tc39/test262.git',
    suite,
  ]);
}
// The recorder has to run inside the realm of each test, so it is compiled to plain scripts.
const tsc = join(project, 'node_modules', '.bin', 'tsc');
const realm = join(cache, 'realm');
execFileSync(tsc, ['-p', join(here, 'tsconfig.json'), '--outDir', realm], { cwd: project });
writeFileSync(join(realm, 'package.json'), '{"type":"commonjs"}');

const tests = [];
const collect = (folder) => {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) collect(path);
    else if (entry.name.endsWith('.js') && !entry.name.includes('_FIXTURE'))
      tests.push(relative(suite, path));
  }
};
for (const folder of FOLDERS) collect(join(suite, 'test', folder));
const selected = tests.filter((t) => t.includes(filter)).sort();

const started = Date.now();
const totals = { files: selected.length, runs: 0, passBefore: 0, notRecorded: 0, changed: [] };
let next = 0;
const BATCH = 50;
const HANG = 30_000;

/** Runs tests in one process after the other until none are left. A test that hangs or crashes ends its process. */
function work(done) {
  let batch = [];
  const flags = ['--no-warnings', '--expose-gc', '--experimental-vm-modules'];
  const worker = spawn(process.execPath, [...flags, join(here, 'worker.mjs'), suite, realm], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  let timer;
  const feed = () => {
    batch = selected.slice(next, (next += BATCH));
    if (batch.length) worker.send(batch);
    else worker.disconnect();
  };
  const watch = () => {
    clearTimeout(timer);
    timer = setTimeout(() => worker.kill('SIGKILL'), HANG);
  };
  worker.on('message', (result) => {
    watch();
    batch.shift();
    totals.runs += result.runs;
    totals.passBefore += result.passBefore;
    totals.notRecorded += result.notRecorded;
    totals.changed.push(...result.changed);
    if (batch.length === 0) feed();
  });
  worker.on('exit', () => {
    clearTimeout(timer);
    if (batch.length === 0) return done();
    totals.changed.push({ test: batch[0], mode: '', before: '', after: 'the process hung or crashed' });
    selected.push(...batch.slice(1));
    work(done);
  });
  watch();
  feed();
}
await Promise.all(Array.from({ length: jobs }, () => new Promise(work)));
totals.changed.sort((a, b) => a.test.localeCompare(b.test));
writeFileSync(join(cache, 'test262-result.json'), JSON.stringify(totals, null, 1));
if (verbose)
  for (const c of totals.changed)
    console.log(`${c.test} [${c.mode}]\n    before: ${c.before}\n    after:  ${c.after}`);
console.log(
  `${totals.files} files, ${totals.runs} runs (strict and sloppy count separately), ${totals.passBefore} pass without howcome`,
);
console.log(`${totals.notRecorded} runs contain eval or with and are left alone`);
console.log(
  `${totals.changed.length} runs change their result (${((Date.now() - started) / 1000).toFixed(0)} s)`,
);
