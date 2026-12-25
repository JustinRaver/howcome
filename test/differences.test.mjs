// A failed comparison leads to the part that differs, and not to everything that the compared values were made of.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { howcome, temporaryFolder } from './helpers/record.mjs';

/** Source lines of the first `most` steps by rank. */
function importantLines(t, program, most) {
  const folder = temporaryFolder(t, { 'main.js': program });
  assert.equal(howcome(folder, '--quiet', 'node', 'main.js').status, 1);
  const { steps } = JSON.parse(howcome(folder, 'why', '--json').stdout);
  return steps.filter(({ rank }) => rank <= most).map(({ code }) => code);
}

test('the wrong piece of a text', (t) => {
  const lines = importantLines(
    t,
    `const assert = require('node:assert');
const host = String('example.org');
const port = Number('81');
const path = String('/a').concat('/b');
const parts = [];
parts.push('https:', '');
parts.push(\`\${host}:\${port}\`);
const url = parts.join('/') + path;
assert.equal(url.slice(8), 'example.org:80/a/b');`,
    4,
  );
  assert.ok(lines.includes("const port = Number('81');"), lines.join('\n'));
  assert.ok(!lines.some((line) => /const (host|path)/.test(line)), lines.join('\n'));
});

test('the wrong property of a nested object', (t) => {
  const lines = importantLines(
    t,
    `const assert = require('node:assert');
const name = String('Ada');
const age = Number('36');
const actual = { people: [{ name, age }] };
actual.people[0].age += 1;
assert.deepEqual(actual, { people: [{ name: 'Ada', age: 36 }] });`,
    4,
  );
  assert.ok(lines.includes('actual.people[0].age += 1;'), lines.join('\n'));
  assert.ok(!lines.some((line) => /const name/.test(line)), lines.join('\n'));
});

test('an element that was not added', (t) => {
  const lines = importantLines(
    t,
    `const assert = require('node:assert');
const limit = Number('2');
const found = [];
for (const n of [1, 2, 3]) {
  if (n > limit) continue;
  found.push(n);
}
assert.deepEqual(found, [1, 2, 3]);`,
    5,
  );
  assert.ok(lines.includes('if (n > limit) continue;'), lines.join('\n'));
});
