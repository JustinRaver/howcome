const x = 1;
const e = new Error('no tla');
function f() {
  throw e;
}
if (x) f();
