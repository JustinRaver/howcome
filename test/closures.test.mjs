// A function sees the variables of the call or the round that made it, and not those of the code that calls it.
import { test } from 'node:test';
import { checkAnswers } from './helpers/record.mjs';

const LOST = /but was calculated from the older value/;

test('counters that one function has made do not lose updates of each other', (t) =>
  checkAnswers(
    t,
    `function counter() {
  let n = 0;
  const add = (x) => { n = n + x; };
  return { add: (x) => add(x), once() { n += 1; }, get: () => n };
}
const a = counter(), b = counter();
a.add(1);
b.add(100);
b.once();
a.add(2);
a.once();
if (a.get() !== 5) throw new Error('count');`,
    [
      ['', /:4 .*3 \+ 1 = 4;.*:3 .*1 \+ 2 = 3;/, LOST],
      ['main.mjs:12', /a\.get\(\) returned 4/, /100/],
    ],
  ));

test('a lost update inside of one counter', (t) =>
  checkAnswers(
    t,
    `function counter() {
  let n = 0;
  return { async add(x) { const old = n; await null; n = old + x; }, get: () => n };
}
const a = counter(), b = counter();
await Promise.all([a.add(1), b.add(10), a.add(2)]);
if (a.get() !== 3) throw new Error('count');`,
    [['', /:3 .*replaces 1 from line 3, but was calculated from the older value 0/, /replaces 10/]],
  ));

test('functions that the rounds of a loop have made', (t) =>
  checkAnswers(
    t,
    `const out = { a: 0, b: 0 };
let previous = null;
for (const k of ['a', 'b']) {
  if (previous) previous(false);
  previous = (isGood) => {
    if (isGood) out[k] = 1;
  };
}
const { a } = out;
const { b } = out;
previous(false);
const { b: last } = out;
if (last !== 1) throw new Error('b');`,
    [
      ['', /:6 .*the condition is false, so b was not changed here/, /so a was not/],
      ['main.mjs:9', /:6 .*the condition is false, so a was not changed here/, /so b was not/],
      // Only the function of the other round has run until here.
      ['main.mjs:10', /b is 0/, /was not changed here/],
    ],
  ));

test('functions that were kept in a list, an object, a field or by a callback', (t) =>
  checkAnswers(
    t,
    `class Box {
  constructor(name) { this.write = (x) => { if (x) seen[name] = x; }; }
}
const seen = { first: 0, second: 0, third: 0, fourth: 0 };
const hooks = [];
['first', 'second'].forEach((name) => hooks.push((x) => { if (x) seen[name] = x; }));
const byName = { third: (x) => { if (x) seen.third = x; } };
const box = new Box('fourth');
hooks.reverse().forEach((hook, i) => hook(i));
byName.third(0);
box.write(0);
const { first, second, third, fourth } = seen;
if (!second) throw new Error('second');`,
    [
      ['', /:6 .*the condition is 0, which counts as false, so second was not changed here/],
      ['main.mjs:12 first', /first is 1/, /was not changed here/],
      ['main.mjs:12 third', /:7 .*so third was not changed here/],
      ['main.mjs:12 fourth', /:2 .*so fourth was not changed here/],
    ],
  ));
