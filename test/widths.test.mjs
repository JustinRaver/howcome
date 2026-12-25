// The same words at every width: a narrow output only has more lines.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Printer } from '../dist/cli/print.js';
import { investigate, temporaryFolder } from './helpers/record.mjs';

function printed(answer, columns) {
  let text = '';
  new Printer({ columns, write: (part) => (text += part) }, 'howcome').answer(answer);
  return text;
}
const words = (text) => text.replace(/\s+/g, ' ');

test('the decisive words of the first example are there at every width', (t) => {
  const source = readFileSync(new URL('stories/last-index.js', import.meta.url), 'utf8');
  const { investigation } = investigate(
    temporaryFolder(t, { 'last-index.js': source }),
    'node',
    'last-index.js',
  );
  const answer = investigation.failure(investigation.trace.header.failures[0]);
  for (const step of answer.steps) step.file = 'last-index.js';
  for (const width of [60, 80, 118]) {
    const text = printed(answer, width);
    assert.match(words(text), /lastIndex 2, where the match before ended\)/);
    for (const line of text.split('\n')) assert.ok(line.length <= width, line);
  }
});

const step = (notes) => ({
  ...{ event: 1, file: 'a.js', line: 1, column: 1, code: 'x', codeStart: 0 },
  ...{ rank: 1, relation: 'start', from: null, notes },
});
const answer = (notes) => ({ question: '', summary: 'x', steps: [step(notes)], remarks: [] });

test('whole notes are left out when there are too many, at every width the same ones', () => {
  const notes = ['first', 'second', 'third'].map((name) => `${name} is [${'"value", '.repeat(9)}]`);
  for (const width of [60, 80, 118])
    assert.ok(words(printed(answer(notes), width)).includes(` ${notes.slice(0, 2).join('; ')}; … `));
});

test('the first note is always there as a whole', () => {
  const long = `x is [${'"value", '.repeat(40)}]`;
  for (const width of [60, 118])
    assert.ok(words(printed(answer([long, 'y is 1']), width)).includes(` ${long}; … `));
});
