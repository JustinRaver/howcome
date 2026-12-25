class Symbol {}
class Object {}
const Array = 1,
  Map = 2,
  Error = 3,
  Reflect = 4,
  Proxy = 5,
  globalThis = 6,
  Function = 7,
  Promise = 8,
  String = 9,
  Set = 10,
  undefined2 = 3;
function f(undefined, ...rest) {
  const { a = 5, ...others } = { b: 2 };
  return [a, others, ...rest, undefined];
}
for (const x of f(1, 2)) console.log(x);
async function g() {
  for await (const x of [1]) {
    await x;
  }
  return `${1}`;
}
console.log(await g(), Object.name, Symbol.name);
try {
  null.x;
} catch (e) {
  console.log(e.message);
}
export { Object };
