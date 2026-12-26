// Words of answers that say what a reader cannot see from the value alone.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { howcome, temporaryFolder } from './helpers/record.mjs';

function asking(t, source, ...options) {
  const folder = temporaryFolder(t, { 'main.js': source });
  const run = howcome(folder, ...options, 'node', 'main.js');
  const why = (...question) => howcome(folder, 'why', ...question).stdout.replace(/\s+/g, ' ');
  return { ...run, why };
}

test('generators and iterators have a name', (t) => {
  const { why } = asking(
    t,
    `function* ids() { yield 1; }
async function* pages() { yield 1; }
const it = ids(), more = pages(), list = [1].values(), box = { it }, none = Object.create(null);
console.log(it, more, list, box, none);`,
  );
  assert.match(why('main.js:4', 'it'), /it is a generator /);
  assert.match(why('main.js:4', 'more'), /more is an async generator /);
  assert.match(why('main.js:4', 'list'), /list is an Array Iterator /);
  assert.match(why('main.js:4', 'box'), /box is \{ it: a generator \} /);
  assert.match(why('main.js:4', 'none'), /none is \{\} /);
});

test('`++` of a value that is not a number', (t) => {
  const { why } = asking(
    t,
    `const counts = {};
counts.a++;
let page = '7';
const old = page++;
let n = 1;
n++;`,
  );
  const missing = /counts\.a is undefined: .*; counts\.a becomes NaN; goes from undefined to NaN/;
  assert.match(why('main.js:2'), missing);
  assert.match(why('main.js:4', 'page'), /page is 8 .*← goes from "7" to 8 /);
  assert.match(why('main.js:4', 'old'), /old is 7 .*← "7" as a number is 7 /);
  assert.match(why('main.js:6'), /n is 2 .*← goes from 1 to 2 /);
});

test('a generator has its name also when nothing is known about where it was made', (t) => {
  const source = `const { pages } = require('made');
function* ids() { yield 1; }
const own = ids();
let n = 0;
for (let i = 0; i < 300000; i++) n += i;
const both = [own, pages()];`;
  const folder = temporaryFolder(t, {
    'main.js': source,
    'node_modules/made/index.js': 'exports.pages = async function* () { yield 1; };',
  });
  howcome(folder, '--quiet', '--events', '0.1', 'node', 'main.js');
  const { stdout } = howcome(folder, 'why', 'main.js:6', 'both');
  assert.match(stdout, /both is \[a generator, an async generator\]/);
});

test('the operand on the right of || is the value', (t) => {
  const { why } = asking(t, `const rate = 0;\nconst used = rate || 0.05;\nconst own = 3 || 5;`);
  assert.match(why('main.js:2'), /the left side is 0, so the value is 0\.05/);
  assert.match(why('main.js:3'), /the left side is 3 /);
});

test('the local time next to a result that depends on it', (t) => {
  const source = `const start = new Date('2026-03-01');
const day = start.getDate();
const same = start.getUTCDate();`;
  const { TZ } = process.env;
  t.after(() => (TZ === undefined ? delete process.env.TZ : (process.env.TZ = TZ)));
  process.env.TZ = 'America/New_York';
  const { why } = asking(t, source);
  // The answer is about the clock of the program, and not about the one that asks.
  process.env.TZ = 'Asia/Tokyo';
  assert.match(why('main.js:2'), /getDate\(\) gave 28: the local time is 2026-02-28 19:00 UTC-05:00/);
  assert.match(why('main.js:3'), /getUTCDate\(\) gave 1 #/);
  const back = asking(t, `process.env.TZ = 'Asia/Kolkata';\n${source}\nprocess.env.TZ = 'America/New_York';`);
  assert.doesNotMatch(back.why('main.js:4'), /local time/);
  const changed = asking(t, `process.env.TZ = 'Asia/Kolkata';\n${source}`);
  assert.doesNotMatch(changed.why('main.js:3'), /local time/);
});

test('one element', (t) => {
  const { why } = asking(t, `const list = [1];\nconst [a, b] = list;\nconsole.log(b);`);
  assert.match(why('main.js:3', 'b'), /there was only 1 element/);
});

test('an error whose events were dropped', (t) => {
  const source = `const fail = () => { throw new Error('early'); };
process.on('exit', () => {});
let n = 0;
const failing = (async () => fail())();
for (let i = 0; i < 300000; i++) n += i;`;
  const { stderr } = asking(t, source, '--events', '0.1');
  assert.match(stderr, /Error: early\n\nThe events that led to this error were dropped\./);
  assert.doesNotMatch(stderr, /not recorded/);
});

test('places that do not exist, and places inside of an expression', (t) => {
  const folder = temporaryFolder(t, { 'main.js': `const o = { a: { b: 1 } };\nconst v = o.a.b + 1;\n` });
  howcome(folder, '--quiet', 'node', 'main.js');
  const asked = (...args) => {
    const { stdout, stderr } = howcome(folder, ...args);
    return stdout + stderr;
  };
  assert.match(asked('why', '--process', '9'), /The last run had only 1 process\./);
  assert.match(asked('why-not', 'main.js:9'), /main\.js has only 2 lines\./);
  assert.match(asked('why', 'main.js:2:99'), /Line 2 has only 20 characters\./);
  assert.match(asked('why', 'main.js:2:15'), /o\.a\.b is 1/);
  assert.match(asked('why', 'main.js:2:13'), /o\.a is \{ b: 1 \}/);
});

test('a changed object is not shown with its old contents', (t) => {
  const { why } = asking(t, `const o = { p: { x: 1 } };\no.p.x = 2;\nconst v = o.p.x;`);
  const answer = why('main.js:3');
  assert.match(answer, /o\.p\.x becomes 2/);
  assert.doesNotMatch(answer, /o\.p is \{ x: 1 \}/);
});

test('a method of a new object is told as it is written', (t) => {
  const { why } = asking(t, `const v = new Map([[1, 2]]).get(1);`);
  assert.match(why('main.js:1'), /new Map\(\[\[1, 2\]\]\)\.get\(1\) gave 2/);
});
