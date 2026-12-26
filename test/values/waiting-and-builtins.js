var log = [];
class Emitter {
  constructor() {
    this.heard = [];
  }
  on(name, heard) {
    this.heard.push([name, heard]);
    return this;
  }
  emit(name, ...values) {
    for (const [wanted, heard] of this.heard) if (wanted === name) Reflect.apply(heard, this, values);
  }
}
class Bus extends Emitter {
  seen = 0;
  static made = 0;
  constructor() {
    super();
    Bus.made++;
    this.on('ping', this.onPing.bind(this));
  }
  onPing(n) {
    this.seen += n;
    log.push('ping ' + this.seen);
  }
  #hidden(by) {
    return this.seen * by;
  }
  twice() {
    return #hidden in this ? this.#hidden(2) : 0;
  }
}
const bus = new Bus();
bus.emit('ping', 2);
bus.emit('ping', 3);
const seen = bus.seen;
const twice = bus.twice();
function* numbers(limit) {
  let n = 0;
  try {
    while (true) {
      const got = yield n++;
      if (got) n = got;
      if (n > limit) return 'end';
    }
  } finally {
    log.push('closed at ' + n);
  }
}
const it = numbers(10);
const first = it.next().value;
const second = it.next(5).value;
const third = it.next().value;
const back = it.return('stop').value;
for (const n of numbers(3)) {
  if (n === 2) break;
  log.push(n);
}
const wait = (ms, value) => new Promise((done) => setTimeout(done, ms, value));
let ticks = 0;
let timer = setInterval(() => {
  ticks += 1;
  if (ticks === 3) {
    clearInterval(timer);
    finish(ticks);
  }
}, 1);
async function finish(count) {
  const values = await Promise.all([wait(2, 'b'), wait(1, 'a'), count]);
  const settled = await Promise.allSettled([Promise.reject(new Error('no')), 1]);
  const race = await Promise.race([wait(50, 'slow'), wait(1, 'fast')]);
  let text = '';
  for await (const part of stream()) text += part;
  try {
    await Promise.any([Promise.reject(1), Promise.reject(2)]);
  } catch (error) {
    text += error.errors.length;
  } finally {
    text += '.';
  }
  const list = await Array.fromAsync(stream(), (x) => x + x);
  log.push(values.join(), settled[0].reason.message, race, text, list);
  console.log(log, seen, twice, first, second, third, back, Bus.made);
}
async function* stream() {
  yield 'x';
  await null;
  yield Promise.resolve('y');
  yield* ['z', 'w'];
}
queueMicrotask(() => {
  const at = log.length;
  log.push('micro ' + at);
});
setImmediate(() => log.push('immediate'));
const chained = Promise.resolve(1)
  .then((v) => v + 1)
  .then((v) => {
    throw new Error('v' + v);
  })
  .catch((e) => e.message)
  .finally(() => log.push('fin'));
chained.then((v) => log.push(v));
const map = new Map([
  ['a', 1],
  ['b', 2],
]);
map.forEach((value, key) => {
  map.set(key, value * 10);
});
const entries = [...map].map(([key, value]) => key + value);
const set = new Set('hello');
set.delete('l');
const size = set.size;
const grouped = Object.groupBy([1, 2, 3], (n) => (n % 2 ? 'odd' : 'even'));
const odd = grouped.odd.length;
const typed = new Uint8Array([250, 10]);
typed[0] += 10;
const wrapped = typed[0];
const view = new DataView(typed.buffer);
const word = view.getUint16(0);
const sorted = Object.entries({ b: 1, a: 2 }).sort(([p], [q]) => (p < q ? -1 : 1));
const json = JSON.parse('{"a":[1,{"b":2}]}', (key, value) => (key === 'b' ? value + 1 : value));
const b = json.a[1].b;
const frozen = Object.freeze({ p: 1 });
frozen.p = 2;
const p = frozen.p;
const weird = [10, 9, 1].sort();
const replaced = 'a-b-c'.replace(/-(\w)/g, (all, letter, at) => letter.toUpperCase() + at);
const parts = 'k=v;x=y'.split(';').map((part) => part.split('='));
const from = Object.fromEntries(parts);
const picked = (({ k, ...rest }) => ({ k, count: Object.keys(rest).length }))(from);
log.push(entries, size, odd, wrapped, word, sorted, b, p, weird, replaced, picked);
