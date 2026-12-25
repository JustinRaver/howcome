// Recordings that are missing, damaged, or made at the same time, and programs that something ends from outside.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, readdirSync, readFileSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { CLI, howcome, temporaryFolder } from './helpers/record.mjs';

const PROGRAM = { 'main.js': `const a = Number('5');\nconst b = a + 1;` };

function recorded(t) {
  const folder = temporaryFolder(t, PROGRAM);
  howcome(folder, '--quiet', 'node', 'main.js');
  const last = join(folder, '.howcome', 'last');
  const trace = join(
    last,
    readdirSync(last).find((name) => name.endsWith('.trace')),
  );
  return { folder, last, trace };
}
/** What a question says when it cannot be answered: one sentence and the exit code for that. */
function refusal(folder, ...question) {
  const { status, stdout, stderr } = howcome(folder, ...question);
  assert.equal(stdout, '');
  assert.equal(stderr.trimEnd().split('\n').length, 1, stderr);
  assert.equal(status, 3);
  return stderr;
}

test('a trace that was cut off', (t) => {
  const { folder, trace } = recorded(t);
  truncateSync(trace, 1000);
  assert.match(
    refusal(folder, 'why', 'main.js:2'),
    /recording cannot be used: .*\.trace is damaged or was cut off/,
  );
});

test('an empty trace, and one with other content', (t) => {
  const { folder, trace } = recorded(t);
  for (const content of ['', 'no trace', 'x'.repeat(5000)]) {
    writeFileSync(trace, content);
    assert.match(refusal(folder, 'why'), /is damaged or was cut off/);
  }
});

test('a trace with wrong bytes inside', (t) => {
  const { folder, trace } = recorded(t);
  const data = readFileSync(trace);
  writeFileSync(trace, Buffer.concat([data.subarray(0, -60), Buffer.alloc(52, 1), data.subarray(-8)]));
  assert.match(refusal(folder, 'why'), /is damaged or was cut off/);
});

test('a trace of another version', (t) => {
  const { folder, trace } = recorded(t);
  const text = readFileSync(trace, 'latin1').replace(/"version":\d+/, '"version":1');
  writeFileSync(trace, text, 'latin1');
  assert.match(refusal(folder, 'why'), /was written by another version of howcome/);
});

test('a damaged result.json does not matter for a line', (t) => {
  const { folder, last } = recorded(t);
  writeFileSync(join(last, 'result.json'), '{"exit');
  const { status, stdout } = howcome(folder, 'why', 'main.js:2');
  assert.equal(status, 0);
  assert.match(stdout, /b is 6/);
});

test('no recording at all', (t) => {
  assert.match(
    refusal(temporaryFolder(t), 'why'),
    /Nothing is recorded here yet\. Run your program with: howcome/,
  );
});

test('a folder that cannot be written', { skip: process.getuid?.() === 0 }, (t) => {
  const folder = temporaryFolder(t, { 'main.js': `console.log('ran');\nprocess.exitCode = 4;` });
  chmodSync(folder, 0o555);
  const { status, stdout, stderr } = howcome(folder, 'node', 'main.js');
  chmodSync(folder, 0o755);
  assert.equal(status, 4);
  assert.equal(stdout, 'ran\n');
  assert.match(stderr, /^\nhowcome: Nothing was recorded, because .* cannot be written \(EACCES\)\.\n$/);
});

test('commands that do not exist', (t) => {
  const { folder } = recorded(t);
  const failure = (...command) => {
    const { status, stderr } = howcome(folder, ...command);
    assert.equal(status, 127);
    return stderr;
  };
  assert.equal(
    failure('wyh', 'main.js:2'),
    'howcome: There is no command wyh. Did you mean: howcome why main.js:2\n',
  );
  assert.equal(failure('main.js'), 'howcome: main.js is a file. Did you mean: howcome node main.js\n');
  assert.equal(failure('qqqqqq'), 'howcome: There is no command qqqqqq.\n');
  // The recording from before is still there.
  assert.match(howcome(folder, 'why', 'main.js:2').stdout, /b is 6/);
});

test('an error that the program deals with is mentioned in one line', (t) => {
  const folder = temporaryFolder(t, {
    'main.js': `process.on('uncaughtException', () => {});\nconst o = JSON.parse('{}');\no.a.b;`,
  });
  const { status, stderr } = howcome(folder, 'node', 'main.js');
  assert.equal(status, 0);
  assert.equal(
    stderr,
    '\nhowcome: The program ended well, but an error was thrown and handled. To see why: howcome why\n',
  );
  assert.match(howcome(folder, 'why').stdout, /Cannot read properties of undefined/);
});

/** Starts a recording that waits for a line on its input, and gives the text that it prints. */
function start(t, folder, ...args) {
  const child = spawn(process.execPath, [CLI, '--quiet', 'node', ...args], { cwd: folder, detached: true });
  // A program that does not end must not outlive a test that fails.
  t.after(() => {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  });
  const ended = new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal })));
  const ready = new Promise((resolve) => child.stdout.once('data', resolve));
  return { child, ended, ready };
}

test('two runs at the same time', async (t) => {
  const folder = temporaryFolder(t, {
    'main.js': `const name = String(process.argv[2]);
console.log('ready');
process.stdin.once('data', () => {
  const later = name + '!';
  process.exit();
});`,
  });
  const first = start(t, folder, 'main.js', 'first');
  await first.ready;
  const second = start(t, folder, 'main.js', 'second');
  await second.ready;
  second.child.stdin.write('go\n');
  await second.ended;
  assert.match(howcome(folder, 'why', 'main.js:4').stdout, /later is "second!"/);
  first.child.stdin.write('go\n');
  await first.ended;
  assert.match(howcome(folder, 'why', 'main.js:4').stdout, /later is "first!"/);
  assert.equal(readdirSync(join(folder, '.howcome', 'runs')).length, 1);
});

const ENDLESS = {
  'a loop': [`let i = 0;\nconsole.log('ready');\nwhile (true) i++;`, 'while it was running main.js:3'],
  'a loop without any step': [`console.log('ready');\n\nfor (;;) {\n}`, 'while it was running main.js:3'],
  'a program that waits': [`setInterval(() => {}, 1e6);\nconsole.log('ready');`, 'while it was waiting'],
};
for (const [name, [program, place]] of Object.entries(ENDLESS))
  for (const [signal, code] of Object.entries({ SIGINT: 130, SIGTERM: 143 }))
    test(`${signal} ends ${name}`, async (t) => {
      const folder = temporaryFolder(t, { 'main.js': program });
      const { child, ended, ready } = start(t, folder, 'main.js');
      await ready;
      child.kill(signal);
      assert.deepEqual(await ended, { code, signal: null });
      const { stdout } = howcome(folder, 'why');
      assert.ok(stdout.includes(`${signal} ended the program ${place}.`), stdout);
    });
