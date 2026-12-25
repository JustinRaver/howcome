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
