// Long texts are stored with their beginning only, which `+` takes over instead of reading the text again.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { howcome, temporaryFolder } from './helpers/record.mjs';

test('two long texts that grow in turns', (t) => {
  const program = `let a = 'a'.repeat(5000);
let b = 'b'.repeat(5000);
let first;
for (let i = 0; i < 3; i++) {
  a += 'x';
  b = b + 'yy';
  first = 'c' + b;
}
console.log(a.length, b.length, first.length);`;
  const folder = temporaryFolder(t, { 'main.js': program });
  assert.equal(howcome(folder, 'node', 'main.js').stdout, '5003 5006 5007\n');
  const values = (place) =>
    JSON.parse(howcome(folder, 'values', place, '--json').stdout).values.map(({ value }) => value);
  assert.match(values('main.js:5').join(), /aaa/);
  assert.match(values('main.js:6').join(), /bbb/);
  assert.doesNotMatch(values('main.js:6').join(), /aaa/);
  assert.match(values('main.js:7').join(), /cbbb/);
});

test('a long text that is put together with a template', (t) => {
  const program = `let text = 'a'.repeat(5000);
for (let i = 0; i < 3; i++) text = \`<\${text}>\`;
console.log(text.length);`;
  const folder = temporaryFolder(t, { 'main.js': program });
  assert.equal(howcome(folder, 'node', 'main.js').stdout, '5006\n');
  const { values } = JSON.parse(howcome(folder, 'values', 'main.js:2', 'text', '--json').stdout);
  assert.ok(
    values.some(({ value }) => value.startsWith('"<<<aaa')),
    JSON.stringify(values),
  );
});
