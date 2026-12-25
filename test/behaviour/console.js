const util = require('util');
let n = 0;
const o = {
  [util.inspect.custom]() {
    return 'x' + ++n;
  },
};
console.log(o);
console.log(o, '%s', o);
console.group('g');
console.warn('in\nside', o);
console.groupEnd();
console.log();
console.error('%d items', 5);
const seen = [];
const w = process.stdout.write;
process.stdout.write = function (s, ...r) {
  seen.push(s);
  return w.call(this, s, ...r);
};
console.log('patched', n);
process.stdout.write = w;
console.log(seen, Object.keys(process.stdout).includes('write'));
const p = new Proxy([1, 2], {
  get(t, k, r) {
    console.log('get', String(k));
    return Reflect.get(t, k, r);
  },
  has(t, k) {
    console.log('has', String(k));
    return k in t;
  },
  ownKeys(t) {
    console.log('ownKeys');
    return Reflect.ownKeys(t);
  },
  getOwnPropertyDescriptor(t, k) {
    console.log('gopd', String(k));
    return Reflect.getOwnPropertyDescriptor(t, k);
  },
});
for (const x of p) {
}
const [a] = p;
const b = [...p];
Math.max(...p);
const { length, ...q } = p;
const c = { ...p };
p[0];
p.map((x) => x);
delete p[0];
p.x = 1;
p.concat([1]);
[].concat(p);
JSON.stringify(p);
Array.isArray(p);
Object.keys(p);
