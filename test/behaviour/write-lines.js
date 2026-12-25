'use strict';
const five = 5; class Thing {}; const none = null; const fz = Object.freeze({ a: 1, 0: 1 });
const p = (f) => { try { f(); } catch (e) { console.log(e.stack.split('\n')[1].match(/:(\d+:\d+)/)[1], e.message); } };
p(() => { five
  .id ??= 1; });
p(() => { Thing
  .name += 1; });
p(() => { fz
  .a++; });
p(() => { fz[
  0] -= 1; });
p(() => { ++fz
  .a; });
p(() => { fz.a
  &&= 3; });
p(() => { [fz
  .a] = [2]; });
