// dist/howcome-web.mjs runs where there is nothing of Node, and gives the same answers as the command line.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { NoAnswer } from '../dist/answer/questions.js';
import { EventKind } from '../dist/trace/kinds.js';
import { PROGRAMS } from './helpers/programs.mjs';
import { CLI, howcome, openLastRun, temporaryFolder } from './helpers/record.mjs';

const WORKER = fileURLToPath(new URL('helpers/worker.mjs', import.meta.url));
const stories = fileURLToPath(new URL('stories/', import.meta.url));
const programs = [
  ...readdirSync(stories)
    .filter((name) => name.endsWith('.js'))
    .map((name) => ({ name: name.replace(/js$/, 'mjs'), source: readFileSync(stories + name, 'utf8') }))
    // A browser has no modules of Node.
    .filter(({ source }) => !source.includes("from 'node:")),
  ...Object.entries(PROGRAMS).map(([name, source]) => ({ name: `${name}.mjs`, source })),
];

/** The answers that a browser gives, by the name of the program. */
const answers = new Map();
before(function inWorker() {
  const folder = temporaryFolder({ after: () => {} });
  const file = join(folder, 'programs.json');
  writeFileSync(file, JSON.stringify(programs));
  const flags = ['--no-warnings', '--experimental-vm-modules'];
  const output = execFileSync(process.execPath, [...flags, WORKER, file], {
    encoding: 'utf8',
    maxBuffer: 1e9,
  });
  for (const result of JSON.parse(output)) answers.set(result.name, result);
});

const run = promisify(execFile);
/** What the command line answers, asked in the same way as `helpers/worker.mjs` does it. */
async function onCommandLine(t, { name, source }) {
  const folder = temporaryFolder(t, { [name]: source });
  const env = { ...process.env, NO_COLOR: '1' };
  delete env.NODE_TEST_CONTEXT;
  const command = [CLI, '--quiet', 'node', name];
  const { stdout } = await run(process.execPath, command, { cwd: folder, env }).catch((failed) => failed);
  const last = openLastRun(folder);
  const { trace } = last.all[0];
  const attempt = (ask) => {
    // Paths in answers are relative to the folder in which the question is asked.
    const { cwd } = process;
    process.cwd = () => folder;
    try {
      return JSON.parse(JSON.stringify(ask(openLastRun(folder))));
    } catch (error) {
      if (!(error instanceof NoAnswer)) throw error;
      return { none: error.message };
    } finally {
      process.cwd = cwd;
    }
  };
  const prints = [];
  for (let id = trace.first; id < trace.end; id++) if (trace.kind(id) === EventKind.Print) prints.push(id);
  const texts = prints.map((id) => trace.stringOf(trace.value(id)));
  const lines = source.split('\n').map((_, i) => ({ path: name, line: i + 1, column: null }));
  return {
    stdout,
    texts,
    failure: attempt((run) => run.failure(1)),
    why: prints.map((id, i) => attempt((run) => run.all[0].print(id, texts[i]))),
    step: prints.map((id) => attempt((run) => run.event(trace.a(id), null))),
    whyNot: lines.map((line) => attempt((run) => run.whyNot(line))),
    at: lines.map((line) => attempt((run) => run.at(line, null))),
    values: lines.map((line) => attempt((run) => run.values(line, null, 50))),
  };
}

/** Node gives an object for a timer, where browsers give a number. Everything else has to be the same. */
function comparable(answers) {
  const object = /Timeout (\{(?:[^{}]|\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\})*\})/g;
  const text = JSON.stringify(answers).replace(object, 'a timer');
  return JSON.parse(text.replaceAll(TIMER, 'a timer').replace(NODE_ERROR, 'TypeError: The \\"callback\\" …'));
}
/** The timers of `helpers/worker.mjs`. */
const TIMER = /\b7{6}\d+\b/g;
/** The class of Node's own errors has the name of the class that it extends for some and `Error` for others. */
const NODE_ERROR = /\b(Type)?Error: The \\"callback\\" argument [^"(]*…/g;

for (const program of programs) {
  test(`the same answers: ${program.name}`, async (t) => {
    const web = comparable(answers.get(program.name));
    const cli = comparable(await onCommandLine(t, program));
    const isRecorded = web.printed.map(({ event }) => event > 0);
    assert.deepEqual(
      web.printed.filter((_, i) => isRecorded[i]).map(({ text }) => text),
      cli.texts,
    );
    const toStdout = web.printed.filter(
      ({ method }) => !['warn', 'error', 'assert', 'trace'].includes(method),
    );
    assert.equal(toStdout.map((printed) => `${printed.text}\n`).join(''), cli.stdout);
    assert.deepEqual(web.live, web.printed);
    if (web.failure) assert.deepEqual(web.failure, cli.failure);
    else assert.match(cli.failure.none, /has no recorded failure/);
    for (const question of ['why', 'step'])
      assert.deepEqual(
        web[question].filter((_, i) => isRecorded[i]),
        cli[question],
        question,
      );
    for (const question of ['whyNot', 'at', 'values'])
      assert.deepEqual(web[question], cli[question], question);
  });
}
