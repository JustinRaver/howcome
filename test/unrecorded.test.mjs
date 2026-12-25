// Direct eval and `with`: only the code around them is left alone, and nothing wrong is said about what it changed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { howcome, temporaryFolder } from './helpers/record.mjs';

function run(t, name, program) {
  const folder = temporaryFolder(t, { [name]: program });
  const { status, stdout, stderr } = howcome(folder, 'node', name);
  return { folder, status, stdout, stderr };
}

test('a statement outside of functions', (t) => {
  const { status, stdout, stderr } = run(
    t,
    'main.js',
    `var count = 1;
try { eval('(async () => {})'); var hasAsync = true; count = 2 } catch { hasAsync = false }
[1].forEach(() => {});
const { a, b = 3 } = eval('({ a: 4 })')
const half = (n) => n / 2;
const wrong = half(undefined);
console.log(hasAsync, count, a, b);
if (wrong !== 1) throw new Error('wrong is ' + wrong);`,
  );
  assert.equal(status, 1);
  assert.equal(stdout, 'true 2 4 3\n');
  assert.match(stderr, /main\.js:6 .*half\(undefined\)/);
  assert.match(stderr, /main\.js:2 was not recorded: the statement contains a direct eval/);
  assert.match(stderr, /main\.js:4 was not recorded: the statement contains a direct eval/);
});

test('a variable that eval changed has no known origin', (t) => {
  const { stderr } = run(
    t,
    'main.js',
    `let rate = 1;
function change(code) { eval(code); }
change('rate = 5');
if (rate !== 1) throw new Error('rate is ' + rate);`,
  );
  assert.match(stderr, /main\.js:4 /);
  assert.doesNotMatch(stderr, /main\.js:1 +let rate/);
});

test('a class with eval in a method, and `with` outside of functions', (t) => {
  const { status, stdout, stderr } = run(
    t,
    'main.js',
    `class Reader { read(code) { return eval(code); } }
const settings = { size: 3 };
var size;
with (settings) { size = 4; var found = size; }
console.log(new Reader().read('settings.size'), found, size);`,
  );
  assert.equal(status, 0, stderr);
  assert.equal(stdout, '4 4 undefined\n');
});

test('exports of a module that uses eval', (t) => {
  const folder = temporaryFolder(t, {
    'values.mjs': `export const four = eval('2 + 2');
export default eval('"text"');
export function read(code) { return eval(code); }`,
    'main.mjs': `import text, { four, read } from './values.mjs';
console.log(text, four, read('1 + 1'));`,
  });
  const { status, stdout, stderr } = howcome(folder, 'node', 'main.mjs');
  assert.equal(status, 0, stderr);
  assert.equal(stdout, 'text 4 2\n');
});
