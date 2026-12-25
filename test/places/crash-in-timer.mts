const x: number = 1;
const e = new Error('no tla');
function f() {
  throw e;
}
setTimeout(f);
