// Mistakes that happen every day, in the way that they are usually written: with a loop over the names of the settings,
// with helper functions around the stored value, and with a test that does not wait.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { howcome, temporaryFolder } from './helpers/record.mjs';

function answers(t, source, asks) {
  const folder = temporaryFolder(t, { 'main.mjs': source });
  assert.equal(howcome(folder, '--quiet', 'node', 'main.mjs').status, 1);
  for (const [question, pattern, never] of asks) {
    const { stdout } = howcome(folder, 'why', ...question.split(' ').filter(Boolean));
    const answer = stdout.replace(/\s+/g, ' ');
    if (pattern) assert.match(answer, pattern, question);
    if (never) assert.doesNotMatch(answer, never, question);
  }
}

test('a merge that takes a zero for no value', (t) =>
  answers(
    t,
    `const defaults = { retries: 3, timeout: 1000, size: 1 };
function merge(base, extra) {
  const result = { ...base };
  for (const key in extra) {
    if (extra[key]) result[key] = extra[key];
  }
  return result;
}
const merged = merge(defaults, { retries: 0, timeout: 50, other: 0 });
const { size, timeout } = merged;
if (merged.retries !== 0) throw new Error('retries');`,
    [
      ['', /:5 .*the condition is 0, which counts as false, so retries was not changed here/],
      ['main.mjs:10 size', /size is 1/, /was not changed/],
      ['main.mjs:10 timeout', /timeout is 50/, /was not changed/],
    ],
  ));

test('entries, callbacks and an index that leave something out', (t) =>
  answers(
    t,
    `const users = [{ id: 'a', active: true }, { id: 'b', active: false }, { id: 'c', active: true }];
const byId = { b: 'nobody' };
for (const user of users) if (user.active) byId[user.id] = user;
const target = { x: 1, y: 2 };
Object.entries({ x: 5, y: null }).forEach(([name, value]) => {
  if (value !== null) target[name] = value;
});
const { x, y } = target;
const upper = { one: 1, two: 2 };
for (const name of ['one', 'two']) {
  const wanted = name.toLowerCase();
  if (wanted === 'one') { upper[wanted] = 10; } else { upper.other = 0; }
}
const { two, one } = upper;
if (byId.b) throw new Error('b');`,
    [
      ['', /:3 .*the condition is false, so b was not changed here/],
      ['main.mjs:8 y', /:6 .*null !== null is false, so y was not changed here/],
      ['main.mjs:8 x', /x is 5/, /was not changed/],
      ['main.mjs:14 two', /:12 .*"two" === "one" is false, so two was not changed here/],
      ['main.mjs:14 one', /one is 10/, /was not changed/],
    ],
  ));

test('a condition with an operator tells what it prevented', (t) =>
  answers(
    t,
    `const groups = new Map();
for (const [team, name] of [['red', 'Ann'], ['blue', 'Bo']]) {
  const list = groups.get(team) ?? [];
  list.push(name);
  if (list.length > 1) groups.set(team, list);
}
if (groups.size !== 2) throw new Error('groups');`,
    [['', /:5 .*1 > 1 is false, so groups was not changed here; list\.length is 1/]],
  ));

test('an update that is lost between two helper functions', (t) =>
  answers(
    t,
    `const accounts = { a: 100, b: 100 };
async function read(id) { await null; return accounts[id]; }
async function write(id, value) { await null; accounts[id] = value; }
async function withdraw(id, amount) {
  const balance = await read(id);
  await write(id, balance - amount);
}
await Promise.all([withdraw('a', 30), withdraw('a', 50)]);
await withdraw('b', 30);
await withdraw('b', 50);
const { b } = accounts;
if (accounts.a !== 20) throw new Error('balance');`,
    [
      ['', /replaces 70 from line 3, but was calculated from the older value 100/],
      ['main.mjs:11 b', /b is 20/, /older value/],
    ],
  ));

test('a test that does not wait', (t) =>
  answers(
    t,
    `import assert from 'node:assert/strict';
import { test } from 'node:test';
test('names', () => {
  const names = [];
  [1, 2].forEach(async (n) => {
    await null;
    names.push(n);
  });
  const isShort = names.length < 2;
  assert.deepEqual(names, [1, 2]);
});`,
    [
      ['', /names is \[\]; later: names becomes \[1, 2\] in line 7/],
      ['main.mjs:9 isShort', /names\.length is 0; later: names becomes \[1, 2\] in line 7/],
    ],
  ));
