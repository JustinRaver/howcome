const P = (e) =>
  e.stack
    .split('\n')
    .slice(1)
    .filter((l) => l.includes('positions.js'))
    .map((l) => /(\d+:\d+)\)?$/.exec(l)[1]);
const boom = () => {
  console.log(P(new Error())[1]);
  return boom;
};
const o = {
  boom,
  f: { boom },
  get g() {
    boom();
    return 1;
  },
  toString() {
    boom();
    return 'x';
  },
  valueOf() {
    boom();
    return 1;
  },
};
boom()();
boom();
(0, boom)();
o['boom']();
o.f.boom(1);
o.boom();
new boom2(1);
function boom2() {
  boom();
}
o.g;
1 + o;
o * 2;
`${o}
  `;
o + '';
-o;
o < 2;
boom`x`;
(true ? boom : 1)();
o?.boom();
o.boom?.();
import('fs').then(() => {});
for (const x of {
  [Symbol.iterator]() {
    boom();
    return [][Symbol.iterator]();
  },
});
const [z] = {
  [Symbol.iterator]() {
    boom();
    return [][Symbol.iterator]();
  },
};
[
  ...{
    [Symbol.iterator]() {
      boom();
      return [][Symbol.iterator]();
    },
  },
];
const { g } = o;
let q = 1;
q += o;
class A {
  constructor() {
    boom();
  }
}
class B extends A {
  constructor() {
    super();
  }
}
new B();
class C extends A {}
new C();
if (o == 1);
boom(boom());
