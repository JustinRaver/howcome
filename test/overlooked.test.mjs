// Causes that are not to be seen in the code of a line: the answer has to say them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { howcome, temporaryFolder } from './helpers/record.mjs';

function told(name, source, asks) {
  test(name, (t) => {
    const folder = temporaryFolder(t, { 'main.js': source });
    howcome(folder, '--quiet', 'node', 'main.js');
    for (const [question, pattern, never] of asks) {
      const answer = howcome(folder, 'why', ...question.split(' ')).stdout.replace(/\s+/g, ' ');
      if (pattern) assert.match(answer, pattern, question);
      if (never) assert.doesNotMatch(answer, never, question);
    }
  });
}

told(
  'the same array in two places',
  `const board = Array(3).fill([]);
board[0].push('x');
console.log(board[1].length);`,
  [['main.js:3 board[1].length', /board\[0\] is the same array as board\[1\]/]],
);

told(
  'one settings object of two users',
  `const base = { theme: 'dark' };
const one = { prefs: base }, two = { prefs: base };
one.prefs.theme = 'light';
two.prefs.theme;
class Cart { constructor() { this.items = []; } add(x) { this.items.push(x); } }
const cart = new Cart();
cart.add(1);
cart.items.length;`,
  [
    ['main.js:4 two.prefs.theme', /one\.prefs is the same object as two\.prefs/],
    ['main.js:8 cart.items.length', /the array becomes \[1\]/, /is the same/],
  ],
);

told(
  'an older answer over a newer one',
  `const turns = { ca: 5, cat: 1 };
let results = [];
async function search(text) {
  for (let i = 0; i < turns[text]; i++) await null;
  results = [text];
}
const both = [search('ca'), search('cat')];
await_(both).then(() => { const shown = results; });
function await_(list) { return Promise.all(list); }
let size = 0;
const resize = (n) => { size = n; };
resize(1);
resize(2);
const now = size;`,
  [
    ['main.js:8 shown', /replaces \["cat"\] that was stored here before; results is \["ca"\]/],
    ['main.js:14 now', /now is 2/, /replaces/],
  ],
);

told(
  'a field over what the constructor of the parent has set',
  `class Base { constructor(o) { this.setup(o); } setup(o) { this.size = o.size; } }
class Box extends Base { size = 1; }
const box = new Box({ size: 5 });
box.size;`,
  [['main.js:4 box.size', /replaces 5 from line 1; size becomes 1/]],
);

told(
  'an entry that replaces another one with the same key',
  `const users = [{ id: 1, name: 'Ada' }, { id: 1, name: 'Grace' }, { id: 2, name: 'Alan' }];
const byId = {};
for (const user of users) byId[user.id] = user.name;
const ada = byId[1];
const other = byId[2];
const names = new Map();
for (const user of users) names.set(user.id, user.name);
const first = names.get(1);
const counts = {};
for (const user of users) counts[user.id] = (counts[user.id] ?? 0) + 1;
const count = counts[1];
const settings = {};
for (const part of [{ port: 1 }, { port: 2 }]) for (const key in part) settings[key] = part[key];
const { port } = settings;`,
  [
    ['main.js:4 ada', /:3 .*replaces "Ada" that was stored here before; .*becomes "Grace"/],
    ['main.js:5 other', /becomes "Alan"/, /replaces/],
    ['main.js:8 first', /:7 .*replaces "Ada" that was stored here before/],
    ['main.js:11 count', /count is 2/, /replaces/],
    ['main.js:14 port', /:13 .*replaces 1 that was stored here before/],
  ],
);

told(
  'a variable with the name of another one',
  `let total = 0;
for (const x of [1, 2]) {
  let total = 0;
  total += x;
}
const shown = total;
let sum = 0;
for (const x of [1, 2]) {
  const sum = x;
}
const other = sum;`,
  [
    ['main.js:6 shown', /line 4 sets another variable that is also called total/],
    ['main.js:11 other', /sum is 0/, /also called/],
  ],
);

told(
  'callbacks that go on after the value was used',
  `const seen = [];
let sum = 0;
[1, 2].forEach(async (x) => {
  await null;
  sum += x;
  seen.push(x);
});
console.log(sum, seen.length);
let count = 0;
[1, 2].forEach((x) => { count += x; });
console.log(count);`,
  [
    ['main.js:8', /later: sum becomes 3 in line 5/],
    ['main.js:8', /later: seen becomes \[1, 2\] in line 6/],
    ['main.js:11', /prints "3"/, /later:/],
  ],
);

told(
  'an array that gets shorter while a method or a loop goes over it',
  `const items = [1, 2, 3, 4];
items.forEach((x) => { if (x < 3) items.splice(items.indexOf(x), 1); });
const left = items.join();
const more = [1, 2, 3, 4];
for (const x of more)
  if (x < 3) more.splice(more.indexOf(x), 1);
const rest = more.join();
const list = [1, 2, 3];
[1, 2].forEach(() => list.pop());
const last = list.join();`,
  [
    ['main.js:3 left', /items lost 1 element meanwhile, so forEach went over 3 instead of 4/],
    ['main.js:7 rest', /more lost 1 element meanwhile, so the loop went over 3 instead of 4/],
    ['main.js:10 last', /the array becomes/, /meanwhile/],
  ],
);

told(
  'a generator that has given all its elements',
  `function* ids() { yield 1; yield 2; }
const it = ids();
const first = [...it];
const second = [...it];
const none = [];
const third = [...none], fourth = [...none];`,
  [
    ['main.js:4 second', /it had given all its elements in line 3/],
    ['main.js:3 first', /first is \[1, 2\]/, /had given/],
    ['main.js:6 fourth', /fourth is \[\]/, /had given/],
  ],
);

told(
  'a row that a loop has found, and an answer that only hands a value on',
  `const board = Array(2).fill(Array(2).fill('.'));
board[0][0] = 'X';
for (const row of board) row.join();
const turns = { ca: 5, cat: 1 };
let shown = null;
async function search(text) {
  for (let i = 0; i < turns[text]; i++) await null;
  const result = 'for ' + text;
  shown = result;
}
Promise.all([search('ca'), search('cat')]).then(() => console.log(shown));`,
  [
    ['main.js:3 row', /board\[0\] is the same array as board\[1\]/],
    ['--print ca', /shown = result; .*replaces "for cat" that was stored here before/],
  ],
);
