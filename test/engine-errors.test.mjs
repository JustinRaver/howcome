// Errors that the language itself throws in the middle of recorded code, where no call of the recorder is.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { howcome, openLastRun, temporaryFolder } from './helpers/record.mjs';

/** Runs the program and gives the answer about its failure as lines `line: notes`. */
function explained(t, source, { name = 'main.js', command = ['node', name], number = 1 } = {}) {
  const folder = temporaryFolder(t, { [name]: source });
  howcome(folder, '--quiet', ...command);
  const answer = openLastRun(folder).failure(number);
  return [answer.summary, ...answer.steps.map(({ line, notes }) => `${line}: ${notes.join('; ')}`)];
}

test('a name that does not exist, with the one that was meant', (t) => {
  const source = `const price = 2;
function total(n) {
  if (n > 1) {
    return prise * n;
  }
  return 0;
}
total(1);
total(3);`;
  assert.deepEqual(explained(t, source), [
    'ReferenceError: prise is not defined',
    '4: there is no variable prise; price is declared in line 1',
    '3: 3 > 1 is true',
    '2: n is 3',
    '9: called here: total(3)',
  ]);
});

test('a name that is only declared where it cannot be used', (t) => {
  const source = `function other() { const price = 1; return price; }
other();
console.log(prise);`;
  assert.deepEqual(explained(t, source), [
    'ReferenceError: prise is not defined',
    '3: there is no variable prise',
  ]);
});

for (const [change, line] of [
  ['limit = by;', '3: '],
  ['limit += by;', '3: '],
  ['limit++;', '3: '],
  ['[limit] = [by];', '3: '],
])
  test(`a constant: ${change}`, (t) => {
    assert.deepEqual(explained(t, `const limit = 10;\nfunction raise(by) {\n  ${change}\n}\nraise(1);`), [
      'TypeError: Assignment to constant variable.',
      line,
      '5: called here: raise(1)',
      '1: limit is a const',
    ]);
  });

test('a variable before it has a value', (t) => {
  const source = `function start() {
  return config.port;
}
start();
const config = { port: 1 };`;
  assert.deepEqual(explained(t, source), [
    "ReferenceError: Cannot access 'config' before initialization",
    '2: ',
    '4: called here: start()',
    '5: config gets its value only here',
  ]);
});

test('a class without new', (t) => {
  const source = `class Account {
  constructor() { this.x = 1; }
}
const make = () => Account();
make();`;
  assert.deepEqual(explained(t, source), [
    "TypeError: Class constructor Account cannot be invoked without 'new'",
    '4: ',
    '5: called here: make()',
    '1: Account is a class, which needs new',
  ]);
});

test('in an ES module, in an async function that has waited', (t) => {
  const source = `import { join } from 'node:path';
const load = async (id) => {
  await null;
  if (id > 2) join = id;
};
await load(3);`;
  assert.deepEqual(explained(t, source, { name: 'main.mjs' }), [
    'TypeError: Assignment to constant variable.',
    '4: 3 > 2 is true',
    '2: id is 3',
    '6: called here: load(3)',
    '1: join is imported, so only its own module can change it',
  ]);
});

test('in a worker', (t) => {
  const source = `const { Worker, isMainThread } = require('node:worker_threads');
if (isMainThread) new Worker(__filename).on('error', () => {});
else {
  const go = (n) => {
    if (n) nope(n);
  };
  go(1);
}`;
  const [summary, first] = explained(t, source);
  assert.equal(summary, 'ReferenceError: nope is not defined');
  assert.equal(first, '5: there is no variable nope; the condition is 1, which counts as true');
});

test('in tests, where the errors are seen late: each belongs to its own call', (t) => {
  const source = `const test = require('node:test');
const f = (n) => {
  if (n > 1) return missing + n;
  return 0;
};
test('one', () => {
  f(1);
  f(2);
});
test('two', async () => {
  await null;
  f(5);
});`;
  const options = { name: 'some.test.js', command: ['node', '--test', 'some.test.js'] };
  assert.match(explained(t, source, options).join('\n'), /3: there is no variable missing; 2 > 1 is true/);
  assert.match(
    explained(t, source, { ...options, number: 2 }).join('\n'),
    /3: there is no variable missing; 5 > 1 is true/,
  );
});

test('nothing is said about the call when it is not certain', (t) => {
  const source = `const test = require('node:test');
for (const n of [1, 2]) test('n ' + n, () => missing + n);`;
  assert.deepEqual(
    explained(t, source, { name: 'some.test.js', command: ['node', '--test', 'some.test.js'] }),
    ['ReferenceError: missing is not defined', '2: there is no variable missing'],
  );
});

test('an error that the program handles is no failure', (t) => {
  const folder = temporaryFolder(t, {
    'main.js': `const f = async () => missing;
f().catch((error) => error.message);
try { missing; } catch (error) { console.log(error.message); }`,
  });
  const { stderr, stdout } = howcome(folder, 'node', 'main.js');
  assert.equal(stdout, 'missing is not defined\n');
  assert.equal(stderr, '');
});

test('a program with stack traces of its own', (t) => {
  const source = `Error.prepareStackTrace = (error, frames) => String(frames.length);
missing;`;
  const folder = temporaryFolder(t, { 'main.js': source });
  assert.match(
    howcome(folder, 'node', 'main.js').stderr,
    /ReferenceError: missing is not defined\n\nIt is not known where this error was thrown, because the program has its own\s+Error\.prepareStackTrace\./,
  );
});
