import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { howcome, investigate, openLastRun, temporaryFolder } from './helpers/record.mjs';

/** What Node writes below the source line. That line is one of the program when howcome records. */
const report = (stderr) => stderr.slice(stderr.search(/^ *\^$/m)).replace(/^ *\^\n+/, '');
const plain = (folder, file) =>
  report(spawnSync(process.execPath, [file], { cwd: folder, encoding: 'utf8' }).stderr);

test('an error in a worker ends the program as in Node, and both threads are saved', (t) => {
  const folder = temporaryFolder(t, {
    'main.js': `const { Worker, isMainThread } = require('node:worker_threads');
if (isMainThread) new Worker(__filename);
else {
  const config = {};
  config.a.b;
}`,
  });
  const { status, stderr } = howcome(folder, '--quiet', 'node', 'main.js');
  assert.equal(status, 1);
  assert.equal(report(stderr), plain(folder, 'main.js'));
  assert.match(stderr, /TypeError.*: Cannot read properties of undefined \(reading 'b'\)/);
  const run = openLastRun(folder);
  assert.equal(run.all.length, 2);
  const { stdout } = howcome(folder, 'why');
  assert.match(stdout, /main\.js:5 +config\.a\.b; +← config\.a is undefined/);
});

const STACKS = {
  'read-only': `Object.defineProperty(error, 'stack', { value: error.stack, writable: false })`,
  frozen: 'Object.freeze(error)',
  missing: 'delete error.stack',
  undefined: 'error.stack = undefined',
  'with a setter that throws': `Object.defineProperty(error, 'stack', { get: () => 'own', set() { throw 1; } })`,
};
for (const [kind, change] of Object.entries(STACKS))
  test(`an unhandled "error" event whose stack is ${kind}`, (t) => {
    const folder = temporaryFolder(t, {
      'main.js': `const { EventEmitter } = require('node:events');
const error = new Error('broken');
${change};
new EventEmitter().emit('error', error);`,
    });
    const { status, stderr, investigation } = investigate(folder, 'node', 'main.js');
    assert.equal(status, 1);
    assert.equal(report(stderr), plain(folder, 'main.js'));
    assert.match(stderr, /^\S*main\.js:\d\n/);
    assert.equal(investigation.trace.header.failures[0].message, 'broken');
  });
