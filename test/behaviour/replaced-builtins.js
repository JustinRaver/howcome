// A program can replace what the language offers; the recorder must have its own.
const { keys, assign, getOwnPropertyNames } = Object;
const fail = () => {
  throw new Error('replaced');
};
for (const holder of [Object, Reflect, Math, Array, ArrayBuffer, Number, JSON])
  for (const name of getOwnPropertyNames(holder))
    if (typeof holder[name] === 'function' && name !== 'prototype')
      holder[name] = fail;
const list = [3, 1, 2].map((x) => x * 2).sort();
const { a, ...rest } = { a: 1, b: { c: list }, d: new Map([[1, list]]) };
list.push(...list, a);
assign(rest, { more: new Uint8Array(2) });
rest.b.c[1]++;
class Thing {
  constructor(value) {
    this.value = value;
  }
}
const thing = new Thing(list.slice(1).concat([rest.d.get(1).length]));
const later = Promise.resolve(thing).then(({ value }) => value.join());
later.then((text) => process.stdout.write(`${text} ${keys(rest)} ${/a(b)/g.exec('ab')[1]}\n`));
