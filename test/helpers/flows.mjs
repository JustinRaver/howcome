/** Programs for test/models.test.mjs, by what they show. */
export const cases = {
  'operators and variables': `
const a = [1].length; // yes
const b = [2].length; // no
let c = a; // no
c = a + 1; // yes
probe(c * 2);`,

  'object properties are kept apart': `
const point = {
  x: Number('1'), // yes
  y: Number('2'), // no
};
point.y = 5; // no
probe(point.x);`,

  'a write replaces the value before': `
const box = {
  value: Number('1'), // no
};
box.value = Number('2'); // yes
probe(box.value);`,

  'writes through a shared reference': `
const first = { list: [] };
const second = { ...first };
second.list.push(Number('7')); // yes
probe(first.list[0]);`,

  'missing property depends on a delete': `
const box = { value: 1 };
delete box.value; // yes
probe(box.value);`,

  'map and filter': `
const list = [
  { n: Number('1') }, // yes
  { n: Number('2') }, // yes
];
const factor = Number('10'); // yes
const other = Number('3'); // no
const result = list.filter((x) => x.n > 1).map((x) => x.n * factor); // yes
probe(result[0]);`,

  'push, pop, shift and unshift': `
const list = [];
list.push(Number('1')); // no
list.push(Number('2')); // yes
list.unshift(Number('3')); // no
list.shift();
probe(list.pop());`,

  splice: `
const list = [Number('1'), Number('2')];
list.splice(
  1,
  0,
  Number('5'), // yes
);
probe(list[1]);`,

  'sort moves origins': `
const list = [
  Number('3'), // yes
  Number('1'), // yes
];
list.sort((a, b) => a - b); // yes
probe(list[0]);`,

  'reverse, slice, concat and at': `
const list = [
  Number('3'), // no
  Number('1'), // yes
];
probe([0].concat(list.reverse()).slice(1).at(0));`,

  reduce: `
const list = [
  Number('3'), // yes
  Number('1'), // yes
];
probe(list.reduce((sum, x) => sum + x, Number('0')));`,

  'find gives the element itself': `
const list = [
  {
    id: 1, // yes
    name: String('a'), // no
  },
  {
    id: 2, // yes
    name: String('b'), // yes
  },
];
probe(list.find((x) => x.id === 2).name);`,

  'flat, flatMap and fill': `
const list = [
  [
    Number('3'), // no
  ],
  [Number('1')], // yes
];
probe(list.flatMap((x) => x)[1] + list.flat()[1]);`,

  'Array.from, Array.of and spread': `
const list = Array.of(
  Number('3'), // no
  Number('1'), // yes
);
probe([...Array.from(list)][1]);`,

  'array patterns': `
const list = [
  Number('3'), // no
  Number('1'), // yes
  Number('2'), // no
];
const [, second, ...rest] = list; // yes
probe(second);`,

  'rest of an array pattern': `
const list = [
  Number('3'), // no
  Number('1'), // yes
];
const [first, ...rest] = list; // yes
probe(rest[0]);`,

  'object patterns with default and rest': `
const options = {
  a: Number('3'), // no
  b: Number('1'), // yes
};
const { a, c = Number('9'), ...rest } = options; // yes
probe(rest.b + c);`,

  'swap with a pattern': `
let a = Number('1'); // yes
let b = Number('2'); // no
[a, b] = [b, a]; // yes
probe(b);`,

  'for…of': `
const list = [
  Number('3'), // no
  Number('1'), // yes
];
let last;
for (const x of list) last = x; // yes
probe(last);`,

  'entries, values, keys and fromEntries': `
const prices = {
  a: Number('3'), // no
  b: Number('1'), // yes
};
const copy = Object.fromEntries(Object.entries(prices));
probe(copy.b);`,

  'Object.assign keeps the last writer': `
const a = {
  x: Number('1'), // no
};
const b = { x: Number('2') }; // yes
probe(Object.assign({}, a, b).x);`,

  Map: `
const map = new Map();
map.set('a', Number('1')); // no
map.set('b', Number('2')); // yes
probe(map.get('b'));`,

  'Map from pairs, read by iteration': `
const map = new Map([
  ['b', Number('2')], // yes
]);
let found;
for (const [key, value] of map) if (key === 'b') found = value;
probe(found);`,

  Set: `
const set = new Set();
set.add(Number('2')); // yes
probe([...set][0]);`,

  'string methods depend on receiver and arguments': `
const text = String('a-b'); // yes
const by = String('-'); // yes
const other = String('x'); // no
probe(text.split(by)[0]);`,

  'callbacks of builtins without a model': `
const with_ = String('x'); // yes
probe('a-b'.replace(/-/g, () => with_));`,

  'JSON looks into the object': `
const data = { deep: { x: 1 } };
data.deep.x = Number('5'); // yes
const other = { y: 5 }; // no
probe(JSON.stringify(data));`,

  'functions and closures': `
function add(a, b) {
  return a + b; // yes
}
const make = (n) => (m) => add(n, m);
const unused = Number('8'); // no
const one = Number('1'); // yes
const two = Number('2'); // yes
probe(make(one)(two));`,

  'call, apply and bind': `
function second(a, b) {
  return b;
}
const x = Number('1'); // no
const y = Number('2'); // yes
probe(second.call(null, x, second.apply(null, [x, second.bind(null, x)(y)])));`,

  'arguments and rest parameters': `
function pick() {
  return arguments[1];
}
function rest(...list) {
  return list[1];
}
const x = Number('1'); // no
const y = Number('2'); // yes
probe(rest(x, pick(x, y)));`,

  'default parameters': `
const fallback = Number('4'); // yes
function f(a, b = fallback) {
  return b;
}
probe(f(1));`,

  'classes, fields, accessors and super': `
class Base {
  constructor(n) {
    this.n = n; // yes
  }
  get twice() {
    return this.n * 2; // yes
  }
}
class Derived extends Base {
  other = Number('3'); // no
  constructor(n) {
    super(n);
  }
  get twice() {
    return super.twice;
  }
}
const n = Number('1'); // yes
probe(new Derived(n).twice);`,

  'private fields and setters': `
class Box {
  #value = 0;
  set value(v) {
    this.#value = v; // yes
  }
  get value() {
    return this.#value;
  }
}
const box = new Box();
box.value = Number('5'); // yes
probe(box.value);`,

  generators: `
function* numbers(n) {
  yield 0;
  const sent = yield n; // yes
  yield sent;
}
const n = Number('1'); // yes
const [, second] = numbers(n);
probe(second);`,

  'values sent into a generator': `
function* echo() {
  const got = yield 0; // yes
  yield got; // yes
}
const it = echo();
it.next();
const sent = Number('5'); // yes
probe(it.next(sent).value);`,

  'yield* and return': `
function* inner(n) {
  yield n; // yes
}
function* outer(n) {
  yield* inner(n);
}
const n = Number('1'); // yes
probe([...outer(n)][0]);`,

  'await and async functions': `
const load = async (n) => {
  await null;
  return n; // yes
};
(async () => {
  const n = Number('1'); // yes
  const other = await load(Number('2')); // no
  probe(await load(n));
})();`,

  'then, catch and Promise.all': `
const a = Number('1'); // no
const b = Number('2'); // yes
Promise.all([Promise.resolve(a), Promise.resolve(b).then((x) => x + 1)])
  .then(([, second]) => probe(second));`,

  'promises made by hand': `
const wait = (value) => new Promise((resolve) => {
  setImmediate(() => resolve(value)); // yes
});
const n = Number('2'); // yes
wait(n).then((x) => probe(x));`,

  conditions: `
const flag = Number('1'); // yes
const other = Number('2'); // no
let result = 0;
if (flag) { // yes
  result = 5; // yes
}
probe(result);`,

  'a condition that kept a value': `
const flag = Number('0'); // yes
let result = 0; // yes
if (flag) { // yes
  result = 5; // no
}
probe(result);`,

  'code after an early return': `
function f(x) {
  if (x > 1) return 'big'; // yes
  return 'small'; // yes
}
const x = Number('0'); // yes
probe(f(x));`,

  'switch and logical operators': `
const kind = String('b'); // yes
let result;
switch (kind) { // yes
  case 'a': // yes
    result = 1; // no
    break;
  case 'b': result = 0; break; // yes
}
const fallback = Number('3'); // yes
probe(result || fallback);`,

  'conditional and optional chaining': `
const user = null; // yes
const name = user?.name; // yes
probe(name === undefined ? 'nobody' : name); // yes`,

  'loops count': `
let count = 0; // yes
for (let i = 0; i < 3; i++) { // yes
  if (i === 1) continue; // yes
  count++; // yes
}
probe(count);`,

  'exceptions carry their values': `
function fail(code) {
  throw Object.assign(new Error('x'), { code }); // yes
}
const code = Number('7'); // yes
try {
  fail(code);
} catch (error) {
  probe(error.code);
}`,

  structuredClone: `
const data = {
  a: Number('1'), // no
  b: Number('2'), // yes
};
probe(structuredClone(data).b);`,

  templates: `
const name = String('x'); // yes
const other = String('y'); // no
probe(\`hello \${name}\`);`,

  'dates see earlier changes': `
const date = new Date(0);
date.setFullYear(Number('2001')); // yes
probe(date.getFullYear());`,
};
