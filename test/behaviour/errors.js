const t = (f) => {
  try {
    console.log('ok', f());
  } catch (e) {
    console.log(e.name + ': ' + e.message);
  }
};
const user = null,
  o = { x: 1, y: 2, q: 3 },
  make = () => 1,
  A = class {},
  ns = { A, make };
t(() => delete user?.name);
t(() => delete user?.a.b);
t(() => delete (o.x ? o.y : o.q));
t(() => [o, delete (o, o.x), delete o.q, o]);
t(() => new make());
t(() => new ns.make());
t(() => new o.y());
t(() => new user.x());
t(() => new (make())());
t(() => new o['y']());
t(() => {
  for (const x of 5);
});
t(() => {
  for (const x of o);
});
t(() => {
  for (const x of user);
});
t(() => {
  for (const x of o.x);
});
t(() => {
  for (const x of make());
});
t(() => structuredClone(make));
t(() => structuredClone(class Foo {}));
t(() => structuredClone({ a: () => 5 }));
t(() => {
  const {
    a: { b },
  } = {};
});
t(() => {
  const {
    a: { b },
  } = o;
});
t(() => {
  const { a } = null;
});
t(() => {
  const { a } = user;
});
t(() => {
  const { a } = user.x;
});
t(() => (({ a }) => a)());
t(() => (({ a: { b } }) => b)({}));
t(() => Math.max(...5));
t(() => Math.max(...user));
t(() => Math.max(...o));
t(() => make(...o.x));
t(() => [...5]);
t(() => [...o]);
t(() => [...user]);
t(() => [...o.zz]);
t(() => new A(...5));
t(() => [1, ...undefined]);
t(() => {
  const [q] = {};
});
t(() => {
  const [q] = o;
});
t(() => {
  const [q] = user;
});
t(() => {
  const [q] = null;
});
t(() => {
  const [q] = make();
});
t(() => (([a]) => a)(1));
t(() => {
  let q;
  [q] = o.x;
});
t(() => {
  let q;
  ({ q } = user);
});
t(() => {
  const [[q]] = [1];
});
t(() => {
  const [q] = undefined;
});
t(() => {
  class B extends user {}
  return B.name;
});
t(() => {
  class B extends o {}
});
t(() => {
  class B extends make {}
});
t(() => {
  class B extends ns.make {}
});
t(() => {
  class B extends o.zz {}
});
t(() => 1 in 5);
t(() => 'a' in user);
t(() => o instanceof 5);
t(() => o instanceof o);
t(() => o instanceof make);
t(() => 1n + 1);
t(() => +1n);
t(() => Symbol() + '');
t(() => `${Symbol('q')}`);
t(() => o.f());
t(() => o.x());
t(() => o['x']());
t(() => o[make]());
t(() => user.f());
t(() => user[o.x]);
t(() => user[make()]());
t(() => make()());
t(() => make().a.b);
t(() => make().a.b());
t(() => (void 0)());
t(() => (() => 2)()());
t(() => o.x.y.z);
t(() => o.x.y());
t(() => o?.x());
t(() => o.x?.());
t(() => o?.zz.k);
t(() => (o.zz.k = 1));
t(() => o.zz.k++);
t(() => (user.a = 1));
t(() => (user[1] = 1));
t(() => undefined.foo);
t(() => null[Symbol.iterator]);
t(() => {
  'use strict';
  Object.freeze(o).x = 5;
});
t(() => {
  'use strict';
  delete Object.freeze([1])[0];
});
t(() => {
  'use strict';
  'abc'.length = 1;
});
t(() => {
  'use strict';
  (5).x = 1;
});
t(() => {
  'use strict';
  und = 1;
});
t(() => und2);
t(() => typeof und2);
t(() => {
  zz;
  let zz = 1;
});
t(() => {
  const c = 1;
  c = 2;
});
t(() => {
  const c = 1;
  c++;
});
t(() => {
  new.target;
  return A();
});
t(() => {
  class Q {
    #p;
    static t(x) {
      return x.#p;
    }
  }
  Q.t({});
});
t(() => {
  class Q {
    #p;
    static t(x) {
      x.#p = 1;
    }
  }
  Q.t({});
});
t(() => {
  class Q {
    #p() {}
    static t(x) {
      x.#p();
    }
  }
  Q.t({});
});
t(() => {
  class Q {
    get #p() {
      return 1;
    }
    static t(x) {
      x.#p = 1;
    }
  }
  Q.t(new Q());
});
t(() => {
  class Q extends A {
    constructor() {}
  }
  new Q();
});
t(() => {
  class Q extends A {
    constructor() {
      super();
      super();
    }
  }
  new Q();
});
t(() => {
  class Q extends A {
    constructor() {
      return 1;
    }
  }
  new Q();
});
t(() => [].reduce((a, b) => a));
t(() => [1].map(5));
t(() => [1].map(o));
t(() => [3, 1].sort(5));
t(() => new Map([1]));
t(() => new Map(5));
t(() => new Set(5));
t(() => Object.fromEntries([1]));
t(() => Object.fromEntries(5));
t(() => new Promise());
t(() => Promise());
t(() => Promise.resolve.call(1));
t(() => JSON.parse('{a'));
t(() => {
  const c = {};
  c.c = c;
  JSON.stringify(c);
});
t(() => 'a'.repeat(-1));
t(() => new Array(-1));
t(() => (1).toFixed(200));
t(() => null ?? user.a);
t(() => Object.defineProperty(1, 'a', {}));
t(() => Object.defineProperty({}, 'a', 5));
t(() => Object.setPrototypeOf({}, 5));
t(() => Reflect.construct(make, []));
t(() => Reflect.ownKeys(5));
t(() => Object.create(5));
t(() => [].concat.call(null));
t(() => Array.from({ length: -1 }).length);
t(() => Array.from(5).length);
t(() => Array.from(null));
t(() => Array.from([1], 5));
t(() => new WeakMap([[1, 2]]));
t(() => new WeakSet().add(1));
t(() => Symbol.keyFor('a'));
t(() => new Symbol());
t(() => BigInt(1.5));
t(() => 'x'.at(Symbol()));
t(() => [...{ [Symbol.iterator]: 5 }]);
t(() => [
  ...{
    [Symbol.iterator]() {
      return 5;
    },
  },
]);
t(() => [
  ...{
    [Symbol.iterator]() {
      return {
        next() {
          return 1;
        },
      };
    },
  },
]);
t(() => {
  for (const x of {
    [Symbol.iterator]() {
      return {};
    },
  });
});
t(() => eval('1+'));
t(() => new Function('return 5 5'));
t(() => encodeURI('\ud800'));
t(() => new RegExp('('));
t(() => Object.assign(null));
t(() => Object.keys(null));
t(() => Object.entries());
t(() => Function.prototype.toString.call(5));
t(() =>
  (function () {
    'use strict';
    return this.x;
  })(),
);
t(() => o.x.toFixed(300));
t(() => [].at.call(null));
t(
  () =>
    new (class {
      constructor() {
        this.a.b;
      }
    })(),
);
t(
  () =>
    new (class {
      a = this.b.c;
    })(),
);
console.log(
  class B extends A {},
  class C {},
  make,
  function f() {},
  async () => {},
  [class D extends A {}],
  A,
  {
    m() {},
    get g() {
      return 1;
    },
  },
);
(async () => {
  const at = async (f) => {
    try {
      console.log('ok', await f());
    } catch (e) {
      console.log(e.name + ': ' + e.message);
    }
  };
  await at(async () => {
    for await (const x of 5);
  });
  await at(async () => {
    for await (const x of o);
  });
  await at(async () => {
    for await (const x of user);
  });
  await at(async () => {
    await user.x;
  });
  await at(async () => {
    const { a } = await null;
  });
  await at(async () => {
    (await user)();
  });
  await at(async () => {
    (await o).f();
  });
  await at(
    (async function* () {
      yield* 5;
    })().next.bind(null),
  );
  await at(() =>
    (async function* () {
      yield* 5;
    })().next(),
  );
  await at(() =>
    (function* () {
      yield* 5;
    })().next(),
  );
  await at(() =>
    (function* () {
      yield* user;
    })().next(),
  );
  await at(() => Promise.any([]));
  await at(() => Promise.all(5));
  await at(() => Promise.all([Promise.reject(new Error('no'))]));
  await at(() => Promise.race());
  await at(async () => {
    const [a] = await o;
  });
  await at(() =>
    import('./nope.js').catch((e) => {
      throw new Error(e.code);
    }),
  );
})();
