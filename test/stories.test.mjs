// Small programs with a typical bug. Each answer must show the line with the bug, and is compared with
// test/stories/<name>.txt. `UPDATE=1 node --test test/stories.test.mjs` writes these texts again.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { howcome, temporaryFolder } from './helpers/record.mjs';

const folder = fileURLToPath(new URL('stories/', import.meta.url));

/** The line with the bug in each story. */
const BUGS = {
  'boolean-order': 8,
  boundary: 4,
  'changed-list': 5,
  'deleted-property': 5,
  'float-sum': 3,
  'forgotten-return': 2,
  frozen: 4,
  'index-as-condition': 2,
  'last-index': 6,
  'late-field': 8,
  'lost-update': 4,
  'missing-await': 7,
  'month-index': 5,
  'no-wait': 5,
  'null-default': 1,
  'object-in-text': 8,
  'off-by-one': 3,
  'override-order': 3,
  'same-key': 9,
  'shared-reference': 5,
  'skipped-branch': 3,
  'sort-numbers': 2,
  'stale-closure': 3,
  'string-number': 8,
  'used-iterator': 8,
  'wrong-key': 9,
  'zero-is-false': 4,
};

test('every story is tested', () => {
  const stories = readdirSync(folder).filter((name) => name.endsWith('.js'));
  assert.deepEqual(
    stories.toSorted(),
    Object.keys(BUGS).map((name) => `${name}.js`),
  );
});

for (const [name, line] of Object.entries(BUGS)) {
  test(name, (t) => {
    const file = `${name}.js`;
    const work = temporaryFolder(t, { [file]: readFileSync(folder + file, 'utf8') });
    assert.equal(howcome(work, '--quiet', 'node', file).status, 1);
    const { stdout } = howcome(work, 'why');
    assert.match(stdout, new RegExp(`${name}\\.js:${line} `));
    if (process.env.UPDATE) writeFileSync(`${folder}${name}.txt`, stdout);
    assert.equal(stdout, readFileSync(`${folder}${name}.txt`, 'utf8'));
  });
}
