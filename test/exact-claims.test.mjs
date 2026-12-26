// Sentences that are easy to get slightly wrong. Each question has what its answer says, and what it must not say.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { investigate, temporaryFolder } from './helpers/record.mjs';

/** Source, and questions about it: line, expression or null, what the answer says, what it must not say. */
const programs = {
  'x++ gives a number to the expression around it': [
    `let version = '3', b = '7', x = '2';
if (version++ === '3') console.log('same');
const type = typeof b++;
const sum = x++ + x;`,
    [2, null, /3 === "3" is false/, /"3" === "3"/],
    [3, 'type', /typeof 7 is "number"/, /typeof "7"/],
    [4, 'sum', /2 \+ 3 = 5/, /"2" \+/],
  ],

  'a parameter and its element of `arguments` are one variable': [
    `function both(a, b) {
  arguments[0] = 7;
  a = a + 1;
  const again = arguments[0];
  return [again, b];
}
both(1, 2);
function moved(a) {
  const first = [].shift.call(arguments);
  return [first, a];
}
moved('x', 'y');
function strict(a) {
  'use strict';
  arguments[0] = 7;
  return a + 1;
}
strict(1);
function apart(a) {
  Object.freeze(arguments);
  a = 5;
  return [arguments[0], a + 1];
}
apart(1);`,
    [3, 'a + 1', /7 \+ 1 = 8.*arguments\[0\] \(key "0"\) becomes 7/, /1 \+ 1/],
    [4, 'again', /again is 8.*7 \+ 1 = 8/, /element 0 is/],
    [10, 'a', /a is "y".*shift\(\) gave "x"/, /a is "x"/],
    [16, 'a + 1', /1 \+ 1 = 2/, /7/],
    [22, 'arguments[0]', /arguments\[0\] is 1/, /5/],
    [22, 'a + 1', /5 \+ 1 = 6/, /1 \+ 1/],
  ],

  'a mixin that is applied twice hands its arguments on through both classes': [
    `class Base { constructor(v) { const d = v * 2; this.d = d; } }
const mix = (Parent) => class extends Parent {
  constructor(v) { super(v); }
};
new (mix(mix(Base)))(7);`,
    [1, 'd', /7 \* 2 = 14; v is 7.*called here: super\(7\)/, /not recorded/],
  ],

  '`this` of an object that a getter made does not come from the call around it': [
    `class Item { self = this; }
const make = (count) => {
  const item = require('other').lazy(Item).item;
  const self = item.self;
  return count + 1;
};
make(1);`,
    [4, 'self', /self is Item/, /returned 2|1 \+ 1/],
  ],

  'the object is not blamed when the calculation in `+=` fails': [
    `const mark = { a: Symbol('s') };
try { mark.a += 1; } catch {}
let none = null;
try { none.a += 1; } catch {}`,
    [2, 'mark', /^mark is \{ a: Symbol\(s\) \}/, /nothing|of 2 values/],
    [4, 'none', /^none is null/, /nothing|of 2 values/],
  ],

  'the old value of `??=` belongs to the left side': [
    `const five = 5, box = {};
let v = 1;
box.id ??= five;
v ||= five;`,
    [3, 'five', /^five is 5/, /undefined/],
    [3, 'box.id', /^box\.id is 5/],
    [4, 'v', /^v is 1/, /five/],
  ],

  'a field that the engine refuses is not said to be there': [
    `class Gives { constructor(object) { return object; } }
class Adds extends Gives { extra = 1; }
const frozen = Object.freeze({});
try { new Adds(frozen); } catch {}
const seen = frozen;`,
    [5, 'seen', /seen is \{\}/, /extra/],
  ],

  'a generator that catches an error while fields get their values does not hide who called': [
    `function* parts() { try { throw 1; } catch (e) { yield e; } }
class Whole {
  all = [...parts()];
  constructor(v) { this.v = v; }
}
new Whole(5);`,
    [4, 'v', /v is 5.*called here: new Whole\(5\)/, /not recorded/],
  ],

  'symbols with the same description are different keys': [
    `const box = {}, map = new Map(), names = [Symbol('id'), Symbol('id'), Symbol()];
const put = (key, value) => { box[key] = value; map.set(key, value); };
put(names[0], 1);
put(names[1], 2);
const first = box[names[0]];
const sizes = [Reflect.ownKeys(box).length, map.size];
delete box[names[1]];
const left = box;`,
    [5, 'first', /becomes 1/, /replaces/],
    [6, 'box', /box is \{ Symbol\(id\): 1, 2nd Symbol\(id\): 2 \}/, /replaces/],
    [6, 'map', /map is Map \{ Symbol\(id\) → 1, 2nd Symbol\(id\) → 2 \}/, /replaces/],
    [8, 'left', /left is \{ Symbol\(id\): 1 \}.*deletes 2nd Symbol\(id\)/],
  ],

  'a symbol is another key than a text that looks like it': [
    `const name = Symbol('mark'), box = { [name]: 1, last: 2 };
box['Symbol(mark)'] = 3;
const all = box;
const copy = Object.assign({}, box);
const one = copy[name];
const [first, second] = Object.keys(copy);`,
    [3, 'all', /all is \{ last: 2, "Symbol\(mark\)": 3, Symbol\(mark\): 1 \}/, /replaces/],
    [4, 'copy', /copy is \{ last: 2, "Symbol\(mark\)": 3, Symbol\(mark\): 1 \}/],
    [5, 'one', /copy\[name\] is 1/, /is 3/],
    [6, 'second', /"Symbol\(mark\)"/],
  ],

  'what a package does to its own objects': [
    `const { request, renew, rename } = require('other');
const before = request;
renew();
const after = request;
rename('/a');
rename('/b');
const last = request.part.name;
delete request[Object.getOwnPropertySymbols(request)[0]];
const end = request;`,
    [2, 'before', /before is \{ part: \{ name: "\/" \}, Symbol\(state\): \{ n: 1 \} \}/, /later/],
    [4, 'after', /after is \{ part: \{ name: "\/" \}, Symbol\(state\): \{ n: 2 \} \}.*not recorded/, /later/],
    [7, 'last', /"name" is "\/b": it was changed by code that is not recorded/],
    [9, 'end', /end is \{ part: \{ name: "\/b" \} \}/],
  ],

  'changes deep inside of an object belong to the calls that made them': [
    `const other = require('other');
const { part } = other.request;
other.rename('/c');
other.rename('/d');
other.rename('/e');
other.renew();
const { name } = part;`,
    [7, 'name', /"name" is "\/e": it was changed .* through other\.rename\('\/e'\)/, /through other\.renew/],
  ],

  'what the class of a package keeps behind symbols, and what the program does': [
    `const { Page } = require('other');
class Own { [Symbol('own')] = 1; }
const mine = Symbol('mine'), page = new Page(), own = new Own();
page[mine] = 1;
const seen = page;
page.open();
const open = page;
const other = own;`,
    [5, 'seen', /seen is Page \{ isOpen: false, Symbol\(mine\): 1 \}/],
    [7, 'open', /open is Page \{ isOpen: true, Symbol\(mine\): 1 \}/],
    [8, 'other', /other is Own \{ (\d+\w+ )?Symbol\(own\): 1 \}/],
  ],

  'a package that changes later what it got': [
    `const other = require('other');
const page = { items: [] };
other.load(page);
const seen = page.items.length;
setTimeout(() => page.items.length, 1);`,
    [4, 'seen', /later: page becomes \{ items: \[1, 2\] \} through the call in line 3/],
  ],

  'long keys that begin with the same text are different keys': [
    `const start = 'k'.repeat(5000), cache = {}, map = new Map();
const put = (key, value) => { cache[key] = value; map.set(key, value); };
put(start + 'a', 1);
put(start + 'b', 2);
put(start + 'b', 3);
const first = cache[start + 'a'] + map.get(start + 'a');
const second = cache[start + 'b'] + map.get(start + 'b');`,
    [6, 'first', /1 \+ 1 = 2/, /replaces/],
    [6, 'cache', /cache is \{ "k+…: 1, … 1 more \}.*replaces 2/, /replaces 1/],
    [6, 'map', /map is Map \{ "k+… → 1, … 1 more \}.*replaces 2/, /replaces 1/],
    [7, 'second', /3 \+ 3 = 6.*replaces 2/, /replaces 1/],
  ],

  'a condition that changes the value itself': [
    `let total = 5;
if ([1].forEach((v) => { total += v; })) total = 0;
const out = total;
const reg = { items: [], take(v) { this.items.push(v); return false; } };
if (reg.take(1)) reg.items.push(2);
const count = reg.items.length;`,
    [3, 'out', /5 \+ 1 = 6/, /total was not changed here/],
    [6, 'count', /count is 1/, /items was not changed here/],
  ],

  'a case that is reached from the one above': [
    `const list = [];
const kind = 'z';
switch (kind) {
  default:
    list.push('d');
  case 'b':
    list.push('b');
}
const count = list.length;`,
    [9, 'count', /count is 2/, /so list was not changed/],
  ],

  'clear says what is empty now': [
    `const seen = new Set([1, 2]), ages = new Map([['a', 1]]);
seen.clear();
ages.clear();
const sizes = [seen.size, ages.size];`,
    [4, 'seen.size', /the Set becomes empty/, /array/],
    [4, 'ages.size', /the Map becomes empty/, /array/],
  ],

  'a change behind an await would have come too late': [
    `const list = [], now = [], flag = false;
async function add(to) { await null; to.push(1); }
async function addNow(to) { to.push(1); await null; }
if (flag) add(list);
if (flag) addNow(now);
const counts = [list.length, now.length];`,
    [6, 'list.length', /list\.length is 0/, /so list was not changed here/],
    [6, 'now.length', /the condition is false, so now was not changed here/],
  ],

  'private names belong to their class': [
    `class Base { #id = 'base'; get baseId() { return this.#id; } }
class Child extends Base { #id = 'child'; get childId() { return this.#id; } }
const one = new Child();
const ids = [one.baseId, one.childId];
class Cart {
  #items = [];
  add(item, count) { if (count) this.#items.push(item); }
  get size() { return this.#items.length; }
}
const cart = new Cart();
cart.add('tea');
const size = cart.size;`,
    [4, 'one.baseId', /one\.baseId is "base"/, /replaces/],
    [4, 'one.childId', /one\.childId is "child"/, /replaces/],
    [4, 'one', /one is Child \{ #id: "base", #id: "child" \}/],
    [12, 'size', /so #items was not changed here/],
  ],

  'a key that begins with # is no private name': [
    `const colors = { a: 1 };
colors['#fff'] = 'white';
delete colors.a;
const names = Object.keys(colors), copy = { ...colors };`,
    [4, 'colors', /colors is \{ "#fff": "white" \}/],
    [4, 'names', /names is \["#fff"\]/],
    [4, 'copy', /copy is \{ "#fff": "white" \}/],
  ],

  'the changes that a class field did not get': [
    `class Cart {
  items = [];
  add(item, count) { if (count) this.items.push(item); }
}
const cart = new Cart();
cart.add('tea');
const size = cart.items.length;`,
    [7, 'size', /so items was not changed here/],
  ],

  'an object that is no generator': [
    `function* ids() { yield 1; }
const real = ids(), other = Object.create(ids.prototype);
const both = [real, other];`,
    [3, 'both', /\[a generator, Generator \{\}\]/],
  ],

  'a parameter that arguments replaces': [
    `const a = [1], b = [2], flag = false;
function add(list) { arguments[0] = b; list.push(1); }
if (flag) add(a);
const size = a.length;`,
    [4, 'size', /size is 1/, /so a was not changed/],
  ],

  'what a list holds when a loop goes over it': [
    `const inner = { port: 1 }, list = [2, inner], set = new Set(list);
const proxy = new Proxy(inner, {});
proxy.port = 2;
for (const x of list) void x;
proxy.port = 3;
for (const x of set) void x;
proxy.port = 4;
const [first] = list;`,
    [4, 'list', /list is \[2, \{ port: 2 \}\]/],
    [6, 'set', /set is Set \{ 2, \{ port: 3 \} \}/],
    [8, 'list', /list is \[2, \{ port: 4 \}\]/],
  ],

  'iterators are no promises': [
    `const list = [10, 20, 30], out = [];
async function main() {
  const it = list.values();
  const same = await it;
  const first = same.next().value;
  for await (const x of [list.values()]) out.push(typeof x);
  const from = await (async () => list.values())();
  const second = from.next().value;
}
main();`,
    [4, 'same', /gives an Array Iterator/, /promise|element/],
    [5, 'first', /same\.next\(\)\.value is 10/, /element/],
    [6, 'x', /x is an Array Iterator/, /element/],
    [8, 'second', /from\.next\(\)\.value is 10/, /element/],
  ],

  'an iterator that a generator passes on': [
    `const list = [1, 2, 3], it = list.values();
function* pass() { yield* it; }
const out = pass();
out.next();
const second = out.next().value;
const third = it.next().value;`,
    [5, 'second', /second is 2/, /element [02]/],
    [6, 'third', /third is 3/, /element [01]/],
  ],

  'a promise that is awaited twice': [
    `async function main() {
  const all = Promise.all([1, 2]);
  const a = await all;
  a[0] = 5;
  const again = (await all)[0];
  const settled = Promise.allSettled([1, 2]);
  const b = await settled;
  b[1] = 'x';
  b[0].value = 7;
  const c = await settled;
  const value = c[0].value;
}
main();`,
    [5, 'again', /again is 5.*a\[0\] \(key "0"\) becomes 5/],
    [11, 'value', /value is 7.*b\[0\]\.value becomes 7/],
  ],

  'elements that moved are not changed by others': [
    `const parsed = JSON.parse('{"a":1}', (key, value) => value);
const words = 'a/b/c'.split('/');
words.shift();
parsed.words = words;
' '.split('');
const one = words;
const more = 'd e'.split(' ');
more.push('f');
parsed.more = more;
' '.split('');
const two = more;`,
    [6, 'one', /one is \["b", "c"\]/, /not recorded/],
    [11, 'two', /two is \["d", "e", "f"\]/, /not recorded/],
  ],

  'a getter that replaces a value': [
    `const user = { get name() { return 1; } };
Object.defineProperty(user, 'name', { value: 4, enumerable: true, configurable: true });
Object.defineProperty(user, 'name', { get: () => 2, enumerable: true, configurable: true });
const copy = user;`,
    [4, 'copy', /copy is \{ name: \[Getter\] \}/],
  ],

  'a hole that came after the list was turned round': [
    `const list = [];
(async () => {
  const got = await null;
  for await (const x of list) if (gone > 9) break;
})().catch(() => {});
list.reverse();
const same = list;
same[5] = true;
const none = list.splice(2, 0, {});`,
    [4, 'x', /x is undefined/],
  ],

  'an element that is asked for behind the end of a list': [
    `const first = [];
let list = first.toReversed();
for (const [name, value] of new Map([['a', 1], ['b', 2]])) {
  if (list.length < 50) list.push(value);
}
const taken = list.splice(0, 2);
const missing = list[1];`,
    [7, 'missing', /list\[1\] is undefined/],
    [7, 'list', /list is \[\]/],
  ],

  '`this` in the fields of a class': [
    `class Base { size = [this.kind].length; }
class Part extends Base {
  static made = [this.name];
  static { this.count = 6; }
  n = 1;
  next = this.n + 1;
  ask = () => this.n;
}
const part = new Part();
const got = part.ask();
const { count } = Part;`,
    [1, 'this', /this is Part \{\}.*new Part\(\)/],
    [3, 'this', /this is class Part/, /not recorded/],
    [4, 'this', /this is class Part/, /not recorded/],
    [6, 'this', /this is Part \{ size: 1, n: 1 \}/, /not recorded/],
    [7, 'this', /this is Part \{ size: 1, n: 1, next: 2, ask: function ask \}/, /not recorded/],
    [11, 'count', /count is 6/],
  ],

  '`this` in the fields of a class that extends unrecorded code': [
    `const { Holder } = require('other');
class Part { a = 1; same = this; }
class Child extends Holder { constructor() { super(Part); } mark = this.part.a; }
class Bare extends Holder { mark = this.part.a; }
class Failure extends Error { status = 5; again = this.status; }
new Child(); new Bare(Part); new Failure('text');`,
    [3, 'this', /this is Child \{ part: Part \{ a: 1, same: Part \{…\} \} \}/],
    [4, 'this', /this is Bare \{ part: Part \{ a: 1, same: Part \{…\} \} \}/],
    [5, 'this', /this is Failure: text/],
  ],

  'every field of a class is there': [
    `let n = 0;
class Part {
  none;
  ask = () => 1;
  ['a' + ++n] = 0;
  ['b' + ++n] = () => n;
  static ['own' + ++n] = n;
  static { this.last = 1; }
}
const part = new Part();
const all = part;
const one = part.a1;
const own = Part.own3;
const lost = part.size;`,
    [11, 'all', /all is Part \{ none: undefined, ask: function ask, a1: 0, b2: function b2 \}/],
    [12, 'one', /a1 becomes 0/, /not recorded/],
    [13, 'own', /own is 3/, /not recorded/],
    [14, 'lost', /the object has no "size", it has "none", "ask", "a1", "b2"/],
  ],

  'the constructor of a class whose fields change something': [
    `const box = { n: 0, set value(x) { this.last = x; } };
class Counts { id = (box.n = box.n + 1); constructor(p) { this.p = p; } }
class Sets { id = (box.value = 4); constructor(p) { this.p = p; } }
class Tries {
  id = String({ toString() { try { null.x; } catch {} return 'text'; } });
  constructor(p) { this.p = p; }
}
new Counts(5); new Sets(6); new Tries(7);`,
    [2, 'p', /p is 5; called here: new Counts\(5\)/, /not recorded/],
    [3, 'p', /p is 6; called here: new Sets\(6\)/, /not recorded/],
    [6, 'p', /p is 7; called here: new Tries\(7\)/, /not recorded/],
  ],

  'what an unrecorded parent class calls': [
    `const { Parent, attempt } = require('other');
class Child extends Parent {
  begin(a, b) { try { this.sum = a + b; } catch {} }
  finish(a) { this.end = a; }
  constructor(p, q) { super(p, q); this.done = this.end; }
}
new Child(1, (x) => x);
class Plain extends Parent { finish(c) { this.end = c; } }
new Plain(2);
attempt((x) => new Child(x), 9);
attempt(function (y) { return this; }, 8);`,
    [3, 'a', /a is 1, passed in by super\(p, q\)/, /not recorded/],
    [4, 'a', /a is 1, passed in by super\(p, q\)/, /not recorded/],
    [4, 'this', /this is Child \{ n: 1, sum: 2 \}/],
    [8, 'c', /c is 2, passed in by new Plain\(2\)/],
    [10, 'x', /x is 9, passed in by attempt\(/],
    [11, 'y', /y is 8, passed in by attempt\(/, /super/],
  ],

  'the next callback after a failed `super(…)`': [
    `const { Parent, later } = require('other');
class Child extends Parent {
  constructor(p) { super(p); this.done = true; }
}
later((n) => new Child(n));
later(function (n) { return this; });`,
    [6, 'n', /n is 9, passed in by code that is not recorded/, /super/],
  ],

  'an object that is seen deep inside before it is asked for': [
    `const inner = { a: 1 }, list = [1, inner], outer = { list };
const proxy = new Proxy(inner, {});
proxy.c = 2;
const same = outer;
const copy = list;`,
    [5, 'list', /list is \[1, \{ a: 1, c: 2 \}\]/],
  ],
};

/** A package that is not recorded. */
const OTHER = `const state = Symbol('state');
exports.request = { part: { name: '/' }, [state]: { n: 1 } };
exports.renew = () => { exports.request[state] = { n: 2 }; };
exports.rename = (name) => { exports.request.part.name = name; };
exports.Page = class Page { isOpen = false; [state] = { size: 1 }; open() { this.isOpen = true; this[state].size++; } };
exports.Parent = class Parent {
  constructor(n, visit) {
    if (n > 6) throw new Error('too large');
    this.n = n;
    this.begin?.(n, 1);
    visit?.(n);
    this.finish(n);
  }
};
exports.Holder = class Holder { constructor(Part) { this.part = new Part(); } };
exports.lazy = (Item) => ({ get item() { return new Item(); } });
exports.attempt = (fn, value) => { try { return fn(value); } catch { return null; } };
const waiting = [];
exports.later = (fn) => {
  if (waiting.push(fn) === 2) setTimeout(() => waiting.forEach((one) => exports.attempt(one, 9)));
};
exports.load = async (page) => { await null; page.items = [1, 2]; };`;

const names = Object.keys(programs);
const fileOf = (name) => `p${names.indexOf(name)}.js`;
let run = null;
/** All programs run in one process. */
function recorded() {
  if (run) return run;
  const files = Object.fromEntries(names.map((name) => [fileOf(name), programs[name][0]]));
  const main = names.map((name) => `require('./${fileOf(name)}');`).join('\n');
  const folder = temporaryFolder(
    { after },
    { ...files, 'main.js': main, 'node_modules/other/index.js': OTHER },
  );
  const { status, stderr, investigation } = investigate(folder, 'node', 'main.js');
  assert.equal(status, 0, stderr);
  return (run = investigation);
}

for (const [name, [, ...asks]] of Object.entries(programs))
  test(name, () => {
    const investigation = recorded();
    const path = fileOf(name);
    const [file] = investigation.files(path);
    for (const [line, text, says, never] of asks) {
      const { summary, steps } = investigation.at(file, { path, line, column: null }, text);
      const answer = [summary, ...steps.flatMap(({ notes }) => notes)].join('; ');
      assert.match(answer, says);
      if (never) assert.doesNotMatch(answer, never);
    }
  });

/** Records a program and gives a function that lists the values of an expression on a line. */
function valuesIn(t, source) {
  const { investigation } = investigate(temporaryFolder(t, { 'main.js': source }), 'node', 'main.js');
  const [file] = investigation.files('main.js');
  return (line, text) =>
    investigation
      .values(file, { path: 'main.js', line, column: null }, text, 9)
      .values.map(({ value }) => value);
}

test('values of a failed call leave out an argument that changed on the way', (t) => {
  const source = `let from = { name: 'x' };
const swap = () => { from = { name: 'y' }; return 0; };
try { swap.nope(from, swap(), 1); } catch {}
let i = 1;
try { swap.nope(i, i++, i); } catch {}
try { swap.nope(from, i); } catch {}
const p = {};
try { p.a.b.c(); } catch {}`;
  const valuesOn = valuesIn(t, source);
  assert.throws(() => valuesOn(3, 'from'), /No value was recorded for from on line 3, which failed/);
  assert.deepEqual(valuesOn(5, 'i'), ['2']);
  assert.deepEqual([valuesOn(6, 'from'), valuesOn(6, 'i')], [['{ name: "y" }'], ['2']]);
  assert.throws(() => valuesOn(8, 'p.a.b'), /No value was recorded for p\.a\.b on line 8, which failed/);
});

test('an object that gets itself through a proxy or a setter is used before it changes', (t) => {
  const valuesOn = valuesIn(
    t,
    `const box = { n: 1 }, proxy = new Proxy(box, {});
proxy.n = box;
proxy.list = [box.n, 2];
const own = { set v(to) { this.w = to; } };
own.v = own;
box.n = 3;`,
  );
  assert.deepEqual(valuesOn(2, 'box'), ['{ n: 1 }']);
  assert.deepEqual(valuesOn(3, 'box'), ['{ n: { n: {…} } }']);
  assert.deepEqual(valuesOn(5, 'own').at(-1), '{ v: [Getter] }');
  assert.deepEqual(valuesOn(6, 'box'), ['{ n: { n: {…}, list: [2 elements] }, list: [{…}, 2] }']);
});
