// A program that ends with a code that is not 0, although no error came out of it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { howcome, temporaryFolder } from './helpers/record.mjs';

function hint(t, files, command = ['node', 'main.js']) {
  const folder = temporaryFolder(t, typeof files === 'string' ? { 'main.js': files } : files);
  const text = howcome(folder, ...command).stderr.split('howcome: ')[1];
  assert.equal(howcome(folder, 'why').stderr, `howcome: ${text}`);
  return text.trimEnd();
}
const START = 'but howcome saw no error that came out of it.';

test('it called process.exit', (t) => {
  const source = `const list = [1];\nif (list.length < 3) process.exit(3);`;
  assert.equal(
    hint(t, source),
    `The program ended with code 3, ${START} It called process.exit. To see why: howcome why main.js:2`,
  );
});

test('it caught an error, and then ended', (t) => {
  const source = `const load = (s) => s.a.b;
try {
  load({});
} catch (error) {
  process.exit(1);
}`;
  assert.equal(
    hint(t, source),
    `The program ended with code 1, ${START} The last one that it caught was TypeError: Cannot read properties of undefined (reading 'b'). To see why: howcome why main.js:4`,
  );
});

test('nothing is known', (t) => {
  assert.equal(
    hint(t, `process.exitCode = 2;`),
    `The program ended with code 2, ${START} Ask about a line: howcome why file:line`,
  );
});

test('an error of the engine in a test runner that catches it', (t) => {
  const runner = `const tests = [];
exports.check = (test) => tests.push(test);
setImmediate(() => {
  for (const test of tests) try { test(); } catch (error) { process.exitCode = 1; error.stack; }
});`;
  const folder = temporaryFolder(t, {
    'node_modules/runner/index.js': runner,
    'some.test.js': `const { check } = require('runner');\ncheck(() => missing);`,
  });
  const { stderr } = howcome(folder, 'node', 'some.test.js');
  assert.match(
    stderr,
    /ReferenceError: missing is not defined\n\n#\d+ +some\.test\.js:2 .*\n +there is no variable missing/,
  );
});
