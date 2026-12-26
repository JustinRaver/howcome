// Small programs that use only what Node and browsers have in common. Some end well, others with an error.
// The shorter one of two timers has to start first. Otherwise a slow computer can end them in the other order.

export const PROGRAMS = {
  'timers-in-order': `
const log = [];
setTimeout(() => log.push('soon'), 1);
setTimeout(() => log.push('late'), 5);
queueMicrotask(() => log.push('first'));
setTimeout(() => {
  console.log(log.join());
  if (log.length < 4) throw new Error('missing ' + (4 - log.length));
}, 10);`,
  interval: `
let ticks = 0;
const timer = setInterval(() => {
  ticks++;
  console.log('tick', ticks);
  if (ticks === 3) clearInterval(timer);
}, 1);`,
  'timer-without-function': `
function save() { console.log('saved'); }
setTimeout(save(), 100);`,
  'cancelled-timer': `
let done = false;
const timer = setTimeout(() => { done = true; }, 2);
clearTimeout(timer);
setTimeout(() => console.log(done ? 'ran' : 'cancelled'), 5);`,
  'promise-chain': `
const load = (id) => Promise.resolve({ id, tags: id > 1 ? ['x'] : null });
load(1)
  .then((item) => item.tags.length)
  .then((count) => console.log(count));`,
  'caught-rejection': `
async function read(name) {
  if (name === 'b') throw new RangeError('no ' + name);
  return name.toUpperCase();
}
for (const name of ['a', 'b', 'c']) {
  try {
    console.log(await read(name));
  } catch (error) {
    console.log('failed:', error.message);
  }
}`,
  'promise-all': `
const wait = (time, value) => new Promise((resolve) => setTimeout(resolve, time, value));
const soon = wait(1, 3);
const [a, b, c] = await Promise.all([wait(3, 1), 2, soon]);
console.log(a, b, c, a + b + c);
const fast = wait(1, 'fast');
const first = await Promise.race([wait(9, 'slow'), fast]);
console.log(first);
const all = await Promise.allSettled([wait(1, 'ok'), Promise.reject(new Error('bad'))]);
console.log(all.map((one) => one.status));`,
  'printed-promise': `
async function price() { return 5; }
async function later() { await null; return 6; }
const total = price() + 1;
console.log(price(), later(), total);
console.log(Promise.resolve('x'), new Promise(() => {}));`,
  'rejected-without-error': `
const settings = { mode: undefined };
if (settings.mode !== 'fast') Promise.reject('no mode ' + settings.mode);`,
  'thrown-text': `
const limits = { low: 1 };
if (!limits.high) throw 'no upper limit';`,
  'thrown-object': `
const code = [4, 0, 4].reduce((sum, digit) => sum * 10 + digit);
throw { code, text: 'not found' };`,
  'own-error-class': `
class ValidationError extends Error {
  constructor(field, value) {
    super(field + ' is ' + value);
    this.name = 'ValidationError';
    this.field = field;
  }
}
const user = { age: '17' };
const check = ({ age }) => {
  if (age < 18) throw new ValidationError('age', age);
};
check(user);`,
  'class-fields': `
class Counter {
  #count = 0;
  static made = 0;
  step = 2;
  constructor(step) {
    Counter.made++;
    if (step) this.step = step;
  }
  add() { this.#count += this.step; return this; }
  get count() { return this.#count; }
}
const counter = new Counter(0).add().add();
console.log(counter.count, Counter.made, counter);
console.log(new Counter(5).add().count);`,
  inheritance: `
class Shape {
  constructor(name) { this.name = name; }
  area() { return 0; }
  toString() { return this.name + ':' + this.area(); }
}
class Square extends Shape {
  constructor(side) { super('square'); this.side = side; }
  area() { return this.side ** 2; }
}
class Circle extends Shape {
  constructor(r) { super('circle'); this.radius = r; }
  Area() { return 3 * this.radius ** 2; }
}
const shapes = [new Square(2), new Circle(1)];
console.log(String(shapes[0]), \`\${shapes[1]}\`);
const empty = shapes.find((shape) => shape.area() === 0);
if (empty) throw new Error(empty.name + ' has no area');`,
  'lost-this': `
const player = {
  name: 'Ada',
  greet() { return 'I am ' + this.name; },
};
const { greet } = player;
console.log(player.greet());
console.log(greet());`,
  'regular-expressions': `
const text = '2024-03-09, 2023-12-31';
const dates = [...text.matchAll(/(?<year>\\d+)-(?<month>\\d+)-(\\d+)/g)];
console.log(dates.map((d) => d.groups.month));
console.log(text.replace(/(\\d+)-(\\d+)-(\\d+)/g, '$3.$2.$1'));
const found = /(\\d+):(\\d+)/.exec(text);
console.log(text.split(/,\\s*/), /x/.test(text));
console.log(found[1]);`,
  'sticky-expression': `
const word = /[a-z]+/y;
const words = [];
const input = 'one two';
for (let match; (match = word.exec(input)); word.lastIndex++) words.push(match[0]);
console.log(words, word.lastIndex);`,
  'sort-with-boolean': `
const scores = [{ n: 'a', s: 3 }, { n: 'b', s: 1 }, { n: 'c', s: 2 }];
const sorted = scores.toSorted((x, y) => x.s - y.s);
console.log(sorted.map(({ n }) => n).join(''));
const reversed = [...scores].sort((x, y) => y.s - x.s).map((one) => one.s);
console.log(reversed);
if (sorted[0].s !== reversed[0]) throw new Error('different: ' + sorted[0].s + ' and ' + reversed[0]);`,
  dates: `
const day = new Date(Date.UTC(2024, 1, 30));
console.log(day.toISOString(), day);
day.setUTCDate(day.getUTCDate() - 1);
console.log(day.getUTCMonth(), new Date('x'));
console.log(day.toISOString().slice(0, 10) === '2024-02-29');
new Date(NaN).toISOString();`,
  destructuring: `
const config = { server: { port: 80, hosts: ['a', 'b'] }, retries: null };
const { server: { port, hosts: [, second, third = 'none'] }, retries = 3, ...rest } = config;
console.log(port, second, third, retries, rest);
const swap = ([x, y]) => [y, x];
console.log(swap([1, 2]));
console.log(retries.toFixed(1));`,
  generators: `
function* pages(count) {
  for (let page = 1; page <= count; page++) {
    const stop = yield page * 10;
    if (stop) return 'stopped';
  }
}
const iterator = pages(5);
console.log(iterator.next().value, iterator.next().value);
console.log(iterator.next(true));
console.log([...pages(3)], Math.max(...pages(2)));`,
  'async-generator': `
async function* numbers() {
  for (const n of [1, 2, 3]) { await null; yield n; }
}
let sum = 0;
for await (const n of numbers()) sum += n;
console.log('sum', sum);
if (sum === 6) throw new Error('sum is ' + sum);`,
  'maps-and-sets': `
const stock = new Map([['apple', 3], ['pear', 0]]);
stock.set('fig', stock.get('apple') * 2);
stock.delete('pear');
console.log(stock, new Set('hello'));
const missing = ['apple', 'pear', 'fig'].filter((name) => !stock.has(name));
console.log(missing);
console.log(stock.get('Fig').toString());`,
  'object-methods': `
const base = { a: 1, b: { c: 2 } };
const copy = { ...base, a: 5 };
copy.b.c++;
Object.assign(base, { d: Object.keys(copy).length });
console.log(base, Object.entries(copy));
const frozen = Object.freeze({ x: 1 });
frozen.x = base.b.c;`,
  'json-round-trip': `
const original = { when: new Date(0), none: undefined, list: [1, , 3] };
const back = JSON.parse(JSON.stringify(original));
console.log(back, 'none' in back);
back.when.getTime();`,
  'number-formats': `
const amounts = ['12', '3.50', '1e2', '', 'abc'];
const parsed = amounts.map(Number);
console.log(parsed, parsed.reduce((a, b) => a + b, 0));
console.log(['1', '2', '3'].map(parseInt));
console.log((0.1 + 0.2).toFixed(20), 10n ** 20n, -0, 5 / 0);`,
  'format-letters': `
console.log('%s has %d items for %f', 'cart', '3', '4.5', { extra: true });
console.log('%i%% of %j', 42.9, { a: [1] }, 'end');
console.log('%o and %O', 5, { deep: { er: { and: { more: 1 } } } });
console.log('100%', 'done');
console.log('%c styled', 'color: red');`,
  'console-methods': `
console.info('info');
console.group('outer');
console.warn('inside', { a: 1 });
console.group();
console.log('two\\nlines');
console.groupEnd();
console.groupEnd();
console.error('error');
console.count();
console.count('x');
console.count();
console.assert(1 > 2, 'math', 1);
console.table([{ a: 1, b: 'x' }, { a: 2, c: null }]);
console.dir({ a: { b: { c: { d: 1 } } } }, { depth: 0 });`,
  'skipped-branches': `
const order = { total: 40, member: false, items: 0 };
let discount = 0;
if (order.total > 50) {
  discount = 5;
} else if (order.member) {
  discount = 10;
}
switch (order.items) {
  case 1:
    discount += 1;
    break;
  case 2:
    discount += 2;
}
const label = order.items ? 'full' : 'empty';
for (let i = 0; i < order.items; i++) {
  console.log('item', i);
}
function never() {
  return discount;
}
try {
  if (label === 'empty') throw new Error('empty order');
  console.log('not reached');
} catch {
  console.log('discount', discount, label);
}`,
  'early-return': `
function first(list, test) {
  for (const item of list) {
    if (test(item)) return item;
  }
  return null;
}
const found = first([1, 3, 5], (n) => n % 2 === 0);
console.log(found);
console.log(found.toString());`,
  'recursive-tree': `
const tree = { value: 1, children: [{ value: 2 }, { value: 3, children: [{ value: '4' }] }] };
const sum = ({ value, children = [] }) => children.reduce((total, child) => total + sum(child), value);
const total = sum(tree);
console.log(total, typeof total);
if (total !== 10) throw new Error('total is ' + total);`,
  'proxy-and-getters': `
const target = { price: 10, get tax() { return this.price / 10; } };
const seen = [];
const watched = new Proxy(target, {
  get(object, key, receiver) { seen.push(String(key)); return Reflect.get(object, key, receiver); },
});
console.log(watched.tax + watched.price);
console.log(seen, target);`,
  'replaced-builtins': `
Array.prototype.last = function () { return this[this.length - 1]; };
const { at } = Array.prototype;
let calls = 0;
Array.prototype.at = function (...args) { calls++; return at.apply(this, args); };
Array.prototype.toSorted = function () { return 'sorted'; };
String.prototype.padEnd = () => 'padded';
Map.prototype.has = () => true;
const list = [1, 2, 3];
console.log(list.last(), list.at(-2), calls, [5].toSorted(), 'x'.padEnd(3), new Map().has(1));
list.last().missing.length;`,
  'function-texts': `
const double = (n) => n * 2;
class Empty {}
function named() {}
console.log(String(double), double, Empty, named, async () => {}, function* gen() {});
console.log(double.name, [double].map(String));`,
  'syntax-error': `
const list = [1, 2;
console.log(list);`,
  'unknown-name': `
const width = 3;
if (width > 2) console.log(widht);`,
  'date-in-text': `
const lines = 'name,age\\nAda,36\\nBob'.split('\\n').slice(1);
const people = lines.map((line) => {
  const [name, age] = line.split(',');
  return { name, age: Number(age) };
});
console.log(people);
const average = people.reduce((total, { age }) => total + age, 0) / people.length;
console.log('average %d', average);
if (Number.isNaN(average)) throw new TypeError('no average');`,
  'optional-chain': `
const user = { address: null, phones: [{ kind: 'home', number: 5 }] };
const city = user.address?.city ?? 'unknown';
const mobile = user.phones.find(({ kind }) => kind === 'mobile')?.number;
user.nick ||= 'none';
console.log(city, mobile, user.nick);
console.log(mobile + 1);`,
};
