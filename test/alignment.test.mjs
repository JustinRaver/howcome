// How two lists of numbers are aligned.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { align } from '../dist/answer/alignment.js';
import { randomFrom } from '../bench/truth/generate.mjs';

const different = () => 0;
const single = (position, gap) => ({ position, gap });
const same = { pairs: [], extra: [], missing: [], isReordered: false };

test('equal and empty lists have no difference', () => {
  assert.deepEqual(align([], [], different), same);
  assert.deepEqual(align([1, 2], [1, 2], different), same);
});

test('elements that only one list has', () => {
  assert.deepEqual(align([1, 2, 3], [1, 3], different), { ...same, extra: [single(1, 1)] });
  assert.deepEqual(align([2, 3], [1, 2, 3, 4], different), {
    ...same,
    missing: [single(0, 0), single(3, 2)],
  });
  assert.deepEqual(align([], [1], different), { ...same, missing: [single(0, 0)] });
  assert.deepEqual(align([7, 7, 7], [7, 7], different).extra.length, 1);
});

test('elements that stand for each other', () => {
  assert.deepEqual(align([1, 5, 3], [1, 6, 3], different), { ...same, pairs: [[1, 1]] });
  const likeness = (i, j) => (i === 2 && j === 1 ? 1 : 0);
  assert.deepEqual(align([1, 5, 6, 3], [1, 7, 3], likeness), {
    ...same,
    pairs: [[2, 1]],
    extra: [single(1, 1)],
  });
});

test('elements that moved are neither extra nor missing', () => {
  assert.deepEqual(align([3, 1, 2], [1, 2, 3], different), { ...same, isReordered: true });
  assert.deepEqual(align([3, 1, 2, 9], [1, 2, 3], different), {
    ...same,
    extra: [single(3, 2)],
    isReordered: true,
  });
});

test('what is left out of both random lists is the same', () => {
  const random = randomFrom(5);
  for (let round = 0; round < 3000; round++) {
    const list = () => Array.from({ length: Math.floor(random() * 9) }, () => Math.floor(random() * 5));
    const [first, second] = [list(), list()];
    const { pairs, extra, missing, isReordered } = align(first, second, (i, j) => (i + j) % 3);
    const rest = (all, positions) => all.filter((_, i) => !positions.includes(i));
    const left = rest(first, [...pairs.map(([i]) => i), ...extra.map(({ position }) => position)]);
    const right = rest(second, [...pairs.map(([, j]) => j), ...missing.map(({ position }) => position)]);
    if (!isReordered) assert.deepEqual(left, right, `${first} and ${second}`);
    assert.deepEqual(left.sort(), right.sort(), `${first} and ${second}`);
    for (const [i, j] of pairs) assert.notEqual(first[i], second[j]);
  }
});

test('long lists that have nothing in common are compared by position', () => {
  const first = Array.from({ length: 100_000 }, (_, i) => i);
  const second = first.map((i) => i + 1e6);
  let compared = 0;
  const { pairs, extra } = align([...first, 5], second, () => ++compared * 0);
  assert.equal(pairs.length, 100_000);
  assert.equal(extra.length, 1);
  assert.equal(compared, 0);
});

test('a few differences in long lists', () => {
  const first = Array.from({ length: 100_000 }, (_, i) => i);
  const second = first.filter((i) => i !== 10 && i !== 90_000);
  assert.deepEqual(align(first, second, different), {
    ...same,
    extra: [single(10, 10), single(90_000, 89_999)],
  });
});
