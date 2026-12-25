const t = (f) => {
  let s = String(f).replace(/^\(\) => /, '');
  try {
    console.log(s, '=> ok', f());
  } catch (e) {
    console.log(s, '=> ' + e.name + ': ' + e.message, String(e.stack).split('\n')[0]);
  }
};
const o = {},
  a = 1,
  f = (x) => x;
t(() => ({}).foo());
t(() => ({ a: 1 }).foo());
t(() => ({ a: 1, b: 2 }).foo());
t(() => [].foo());
t(() => [1].foo());
t(() => [1, a].foo());
t(() => 'abc'.foo());
t(() => (5).foo());
t(() => `x`.foo());
t(() => (() => 1).foo());
t(() => function () {}.foo());
t(() => class {}.foo());
t(() => /x/.foo());
t(() => (a ? o : o).foo());
t(() => (o || a).foo());
t(() => (o ?? a).foo());
t(() => (a + a).foo());
t(() => (!a).foo());
t(() => (-a).foo());
t(() => (typeof a).foo());
t(() => o[a + 1]());
t(() => o['a-b']());
t(() => o[1]());
t(() => o[`x`]());
t(() => o[f(1)]());
t(() => f(o).foo());
t(() => new Date().foo());
t(() => (a, o).foo());
t(() => o.a.b());
t(() => this.foo());
t(() => o.a?.b.c() ?? o.foo());
t(() => o[Symbol.iterator]());
t(() => (o.x = 5)());
t(() => a());
t(() => a``);
t(() => o.x``);
t(() => (void 0)());
t(() => null());
t(() => (a === 1)());
t(() => (a instanceof Object)());
t(() => o[o]());
t(() => o[null]());
t(() => o[f]());
t(() => o[-1]());
t(() =>
  new (class {
    x() {
      return super.foo();
    }
  })().x(),
);
t(() => new o.X());
t(() => new o.X());
t(() => new a());
t(() => new (f(1))());
t(() => new (() => 1)());
t(() => new (async function q() {})());
t(() => new Math.max());
t(() => new parseInt('1'));
t(() => new { m() {} }.m());
t(() => new (f.bind(null))());
t(() => Reflect.construct(f, []));
t(() => Reflect.construct(Date, [], f));
t(() => {
  class Q extends f {}
});
t(() => {
  class Q
    extends {
      m() {
        return { a: 1 };
      },
    }.m {}
});
t(() =>
  structuredClone({
    m: {
      async *gen(a = {}, { b }) {
        return `${{}}`;
      },
    },
  }),
);
t(() =>
  structuredClone([
    async (x) => {
      x;
    },
  ]),
);
t(() => structuredClone((x) => x));
t(() => structuredClone(function named() {}));
t(() => structuredClone({ ['a' + 1]() {} }));
t(() => structuredClone({ get: 5, set() {} }));
t(() =>
  structuredClone(
    class Q extends Date {
      static #p = {};
    },
  ),
);
t(() => f.apply(1, 2));
t(() => f.call.call(1));
t(() => f.call.apply(1));
t(() => f.call.apply(1, []));
t(() => f.call.call.call(1));
t(() => f.call.call(f.call, 1));
t(() => f.apply.call(1));
t(() => f.apply.call(f.call, 1, []));
t(() => Reflect.apply(f.call, 1, []));
t(() => Reflect.apply(f.call, 1));
t(() => Reflect.apply(1, 2, []));
t(() => [1].map(f.call, 1));
t(() => f.apply.call(1, 2, null));
t(() => f.apply.apply(1));
t(() => f.apply.apply(1, [2, []]));
t(() => f.call.apply(f.call, [f.call, 1]));
t(() => Reflect.apply(f.apply, f.call, [1, []]));
t(() => Reflect.apply(Reflect.apply, null, [f.call, 1, []]));
t(() => f.apply.bind(1)());
t(() => [1].map(f.call.bind(f.call, 1)));
t(() => [1].forEach(f.call, 'x'));
t(() => [1].filter(f.call, {}));
t(() => [1, 2].reduce(f.call));
t(() => [2, 1].sort(f.call));
t(() => Array.from([1], f.call, true));
t(() => Object.groupBy([1], f.call));
t(() => new Set([1]).forEach(f.call, null));
t(() => JSON.parse(f));
t(() => Object.defineProperty({}, 'a', { get: 5 }));
t(() => Object.defineProperty({}, 'a', { get: f, value: 1 }));
t(() => new Proxy(1, {}));
t(() => [1].map(o));
t(() => [1].forEach({ a: 1 }));
t(() => new Map([[1, 2]]).forEach(1));
t(() => 'a'.replaceAll(/a/, ''));
t(() => [].reduce(f));
t(() => Promise.resolve().then.call(1));
t(() => new Set().union(f));
t(() => Object.groupBy([1], 5));
t(() => Array.fromAsync);
t(() => new Uint8Array(-1));
t(() => new Intl.NumberFormat('xx-invalid-locale-zzzz'));
t(() => a.b.c);
t(() => o.a.b.c);
t(() => o.a[f(1)]);
t(() => (o.a.b = 1));
t(() => delete o.a.b);
t(() => o.a.b++);
