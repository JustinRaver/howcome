// The names and values of fields, and how often and when their names are calculated.
let calls = 0;
const sign = Symbol('sign');
const key = { toString: () => `made${++calls}` };
class Part {
  static one = new Part();
  plain = 1;
  none;
  'quoted key' = 2;
  3 = 'three';
  [sign] = () => this.plain;
  [key] = function () {
    return this.plain;
  };
  ['a' + 1] = class {
    static size = 3;
  };
  ['b' + 1];
  arrow = () => this.plain;
  #hidden = () => 5;
  async = async () => 1;
  static ['s' + 1] = () => this.one;
  static named = this.name;
  static ['name' + 2] = 5;
  static {
    this.block = [1].map(() => this.named);
  }
  look() {
    return [this.#hidden.name, this.#hidden()];
  }
}
const part = new Part();
console.log(part, Part.one, Part.block, Part.s1.name, Part.s1() === Part.one, calls);
for (const name of Reflect.ownKeys(part)) {
  const value = part[name];
  const isFunction = typeof value === 'function';
  console.log(name, isFunction ? [value.name, Object.getOwnPropertyNames(value).join()] : value);
}
console.log(part.look(), part[sign](), part.made1(), part.a1.size, part.a1.name);

// Each class from the same source has its own names.
const classes = [1, 2, 3].map(
  (i) =>
    class {
      ['k' + i] = () => i;
      static id = i;
    },
);
for (const one of classes) {
  const made = new one();
  console.log(Object.keys(made), made['k' + one.id](), made['k' + one.id].name);
}
const mixin = (Base, name) =>
  class extends Base {
    [name] = this.id;
    [name + 'f'] = () => this.id;
  };
class Root {
  id = 7;
}
const Both = mixin(mixin(Root, 'x'), 'y');
const both = new Both();
console.log(both, both.xf(), both.yf.name);
console.log(new Both(), Reflect.construct(Both, [], class Other extends Both {}));
const other = Reflect.construct(Part, [], Object);
console.log(Object.getPrototypeOf(other) === Object.prototype, Object.keys(other).join());

// Classes whose names are calculated at the same time.
const slowly = async (name) => {
  const Slow = class {
    [name + (await 1)] = () => name;
    static [name + (await 2)] = () => name;
    [name + (await 3)] = () => name;
  };
  const made = new Slow();
  console.log(
    Object.keys(made).map((key) => [key, made[key].name]),
    Slow[name + 2].name,
  );
};
slowly('one');
slowly('two');
const twice = (Base, name) =>
  class extends Base {
    static ['of' + name] = () => name;
    [name] = () => name;
    ['last' + name] = [name];
  };
const Twice = twice(twice(Object, 'a'), 'b');
for (const made of [new Twice(), new Twice()]) console.log(made, made.a.name, made.b(), Twice.ofa.name);

const inLoops = [];
for (const name of ['a', 'b']) inLoops.push(class { [name] = () => name; static [name + 's'] = () => name; });
let round = 0;
while (round < 2) {
  const name = 'w' + round++;
  class Sized extends (round === 1 ? Map : inLoops[0]) {
    [name] = () => name;
    constructor() {
      super();
      this.own = name;
    }
  }
  inLoops.push(Sized);
}
do {
  class Again extends inLoops[1] {
    ['d' + round] = () => round;
  }
  inLoops.push(Again);
} while (round++ < 3);
for (const Made of inLoops) {
  const made = new Made();
  for (const key of Object.keys(made)) console.log(key, made[key].name, Object.keys(Made));
}

// The names belong to the class, also when the parent gives another object.
class Gives {
  constructor(object) {
    return object;
  }
}
const [First, Second] = ['first', 'second'].map((name) => twice(Gives, name));
const given = new First({});
console.log(given.first.name, given, Second.ofsecond.name);
try {
  new First(Object.freeze({}));
} catch (error) {
  console.log(error.message);
}

// A class whose names fail leaves nothing behind.
try {
  class Fails {
    ['ok'] = 1;
    [(() => {
      throw new Error('no name');
    })()] = 2;
  }
} catch (error) {
  console.log(error.message);
}
class Nested {
  [new (class {
    ['in' + 1] = 'inner';
  })().in1] = 6;
  ['second'] = 7;
}
console.log(new Nested(), String(Nested));

// What runs while the fields get their values belongs to nobody but them.
const log = [];
class Watched {
  first = log.push(new.target === undefined, this.constructor.name);
  second = (log.count = log.length);
  third = (() => {
    try {
      this.missing.name;
    } catch (error) {
      return error.message;
    }
  })();
  constructor(p) {
    this.p = p;
  }
}
console.log(new Watched(5), log);
try {
  class Broken {
    a = this.b.c;
  }
  new Broken();
} catch (error) {
  console.log(error.message);
}
