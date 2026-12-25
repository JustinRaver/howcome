/** Programs that repeat something small very often and then fail. An answer must not cost more for each round. */
export const SHAPES = {
  'n++': (rounds) => `
let n = 0;
for (let i = 0; i < ${rounds}; i++) n++;
if (n > 1) throw new Error('n is ' + n);`,

  'n = n + 1': (rounds) => `
let n = 0;
for (let i = 0; i < ${rounds}; i++) n = n + 1;
if (n > 1) throw new Error('n is ' + n);`,

  's += i': (rounds) => `
let s = 0;
for (let i = 0; i < ${rounds}; i++) s += i;
if (s > 1) throw new Error('s is ' + s);`,

  'list.push(i)': (rounds) => `
const list = [];
for (let i = 0; i < ${rounds}; i++) list.push(i);
if (list.length > 1) throw new Error('the last one is ' + list[list.length - 1]);`,

  'm.set(i, i)': (rounds) => `
const m = new Map();
for (let i = 0; i < ${rounds}; i++) m.set(i, i);
if (m.size > 1) throw new Error('one is ' + m.get(1));`,

  'o[i] = i': (rounds) => `
const o = {};
for (let i = 0; i < ${rounds}; i++) o[i] = i;
if (o[1] === 1) throw new Error('one is ' + o[1] + ' and none is ' + o.none);`,

  'nested loop': (rounds) => `
let n = 0;
for (let i = 0; i < ${Math.ceil(rounds / 100)}; i++) {
  for (let j = 0; j < 100; j++) n += j;
}
if (n > 1) throw new Error('n is ' + n);`,

  'for…of': (rounds) => `
const list = Array.from({ length: ${rounds} }, (_, i) => i);
let s = 0;
for (const x of list) s += x;
if (s > 1) throw new Error('s is ' + s);`,

  forEach: (rounds) => `
const list = Array(${rounds}).fill(1);
let s = 0;
list.forEach((x) => {
  s += x;
});
if (s > 1) throw new Error('s is ' + s);`,

  recursion: (rounds) => `
function sum(n) {
  if (n === 0) return 0;
  return n + sum(n - 1);
}
let s = 0;
for (let i = 0; i < ${Math.ceil(rounds / 2000)}; i++) s += sum(2000);
if (s > 1) throw new Error('s is ' + s);`,

  'stack overflow': (rounds) => `
let n = 0;
for (let i = 0; i < ${rounds}; i++) n++;
const print = (node, depth) => {
  const next = { depth, child: node };
  return print(next, depth + 1);
};
print({ n }, 0);`,

  'many calls': (rounds) => `
function add(a, b) {
  return a + b;
}
let s = 0;
for (let i = 0; i < ${rounds}; i++) s = add(s, i);
if (s > 1) throw new Error('s is ' + s);`,

  'async loop': (rounds) => `
const next = async (n) => n + 1;
async function main() {
  let n = 0;
  for (let i = 0; i < ${rounds}; i++) n = await next(n);
  if (n > 1) throw new Error('n is ' + n);
}
main();`,

  'two variables': (rounds) => `
let a = 1;
let b = 1;
for (let i = 0; i < ${rounds}; i++) {
  a = (a + b) % 1000;
  b = (a + b) % 1000;
}
if (a >= 0) throw new Error('a is ' + a + ' and b is ' + b);`,

  'an if that is false': (rounds) => `
let found = 0;
for (let i = 0; i < ${rounds}; i++) {
  if (i < 0) found = i;
}
if (found === 0) throw new Error('found is ' + found);`,

  'mutual recursion': (rounds) => `
function isEven(n) {
  if (n === 0) return true;
  return isOdd(n - 1);
}
function isOdd(n) {
  if (n === 0) return false;
  return isEven(n - 1);
}
let even = 0;
for (let i = 0; i < ${Math.ceil(rounds / 1000)}; i++) if (isEven(1000)) even++;
if (even > 0) throw new Error('even is ' + even);`,

  'a queue': (rounds) => `
const queue = [];
let s = 0;
for (let i = 0; i < ${rounds}; i++) {
  queue.push({ i });
  if (queue.length > 100) s += queue.shift().i;
}
if (s > 1) throw new Error('s is ' + s + ' and the first is ' + queue[0].i);`,

  'a cache': (rounds) => `
const cache = {};
let s = 0;
for (let i = 0; i < ${rounds}; i++) {
  const key = 'key ' + (i % ${Math.ceil(rounds / 2)});
  cache[key] ??= i;
  s += cache[key];
}
if (s > 1) throw new Error('s is ' + s);`,

  'list[i] = list[i - 1]': (rounds) => `
const list = [1];
for (let i = 1; i < ${rounds}; i++) list[i] = list[i - 1] + 1;
if (list.length > 1) throw new Error('the last is ' + list.at(-1));`,

  'many objects': (rounds) => `
let last = { items: [], next: null };
for (let i = 0; i < ${rounds}; i++) {
  last = { items: [i], next: last };
  if (i < 0) last.items.push(i);
}
if (last.items.length < 2) throw new Error('only ' + last.items.length);`,

  'a builtin that reads all': (rounds) => `
const words = {};
let size = 0;
for (let i = 0; i < ${rounds}; i++) {
  words[i % 1000] = i;
  if (i % 100 === 0) size = JSON.stringify(words).length;
}
if (size > 1) throw new Error('the size is ' + size);`,

  'a frozen object': (rounds) => `
const config = Object.freeze({ port: 1 });
for (let i = 0; i < ${rounds}; i++) Reflect.set(config, 'port', i);
for (let i = 0; i < ${rounds}; i++) {
  try {
    config.port = i;
  } catch {}
}
if (config.port === 1) throw new Error('the port is ' + config.port);`,

  'a text': (rounds) => `
let text = '';
for (let i = 0; i < ${rounds}; i++) text += i % 10;
if (text.length > 1) throw new Error('the length is ' + text.length);`,

  'a generator': (rounds) => `
function* count() {
  for (let i = 0; i < ${rounds}; i++) yield i;
}
let s = 0;
for (const i of count()) s += i;
if (s > 1) throw new Error('s is ' + s);`,

  'errors that are caught': (rounds) => `
let caught = 0;
for (let i = 0; i < ${rounds}; i++) {
  try {
    if (i >= 0) throw new Error('error ' + i);
  } catch {
    caught++;
  }
}
if (caught > 1) throw new Error('caught ' + caught);`,
};
