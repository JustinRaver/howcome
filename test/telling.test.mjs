// The notes of an answer: which ones are listed, in what order, and what they say about typical surprises.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { howcome, investigate, temporaryFolder } from './helpers/record.mjs';

/** Runs a program and gives a function that answers a question about it with rows by their line. */
function run(t, source, name = 'main.mjs', files = {}) {
  const folder = temporaryFolder(t, { [name]: source, ...files });
  const { investigation, stdout } = investigate(folder, 'node', name);
  const [file] = investigation.files(name);
  const byLine = ({ summary, steps }) => ({
    summary,
    steps,
    notes: Object.fromEntries(steps.map((step) => [step.line, step.notes])),
  });
  return {
    folder,
    stdout,
    why: (line, text = null) => byLine(investigation.at(file, { path: name, line, column: null }, text)),
    printed: (text) => byLine(investigation.printed(text)),
    values: (line, text) =>
      investigation
        .values(file, { path: name, line, column: null }, text, 50)
        .values.map(({ value }) => value),
  };
}

test('each step names the step that led to it', (t) => {
  const source = readFileSync(new URL('stories/last-index.js', import.meta.url), 'utf8');
  const folder = temporaryFolder(t, { 'last-index.js': source });
  howcome(folder, '--quiet', 'node', 'last-index.js');
  const { steps } = JSON.parse(howcome(folder, 'why', '--json').stdout);
  assert.deepEqual(
    steps.map(({ line, from }) => [line, from === null ? null : steps[from].line]),
    [
      [12, null],
      [11, 12],
      [6, 11],
      [1, 6],
      [5, 6],
      [4, 6],
    ],
  );
});

test('the note that explains the most comes first in a row', (t) => {
  const { why } = run(
    t,
    `const items = [{ name: 'lamp', price: 40, count: 2 }, { name: 'bulb', price: 3, qty: 4 }];
const total = items.reduce((sum, item) => sum + item.price * item.count, 0);
`,
  );
  const [first] = why(2, 'total').notes[2];
  assert.equal(first, 'item.count is undefined: the object has no "count", it has "name", "price", "qty"');
});

test('a note about another run of the line says so', (t) => {
  const { printed } = run(
    t,
    `const defaults = { theme: 'light', limits: { perPage: 20 } };
function settingsFor(user) {
  const settings = { ...defaults, ...user.settings };
  if (user.isAdmin) settings.limits.perPage = 500;
  return settings;
}
const admin = settingsFor({ name: 'Ada', isAdmin: true });
const guest = settingsFor({ name: 'Guest', settings: { theme: 'dark' } });
console.log(guest.limits.perPage + ' rows');
`,
  );
  const { notes } = printed('rows');
  assert.deepEqual(notes[4], [
    'settings.limits is the same object as guest.limits',
    'settings.limits.perPage becomes 500',
    'later: user.isAdmin is undefined: the object has no "isAdmin", it has "name", "settings"',
  ]);
  assert.match(notes[3][0], /^settings is \{ theme: "light"/);
  assert.match(notes[3][1], /^later: settings is \{ theme: "dark"/);
});

test('rounds of a loop are told apart unless the note names the element', (t) => {
  const { why } = run(
    t,
    `let sum = 0;
for (const price of [1, 2, 3])
  sum += price;
const result = sum;
`,
  );
  const { notes } = why(4, 'sum');
  assert.deepEqual(notes[3], ['3 + 3 = 6', 'earlier: 1 + 2 = 3', '0 + 1 = 1']);
  assert.ok(notes[2].every((note) => !/^(earlier|later)/.test(note)));
});

test('one name never has two values in a row without a mark', (t) => {
  const { why } = run(
    t,
    `const tens = Array.from({ length: 12 }, (_, i) => i);
const second = tens[1];
let n = 5;
if (n && (n = 1)) { n = 3; }
const kept = n;
`,
  );
  const [numbers] = Object.values(why(2, 'second').notes);
  assert.ok(numbers.includes('i is 1'), numbers.join('; '));
  assert.ok(!numbers.some((note) => /^i is (?!1$)/.test(note)), numbers.join('; '));
  assert.deepEqual(why(5, 'kept').notes[4], [
    'n is 3',
    'the condition is 1, which counts as true',
    'earlier: n is 1',
  ]);
});

test('what a method of console returned is left out', (t) => {
  const { why, printed } = run(t, `const middle = 41;\nconsole.log('median', middle);\n`);
  const { summary, notes } = why(2);
  assert.doesNotMatch(summary, /the last of/);
  assert.deepEqual(notes[2], ['prints "median 41"']);
  assert.ok(
    !Object.values(printed('median').notes)
      .flat()
      .some((note) => /undefined/.test(note)),
  );
});

test('fixed text that was printed is explained by the rest of the print', (t) => {
  const { printed } = run(
    t,
    `const tasks = [{ name: 'test' }, { name: 'write' }];
const first = tasks[1];
console.log('first:', first.name);
console.log('done');
`,
  );
  const { steps, notes } = printed('first');
  assert.deepEqual(notes[3], ['first.name is "write"']);
  assert.ok(steps.length > 1);
  assert.equal(printed('done').steps[0].line, 4);
});

const LOST = [
  ['a variable with +=', 'let total = 0;', 'total', 'total += await wait(x);'],
  ['a property with +=', 'const o = { n: 0 };', 'o.n', 'o.n += await wait(x);'],
  ['a variable that is kept', 'let total = 0;', 'total', 'const old = total; await null; total = old + x;'],
  ['a list that is copied', 'let all = [0];', 'all', 'const old = all; await null; all = [...old, x];'],
];
for (const [name, start, target, body] of LOST)
  test(`a lost update is told: ${name}`, (t) => {
    const { why } = run(
      t,
      `const wait = async (x) => x;
${start}
async function add(x) {
  ${body}
}
await Promise.all([add(1), add(2)]);
const end = ${target};
`,
    );
    const [first] = why(7, target).notes[4];
    const value = (n) => (target !== 'all' ? n : n === 0 ? '[0]' : '[0, 1]');
    assert.equal(
      first,
      `replaces ${value(1)} from line 4, but was calculated from the older value ${value(0)}`,
    );
  });

test('a call inside an assignment can lose an update, also in another file', (t) => {
  const { why, folder } = run(
    t,
    `import { counter, bump } from './counter.mjs';
counter.n += bump();
const end = counter.n;
`,
    'main.mjs',
    {
      'counter.mjs': `export const counter = { n: 5 };\nexport const bump = () => {\n  counter.n = 9;\n  return 1;\n};\n`,
    },
  );
  assert.equal(
    why(3, 'counter.n').notes[2][0],
    `replaces 9 from ${join(folder, 'counter.mjs')}:3, but was calculated from the older value 5`,
  );
});

const KEPT = {
  'updates one after the other': 'for (const x of [1, 2]) await (async () => { total += await wait(x); })();',
  'the latest value is read again':
    'const add = async (x) => { const got = await wait(x); total = total + got; }; await Promise.all([add(1), add(2)]);',
  'a value that is not calculated':
    'const add = async (x) => { const old = total; total = await wait(x); }; await Promise.all([add(1), add(2)]);',
  'a value that is put back':
    'const add = async (x) => { const old = total; await null; total = old; }; total = 3; await Promise.all([add(1), add(2)]);',
  'the same value again':
    'const add = async (x) => { total += await wait(0); }; await Promise.all([add(1), add(2)]);',
  'the numbers of a sequence':
    'let b = 1; const step = () => { const next = total + b; total = b; b = next; }; step(); step(); step(); step();',
  'variables of separate calls':
    'const count = async (x) => { let own = 0; own += await wait(x); own += await wait(x); total = own; }; await Promise.all([count(1), count(2)]);',
};
for (const [name, body] of Object.entries(KEPT))
  test(`no lost update: ${name}`, (t) => {
    const { why } = run(t, `const wait = async (x) => x;\nlet total = 0;\n${body}\nconst end = total;\n`);
    assert.doesNotMatch(JSON.stringify(why(4, 'total').steps), /older value/);
  });

test('names of Object.prototype do not pass for entries of a dictionary', (t) => {
  const { why } = run(
    t,
    `const words = { tea: 'TEA' };
const key = 'constructor';
const a = words[key];
const b = words.toString;
const c = [1]['map'];
const d = words[key]('x');
const e = words.toString();
const f = Object.assign({}, { constructor: 1 })[key];
const g = new (class Tea {})()[key];
`,
  );
  assert.deepEqual(why(3, 'a').notes[3], [
    'words[key] is class Object from Object.prototype: the object has no "constructor" of its own',
  ]);
  assert.match(why(4, 'b').notes[4][0], /from Object\.prototype: the object has no "toString" of its own$/);
  assert.match(why(5, 'c').notes[5][0], /from Array\.prototype: the array has no "map" of its own$/);
  assert.match(JSON.stringify(why(6, 'd').notes[6]), /from Object\.prototype/);
  for (const [line, name] of [
    [7, 'e'],
    [8, 'f'],
    [9, 'g'],
  ])
    assert.doesNotMatch(why(line, name).notes[line].join(), /prototype/);
});

test('a key that is there with another type is told', (t) => {
  const { why, stdout } = run(
    t,
    `const stock = new Map([[17, 'nuts'], ['4', 'bolts'], [5, undefined], ['5', 1]]);
const results = [
  stock.get('17'),
  stock.get(4),
  stock.has('17'),
  new Set([1]).has('1'),
  [1, 2].includes('2'),
  ['1'].indexOf(1),
  ['1'].lastIndexOf(1),
  stock.get('017'),
  stock.get(5),
  [1, 2].indexOf('5'),
  ['1', 2].includes(1, 1),
  new WeakMap().get('1'),
];
console.log(results.join());
class Loud extends Map { has() { throw new Error('called'); } }
const loud = new Loud([[1, 'one']]).get('1');
`,
  );
  assert.equal(stdout, ',,false,false,false,-1,-1,,,-1,false,\n');
  const tail = (line) => why(line).notes[line].flatMap((note) => /: there is no .*/.exec(note)?.[0] ?? [])[0];
  const number = (n) => `: there is no "${n}", but ${n} (a number)`;
  const text = (n) => `: there is no ${n}, but "${n}" (a text)`;
  assert.deepEqual([3, 5, 6, 7].map(tail), [17, 17, 1, 2].map(number));
  assert.deepEqual([4, 8, 9].map(tail), [4, 1, 1].map(text));
  assert.deepEqual([10, 11, 12, 13, 14].map(tail), Array(5).fill(undefined));
  assert.match(why(18, 'loud').notes[18][0], /but 1 \(a number\)$/);
});

test('values of calls that wait in turns are in the order in which they came', (t) => {
  const { values } = run(
    t,
    `const wait = async (x, turns) => { for (let i = 0; i < turns; i++) await null; return x; };
const all = { n: 0 };
async function add(x, turns) {
  all.n += await wait(x, turns);
}
await Promise.all([add(1, 9), add(2, 5), add(3, 1)]);
`,
  );
  assert.deepEqual(values(4, 'await wait(x, turns)'), ['3', '2', '1']);
  assert.deepEqual(values(4, 'all.n'), ['3', '2', '1']);
});
