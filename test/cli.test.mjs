import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { howcome, temporaryFolder } from './helpers/record.mjs';

const SHOP = {
  'config.js': `const config = { region: 'EU' };
module.exports = {
  region: config.region.toLowerCase(),
};`,
  'shop.js': `const { region } = require('./config');
const rates = [{ region: 'EU', price: 4 }, { region: 'US', price: 7 }];
function findRate(wanted) {
  return rates.find((r) => r.region === wanted);
}
console.log('looking for', region);
let discount = 0;
for (const step of [1, 2, 3]) {
  if (step > 5) {
    discount += step;
  }
}
function never() {
  return 1;
}
console.log(findRate(region).price - discount);`,
};

test('a crash is explained and keeps its exit code', (t) => {
  const folder = temporaryFolder(t, SHOP);
  const { status, stdout, stderr } = howcome(folder, 'node', 'shop.js');
  assert.equal(status, 1);
  assert.equal(stdout, 'looking for eu\n');
  assert.match(stderr, /TypeError: Cannot read properties of undefined \(reading 'price'\)/);
  assert.match(stderr, /shop\.js:4 .*rates\.find/);
  assert.match(stderr, /config\.js:3 .*toLowerCase/);
  assert.equal(readFileSync(join(folder, '.howcome', '.gitignore'), 'utf8'), '*\n');
});

test('questions about the last run', async (t) => {
  const folder = temporaryFolder(t, SHOP);
  howcome(folder, '--quiet', 'node', 'shop.js');
  const json = (...args) => {
    const { status, stdout, stderr } = howcome(folder, ...args, '--json');
    assert.equal(status, 0, stderr);
    return JSON.parse(stdout);
  };

  await t.test('why', () => {
    const { error, steps } = json('why');
    assert.equal(error.name, 'TypeError');
    assert.ok(steps.some((s) => s.file === 'config.js' && s.line === 3));
  });
  await t.test('why file:line', () => {
    const { summary, steps } = json('why', 'shop.js:1', 'region');
    assert.equal(summary, 'region is "eu"');
    assert.ok(steps.some((s) => s.file === 'config.js'));
  });
  await t.test('why --print', () => {
    const { summary, steps } = json('why', '--print', 'looking');
    assert.match(summary, /"looking for eu" was printed at shop\.js:6/);
    assert.ok(steps.length > 0);
  });
  await t.test('why #event', () => {
    const [first] = json('why').steps;
    assert.equal(json('why', `#${first.event}`).steps[0].line, first.line);
  });
  await t.test('values', () => {
    assert.deepEqual(
      json('values', 'shop.js:8', 'step').values.map((v) => v.value),
      ['1', '2', '3'],
    );
    assert.equal(json('values', 'shop.js:9', 'step > 5').count, 3);
  });
  await t.test('why-not', () => {
    assert.match(json('why-not', 'shop.js:10').summary, /decision on line 9: 3 > 5 is false/);
    assert.match(json('why-not', 'shop.js:14').summary, /was never called/);
    assert.match(json('why-not', 'shop.js:6').summary, /did run/);
  });
  await t.test('questions without an answer', () => {
    assert.equal(howcome(folder, 'why', 'missing.js:1').status, 3);
    assert.equal(howcome(folder, 'why', '#99999999').status, 3);
    assert.equal(howcome(folder, 'why', 'nonsense').status, 2);
  });
});

test('failures inside node --test are explained', (t) => {
  const folder = temporaryFolder(t, {
    'sum.js': `exports.sum = (list) => {
  let total = 0;
  for (let i = 1; i < list.length; i++) total += list[i];
  return total;
};`,
    'sum.test.js': `const { test } = require('node:test');
const assert = require('node:assert');
const { sum } = require('./sum');
test('adds', () => assert.strictEqual(sum([1, 2, 3]), 6));`,
  });
  const { status, stderr } = howcome(folder, 'node', '--test');
  assert.equal(status, 1);
  assert.match(stderr, /sum\.js:3 .*let i = 1/);
});

test('a run that works is silent, and asking without a run says so', (t) => {
  const folder = temporaryFolder(t, { 'ok.js': `console.log('fine');` });
  assert.equal(howcome(folder, 'why').status, 3);
  assert.deepEqual(howcome(folder, 'node', 'ok.js'), { status: 0, stdout: 'fine\n', stderr: '' });
  assert.equal(howcome(folder, 'why').status, 3);
});

test('old events are dropped when the limit is reached, and the answer says so', (t) => {
  const folder = temporaryFolder(t, {
    'long.js': `let sum = 0;
for (let i = 0; i < 300000; i++) sum += i;
const list = [sum];
list[1].x;`,
  });
  const { status, stderr } = howcome(folder, '--events', '0.1', 'node', 'long.js');
  assert.equal(status, 1);
  assert.match(stderr, /the index is 1, the array has 1 element/);
  assert.match(stderr, /The run had \d+ events; the first \d+ were dropped/);
});

test('when the call that failed was dropped, no other one is named instead', (t) => {
  const folder = temporaryFolder(t, {
    'late.js': `class Item {}
const wait = async () => { await null; };
const failing = async (turns) => {
  for (let i = 0; i < turns; i++) await null;
  return Item();
};
class Kept extends require('events') {
  constructor(n) { super(n); this.n = n; }
}
const promise = failing(1);
for (let i = 0; i < 90000; i++) wait.n = i;
class Fails extends (class { constructor() { missing(); } }) { constructor() { super(); } }
try { new Fails(); } catch {}
promise.catch((error) => { const text = error.message; });`,
  });
  assert.equal(howcome(folder, '--events', '0.1', 'node', 'late.js').status, 0);
  const { stdout } = howcome(folder, 'why', 'late.js:14', 'error.message');
  assert.match(stdout, /return Item\(\);\s+throws TypeError/);
  assert.match(stdout, /first \d+ were dropped/);
  assert.doesNotMatch(stdout, /Fails|super/);
  assert.match(howcome(folder, 'why', 'late.js:5', 'Item()').stderr, /which failed/);
});

test('an assertion that a test runner caught is explained when the run failed', (t) => {
  // The runner is not recorded, because it is in node_modules. It sets the exit code at the very end.
  const runner = `const tests = [];
exports.check = (test) => tests.push(test);
setImmediate(() => {
  let failed = 0;
  for (const test of tests) try { test(); } catch { failed++; }
  process.on('exit', () => process.exit(failed));
});`;
  const files = {
    'node_modules/runner/index.js': runner,
    'half.test.js': `const { check } = require('runner');
const assert = require('node:assert');
const half = (n) => n / 3;
check(() => assert(half(4) === 2));`,
  };
  const folder = temporaryFolder(t, files);
  const { status, stderr } = howcome(folder, 'node', 'half.test.js');
  assert.equal(status, 1);
  assert.match(stderr, /half\.test\.js:3 +const half = \(n\) => n \/ 3;/);
  // The message shows the code of the test, not of the recorder.
  assert.match(stderr, /assert\(half\(4\) === 2\)/);
});
