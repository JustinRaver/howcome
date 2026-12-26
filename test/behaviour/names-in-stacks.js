// How stack traces call the functions of classes and objects, and what fails while fields get their values.
class Part {
  get size() {
    return null.x;
  }
  set size(value) {
    null.x;
  }
  #own() {
    return null.x;
  }
  own() {
    return this.#own();
  }
  static make() {
    return null.x;
  }
  each() {
    return [1].map(function named() {
      return null.x;
    });
  }
  async load() {
    await null;
    null.x;
  }
  *steps() {
    null.x;
  }
  [Symbol.iterator]() {
    null.x;
  }
  ['made' + 1]() {
    null.x;
  }
  'two\nlines'() {
    return this.own();
  }
}
const show = (run) => {
  try {
    run();
  } catch (error) {
    console.log(error.stack);
  }
};
const part = new Part();
show(() => part.size);
show(() => {
  part.size = 1;
});
show(() => part.own());
show(() => Part.make());
show(() => part.each());
show(() => [...part.steps()]);
show(() => [...part]);
show(() => part.made1());
show(() => part['two\nlines']());
const object = {
  method() {
    null.x;
  },
  arrow: () => null.x,
  get prop() {
    return null.x;
  },
  'quoted key'() {
    null.x;
  },
};
for (const key of ['method', 'arrow', 'quoted key']) show(() => object[key]());
show(() => object.prop);
show(() => {
  throw new Error('two\n    at lines (none.js:1:2)');
});

class Mapped {
  n = 1;
  all = [1].map(() => {
    return this.x.y;
  });
}
class Child extends Mapped {}
class Called {
  now = (() => this.x.y)();
}
class Direct {
  now = this.x.y;
}
class Chained {
  all = [1, 2].map((x) => x + 1).concat(null.x);
}
class Later {
  ask = () => this.x.y;
  ['ask' + 2] = () => [1].map(() => this.x.y);
}
for (const Made of [Mapped, Child, Called, Direct, Chained]) show(() => new Made());
show(() => new Later().ask());
show(() => new Later().ask2());
show(
  () =>
    class {
      static all = [1].map(() => this.x.y);
    },
);
function deep(n) {
  return n ? deep(n - 1) : new Mapped();
}
show(() => deep(20));
const boundary = (() => {
  try {
    return new (class {
      static failing = null.x;
      ['na' + 'me'] = 1;
    })();
  } catch (error) {
    return error;
  }
})();
console.log(boundary.stack);
// The limit counts when an error is made, not when somebody reads the text.
const early = [1, 2].map(() => new Error('early'));
Error.stackTraceLimit = 0;
console.log(early[0].stack);
delete Error.stackTraceLimit;
console.log(early[1].stack);
Error.stackTraceLimit = 10;

part.load().catch((error) => console.log(error.stack));
Promise.all([
  (async () => {
    await 1;
    null.x;
  })(),
]).catch((error) => console.log(error.stack));
(async () => {
  try {
    await Promise.all([part.load()]);
  } catch (error) {
    console.log(error.stack);
  }
})();
