import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkSentences } from '../bench/truth/sentences/check.mjs';
import { temporaryFolder } from './helpers/record.mjs';

const total = (counts) => Object.values(counts).reduce((x, y) => x + y, 0);

test('sentences about generated programs say what a run without howcome did', (t) => {
  // In program 63, a package with a method `each` looks like a list that a condition did not change. In 51, skipped code
  // sets a variable and then changes the object in it. In 626, functions keep the values of a round of a loop.
  const seeds = [7, 9, 51, 55, 63, 86, 501, 626, 2008];
  const { sentences, wrong } = checkSentences(join(temporaryFolder(t), 'all'), seeds);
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
