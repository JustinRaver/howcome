const show = (e) => console.log(e.stack.split('\n').slice(1, 6).join('\n'));
(function () {
  show(new Error('a'));
})();
((a) => {
  show(new Error('b'));
})(
  1,
);
const o = { f() { show(new Error('c')); return this; } };
o
  .f()
  .f();
new (class {
  constructor() { show(new Error('d')); }
})();
[1].map(
  function named() { show(new Error('e')); });
const g = () =>
  o.f(
    1);
g(); (g)();
