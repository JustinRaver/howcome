const t = (f) => {
  let s = String(f).replace(/^\(\) => /, '');
  try {
    console.log(s, '=> ok', f());
  } catch (e) {
    console.log(s, '=> ' + e.name + ': ' + e.message);
  }
};
const user = null,
  und = undefined,
  num = 5,
  o = {
    x: 1,
    n: null,
    u: undefined,
    f() {
      return 5;
    },
  },
  make = () => 1,
  mk0 = () => null,
  mku = () => undefined,
  mko = () => ({}),
  A = class {},
  sym = Symbol('s'),
  str = 's',
  big = 1n,
  fn = make;
const nx = { [Symbol.iterator]: 5 },
  bad = {
    [Symbol.iterator]() {
      return 5;
    },
  },
  bad2 = {
    [Symbol.iterator]() {
      return {};
    },
  },
  bad3 = {
    [Symbol.iterator]() {
      return {
        next() {
          return 1;
        },
      };
    },
  },
  nn = { [Symbol.iterator]: null };
t(() => {
  for (const x of make());
});
t(() => {
  for (const x of o.f());
});
t(() => {
  for (const x of mk0());
});
t(() => {
  for (const x of o.x + 1);
});
t(() => {
  for (const x of {});
});
t(() => {
  for (const x of true);
});
t(() => {
  for (const x of sym);
});
t(() => {
  for (const x of fn);
});
t(() => {
  for (const x of nx);
});
t(() => {
  for (const x of bad);
});
t(() => {
  for (const x of bad2);
});
t(() => {
  for (const x of bad3);
});
t(() => {
  for (const x of nn);
});
t(() => {
  for (const x of new A());
});
t(() => {
  for (const x of o?.n);
});
t(() => {
  for (const x of o['x']);
});
t(() => make(...5));
t(() => make(...user));
t(() => make(...und));
t(() => make(...o));
t(() => make(...o.x));
t(() => make(...o.n));
t(() => make(...o.u));
t(() => make(...make()));
t(() => make(...mk0()));
t(() => make(...mku()));
t(() => make(1, ...5));
t(() => make(1, ...user));
t(() => make(1, ...und));
t(() => make(...5, 1));
t(() => make(...user, 1));
t(() => make(...o, 1));
t(() => make(...o.x, 1));
t(() => make(...[1], ...5));
t(() => make(...null));
t(() => make(...undefined));
t(() => make(...{}));
t(() => make(...nx));
t(() => make(...bad));
t(() => make(...bad3));
t(() => make(...nn));
t(() => make(...fn));
t(() => make(...sym));
t(() => make(...num));
t(() => make(...true));
t(() => new A(...5));
t(() => new A(...user));
t(() => new A(...und));
t(() => new A(...o));
t(() => new A(1, ...o.x));
t(() => new A(...user, 1));
t(() => o.f(...5));
t(() => o.f(...user));
t(() => o.f(...o.n));
t(() => Math.max(...user));
t(() => Math.max(...num));
t(() => Math.max(1, ...user));
t(() => [...5]);
t(() => [...user]);
t(() => [...und]);
t(() => [...o]);
t(() => [...o.x]);
t(() => [...o.n]);
t(() => [...make()]);
t(() => [...mk0()]);
t(() => [1, ...5]);
t(() => [...nx]);
t(() => [...bad]);
t(() => [...bad3]);
t(() => [...nn]);
t(() => [...{}]);
t(() => [...null]);
t(() => {
  const [q] = 5;
});
t(() => {
  const [q] = user;
});
t(() => {
  const [q] = und;
});
t(() => {
  const [q] = o;
});
t(() => {
  const [q] = o.x;
});
t(() => {
  const [q] = o.n;
});
t(() => {
  const [q] = make();
});
t(() => {
  const [q] = mk0();
});
t(() => {
  const [q] = null;
});
t(() => {
  const [q] = undefined;
});
t(() => {
  const [q] = {};
});
t(() => {
  const [q] = { a: 1 };
});
t(() => {
  const [q] = nx;
});
t(() => {
  const [q] = bad;
});
t(() => {
  const [q] = bad2;
});
t(() => {
  const [q] = bad3;
});
t(() => {
  const [q] = nn;
});
t(() => {
  const [q] = fn;
});
t(() => {
  const [q] = sym;
});
t(() => {
  const [q] = new A();
});
t(() => {
  const [q] = o?.x;
});
t(() => {
  const [] = 5;
});
t(() => {
  let q;
  [q] = 5;
});
t(() => {
  let q;
  [q] = user;
});
t(() => {
  let q;
  [q] = o;
});
t(() => {
  let q;
  [q] = o.x;
});
t(() => {
  let q;
  [q] = make();
});
t(() => {
  let q;
  [q] = {};
});
t(() => {
  let q;
  [q] = bad;
});
t(() => {
  let q;
  [q] = nx;
});
t(() => {
  let q;
  [q] = o.n;
});
t(() => {
  let q;
  return ([q] = sym);
});
t(() => {
  let q;
  return ([q] = fn);
});
t(() => (([a]) => a)(1));
t(() => (([a]) => a)());
t(() => (([a]) => a)(null));
t(() => (([a]) => a)({}));
t(() => (([a]) => a)(o));
t(() => (([a]) => a)(new A()));
t(() => (([a]) => a)(fn));
t(() => (([a]) => a)(sym));
t(() => (([a]) => a)(true));
t(() => (([a]) => a)(1n));
t(() => (([a]) => a)(nx));
t(() => (([a]) => a)(bad));
t(() =>
  (function ([a]) {
    return a;
  })(''),
);
t(() => {
  const [[q]] = [1];
});
t(() => {
  const [[q]] = [null];
});
t(() => {
  const [[q]] = [];
});
t(() => {
  const [[q]] = [{}];
});
t(() => {
  const [q] = [1],
    [r] = 5;
});
t(() => {
  for (const [k] of [1]);
});
t(() => {
  for (const [k] of [null]);
});
t(() => {
  for (const { k } of [null]);
});
t(() => {
  for (const {
    k: { j },
  } of [{}]);
});
t(() => {
  try {
    throw 1;
  } catch ([a]) {}
});
t(() => {
  const { a } = null;
});
t(() => {
  const { a } = undefined;
});
t(() => {
  const { a, b } = user;
});
t(() => {
  const { a } = o.n;
});
t(() => {
  const { a } = mk0();
});
t(() => {
  const {} = null;
});
t(() => {
  const {} = user;
});
t(() => {
  const { ...r } = user;
});
t(() => {
  const { ...r } = null;
});
t(() => {
  const { [str]: z } = user;
});
t(() => {
  const { 'a-b': z } = user;
});
t(() => {
  const { 5: z } = user;
});
t(() => {
  const { a = 1 } = user;
});
t(() => {
  const {
    a: { b },
  } = user;
});
t(() => {
  const {
    a: [b],
  } = user;
});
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
  const {
    n: { b },
  } = o;
});
t(() => {
  const {
    n: { b, c },
  } = o;
});
t(() => {
  const {
    n: { [str]: c },
  } = o;
});
t(() => {
  const {
    n: {},
  } = o;
});
t(() => {
  const {
    n: { ...r },
  } = o;
});
t(() => {
  const {
    a: {
      b: { c },
    },
  } = { a: {} };
});
t(() => {
  const [{ b }] = [null];
});
t(() => {
  const [{ b }] = [];
});
t(() => {
  const [, { b }] = [1];
});
t(() => {
  const {
    n: { b = 2 },
  } = o;
});
t(() => {
  const {
    n: {
      b: { c },
    },
  } = o;
});
t(() => {
  const {
    n: { 'x-y': c },
  } = o;
});
t(() => {
  const {
    n: { 5: c },
  } = o;
});
t(() => {
  const {
    n: {
      b: [c],
    },
  } = o;
});
t(() => {
  let a;
  ({ a } = user);
});
t(() => {
  let a;
  ({ a } = null);
});
t(() => {
  let a;
  ({ a: o.x } = user);
});
t(() => {
  let a;
  ({ a } = o.n);
});
t(() => {
  let a;
  ({
    n: { a },
  } = o);
});
t(() => {
  let a;
  ({} = user);
});
t(() => {
  let a;
  ({ ...a } = user);
});
t(() => (({ a }) => a)());
t(() => (({ a }) => a)(null));
t(() => (({ a }) => a)(user));
t(() => (({ a: { b } }) => b)({}));
t(() => (({ a: { b } }) => b)());
t(() => (({}) => 1)());
t(() => (({ ...r }) => 1)());
t(() => (({ [str]: z }) => 1)());
t(() => (function ({ a }) {})());
t(() => (function (x, { a }) {})(1));
t(() => {
  const f = ({ a, b }) => a;
  f();
});
t(() => {
  class Q {
    constructor({ a }) {}
  }
  new Q();
});
t(() => {
  try {
    throw null;
  } catch ({ a }) {}
});
(async () => {
  const at = async (f) => {
    let s = String(f).replace(/^async /, '');
    try {
      console.log(s, '=> ok', await f());
    } catch (e) {
      console.log(s, '=> ' + e.name + ': ' + e.message);
    }
  };
  await at(async () => {
    for await (const x of 5);
  });
  await at(async () => {
    for await (const x of num);
  });
  await at(async () => {
    for await (const x of o);
  });
  await at(async () => {
    for await (const x of user);
  });
  await at(async () => {
    for await (const x of und);
  });
  await at(async () => {
    for await (const x of o.n);
  });
  await at(async () => {
    for await (const x of o.x);
  });
  await at(async () => {
    for await (const x of make());
  });
  await at(async () => {
    for await (const x of mk0());
  });
  await at(async () => {
    for await (const x of {});
  });
  await at(async () => {
    for await (const x of null);
  });
  await at(async () => {
    for await (const x of nx);
  });
  await at(async () => {
    for await (const x of bad);
  });
  await at(async () => {
    for await (const x of bad2);
  });
  await at(async () => {
    for await (const x of { [Symbol.asyncIterator]: 5 });
  });
  await at(async () => {
    for await (const x of {
      [Symbol.asyncIterator]() {
        return 5;
      },
    });
  });
  await at(async () => {
    for await (const x of {
      [Symbol.asyncIterator]() {
        return {
          next() {
            return 5;
          },
        };
      },
    });
  });
  await at(() =>
    (async function* () {
      yield* 5;
    })().next(),
  );
  await at(() =>
    (async function* () {
      yield* user;
    })().next(),
  );
  await at(() =>
    (async function* () {
      yield* und;
    })().next(),
  );
  await at(() =>
    (async function* () {
      yield* o;
    })().next(),
  );
  await at(() =>
    (async function* () {
      yield* nx;
    })().next(),
  );
  await at(() =>
    (async function* () {
      yield* bad;
    })().next(),
  );
  await at(() =>
    (async function* () {
      yield* make();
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
  await at(() =>
    (function* () {
      yield* und;
    })().next(),
  );
  await at(() =>
    (function* () {
      yield* o;
    })().next(),
  );
  await at(() =>
    (function* () {
      yield* nx;
    })().next(),
  );
  await at(() =>
    (function* () {
      yield* bad;
    })().next(),
  );
  await at(() =>
    (function* () {
      yield* make();
    })().next(),
  );
  await at(() =>
    (function* () {
      yield* {};
    })().next(),
  );
  await at(() =>
    (function* () {
      yield* fn;
    })().next(),
  );
  await at(() =>
    (function* () {
      yield* sym;
    })().next(),
  );
})();
