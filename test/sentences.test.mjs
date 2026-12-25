import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkSentences } from '../bench/truth/sentences/check.mjs';
import { temporaryFolder } from './helpers/record.mjs';

const total = (counts) => Object.values(counts).reduce((x, y) => x + y, 0);

test('sentences about generated programs say what a run without howcome did', (t) => {
  // In program 63, a package with a method `each` looks like a list that a condition did not change.
  const { sentences, wrong } = checkSentences(join(temporaryFolder(t), 'all'), [7, 55, 63, 86, 501, 2008]);
  assert.deepEqual(wrong, []);
  assert.ok(total(sentences) > 1000, `${total(sentences)} sentences`);
});

test('sentences are also true when old events were dropped', (t) => {
  const { sentences, wrong, hasDropped } = checkSentences(
    join(temporaryFolder(t), 'some'),
    [2003, 2004],
    0.07,
  );
  assert.ok(hasDropped);
  assert.deepEqual(wrong, []);
  assert.ok(total(sentences) > 50, `${total(sentences)} sentences`);
});
