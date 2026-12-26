// What a page can point at in the source of a recorded program.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NoAnswer } from '../dist/answer/questions.js';
import { Places } from '../dist/answer/places.js';
import { Tag } from '../dist/trace/kinds.js';
import { PROGRAMS } from './helpers/programs.mjs';
import { howcome, openLastRun, temporaryFolder } from './helpers/record.mjs';

/** The places of a program, each with its text. */
function placesIn(t, source) {
  const folder = temporaryFolder(t, { 'program.mjs': source });
  howcome(folder, '--quiet', 'node', 'program.mjs');
  const run = openLastRun(folder);
  const [investigation] = run.all;
  const [file] = investigation.trace.header.files;
  if (!file) return { places: [], investigation, run, file };
  const lines = source.split('\n');
  const places = new Places(investigation, file).list().map((place) => {
    const { line, column, endLine, endColumn } = place;
    const text = line === endLine ? lines[line - 1].slice(column - 1, endColumn - 1) : null;
    return { ...place, text };
  });
  return { places, investigation, run, file };
}

const LOST_UPDATE = `const prices = { tea: 4, cake: 6 };
let total = 0;
const LIMIT = 9;
async function add(name) {
  total += await prices[name];
}
await Promise.all([add('tea'), add('cake')]);
console.log(\`Total: \${total}\`);
if (total > LIMIT) {
  total = LIMIT;
  function limit() {
    return LIMIT;
  }
}
const { tea } = prices;
let i = 1;
prices.tea = i++;
switch (i) {
  case 1:
    i = 0;
}
function never() {
  return 1;
}`;

test('every expression and variable that had a value is a place, with its last value', (t) => {
  const { places } = placesIn(t, LOST_UPDATE);
  assert.deepEqual(
    places.map(({ line, text, value, count }) => `${line} ${text} is ${value} (${count})`),
    [
      '1 prices is { tea: 4, cake: 6 } (1)',
      '1 { tea: 4, cake: 6 } is { tea: 4, cake: 6 } (1)',
      '2 total is 0 (1)',
      '3 LIMIT is 9 (1)',
      '4 name is "cake" (2)',
      '5 total += await prices[name] is 6 (2)',
      '5 total is 6 (2)',
      '5 await prices[name] is 6 (2)',
      '5 prices[name] is 6 (2)',
      '5 prices is { tea: 4, cake: 6 } (2)',
      '5 name is "cake" (2)',
      "7 await Promise.all([add('tea'), add('cake')]) is [undefined, undefined] (1)",
      "7 Promise.all([add('tea'), add('cake')]) is a Promise (1)",
      "7 [add('tea'), add('cake')] is [a Promise, a Promise] (1)",
      "7 add('tea') is a Promise (1)",
      "7 add('cake') is a Promise (1)",
      '8 console.log(`Total: ${total}`) is undefined (1)',
      '8 `Total: ${total}` is "Total: 6" (1)',
      '8 total is 6 (1)',
      '9 total > LIMIT is false (1)',
      '9 total is 6 (1)',
      '9 LIMIT is 9 (1)',
      '15 tea is 4 (1)',
      '15 prices is { tea: 4, cake: 6 } (1)',
      '16 i is 1 (1)',
      '17 prices.tea = i++ is 1 (1)',
      '17 prices.tea is 1 (1)',
      '17 prices is { tea: 4, cake: 6 } (1)',
      '17 i++ is 1 (1)',
      '17 i is 2 (1)',
      '18 i is 2 (1)',
    ],
  );
});

/** The values of the parameters and expressions on a line, each with their number. */
function valuesOn(t, line, source) {
  return placesIn(t, source)
    .places.filter((place) => place.line === line)
    .map(({ text, value, count }) => `${text} is ${value} (${count})`);
}

test('a value counts also when it ended a chain or made the code fail', (t) => {
  const source = `const get = (user, key) => user[key];
const add = (list, x) => list?.push(x);
const set = (box, x) => { box.n = x; };
const each = (list) => { for (const x of list) x; };
const call = (box, x) => box.run(x);
const attempt = (code) => { try { code(); } catch {} };
attempt(() => get({ id: 1 }, 'id'));
attempt(() => get(null, 'name'));
attempt(() => add([], 1));
attempt(() => add(undefined, 2));
attempt(() => set({}, 1));
attempt(() => set(undefined, 2));
attempt(() => each([]));
attempt(() => each(5));
attempt(() => call({ run: (x) => x }, 1));
attempt(() => call({}, 2));`;
  assert.deepEqual(valuesOn(t, 1, source).slice(2), [
    'user[key] is 1 (1)',
    'user is null (2)',
    'key is "name" (2)',
  ]);
  assert.deepEqual(valuesOn(t, 2, source).slice(2), [
    'list?.push(x) is undefined (2)',
    'list?.push is undefined (1)',
    'list is undefined (2)',
    'x is 1 (1)',
  ]);
  assert.deepEqual(valuesOn(t, 3, source).slice(2), [
    'box.n = x is 1 (1)',
    'box.n is 1 (1)',
    'box is undefined (2)',
    'x is 2 (2)',
  ]);
  assert.ok(valuesOn(t, 4, source).includes('list is 5 (2)'));
  assert.deepEqual(valuesOn(t, 5, source).slice(2), [
    'box.run(x) is 1 (1)',
    'box.run is undefined (2)',
    'box is {} (2)',
    'x is 2 (2)',
  ]);
});

test('an object is shown as it was before its getter or setter changed it', (t) => {
  const source = `const box = { n: 0, get next() { return ++this.n; }, set last(x) { this.n = x; } };
const one = box.next;
box.last = 9;`;
  assert.ok(valuesOn(t, 2, source).some((text) => /^box is \{ n: 0, /.test(text)));
  assert.ok(valuesOn(t, 3, source).some((text) => /^box is \{ n: 1, /.test(text)));
});

test('the lines that did not run', (t) => {
  const { investigation, file } = placesIn(t, LOST_UPDATE);
  assert.deepEqual(investigation.reach(file).skipped(), [10, 11, 12, 19, 20, 22, 23]);
});

const ASKED = [
  'timers-in-order',
  'class-fields',
  'sort-with-boolean',
  'destructuring',
  'maps-and-sets',
].concat(['generators', 'object-methods', 'optional-chain', 'proxy-and-getters', 'number-formats']);
test('every place can be asked about, and has the last of the values that are listed for it', (t) => {
  let compared = 0;
  for (const name of ASKED) {
    const { places, investigation, run } = placesIn(t, PROGRAMS[name]);
    for (const { line, text, event, value, count } of places) {
      const place = `${name}:${line} ${text}`;
      assert.ok(investigation.origin(event).summary, place);
      if (!text) continue;
      let listed;
      try {
        listed = run.values({ path: 'program.mjs', line, column: null }, text, 1e6);
      } catch (error) {
        if (error instanceof NoAnswer) continue;
        throw error;
      }
      // The same text can be on a line twice.
      if (listed.count !== count || listed.values.at(-1).event !== Math.max(event, 0)) continue;
      compared++;
      // An object is listed as it was at first, and shown at a place as it was there.
      if (investigation.trace.value(event)?.tag !== Tag.Object)
        assert.equal(value, listed.values.at(-1).value, place);
    }
  }
  assert.ok(compared > 200, `only ${compared} places were compared`);
});
