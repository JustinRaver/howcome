var total = 0;
var i = 0;
while (i < 4) {
  i++;
  if (i === 2) continue;
  total += i;
}
do {
  total--;
  i -= 1;
} while (i > 1 && total);
function legacy(a, b) {
  var before = arguments.length;
  arguments[0] = 7;
  a = a + 1;
  var again = arguments[0];
  b = 'changed';
  var rest = Array.prototype.slice.call(arguments, 1);
  return [a, again, rest, before];
}
var old = legacy(1, 2, 3);
function strict(a) {
  'use strict';
  arguments[0] = 9;
  a = a * 2;
  return [a, arguments[0], arguments.length];
}
var news = strict(4, 5);
function Old(name) {
  if (!new.target) return new Old(name);
  this.name = name;
  this.kind = new.target === Old;
}
Old.prototype.greet = function (other) {
  return this.name + ' and ' + other;
};
var made = Old('ann');
var greeting = made.greet('bob');
function Child(name) {
  Old.call(this, name);
  this.child = true;
}
Child.prototype = Object.create(Old.prototype, { constructor: { value: Child, writable: true } });
Child.prototype.greet = function () {
  var base = Old.prototype.greet.call(this, 'child');
  return base + '!';
};
var child = new Child('kid');
var hello = child.greet();
var hoisted = later(3);
function later(n) {
  return n * inner();
  function inner() {
    return 5;
  }
}
outer: for (var x = 0; x < 3; x++) {
  for (var y = 0; y < 3; y++) {
    if (y === 1) continue outer;
    if (x === 2) break outer;
    total += x * 10 + y;
  }
}
function ends(n) {
  try {
    if (n === 1) return n + 1;
    if (n === 2) throw new RangeError('two');
    n += 10;
  } catch (error) {
    n = error.message.length;
    return n;
  } finally {
    n = n * 2;
    total += n;
  }
  return n;
}
var results = [ends(1), ends(2), ends(3)];
function overrides() {
  try {
    return 'first';
  } finally {
    return 'second';
  }
}
var over = overrides();
switch (total % 3) {
  case 0:
    total += 1;
  case 1:
    total += 2;
    break;
  default:
    total += 3;
}
var closures = [];
for (var k = 0; k < 3; k++)
  closures.push(function () {
    return k;
  });
var shared = closures.map((f) => f());
let own = [];
for (let m = 0; m < 3; m++) own.push(() => m++ + m);
var separate = own.map((f) => f() + f());
var swap = [1, 2];
[swap[0], swap[1]] = [swap[1], swap[0]];
var { a: { b: deep = 5 } = {}, ...others } = { c: 1, d: 2 };
var text = `sum ${total + deep} of ${others.c}`;
var comma = (total++, total * 2);
var nothing = void 0 ?? 'default';
var chain = made?.greet?.('x').length;
var none = made.missing?.greet('x').length;
var big = 10n ** 20n;
var bits = (total << 2) ^ 5;
var tag = ((strings, ...values) => strings.raw.join('|') + values.join())`a${1}b\n${total}`;
var counter = {
  n: 0,
  get next() {
    return ++this.n;
  },
  set next(v) {
    this.n = v * 2;
  },
};
counter.next = 5;
var one = counter.next;
counter.next += 1;
var two = counter.next;
var keyed = {
  ['k' + one]: one,
  [Symbol.iterator]: function* () {
    yield* [1, 2];
    yield one;
  },
};
var spread = [...keyed, ...'hé'];
var sum = Math.max(...spread.filter(Number));
delete keyed['k' + one];
var gone = 'k11' in keyed;
var inst = made instanceof Old;
var kinds = [typeof nope, typeof null, typeof made];
var re = /(\d+)-(?<word>\w+)/.exec('x 12-ab');
var { word } = re.groups;
var date = new Date(86400000).toISOString().slice(0, 10);
total ||= 5;
nothing &&= nothing + '!';
var sparse = [, 1, , 2];
var holes = sparse.length;
var last = sparse.at(-1);
sparse.length = 2;
var reversed = [3, 1, 2].sort((p, q) => q - p).reverse();
var iife = function (p) {
  return p + this.length;
}.call([1, 2], 3);
var recursive = (function fact(n) {
  return n < 2 ? 1 : fact(n - 1) * n;
})(5);
console.log(
  total,
  old,
  news,
  hello,
  hoisted,
  results,
  over,
  shared,
  separate,
  swap,
  text,
  comma,
  chain,
  none,
  big,
  bits,
  tag,
  one,
  two,
  spread,
  sum,
  gone,
  inst,
  kinds,
  word,
  date,
  holes,
  last,
  reversed,
  iife,
  recursive,
  greeting,
);
var mark = { a: Symbol('s'), n: 1n };
var by = 1;
var key = 'n';
var failures = 0;
try {
  mark.a += by;
} catch (error) {
  failures++;
}
try {
  mark[key] *= by;
} catch (error) {
  failures++;
}
