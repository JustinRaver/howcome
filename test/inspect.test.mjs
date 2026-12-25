// The page and its worker have no `util.inspect`, so howcome brings its own. It writes values as Node does.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as node from 'node:util';
import { random } from '../bench/faults/mutate.mjs';
import * as web from '../dist/web/inspect.js';

const VALUES = 400;

class Point {
  constructor(x, y) {
    this.x = x;
    this.y = y;
  }
  get length() {
    return Math.hypot(this.x, this.y);
  }
}
class Tagged extends Map {
  get [Symbol.toStringTag]() {
    return 'Tag';
  }
}
class Stack extends Array {}

const WORDS = [
  '',
  'a',
  'two words',
  "it's",
  '"quoted"',
  'both \' and "',
  'line\nbreak',
  '\t\u001b[31m',
  '🙂',
  '\ud83d',
];
const KEYS = ['a', 'key', 'with-dash', '1', '01', 'ünï', '', "it's", 'constructor', '__proto__'];

/** Values of all kinds, nested and with cycles. The seed alone decides which. */
function maker(seed) {
  const next = random(seed);
  const int = (n) => Math.floor(next() * n);
  const pick = (list) => list[int(list.length)];
  const times = (n, make) => Array.from({ length: int(n + 1) }, make);
  const primitive = () =>
    pick([
      () => int(2000) - 1000,
      () => (next() - 0.5) * 10 ** int(25),
      () => pick([0, -0, NaN, Infinity, -Infinity, 2 ** 53]),
      () => pick(WORDS),
      () => pick(WORDS).repeat(int(30)),
      () => 'word '.repeat(int(60)),
      () => pick([true, false, null, undefined]),
      () => BigInt(int(1e9)) ** 3n,
      () => pick([Symbol(), Symbol('name'), Symbol('two words'), Symbol.iterator]),
    ])();
  const outer = [];
  const value = (depth) => {
    if (depth === 0 || next() < 0.35) return primitive();
    if (outer.length && next() < 0.05) return pick(outer);
    return pick(OBJECTS)(depth - 1);
  };
  /** Makes an object, and lets the values in it refer to it. */
  const around = (object, fill) => {
    outer.push(object);
    fill(object);
    outer.pop();
    return object;
  };
  const fillObject =
    (depth, n = 6) =>
    (object) => {
      for (const key of times(n, () => pick(KEYS)))
        Object.defineProperty(object, key, {
          value: value(depth),
          writable: true,
          configurable: true,
          enumerable: next() < 0.95,
        });
      if (next() < 0.1) object[Symbol('key')] = value(depth);
      if (next() < 0.1) Object.defineProperty(object, 'get', { get: () => 1, enumerable: true });
      if (next() < 0.05) Object.defineProperty(object, 'both', { get() {}, set(_) {}, enumerable: true });
    };
  const OBJECTS = [
    (depth) => around({}, fillObject(depth)),
    (depth) => around({}, fillObject(depth, 40)),
    (depth) => around([], (list) => list.push(...times(8, () => value(depth)))),
    () => times(150, () => int(10 ** (1 + int(5)))),
    () => times(30, () => pick(WORDS)),
    () => {
      const list = [1, , 3];
      list.length += int(4);
      if (next() < 0.5) list.name = 'more';
      return list;
    },
    (depth) => around(new Map(), (map) => times(5, () => map.set(value(depth), value(depth)))),
    (depth) => around(new Set(), (set) => times(5, () => set.add(value(depth)))),
    (depth) => around(new Point(int(9), int(9)), fillObject(depth, 2)),
    (depth) => around(Object.create(null), fillObject(depth)),
    (depth) => around(Object.create({ inherited: 1 }), fillObject(depth)),
    (depth) => around(new Tagged(), (map) => map.set('x', value(depth))),
    (depth) => around(new Stack(), (list) => list.push(value(depth), value(depth))),
    () =>
      pick([
        () => {},
        function named() {},
        class Empty {},
        class Child extends Point {},
        async () => {},
        function* () {},
      ]),
    () => Object.assign(function withKeys() {}, { a: 1 }),
    () => new Date(int(2 ** 31) * 1000),
    () => new Date(NaN),
    () => pick([/a+/gi, /[/]\//u, Object.assign(/x/, { extra: 1 })]),
    () => Uint8Array.from(times(130, () => int(256))),
    () => pick([new Float64Array([0.5, -0]), new BigInt64Array(2)]),
    () => pick([Object(1), Object('text'), Object(true), Object(Symbol('s')), Object(2n)]),
    () => pick([new WeakMap(), new WeakSet(), Symbol, Math, JSON, globalThis.Reflect]),
    () =>
      (function () {
        return arguments;
      })(1, 'two'),
  ];
  return () => value(4);
}

const OPTIONS = [
  {},
  { depth: 0 },
  { depth: Infinity },
  { breakLength: Infinity },
  { breakLength: 40 },
  { maxArrayLength: 3, maxStringLength: 10 },
  { compact: false },
  { compact: 1, breakLength: 40 },
  { getters: true },
];

test('inspect writes generated values as Node does', () => {
  for (let seed = 1; seed <= VALUES; seed++) {
    const value = maker(seed)();
    for (const options of OPTIONS)
      assert.equal(
        web.inspect(value, options),
        node.inspect(value, options),
        `seed ${seed}, ${JSON.stringify(options)}`,
      );
  }
});

const cycle = {};
cycle.self = cycle;
const nested = { a: { b: { c: { d: {} } } } };
const FORMATS = [
  ...[
    ['%s', 1n],
    ['%s', -0],
    ['%s', nested],
    ['%s', Point],
    ['%s', Symbol('a')],
    ['%s', new Date(0)],
  ],
  ...[
    ['%s', { toString: () => 'text' }],
    ['%s', new Point(1, 2)],
    ['%s', [1, 'a']],
    ['%s', null],
    ['%s', () => 1],
  ],
  ...[
    ['%d', '5'],
    ['%d', 5n],
    ['%d', {}],
    ['%d', Symbol()],
    ['%i', 5.7],
    ['%i', 'x'],
    ['%f', '1.5'],
  ],
  ...[
    ['%j', nested],
    ['%j', cycle],
    ['%O', nested],
    ['%c x', 'css'],
    ['%%', 1],
    ['100%', 1],
    ['%x', 1],
  ],
  ...[['%s'], ['a', 'b', nested], [1, '2'], ['%s %s', 'a'], [], [undefined, null]],
];

test('format writes the arguments of console.log as Node does', () => {
  for (const args of FORMATS) assert.equal(web.format(args), node.format(...args), String(args[0]));
});

class CodedError extends Error {
  code = 'E_CODE';
}
const inner = new RangeError('inner');
const SPECIAL = {
  error: inner,
  cause: new TypeError('outer', { cause: inner }),
  aggregate: new AggregateError([inner], 'many'),
  subclass: new CodedError('coded'),
  renamed: Object.assign(new Error('a'), { name: 'Other' }),
  withoutStack: Object.assign(new Error('two\nlines'), { stack: undefined }),
  errorInList: [inner],
  buffer: new ArrayBuffer(4),
  view: new DataView(new ArrayBuffer(2)),
  generator: (function* () {})(),
  arrayIterator: [1].values(),
  custom: { [Symbol.for('nodejs.util.inspect.custom')]: () => 'its own text' },
};

// The bundle writes them like Node 26. Node 24 shortens stack traces and buffers in another way.
const isOlder = Number(process.versions.node.split('.')[0]) < 26;
test('inspect writes errors and special objects as Node 26 does', { skip: isOlder }, () => {
  for (const [name, value] of Object.entries(SPECIAL))
    assert.equal(web.inspect(value), node.inspect(value), name);
});
