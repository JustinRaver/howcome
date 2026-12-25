import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomFrom } from '../bench/truth/generate.mjs';
import { Elements } from '../dist/answer/elements.js';

const listed = (elements) => Array.from({ length: elements.length }, (_, i) => elements.at(i));

test('elements behave like an ordinary list, also when every change is taken back', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const random = randomFrom(seed);
    const below = (most) => Math.floor(random() * most);
    const elements = new Elements();
    const states = [];
    const undo = [];
    let list = [];
    const change = () => {
      const { length } = list;
      const start = below(length + 1);
      const values = () => Array.from({ length: below(4) }, () => ({ origin: below(1000) }));
      switch (below(5)) {
        case 0: {
          const removed = below(3) ? below(4) : below(length + 5);
          const added = values();
          list.splice(start, removed, ...added);
          const gone = elements.replace(start, removed, [...added]);
          return () => elements.replace(start, added.length, gone);
        }
        case 1: {
          const longer = length + below(400);
          list = list.concat(Array(longer - length).fill(null));
          elements.extend(longer, null);
          return () => elements.shorten(length);
        }
        case 2: {
          list = list.slice(0, start);
          const cut = elements.replace(start, length - start, []);
          return () => elements.replace(start, 0, cut);
        }
        default: {
          const position = below(3) ? start : length + below(300);
          const [value = null] = values();
          const before = elements.at(position);
          for (let i = length; i < position; i++) list[i] = null;
          list[position] = value;
          elements.set(position, value);
          return () => (position < length ? elements.set(position, before) : elements.shorten(length));
        }
      }
    };
    for (let i = 0; i < 40; i++) {
      states.push([...list]);
      undo.push(change());
      assert.deepEqual(listed(elements), list, `seed ${seed}, change ${i}`);
      assert.deepEqual([...elements.known()], list.filter(Boolean));
    }
    while (undo.length > 0) {
      undo.pop()();
      assert.deepEqual(listed(elements), states.pop(), `seed ${seed}, back to ${undo.length}`);
    }
  }
});

test('a gap costs nothing, whatever its length is', () => {
  const elements = new Elements();
  elements.set(4_000_000_000, { origin: 1 });
  elements.set(2_000_000_000, { origin: 2 });
  elements.replace(1_000_000_000, 500_000_000, [{ origin: 3 }]);
  assert.equal(elements.length, 3_500_000_002);
  assert.deepEqual(
    [...elements.known()].map(({ origin }) => origin),
    [3, 2, 1],
  );
  assert.equal(elements.at(1_500_000_001).origin, 2);
  assert.equal(elements.at(1_500_000_000), null);
  assert.ok(elements.endOfGap(5) > 999_999_000);
});
