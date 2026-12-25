import assert from 'node:assert/strict';
import { test } from 'node:test';
import { howcome, temporaryFolder } from './helpers/record.mjs';
import { spawnSync } from 'node:child_process';

/** Runs a program with and without howcome and expects the same output and exit code. */
function sameBehaviour(t, files, main = Object.keys(files)[0]) {
  const folder = temporaryFolder(t, files);
  const plain = spawnSync(process.execPath, [main], { cwd: folder, encoding: 'utf8' });
  const recorded = howcome(folder, '--quiet', 'node', main);
  assert.equal(recorded.stdout, plain.stdout);
  assert.equal(recorded.status, plain.status);
  return { plain, recorded };
}

test('functions keep their text, name and length', (t) => {
  sameBehaviour(t, {
    'main.js': `
const f = function (a, b = 2) { return a /* kept */ + b; };
const g = async (x) => x;
const o = { m(a) {}, get p() { return 1; }, ['c' + 1]: () => 1 };
class K { static s() {} #x = 1; has(o) { return #x in o; } }
for (const fn of [f, g, o.m, o.c1, K, K.s, function* gen() {}]) console.log(String(fn), fn.name, fn.length);`,
  });
});

test('stack traces point to the original lines and columns', (t) => {
  const { recorded, plain } = sameBehaviour(t, {
    'main.js': `const inner = (value) =>
  value
    .name
    .length;

function outer() {
  return [1].map(function each() { return inner({}); });
}
try {
  outer();
} catch (error) {
  console.log(error.stack.split('\\n').filter((l) => l.includes('main.js')).join('\\n'));
}
null.x;`,
  });
  assert.equal(plain.status, 1);
  assert.match(recorded.stderr, /main\.js:14\n/);
});

test('objects show nothing of the recorder', (t) => {
  sameBehaviour(t, {
    'main.js': `
const o = Object.freeze({ a: 1 });
const list = [1, 2];
list.map((x) => x);
console.log(Reflect.ownKeys(o), Object.getOwnPropertySymbols(list), JSON.stringify([o, list]));
for (const key in o) console.log(key);
console.log(Object.keys(globalThis).length, typeof $h);`,
  });
});

test('getters, proxies and conversions run exactly once', (t) => {
  sameBehaviour(t, {
    'main.js': `
const log = [];
const key = { toString() { log.push('key'); return 'k'; } };
const o = { get k() { log.push('get'); return 1; }, set k(v) { log.push('set ' + v); } };
o[key] += 1;
o[key]++;
const p = new Proxy({}, {
  get(t, k) { log.push('trap ' + String(k)); return 5; },
  has(t, k) { log.push('has ' + String(k)); return true; },
  getPrototypeOf(t) { log.push('prototype'); return null; },
});
const { a, ...rest } = { ...p, a: p.b };
[1, 2].concat(p.c).includes(p.d);
Object.assign({}, p);
log.push(\`\${{ valueOf() { log.push('valueOf'); return 1; }, toString() { log.push('toString'); return ''; } }}\`);
console.log(log.join());`,
  });
});

test('modules, live bindings and cycles', (t) => {
  sameBehaviour(t, {
    'main.mjs': `
import def, { count, add, late } from './a.mjs';
import * as all from './a.mjs';
import cjs, { named } from './c.cjs';
add();
console.log(def, count, late(), Object.keys(all), cjs.named, named, import.meta.filename.endsWith('main.mjs'));
console.log((await import('./b.mjs')).fromA());`,
    'a.mjs': `
export let count = 0;
export function add() { count++; }
export { value as late } from './b.mjs';
export * from './b.mjs';
export default class {}`,
    'b.mjs': `
import { count } from './a.mjs';
export const fromA = () => count;
export function value() { return 'late'; }`,
    'c.cjs': `exports.named = 'n'; console.log(typeof this, this === exports, __filename.endsWith('c.cjs'));`,
  });
});

test('TypeScript, also with syntax that Node cannot strip', (t) => {
  const folder = temporaryFolder(t, {
    'main.ts': `
interface Item { price?: number }
const total = (items: Item[]): number =>
  items.reduce((sum, item) => sum + item.price!, 0);

const result: number = total([{ price: 1 }, {}]);
if (Number.isNaN(result)) throw new Error('bad total');`,
  });
  const { status, stderr } = howcome(folder, 'node', 'main.ts');
  assert.equal(status, 1);
  assert.match(stderr, /main\.ts:4 .*items\.reduce/);
  assert.match(stderr, /the object has no "price"|nothing was ever stored under "price"/);
});

test('files with eval or with are left alone and reported', (t) => {
  const folder = temporaryFolder(t, {
    'main.js': `const run = require('./dynamic.js'); console.log(run('1 + 1')); null.x;`,
    'dynamic.js': `module.exports = (code) => eval(code);`,
  });
  const { stdout, stderr } = howcome(folder, 'node', 'main.js');
  assert.equal(stdout, '2\n');
  assert.match(stderr, /dynamic\.js:1 was not recorded: the function contains a direct eval/);
});
