// What is said about whether a line ran. Every such sentence needs proof: the counters in the program.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { howcome, temporaryFolder } from './helpers/record.mjs';

function ask(t, files, ...command) {
  const folder = temporaryFolder(t, files);
  howcome(folder, '--quiet', ...command);
  return (...question) => {
    const { stdout, stderr } = howcome(folder, ...question, '--json');
    return stdout ? JSON.parse(stdout).summary : stderr;
  };
}

test('lines without any recorded value', (t) => {
  const summary = ask(
    t,
    {
      'main.js': `const limit = 10;
class C {}
let s = 0;
let u;
function f(list) {
  const K = 3;
  for (const x of list) {
    if (x > 5) {
      s++;
      continue;
    }
    break;
  }
  return () => K;
}
f([6, 7, 1]);
const settings = {
  a: 1,
  b: limit > 5
    ? 'large'
    : 'small',
  c: u ||
    'none',
  d: limit ||
    'never',
};
u?.size
  .toFixed();
try {
  s = 5;
} catch {
  s = 6;
}
switch (s) {
  case 4:
    s = 7;
    break;
  default:
    s = 8;
}
throw new Error('end');
s = 9;`,
    },
    'node',
    'main.js',
  );
  assert.equal(summary('why', 'main.js:1'), 'limit is 10');
  assert.equal(summary('why', 'main.js:1', 'limit'), 'limit is 10');
  assert.equal(summary('why', 'main.js:2'), 'C is class C');
  assert.equal(summary('why', 'main.js:4'), 'u is undefined');
  assert.equal(summary('why', 'main.js:6'), 'K is 3');
  const ran = { 3: '', 9: ' (2 times)', 10: ' (2 times)', 12: '', 14: '', 18: '', 20: '', 23: '', 24: '' };
  for (const [line, times] of Object.entries({ ...ran, 30: '', 39: '' }))
    assert.equal(summary('why-not', `main.js:${line}`), `Line ${line} did run${times}.`);
  assert.match(summary('why-not', 'main.js:8'), /did run \(3 times\)/);
  assert.match(summary('why', 'main.js:21'), /Line 21 did not run because of the decision on line 19/);
  assert.match(summary('why', 'main.js:25'), /Line 25 did not run because of the decision on line 24/);
  assert.match(summary('why', 'main.js:28'), /Line 28 did not run because of the decision on line 27/);
  assert.match(summary('why', 'main.js:32'), /did not run because nothing in the try block on line 29 threw/);
  assert.match(
    summary('why', 'main.js:36'),
    /did not run because of the decision on line 35: 5 === 4 is false/,
  );
  assert.match(summary('why', 'main.js:42'), /did not run because an exception on line 41 came first/);
});

test('generators, early returns and functions that were never called', (t) => {
  const summary = ask(
    t,
    {
      'main.js': `function* numbers() {
  yield 1;
  yield 2;
}
numbers();
const started = numbers();
started.next();
function* idle() {
  yield 3;
}
idle();
function early(x) {
  if (x) return 1;
  x = 2;
}
early(1);
function never() {
  const a = 1;
}`,
    },
    'node',
    'main.js',
  );
  assert.match(
    summary('why', 'main.js:3'),
    /did not run because the generator was not continued after line 2/,
  );
  assert.match(summary('why', 'main.js:9'), /did not run because nothing asked the generator on line 8/);
  assert.match(summary('why', 'main.js:14'), /did not run because of the decision on line 13/);
  assert.match(summary('why', 'main.js:18'), /did not run: the function on line 17 was never called/);
  assert.match(summary('why', 'main.js:17'), /The function on line 17 was never called/);
});

test('a line that another process ran', (t) => {
  const lib = `exports.f = () => {
  return 1;
};
exports.g = () => {
  return 2;
};
exports.h = () => {
  return 3;
};`;
  const one = (name) => `require('node:test').test('${name}', () => { require('./lib').${name}(); });`;
  const summary = ask(
    t,
    { 'lib.js': lib, 'a.test.js': one('f'), 'b.test.js': one('g') },
    ...['node', '--test'],
  );
  assert.equal(summary('why', 'lib.js:2'), 'the function returns 1');
  assert.equal(summary('why-not', 'lib.js:5'), 'Line 5 did run.');
  assert.equal(summary('why-not', 'lib.js:2'), 'Line 2 did run.');
  assert.match(summary('why', 'lib.js:8'), /was never called/);
});

test('events that were dropped are no reason to say that a line did not run', (t) => {
  const summary = ask(
    t,
    { 'main.js': `const first = Number('5');\nlet sum = 0;\nfor (let i = 0; i < 300000; i++) sum += i;` },
    ...['--events', '0.1', 'node', 'main.js'],
  );
  assert.equal(summary('why-not', 'main.js:1'), 'Line 1 did run.');
  assert.equal(summary('why-not', 'main.js:3'), 'Line 3 did run.');
});

test('a process that was killed leaves no proof', (t) => {
  const summary = ask(
    t,
    { 'main.js': `const a = 1;\nprocess.kill(process.pid, 'SIGKILL');` },
    ...['node', 'main.js'],
  );
  assert.match(summary('why', 'main.js:1'), /A process was killed before it could save its recording/);
});

test('a function with a direct eval', (t) => {
  const summary = ask(
    t,
    { 'main.js': `function read(code) {\n  return eval(code);\n}\nread('1');` },
    ...['node', 'main.js'],
  );
  assert.match(
    summary('why', 'main.js:2'),
    /Nothing is known about line 2: main\.js:1 was not recorded: the function contains a direct eval/,
  );
});

test('code that runs in an exit handler, also when that ends the process itself', (t) => {
  const summary = ask(
    t,
    { 'main.js': `process.on('exit', () => {\n  const code = Number('4');\n  process.exit(code);\n});` },
    ...['node', 'main.js'],
  );
  assert.equal(summary('why', 'main.js:2', 'code'), 'code is 4');
});

test('modules that import each other', (t) => {
  const folder = temporaryFolder(t, {
    'a.mjs': `import { b } from './b.mjs';\nexport function early(x) {\n  return x + 1;\n}\nconsole.log('a', b);`,
    'b.mjs': `import { early } from './a.mjs';\nexport const b = early(1);`,
  });
  assert.deepEqual(howcome(folder, 'node', 'a.mjs'), { status: 0, stdout: 'a 2\n', stderr: '' });
});
