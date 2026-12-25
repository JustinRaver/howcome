import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Builtins, USED_WHILE_RUNNING } from '../dist/runtime/builtins.js';

const { defineProperty, freeze, getOwnPropertyDescriptors } = Object;
const { ownKeys } = Reflect;
const { map } = Array.prototype;

/** Everything about an object that a program can see, with the keys in their order. */
const picture = (object) => [ownKeys(object), getOwnPropertyDescriptors(object), Object.isExtensible(object)];

/** Changes builtins, compares them before and after `during`, and always puts them back. */
function changed(holders, change, check) {
  const builtins = new Builtins(USED_WHILE_RUNNING);
  const before = holders.map((holder) => [holder, picture(holder)]);
  try {
    change();
    const made = holders.map(picture);
    check(builtins);
    const after = holders.map(picture);
    // The comparison itself needs the real builtins.
    builtins.restore();
    assert.deepEqual(after, made);
  } finally {
    builtins.restore();
  }
  for (const [holder, picture_] of before) assert.deepEqual(new Set(ownKeys(holder)), new Set(picture_[0]));
}

test('replaced, added and deleted properties are away meanwhile and come back as they were', () => {
  const symbol = Symbol('own');
  changed(
    [Array.prototype, Object.prototype, Map.prototype, JSON],
    () => {
      Array.prototype.map = () => 'mine';
      defineProperty(Array.prototype, 'filter', { get: () => 'mine', configurable: true, enumerable: true });
      delete Array.prototype.at;
      Array.prototype[symbol] = 1;
      Array.prototype[3] = 'three';
      Array.prototype.last = function () {};
      defineProperty(Object.prototype, 'value', {
        get: () => 'mine',
        set() {},
        configurable: true,
        __proto__: null,
      });
      defineProperty(Map.prototype, 'get', { value: 'mine', writable: false, configurable: true });
      JSON.stringify = () => 'mine';
    },
    (builtins) => {
      const seen = builtins.during(() => [
        [1].map((x) => x + 1)[0],
        [1].filter(Boolean).length,
        [5].at(-1),
        symbol in [],
        [][3],
        'last' in [],
        'value' in {},
        new Map([[1, 2]]).get(1),
        JSON.stringify({}),
      ]);
      assert.deepEqual(seen, [2, 1, 5, false, undefined, false, false, 2, '{}']);
      assert.equal([].map(), 'mine');
    },
  );
});

test('a replaced global variable comes back, and the others keep their order', () => {
  const own = globalThis.parseInt;
  // Not the descriptors of all variables: looking at them makes Node load parts of itself.
  const pictured = () => [ownKeys(globalThis), Object.getOwnPropertyDescriptor(globalThis, 'parseInt')];
  const builtins = new Builtins(USED_WHILE_RUNNING);
  try {
    globalThis.parseInt = 'mine';
    const made = pictured();
    assert.equal(
      builtins.during(() => globalThis.parseInt),
      own,
    );
    assert.deepEqual(pictured(), made);
  } finally {
    globalThis.parseInt = own;
  }
});

test('they also come back when the work throws', () => {
  changed(
    [Array.prototype],
    () => {
      Array.prototype.map = () => 'mine';
      Array.prototype.last = 1;
    },
    (builtins) =>
      assert.throws(
        () =>
          builtins.during(() => {
            assert.equal([].map, map);
            throw new Error('work');
          }),
        /work/,
      ),
  );
});

test('nothing of the program runs meanwhile', () => {
  let runs = 0;
  const run = () => void runs++;
  const accessor = { get: run, set: run, configurable: true };
  changed(
    [Object.prototype, Array.prototype],
    () => {
      for (const name of [
        'get',
        'set',
        'value',
        'writable',
        'enumerable',
        'configurable',
        'holder',
        'own',
        0,
        1,
      ])
        defineProperty(Object.prototype, name, { __proto__: null, ...accessor });
      defineProperty(Array.prototype, 0, { __proto__: null, ...accessor });
      Array.prototype[Symbol.iterator] = run;
      Map.prototype.forEach = run;
    },
    (builtins) => {
      runs = 0;
      builtins.during(() => [...[1, 2]].length);
      const count = runs;
      assert.equal(count, 0);
    },
  );
});

test('frozen and sealed builtins stay as they are', () => {
  // Nobody can undo this in the test, so it uses objects of its own.
  const own = { __proto__: null, Frozen: class {}, Sealed: class {} };
  for (const [name, value] of Object.entries(own))
    defineProperty(globalThis, name, { value, configurable: true, writable: true });
  try {
    const { Frozen, Sealed } = own;
    Frozen.prototype.go = () => 'start';
    Sealed.prototype.go = () => 'start';
    const builtins = new Builtins(['Frozen', 'Sealed']);
    Frozen.prototype.more = 1;
    Frozen.prototype.go = () => 'mine';
    Sealed.prototype.more = 1;
    Sealed.prototype.go = () => 'mine';
    freeze(Frozen.prototype);
    Object.seal(Sealed.prototype);
    const made = [Frozen, Sealed].map(({ prototype }) => picture(prototype));
    // What was changed before it was frozen cannot be undone; a sealed object still takes values.
    assert.deepEqual(
      builtins.during(() => [new Frozen().go(), new Sealed().go()]),
      ['mine', 'start'],
    );
    assert.deepEqual(
      [Frozen, Sealed].map(({ prototype }) => picture(prototype)),
      made,
    );
    assert.ok(Object.isFrozen(Frozen.prototype) && Object.isSealed(Sealed.prototype));
  } finally {
    for (const name of Object.keys(own)) delete globalThis[name];
  }
});
