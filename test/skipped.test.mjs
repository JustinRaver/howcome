// "…, so x was not changed here" is said only when the skipped code would have changed x: it can change the variable,
// the key or the object of its own next change, itself or through a call.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkAnswers, howcome, temporaryFolder } from './helpers/record.mjs';

const CLAIM = /was not changed here/;

test('the key changes before the write', (t) =>
  checkAnswers(
    t,
    `const on = false;
const out = [0, 0, 0, 0];
let i = 0;
const next = () => { i++; };
if (on) { i = 1; out[i] = 5; }
if (on) { next(); out[i] = 5; }
if (on) { out[++i] = 5; }
if (on) { out[i] = 5; next(); }
const [first, second] = [out[0], out[1]];
if (first !== 5) throw new Error('first');`,
    [
      ['', /:8 .*the condition is false, so element 0 was not changed here/, /:[567] .{0,60}so element 0/],
      ['main.mjs:9 second', null, /:8 .*so element 1/],
    ],
  ));

test('other code can change the key while the skipped code waits', (t) =>
  checkAnswers(
    t,
    `const out = { a: 0, b: 0 };
let k = 'a';
async function main(on) {
  const later = Promise.resolve().then(() => { k = 'b'; });
  if (on) { await later; out[k] = 1; }
  if (out.a !== 1) throw new Error('a');
}
await main(false);`,
    [['', /:5 .*the condition is false/, CLAIM]],
  ));

test('a variable that only its own function sets stays the same while it waits', (t) =>
  checkAnswers(
    t,
    `const out = {};
async function put(name, isGood) {
  let key = name;
  await null;
  if (isGood) { await null; out[key] = 1; }
}
await Promise.all([put('a', true), put('b', false), put('c', true)]);
if (out.b !== 1) throw new Error('b');`,
    [['', /:5 .*the condition is false, so b was not changed here/, /so [ac] was not/]],
  ));

test('the object is replaced before the write', (t) =>
  checkAnswers(
    t,
    `class Form {
  state = { saved: 0 };
  reset() { this.state = { saved: 0 }; }
  check() { return true; }
  submit(isValid) {
    if (isValid) { this.reset(); this.state.saved = 1; }
  }
  send(isValid) {
    if (isValid) this.state.saved = 1;
  }
}
const form = new Form();
const { state } = form;
form.submit(false);
const { saved } = state;
form.send(false);
if (state.saved !== 1) throw new Error('saved');`,
    [
      ['', /:9 .*the condition is false, so saved was not changed here/],
      ['main.mjs:15', /:6 .*the condition is false/, CLAIM],
    ],
  ));

test('a function that would have changed what it gets', (t) =>
  checkAnswers(
    t,
    `const add = (list, x) => { list?.push(x); };
function visit(node, found) {
  if (node.next) visit(node.next, []);
  found.push(node.id);
}
const [a, b] = [[], []];
const isOpen = 0;
add(a, 1);
if (isOpen) add(b, 2);
visit({ id: 1 }, b);
const { length } = a;
if (b.length !== 2) throw new Error('b');`,
    [
      ['', /:9 .*the condition is 0, which counts as false, so b was not changed here/, /:3 .{0,250}was not/],
      ['main.mjs:11', /length is 1/, CLAIM],
    ],
  ));

test('functions that hand on what they get', (t) =>
  checkAnswers(
    t,
    `const cart = { items: [], other: [], total: { sum: 1, name: 'x' } };
const put = (target, name, x) => { target[name] = x; };
const add = (items, x) => { items.push(x); };
function buy(state, x) {
  add(state.items, x);
  put(state.total, 'sum', x);
}
function restart(state, x) {
  state.items = [];
  add(state.items, x);
}
const { items } = cart;
const isOpen = false;
add(cart.other, 1);
if (isOpen) buy(cart, 3);
const { length } = items;
if (!isOpen) add(cart.other, 4);
if (isOpen) restart(cart, 5);
const { length: late } = items;
if (isOpen) { put(cart.total, 'name', 'y'); put(cart.total, 'sum', 3); }
const { name } = cart.total;
const { sum } = cart.total;
if (sum !== 3) throw new Error('sum');`,
    [
      // Other code runs before the second call, which could have replaced the object.
      ['', /:15 .*the condition is false/, CLAIM],
      ['main.mjs:16', /:15 .*the condition is false, so items was not changed here/],
      ['main.mjs:19', /:15 .*so items was not changed here/, /:18 .{0,250}so items was not changed/],
      ['main.mjs:21', /:20 .*the condition is false, so name was not changed here/, /:15 .{0,250}so name/],
    ],
  ));

test('calls that give a function something without a name', (t) =>
  checkAnswers(
    t,
    `const lists = [[], []];
const add = (list, x) => { list.push(x); };
const addAll = (list, ...rest) => { rest.forEach((x) => list.push(x)); };
const isOpen = false;
let at = 0;
if (isOpen) add(lists[at], 1);
if (isOpen) { add(...[lists[0], 1]); addAll(lists[at++], 2); }
if (lists[0].length !== 1) throw new Error('list');`,
    [['', null, CLAIM]],
  ));

test('a value that was copied before does not depend on the variable any more', (t) =>
  checkAnswers(
    t,
    `const isLate = false;
let size = 1;
const box = { size };
if (isLate) size = 2;
const { size: kept } = box;
if (size !== 2) throw new Error('size');
`,
    [
      ['', /:4 .*the condition is false, so size was not changed here/],
      ['main.mjs:5', /kept is 1/, CLAIM],
    ],
  ));

test('a switch has read its value before the first case', (t) =>
  checkAnswers(
    t,
    `let step = 2;
let result = 'none';
switch (step) {
  case 1:
    step = 3;
    break;
  case 3:
    result = 'three';
}
if (result !== 'three') throw new Error('result');`,
    [['', /:7 .*2 === 3 is false, so result was not changed here/, /so step was not/]],
  ));

test('a call through a name that stands for more than one function', (t) => {
  const calls = {
    'a later assignment': `let add = (list) => { list.push(1); };
add = (list) => list.length;`,
    'an assignment to a declared function': `function add(list) { list.push(1); }
add = (list) => list.length;`,
    'two functions of the same name': `function add(list) { list.push(1); }
function add(list) { return list.length; }`,
    'a generator, whose code does not run at the call': 'function* add(list) { list.push(1); yield 1; }',
  };
  for (const [name, code] of Object.entries(calls)) {
    const folder = temporaryFolder(t, {
      'main.js': `${code}\nconst cart = [];\nconst isMember = false;\nif (isMember) add(cart);\nconst total = cart.length;`,
    });
    howcome(folder, '--quiet', 'node', 'main.js');
    const answer = howcome(folder, 'why', `main.js:${code.split('\n').length + 4}`).stdout;
    assert.match(answer, /total is 0/, name);
    assert.doesNotMatch(answer, CLAIM, name);
  }
});

test('a function that is called often with different lists', (t) => {
  const names = Array.from({ length: 40 }, (_, i) => `list${i}`);
  return checkAnswers(
    t,
    `const add = (list) => { list.push(1); };
const ${names.map((name) => `${name} = []`).join(', ')};
const isOpen = false;
if (isOpen) { ${names.map((name) => `add(${name});`).join(' ')} }
if (list39.length !== 1) throw new Error('last');`,
    [['', /:4 .*the condition is false, so list39 was not changed here/]],
  );
});

test('a variable whose value was put into an object or a list', (t) =>
  checkAnswers(
    t,
    `const rows = [], prices = [];
for (const p of [8, 7, 9]) {
  let price = p;
  if (p < 3) price = 3;
  rows.push({ p, price });
  prices.push(price);
  if (p === 7) price++;
}
const [, second] = rows;
const { price: found } = second;
const last = prices.at(-1);
if (found !== 3) throw new Error('found');`,
    [
      ['', /:4 .*7 < 3 is false, so price was not changed here/, /:7 .{0,250}not changed/],
      ['main.mjs:11', /:4 .*9 < 3 is false, so price was not changed here/, /:7 .{0,250}not changed/],
    ],
  ));

test('a condition that has changed the variable or the list itself', (t) =>
  checkAnswers(
    t,
    `const queue = [1];
let match;
if (!(match = /=/.exec('a=1'))) match = /:/.exec('a=1');
if (queue.pop() > 5) queue.push(9);
const kept = match[0];
const { length } = queue;
if (kept !== ':') throw new Error('kept');`,
    [
      ['main.mjs:5 match', null, /match was not changed here/],
      ['main.mjs:6', /:4 .*so queue was not changed again/, /queue was not changed here/],
    ],
  ));
