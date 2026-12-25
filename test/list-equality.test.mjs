// Which elements of two lists count as different, which calls compare at all, and lists that are only partly described.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { howcome, temporaryFolder } from './helpers/record.mjs';

const PACKAGE = `const { isDeepStrictEqual } = require('node:util');
exports.likes = { add: (mine, yours) => mine.length + yours.length };
exports.mergeDeep = (mine, yours) => [...mine, ...yours];
exports.deepEqual = (a, b) => {
  if (!isDeepStrictEqual(a, b)) throw new Error('differs');
};
exports.isLikeMerged = async (mine, yours) => [...mine, ...yours];
exports.laterEqual = async (a, b) => {
  if (!isDeepStrictEqual(a, b)) throw new Error('differs');
};
exports.isEqual = isDeepStrictEqual;
exports.expect = (value) => ({
  toEqual(wanted) {
    if (!isDeepStrictEqual(JSON.stringify(value), JSON.stringify(wanted))) throw new Error('differs');
  },
});`;

function stepsOf(t, program) {
  const folder = temporaryFolder(t, {
    'main.js': `const assert = require('node:assert');\nconst other = require('other');\n${program}`,
    'node_modules/other/index.js': PACKAGE,
  });
  assert.equal(howcome(folder, '--quiet', 'node', 'main.js').status, 1);
  return JSON.parse(howcome(folder, 'why', '--json').stdout).steps;
}

/** Name, the comparison at the end of a program, and what the answer says there; null for no difference. */
const DIFFERENCES = [
  ['loose', "assert.deepEqual(['1', '2'], [1, 2, 3]);", 'only the second list has 3 (element 2)'],
  ['nothing', 'assert.deepEqual([null, 0], [undefined, -0, 7]);', 'only the second list has 7 (element 2)'],
  [
    'strict by its name',
    "assert.strict.deepEqual(['1', 2], [1, 2, 3]);",
    'only the first list has "1" (element 0); only the second list has 1 (element 0), 3 (element 2)',
  ],
  ['strict in another package', "other.deepEqual(['1', 2], [2]);", 'only the first list has "1" (element 0)'],
  ['texts for the same number', "assert.deepEqual([1, 5, '1'], ['1.0', 5]);", null],
  ['equal members of a Set', "assert.deepEqual(new Set(['', 1]), new Set(['', 0, 1]));", null],
  ['loosely equal in another order', "assert.deepEqual(['2', undefined, '1.0'], [null, 1, '2']);", null],
  [
    'undefined properties',
    'other.expect([{ a: 1, b: undefined }, { a: 2 }]).toEqual([{ a: 1 }]);',
    'only the first list has { a: 2 } (element 1)',
  ],
  [
    'a hidden property',
    `const one = { k: 1 };
Object.defineProperty(one, 'hidden', { value: 2 });
assert.deepStrictEqual([one], [{ k: 1 }, { k: 2 }]);`,
    'only the second list has { k: 2 } (element 1)',
  ],
  [
    'a property that looks the same',
    "const one = [1];\none.tag = 'left';\nassert.deepStrictEqual([one, 2], [2, [1]]);",
    null,
  ],
  [
    'a boolean',
    "if (!other.isEqual(['a'], ['a', 'b'])) throw new Error('no');",
    'only the second list has "b" (element 1)',
  ],
  ['a number', "if (other.likes.add(['a'], ['b']) !== 5) throw new Error('no');", null],
  ['a list', "if (other.mergeDeep(['a'], ['b'])[0] !== 'b') throw new Error('no');", null],
  [
    'a rejected promise',
    "(async () => {\n  await other.laterEqual(['a'], ['a', 'b']);\n})();",
    'only the second list has "b" (element 1)',
  ],
  [
    'a promise for a list',
    "(async () => {\n  const both = await other.isLikeMerged(['a'], ['b']);\n  if (both[0] !== 'b') throw new Error('no');\n})();",
    null,
  ],
];

for (const [name, program, wanted] of DIFFERENCES)
  test(`${name}: the difference that is told`, (t) => {
    const texts = stepsOf(t, program).map((step) => JSON.stringify(step).replaceAll('\\"', '"'));
    if (wanted)
      assert.ok(
        texts.some((text) => text.includes(wanted)),
        texts.join('\n'),
      );
    else assert.ok(!texts.some((text) => /only the (first|second)/.test(text)), texts.join('\n'));
  });

const long = 'const all = Array.from({ length: 300 }, (_, i) => i);';
/** Name, program, and the start of the line that made the lists different. */
const CAUSES = [
  ['the first element after filter', 'const out = all.filter((x) => x > -1);\nout[0] = 99;', 'out[0] = 99'],
  ['a late element after map', 'const out = all.map((x) => x);\nout[250] = 7;', 'out[250] = 7'],
  ['a late element after slice', 'const out = all.slice();\nout[299] = -1;', 'out[299] = -1'],
  [
    'an element that moved later',
    'const out = all.slice();\nout[250] = -1;\nout.shift();\nout.unshift(0);',
    'out[250] = -1',
  ],
];
for (const [name, program, line] of CAUSES)
  test(`a write is the cause in a long list: ${name}`, (t) => {
    const steps = stepsOf(t, `${long}\n${program}\nassert.deepStrictEqual(out, all);`);
    const texts = steps.map((step) => JSON.stringify(step));
    assert.ok(
      texts.slice(0, 3).some((text) => text.includes(line)),
      texts.join('\n'),
    );
    assert.ok(!texts.some((text) => /kept 99/.test(text)), texts.join('\n'));
  });

test('elements of a long list that was sorted in place make no difference that looks certain', (t) => {
  const steps = stepsOf(
    t,
    `${long}
const out = all.slice();
out.sort((x, y) => x - y);
out[2] = -5;
assert.deepStrictEqual(out, all);`,
  );
  const text = JSON.stringify(steps);
  assert.match(text, /out\[2\] = -5/);
  assert.doesNotMatch(text, /only the (first|second) list has empty/);
});
