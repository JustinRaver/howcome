// Programs that change what all objects and lists have. The recorder runs inside of them and must not notice it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { howcome, investigate, temporaryFolder } from './helpers/record.mjs';

const OTHER = `const list = [];
list.push(1, 2, 3);
class Point { constructor(x) { this.x = x; } get twice() { return this.x * 2; } }
const { x, ...rest } = { x: 1, y: 2 };
exports.sum = (a, b) => { for (const n of list) a += n; return a + b + new Point(4).twice + rest.y; };`;

/** The column can be another one inside the same expression, see docs/DESIGN.md. */
const withoutColumns = (text) => text.replace(/(:\d+):\d+/g, '$1').replace(/^ *\^$/gm, '^');

/** Runs a program without and with howcome, compares what it prints, and gives the recording. */
function compared(t, source, other = OTHER) {
  const folder = temporaryFolder(t, { 'main.js': source, 'other.js': other });
  const plain = spawnSync(process.execPath, ['main.js'], { cwd: folder, encoding: 'utf8' });
  const { status, stdout, stderr, investigation } = investigate(folder, 'node', 'main.js');
  const expected = { status: plain.status, stdout: plain.stdout, stderr: withoutColumns(plain.stderr) };
  assert.deepEqual({ status, stdout, stderr: withoutColumns(stderr) }, expected);
  return { folder, stdout, investigation };
}

const why = (folder, ...question) => howcome(folder, 'why', ...question).stdout.replace(/\s+/g, ' ');

/** Node 24 itself fails with these accessors when it loads its streams after them. */
const ACCESSORS = `void process.stdout;
for (const prototype of [Object.prototype, Array.prototype]) {
  const names = [...Array.from({ length: 21 }, (_, i) => i), 'offset', 'length', 'value', 'kind'];
  for (const name of names) {
    if (Object.hasOwn(prototype, name)) continue;
    Object.defineProperty(prototype, name, {
      __proto__: null,
      configurable: true,
      get() {},
      set(value) {
        const own = { __proto__: null, value, writable: true, configurable: true, enumerable: true };
        Object.defineProperty(this, name, own);
      },
    });
  }
}
`;
const REPLACED = `const { push, map } = Array.prototype;
const { get } = Map.prototype;
const { stringify } = JSON;
const { apply } = Reflect;
let calls = 0;
Array.prototype.push = function (...values) { calls++; return apply(push, this, values); };
Array.prototype.map = function (...values) { calls++; return apply(map, this, values); };
Map.prototype.get = function (key) { calls++; return apply(get, this, [key]); };
JSON.stringify = function (...values) { calls++; return apply(stringify, this, values); };
Reflect.apply = function (...values) { calls++; return apply(...values); };
`;

test('accessors for numbers and names on both prototypes, and replaced methods', (t) => {
  const { folder } = compared(
    t,
    `${ACCESSORS}${REPLACED}const { sum } = require('./other.js');
const list = [1, 2, 3];
list.push(4);
const twice = list.map((n) => n * 2);
const m = new Map([['a', { b: twice }]]);
console.log(sum(1, 2), twice.join(), m.get('a').b.length, JSON.stringify({ list }), Reflect.apply(Math.max, null, twice));
console.log(calls, ((...rest) => rest[7])(1));
let caught;
try { null.x; } catch (error) { caught = error; }
console.log(caught.stack);
const total = twice[1] + 1;
throw new Error('total is ' + total);`,
  );
  const answer = why(folder);
  assert.match(answer, /Error: total is 5/);
  assert.match(answer, /4 \+ 1 = 5; twice\[1\] is 4/);
});

test('an element of all arrays, as the tests of qs have it', (t) => {
  const { folder } = compared(
    t,
    `Array.prototype[5] = 'inherited';
Object.prototype.extra = 'extra';
const list = [1, 2, 3];
const seen = [];
for (const key in list) seen.push(key);
console.log(seen.join(), list[5], list.concat([4]).slice(1).reverse().join());
const { sum } = require('./other.js');
const result = sum(list[0], list[5]);
console.log(result);
delete Array.prototype[5];
delete Object.prototype.extra;
throw new Error(result);`,
  );
  assert.match(why(folder), /list\[5\] is "inherited"/);
});

test('frozen prototypes stay frozen, and further files are recorded', (t) => {
  const { folder, stdout } = compared(
    t,
    `for (const { prototype } of [Object, Array, Map, Function, String, Error]) Object.freeze(prototype);
const { sum } = require('./other.js');
const result = sum(1, 2);
console.log(result, Object.isFrozen(Array.prototype), Object.isFrozen(Object.prototype));
throw new Error('result ' + result);`,
  );
  assert.match(stdout, /^19 true true/);
  assert.match(why(folder, 'other.js:5', 'a'), /a is 7/);
});

test('a prototype has the same properties in the same order after a file was loaded', (t) => {
  compared(
    t,
    `delete Array.prototype.at;
Array.prototype.first = function () { return this[0]; };
Object.defineProperty(Array.prototype, 'filter', { get: () => () => 'mine', configurable: true });
Array.prototype[Symbol.for('mark')] = 1;
const before = Reflect.ownKeys(Array.prototype).map(String).join();
require('./other.js');
console.log(before === Reflect.ownKeys(Array.prototype).map(String).join(), before);
console.log(Object.getOwnPropertyDescriptor(Array.prototype, 'filter'), [7].first(), [].filter());`,
  );
});

test('an error of the engine after the methods of lists were replaced', (t) => {
  const { folder } = compared(
    t,
    `Array.prototype.findLast = () => { throw new Error('findLast'); };
Array.prototype.forEach = () => { throw new Error('forEach'); };
Array.prototype[Symbol.iterator] = () => { throw new Error('iterator'); };
Set.prototype.has = () => { throw new Error('has'); };
const price = 2;
function total(n) {
  return prise * n;
}
total(3);`,
  );
  assert.match(why(folder), /there is no variable prise; price is declared in line 5/);
});

test('a getter called message in an error of the engine runs as often as without howcome', (t) => {
  const { investigation } = compared(
    t,
    `let runs = 0;
let caught;
Error.stackTraceLimit = 5;
try {
  missing;
} catch (error) {
  caught = error;
}
Object.defineProperty(caught, 'message', { get() { runs++; return 'mine'; } });
void caught.stack;
Promise.reject(caught).catch(() => {});
console.log(runs);
const text = 'a';
text.none.other;`,
  );
  assert.equal(investigation.trace.header.failures.length, 1);
});

test('a recorded function in the place of a method that howcome needs for every call', (t) => {
  compared(
    t,
    `const { includes, some } = Array.prototype;
Array.prototype.includes = function (value) { return includes.call(this, value); };
Array.prototype.some = function (test) { return some.call(this, test); };
Array.prototype.filter = function () { throw new Error('filter'); };
console.log([1, 2].includes(2), Math.max(1, 2));
Promise.reject(new Error('late'));`,
  );
});

test('what the program adds to the message of an error of the engine is in its stack', (t) => {
  const { folder, stdout } = compared(
    t,
    `try {
  missing;
} catch (error) {
  error.message = 'context: ' + error.message;
  console.log(error.stack.split('\\n')[0]);
  throw error;
}`,
  );
  assert.equal(stdout, 'ReferenceError: context: missing is not defined\n');
  assert.match(why(folder), /there is no variable missing/);
});
