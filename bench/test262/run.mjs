// Runs test262 with and without instrumentation and lists every test whose result differs.
// usage: node bench/test262/run.mjs [path filter] [--jobs 3] [--verbose] [--part 1/10] [--json file]
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measurement } from '../parts.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const project = join(here, '..', '..');
const cache = join(project, 'bench', '.cache');
const suite = join(cache, 'test262');
const REVISION = '3bdf15a6e251c469fea90cc613486b84272785a7';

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

const { values, positionals, share, save } = measurement('test262', {
  jobs: { type: 'string', default: '3' },
  verbose: { type: 'boolean', default: false },
});
const jobs = Number(values.jobs);
const [filter = ''] = positionals;

if (!existsSync(suite)) {
  const git = (...command) => execFileSync('git', ['-C', suite, ...command]);
  mkdirSync(suite, { recursive: true });
  git('init', '-q');
  git('fetch', '-q', '--depth', '1', 'https://github.com/tc39/test262.git', REVISION);
  git('checkout', '-q', 'FETCH_HEAD');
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
const selected = share(tests.filter((t) => t.includes(filter)).sort());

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
totals.changed.sort((a, b) => (a.test < b.test ? -1 : a.test > b.test ? 1 : 0));
/** The arrays and lists of the recorder inherit what a test puts there. */
const NUMERIC_KEY = /\b(Array|Object)\.prototype(, ?["']?\d|\[["']?\d)/;
for (const change of totals.changed)
  change.hasNumericKey = NUMERIC_KEY.test(readFileSync(join(suite, change.test), 'utf8'));
save({ filter }, totals);
writeFileSync(join(cache, 'test262-result.json'), JSON.stringify(totals, null, 1));
if (values.verbose)
  for (const c of totals.changed)
    console.log(`${c.test} [${c.mode}]\n    before: ${c.before}\n    after:  ${c.after}`);
console.log(
  `${totals.files} files, ${totals.runs} runs (strict and sloppy count separately), ${totals.passBefore} pass without howcome`,
);
console.log(`${totals.notRecorded} runs contain eval or with, and the code around it is left alone`);
console.log(`${totals.changed.length} runs change their result`);
