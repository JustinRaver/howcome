import assert from 'node:assert/strict';
import test from 'node:test';
import { Printer } from '../dist/cli/print.js';

const COUNT = 150_000;

function printed(expressionOf) {
  const values = Array.from({ length: COUNT }, (_, i) => ({
    event: i + 1,
    line: 1,
    code: 'f(x);',
    expression: expressionOf(i),
    value: String(i),
  }));
  let text = '';
  const list = { question: 'values a.js:1 x', summary: '', values, count: COUNT, remarks: [] };
  new Printer({ write: (part) => (text += part), columns: 80 }, 'howcome').values(list);
  return text.trimEnd().split('\n');
}

test('a list may have more values than a call can have arguments', () => {
  const lines = printed(() => 'x');
  assert.equal(lines.length, COUNT);
  assert.equal(lines[0], '#1       0');
  assert.equal(lines.at(-1), '#150000  149999');
});

test('the same with the expressions in front of the values', () => {
  const lines = printed((i) => (i === 7 ? 'x.long' : 'y'));
  assert.equal(lines[7], '#8       x.long  7');
  assert.equal(lines.at(-1), '#150000  y       149999');
});
