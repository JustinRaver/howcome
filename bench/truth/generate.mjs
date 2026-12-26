// Random programs for the truth check: objects, arrays, collections, iterators, classes, text and builtins.

/** A small generator of random numbers that gives the same sequence for the same seed everywhere. */
export function randomFrom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const KEYS = ['a', 'b', 'c', 'id', 'name', 'port'];
const WORDS = ['x', 'eu', 'k=v', 'a,b,c', 'Hello', '', '12', 'z y'];

/**
 * A program as a list of lines. `probes` are expressions whose value can be looked at before and after the line
 * without any effect; `names` are the variables that exist after it.
 */
export function generate(seed) {
  let random = randomFrom(seed);
  const int = (n) => Math.floor(random() * n);
  const pick = (list) => list[int(list.length)];
  const chance = (p) => random() < p;

  const lines = [];
  let scope = [];
  let count = 0;
  const fresh = (prefix) => `${prefix}${++count}`;
  const ofType = (...types) => scope.filter((v) => types.includes(v.type));
  const some = (...types) => {
    const known = ofType(...types);
    return known.length ? pick(known).name : null;
  };
  const mutable = (...types) => {
    const known = scope.filter((v) => types.includes(v.type) && !v.frozen);
    return known.length ? pick(known).name : null;
  };
  const add = (name, type, more = {}) => scope.push({ name, type, ...more });
  const line = (code, probes = []) => lines.push({ code, probes, names: scope.map((v) => v.name) });

  /** A line that adds variables, which its own code cannot use yet. */
  const declare = (variables, code, probes = []) => {
    for (const [name, type, more] of variables) add(name, type, more);
    line(code, probes);
  };

  // Expressions

  const number = () => pick([String(int(9)), String(int(9)), '-1', '0.5', '300', 'NaN', '-0']);
  const text = () => JSON.stringify(pick(WORDS));
  const primitive = () =>
    pick([number, number, text, text, () => pick(['true', 'false', 'null', 'undefined'])])();
  const numeric = () => some('number') ?? number();
  const value = (depth = 0) => {
    const kind = random();
    if (kind < 0.45) return primitive();
    if (kind < 0.75 && scope.length) return pick(scope).name;
    if (depth > 1) return primitive();
    if (kind < 0.87) return array(depth + 1);
    return object(depth + 1);
  };
  function array(depth = 0) {
    const parts = Array.from({ length: int(4) }, () => {
      const kind = random();
      const spreadable = some('array', 'set', 'map', 'text', 'bytes');
      if (kind < 0.12) return '';
      if (kind < 0.3 && spreadable) return `...${spreadable}`;
      if (kind < 0.36) return `...${parsed('array')}`;
      return value(depth);
    });
    return `[${parts.join(', ')}${parts.at(-1) === '' ? ',' : ''}]`;
  }
  function object(depth = 0) {
    const parts = Array.from({ length: int(4) }, () => {
      const kind = random();
      const from = some('object', 'array', 'instance');
      if (kind < 0.25 && from) return `...${from}`;
      if (kind < 0.33) return `...${parsed('object')}`;
      if (kind < 0.4) return `get ${pick(KEYS)}() { return ${primitive()}; }`;
      if (kind < 0.48) return `[${text()} + ${int(3)}]: ${value(depth)}`;
      return `${pick(KEYS)}: ${value(depth)}`;
    });
    return `{ ${parts.join(', ')} }`;
  }
  const json = (depth) => {
    const kind = depth > 2 ? 0 : random();
    if (kind < 0.55) return pick([int(20), pick(WORDS), true, null]);
    if (kind < 0.75) return Array.from({ length: int(4) }, () => json(depth + 1));
    return Object.fromEntries(Array.from({ length: int(4) }, () => [pick(KEYS), json(depth + 1)]));
  };
  function parsed(type) {
    const data =
      type === 'array'
        ? Array.from({ length: 1 + int(3) }, () => json(1))
        : Object.fromEntries(Array.from({ length: 1 + int(3) }, () => [pick(KEYS), json(1)]));
    return `JSON.parse(${JSON.stringify(JSON.stringify(data))})`;
  }
  const compare = () =>
    pick([
      '',
      '(p, q) => (p < q ? -1 : 1)',
      '(p, q) => String(p).localeCompare(String(q))',
      '(p, q) => Number(q) - Number(p)',
      '() => 0',
    ]);

  // Statements

  const define = (prefix, type, code, more) => {
    const name = fresh(prefix);
    declare([[name, type, more]], `${chance(0.6) ? 'const' : 'let'} ${name} = ${code};`);
    return name;
  };

  const make = {
    number: () => define('n', 'number', `${numeric()} ${pick(['+', '-', '*', '%'])} ${numeric()}`),
    text: () => define('t', 'text', `${pick([text(), some('text') ?? text()])} + ${primitive()}`),
    template: () => define('t', 'text', `\`\${${numeric()}}-\${${text()}}\``),
    array: () => define('l', 'array', array()),
    object: () => define('o', 'object', object()),
    parsedObject: () => define('o', 'object', parsed('object')),
    parsedArray: () => define('l', 'array', parsed('array')),
    split: () => define('l', 'array', `${some('text') ?? text()}.split(${pick(['","', '"="', '""'])})`),
    set: () =>
      define(
        's',
        'set',
        `new Set(${pick([array(), some('array', 'text', 'set') ?? '', '', parsed('array')])})`,
      ),
    map: () => {
      const pairs = Array.from({ length: int(4) }, () => `[${value(1)}, ${value(1)}]`).join(', ');
      const from = some('map');
      const entries = some('object');
      define(
        'm',
        'map',
        pick([
          `new Map([${pairs}])`,
          `new Map([${pairs}])`,
          from ? `new Map(${from})` : 'new Map()',
          entries ? `new Map(Object.entries(${entries}))` : 'new Map()',
        ]),
      );
    },
    bytes: () =>
      define(
        'u',
        'bytes',
        pick([
          `new Uint8Array(${1 + int(4)})`,
          `Uint8Array.of(${int(300)}, ${int(9)})`,
          `new Float64Array([1.5, ${number()}])`,
        ]),
      ),
    date: () => define('d', 'date', `new Date(${int(1e9) * 1000})`),
    alias: () => {
      if (!scope.length) return;
      const from = pick(scope);
      const name = fresh('v');
      declare([[name, from.type, { frozen: from.frozen }]], `const ${name} = ${from.name};`);
    },
    literal: () => {
      const name = fresh('c');
      declare([[name, 'number']], `const ${name} = ${number()};`);
    },
    copyArray: () => {
      const from = some('array');
      if (!from) return;
      const code = pick([
        `${from}.slice(${int(3)})`,
        `[].concat(${from}, ${value(1)})`,
        `${from}.map((x, i) => (i % 2 ? x : ${value(1)}))`,
        `${from}.map((x) => x)`,
        `${from}.filter((x, i) => i % 2 === 0)`,
        `${from}.filter(Boolean)`,
        `${from}.toSorted(${compare()})`,
        `${from}.toReversed()`,
        `${from}.flat()`,
        `${from}.flatMap((x) => [x, ${int(9)}])`,
        `Array.from(${from})`,
        `Array.from(${from}, (x, i) => i)`,
        `${from}.toSpliced(${int(3)}, 1, ${value(1)})`,
        `[...${from}.entries()].map(([i, x]) => x)`,
        `structuredClone(JSON.parse(JSON.stringify(${from})))`,
      ]);
      define('l', 'array', code);
    },
    copyObject: () => {
      const from = some('object', 'instance', 'array');
      if (!from) return;
      const code = pick([
        `Object.assign({}, ${from})`,
        `Object.assign({ a: 1, b: 2 }, ${from}, ${some('object') ?? '{}'})`,
        `Object.fromEntries(Object.entries(${from}))`,
        `{ ...${from}, ${pick(KEYS)}: ${value(1)} }`,
        `structuredClone(JSON.parse(JSON.stringify(${from})))`,
      ]);
      define('o', 'object', code);
    },
    fromObject: () => {
      const from = some('object', 'instance');
      if (from) define('l', 'array', `Object.${pick(['keys', 'values', 'entries'])}(${from})`);
    },
    fromCollection: () => {
      const map = some('map');
      const set = some('set');
      if (map)
        define(
          'l',
          'array',
          pick([`[...${map}.keys()]`, `[...${map}.values()]`, `[...${map}]`, `Array.from(${map})`]),
        );
      if (set)
        define('l', 'array', pick([`[...${set}]`, `Array.from(${set}, (x) => x)`, `[...${set}.entries()]`]));
    },
    rest: () => {
      const from = some('object', 'instance');
      if (!from) return;
      const key = pick(KEYS);
      const taken = fresh('v');
      const rest = fresh('o');
      declare(
        [
          [taken, 'any'],
          [rest, 'object'],
        ],
        `const { ${key}: ${taken}, ...${rest} } = ${from};`,
      );
    },
    pattern: () => {
      const from = some('array', 'set', 'map', 'text');
      if (!from) return;
      const first = fresh('v');
      const second = fresh('v');
      const rest = fresh('l');
      declare(
        [
          [first, 'any'],
          [second, 'any'],
          [rest, 'array'],
        ],
        `const [${first}, ${second} = ${value(1)}, ...${rest}] = ${from};`,
      );
    },
    instance: () => {
      const cls = some('class');
      if (cls) define('i', 'instance', `new ${cls}(${value(1)}, ${numeric()})`);
    },
    class: () => {
      const name = fresh('C');
      const [field, other] = [pick(KEYS), pick(KEYS)];
      line(
        `class ${name} { ${field} = ${primitive()}; static made = 0; constructor(p, q) { this.${other} = p; this.q = q; ${name}.made++; } get twice() { return this.q * 2; } set twice(v) { this.q = v / 2; } bump(by) { this.q += by; return this; } }`,
      );
      add(name, 'class');
    },
    subclass: () => {
      const base = some('class');
      if (!base) return;
      const name = fresh('C');
      declare(
        [[name, 'class']],
        `class ${name} extends ${base} { extra = [${primitive()}]; constructor(p, q) { super(q, p); this.z = p; } }`,
      );
    },
    subarray: () => define('l', 'array', `new (class extends Array {})(${int(9)}, ${text()})`),
  };

  Object.assign(make, {
    proxy: () => {
      const from = some('object');
      if (!from) return;
      const handler = pick(['{}', `{ get(of, key) { return key in of ? of[key] : ${int(9)}; } }`]);
      // Its type is one that no statement looks into, because that would run the handler.
      declare([[fresh('y'), 'proxy']], `const y${count} = new Proxy(${from}, ${handler});`);
    },
    grouped: () => {
      const from = some('array');
      if (from) define('o', 'object', `Object.groupBy(${from}, (x) => typeof x)`);
      if (from) define('m', 'map', `Map.groupBy(${from}, (x, i) => i % 2)`);
    },
    revived: () =>
      define('o', 'object', `JSON.parse('{"a":[1,{"b":2}],"c":"d"}', (key, x) => (x === 2 ? [x] : x))`),
    nested: () =>
      define('o', 'object', `{ ${pick(KEYS)}: { ${pick(KEYS)}: { b: ${value(1)}, id: [${value(1)}] } } }`),
    steps: () => {
      const from = some('array', 'set', 'map');
      if (!from) return;
      const steps = fresh('y');
      const [first, second] = [fresh('v'), fresh('o')];
      const method = pick(['values', 'entries', 'keys']);
      declare([[steps, 'proxy']], `const ${steps} = ${from}.${method}();`);
      declare([[first, 'any']], `const ${first} = ${steps}.next().value;`);
      if (chance(0.5)) change.push();
      if (chance(0.5)) change.map();
      declare([[second, 'object']], `const ${second} = ${steps}.next();`);
    },
    shared: () => {
      const from = some('bytes');
      if (from) define('u', 'bytes', pick([`new Uint8Array(${from}.buffer)`, `${from}.subarray(1)`]));
    },
  });

  const change = {
    deep: () => {
      const target = some('object', 'instance');
      if (!target) return;
      const path = `${target}?.${pick(KEYS)}?.${pick(KEYS)}`;
      const inner = fresh('v');
      declare([[inner, 'any']], `const ${inner} = ${path};`);
      line(`if (${inner} && typeof ${inner} === 'object') ${inner}.${pick(KEYS)} = ${value(1)};`);
    },
    throughProxy: () => {
      const proxy = scope.filter(
        (v) => v.type === 'proxy' && lines.some((l) => l.code.startsWith(`const ${v.name} = new Proxy`)),
      );
      if (proxy.length) line(`${pick(proxy).name}.${pick(KEYS)} = ${value(1)};`);
    },
    private: () => {
      const name = fresh('C');
      declare(
        [[name, 'class']],
        `class ${name} { #n = ${primitive()}; id = ${int(5)}; constructor(p) { this.set(p); } set(p) { this.#n = p; this.id++; } get a() { return this.#n; } bump() { this.b = this.#n; return this; } }`,
      );
    },
    push: () => {
      const list = mutable('array');
      if (list)
        line(`${list}.${pick(['push', 'unshift'])}(${value(1)}${chance(0.3) ? `, ${value(1)}` : ''});`);
    },
    take: () => {
      const list = mutable('array');
      if (!list) return;
      const name = fresh('v');
      declare(
        [[name, 'any']],
        `const ${name} = ${list}.${pick(['pop()', 'shift()', `at(-${1 + int(2)})`, `at(${int(3)})`])};`,
      );
    },
    splice: () => {
      const list = mutable('array');
      if (!list) return;
      define('l', 'array', `${list}.splice(${int(4) - 1}, ${int(3)}${chance(0.5) ? `, ${value(1)}` : ''})`);
    },
    reorder: () => {
      const list = mutable('array');
      if (!list) return;
      line(
        `${list}.${pick([`sort(${compare()})`, 'reverse()', `fill(${value(1)}, ${int(3)}, ${1 + int(4)})`, `copyWithin(0, ${int(3)})`])};`,
      );
    },
    element: () => {
      const list = mutable('array', 'bytes');
      if (list) line(`${list}[${int(6)}] = ${value(1)};`);
    },
    length: () => {
      const list = mutable('array');
      if (list) line(`${list}.length = ${int(5)};`);
    },
    property: () => {
      const target = some('object', 'instance');
      if (target) line(`${target}.${pick(KEYS)} = ${value(1)};`);
    },
    computed: () => {
      const target = some('object', 'instance', 'array');
      if (target) line(`${target}[${pick([text(), String(int(4)), '"q"'])}] = ${value(1)};`);
    },
    nested: () => {
      const target = some('object', 'instance');
      if (!target) return;
      const key = pick(KEYS);
      line(
        `if (typeof ${target}.${key} === 'object' && ${target}.${key}) ${target}.${key}.${pick(KEYS)} = ${primitive()};`,
      );
    },
    step: () => {
      const target = some('object', 'instance');
      if (target) line(`${target}.${pick(KEYS)}${pick(['++', ' += 1', ' ??= 5', ' ||= "or"', ' &&= 0'])};`);
    },
    // Often the calculation fails, but not the access to the object.
    compound: () => {
      const target = some('object', 'instance');
      if (!target) return;
      const key = pick([`.${pick(KEYS)}`, `['${pick(KEYS)}']`]);
      const operator = pick(['+=', '-=', '*=', '**=', '??=', '||=']);
      line(`${target}${key} ${operator} ${pick([numeric(), value(1), '1n', '1n'])};`);
    },
    delete: () => {
      const target = mutable('object', 'instance', 'array');
      if (target) line(`delete ${target}${pick([`.${pick(KEYS)}`, `[${int(4)}]`])};`);
    },
    freeze: () => {
      const known = scope.filter((v) => v.type === 'object');
      if (!known.length) return;
      line(`Object.${pick(['freeze', 'seal', 'preventExtensions'])}(${pick(known).name});`);
    },
    defineProperty: () => {
      const target = mutable('object');
      if (!target) return;
      const how = pick([
        `value: ${value(1)}, enumerable: true, configurable: true, writable: ${chance(0.5)}`,
        `get: () => ${primitive()}, enumerable: true, configurable: true`,
      ]);
      line(
        `if (Object.isExtensible(${target})) try { Object.defineProperty(${target}, '${pick(KEYS)}', { ${how} }); } catch {}`,
      );
    },
    reflect: () => {
      const target = some('object', 'instance');
      if (!target) return;
      line(
        pick([
          `Reflect.deleteProperty(${target}, '${pick(KEYS)}');`,
          `Reflect.set(${target}, '${pick(KEYS)}', ${value(1)});`,
        ]),
      );
    },
    assign: () => {
      const target = some('object', 'instance');
      const from = some('object', 'instance');
      if (target) line(`try { Object.assign(${target}, ${from}, ${object(1)}); } catch {}`);
    },
    setter: () => {
      const target = some('instance');
      if (target) line(`${target}.twice = ${numeric()};`);
    },
    method: () => {
      const target = some('instance');
      if (target) line(`${target}.bump(${numeric()});`);
    },
    set: () => {
      const set = some('set');
      if (set) line(`${set}.${pick(['add', 'add', 'delete'])}(${value(1)});`);
    },
    map: () => {
      const map = some('map');
      if (map)
        line(
          pick([
            `${map}.set(${value(1)}, ${value(1)});`,
            `${map}.set(${value(1)}, ${value(1)});`,
            `${map}.delete(${value(1)});`,
          ]),
        );
    },
    clear: () => {
      const target = some('map', 'set');
      if (target && chance(0.3)) line(`${target}.clear();`);
    },
    bytes: () => {
      const bytes = some('bytes');
      if (bytes)
        line(
          `${bytes}.${pick([`set([${int(300)}], 0)`, `fill(${number()})`, 'reverse()', 'sort()', `subarray(1).fill(${int(9)})`])};`,
        );
    },
    date: () => {
      const date = some('date');
      if (date) line(`${date}.${pick(['setMonth', 'setFullYear', 'setHours', 'setTime'])}(${int(20)});`);
    },
    regexp: () => {
      const name = fresh('r');
      const pattern = `/${pick(['a', '[a-z]', '\\\\w+', 'l'])}/${pick(['', 'g', 'y'])}`.replace('\\\\', '\\');
      declare([[name, 'regexp']], `const ${name} = ${pattern};`);
      const found = fresh('b');
      declare([[found, 'any']], `const ${found} = ${name}.test(${text()});`);
      const again = fresh('t');
      declare([[again, 'text']], `const ${again} = ${text()}.replace(${name}, 'Q');`);
    },
  };

  const read = {
    property: () => {
      const from = some('object', 'instance', 'array');
      if (!from) return;
      const name = fresh('v');
      const code = `${from}${pick([`.${pick(KEYS)}`, `[${int(4)}]`, `?.${pick(KEYS)}`])}`;
      declare([[name, 'any']], `const ${name} = ${code};`, code.includes('?') ? [] : [code]);
    },
    length: () => {
      const from = some('array', 'text', 'bytes');
      if (from) define('n', 'number', `${from}.length`);
      const sized = some('map', 'set');
      if (sized) define('n', 'number', `${sized}.size`);
    },
    entry: () => {
      const map = some('map');
      if (!map) return;
      const name = fresh('v');
      declare([[name, 'any']], `const ${name} = ${map}.get(${pick([value(1), `[...${map}.keys()][0]`])});`);
    },
    found: () => {
      const from = some('array');
      if (!from) return;
      const name = fresh('v');
      declare(
        [[name, 'any']],
        `const ${name} = ${from}.${pick(['find((x) => x)', `findLast((x) => x !== ${primitive()})`, 'reduce((p, x) => x, 0)', `reduce((p, x) => p + String(typeof x), '')`, 'join("-")', 'indexOf(1)', `includes(${value(1)})`])};`,
      );
    },
    descriptor: () => {
      const from = some('object');
      if (from) define('o', 'any', `Object.getOwnPropertyDescriptor(${from}, '${pick(KEYS)}')`);
    },
    choice: () => {
      const name = fresh('v');
      declare([[name, 'any']], `const ${name} = ${value(1)} ${pick(['||', '&&', '??'])} ${value(1)};`);
    },
    conditional: () => {
      const name = fresh('v');
      declare([[name, 'any']], `const ${name} = ${value(1)} ? ${value(1)} : ${value(1)};`);
    },
  };

  /** Runs `body` with the variables that exist only inside of a block. */
  function block(head, inner, body) {
    line(head);
    const outer = scope;
    scope = [...outer, ...inner];
    lines.at(-1).names = [];
    lines.at(-1).inside = scope.map((v) => v.name);
    body();
    scope = outer;
    line('}');
  }

  const flow = {
    loop: () => {
      const from = some('array', 'set', 'map', 'text');
      if (!from) return;
      const name = fresh('x');
      const total = fresh('n');
      declare([[total, 'any']], `let ${total} = ${pick(['0', '""'])};`);
      block(`for (const ${name} of ${from}) {`, [{ name, type: 'any' }], () => {
        line(`${total} += ${pick(['1', `typeof ${name}`, `String(${name} === ${primitive()})`])};`);
        const target = mutable('object', 'instance');
        if (target && chance(0.5)) line(`${target}.${pick(KEYS)} = ${name};`);
        const set = some('set');
        if (set && set !== from && chance(0.4)) line(`${set}.add(${name});`);
      });
    },
    pairs: () => {
      const from = some('map');
      const object = some('object', 'array');
      const [key, item] = [fresh('k'), fresh('x')];
      const source =
        from && chance(0.6) ? pick([from, `${from}.entries()`]) : object && `Object.entries(${object})`;
      if (!source) return;
      block(
        `for (const [${key}, ${item}] of ${source}) {`,
        [
          { name: key, type: 'any' },
          { name: item, type: 'any' },
        ],
        () => {
          if (from && source.startsWith(from) && chance(0.6))
            line(`${from}.delete(${pick([key, value(1)])});`);
          const list = mutable('array');
          if (list && list !== object) line(`if (${list}.length < 50) ${list}.push(${item});`);
        },
      );
    },
    counted: () => {
      const i = fresh('i');
      const total = fresh('n');
      declare([[total, 'number']], `let ${total} = ${numeric()};`);
      block(
        `for (let ${i} = 0; ${i} < ${1 + int(3)}; ${i}++) {`,
        [{ name: i, type: 'number', isLoop: true }],
        () => {
          line(`${total} ${pick(['+=', '-=', '*='])} ${i};`);
          const list = mutable('array');
          if (list) line(`if (${list}.length < 50) ${list}.push(${i});`);
        },
      );
    },
    keys: () => {
      const from = some('object', 'instance', 'array');
      const key = fresh('k');
      const list = fresh('l');
      if (!from) return;
      declare([[list, 'array']], `const ${list} = [];`);
      block(`for (const ${key} in ${from}) {`, [{ name: key, type: 'text' }], () => {
        line(`${list}.push(${from}[${key}]);`);
      });
    },
    condition: () => {
      block(`if (${value(1)}) {`, [], () => {
        pick(Object.values(change))();
        pick(Object.values(change))();
      });
    },
    function: () => {
      const name = fresh('f');
      const [p, q] = [fresh('p'), fresh('q')];
      const target = pick(['object', 'array']);
      block(
        `function ${name}(${p}, ${q} = ${primitive()}) {`,
        [
          { name: p, type: target },
          { name: q, type: 'any' },
        ],
        () => {
          pick([change.property, change.push, change.computed, change.delete])();
          line(`return ${pick([p, q, `[${p}, ${q}]`, `{ ...${p}, ${pick(KEYS)}: ${q} }`])};`);
          lines.at(-1).isLast = true;
        },
      );
      add(name, 'function');
      const argument = some(target);
      if (!argument) return;
      const result = fresh('v');
      declare(
        [[result, 'any']],
        `const ${result} = ${name}(${argument}${chance(0.5) ? `, ${value(1)}` : ''});`,
      );
    },
    generator: () => {
      const name = fresh('g');
      const from = some('array');
      const list = fresh('l');
      if (!from) return;
      line(`function* ${name}(from) { for (const x of from) yield [x, ${primitive()}]; yield* from; }`);
      declare(
        [
          [name, 'function'],
          [list, 'array'],
        ],
        `const ${list} = [...${name}(${from})];`,
      );
    },
    each: () => {
      const from = some('array', 'map', 'set');
      const list = mutable('array');
      if (from && list && from !== list)
        line(`${from}.forEach((x) => { if (${list}.length < 50) ${list}.push(x); });`);
    },
  };

  Object.assign(flow, {
    async: () => {
      const from = some('array');
      const [item, awaited, total] = [fresh('x'), fresh('v'), fresh('n')];
      if (!from) return;
      block('(async () => {', [], () => {
        declare([[total, 'number']], `let ${total} = 0;`);
        const source = pick([from, `[${value(1)}, Promise.resolve(${value(1)})]`]);
        declare(
          [[awaited, 'any']],
          `const ${awaited} = await ${pick([value(1), `Promise.resolve(${value(1)})`, `Promise.all([${value(1)}, ${value(1)}])`])};`,
        );
        block(`for await (const ${item} of ${source}) {`, [{ name: item, type: 'any' }], () => {
          line(`if (${total} > 9) break;`);
          line(`${total} += 1;`);
          change.property();
        });
        change.push();
        make.alias();
      });
      lines.at(-1).code = '})();';
    },
    then: () => {
      const target = mutable('array');
      if (target)
        line(`Promise.resolve(${value(1)}).then((x) => { if (${target}.length < 50) ${target}.push(x); });`);
    },
    labelled: () => {
      const [i, total] = [fresh('i'), fresh('n')];
      declare([[total, 'number']], `let ${total} = 1;`);
      block(`for (const ${i} of [1, 2, 3, 4]) {`, [{ name: i, type: 'number' }], () => {
        line(`if (${i} === ${1 + int(4)}) ${pick(['continue', 'break'])};`);
        line(`${total} *= ${i};`);
      });
    },
  });

  const lookups = {
    dictionary: () => {
      const from = some('object', 'instance', 'array');
      const name = pick(['constructor', 'toString', 'valueOf', 'map', 'a', '__proto__']);
      define('v', 'any', chance(0.5) ? `${from}['${name}']` : `${from}[${text()} && '${name}']`);
    },
    inherited: () =>
      define('v', 'any', `${some('object', 'array')}.${pick(['constructor', 'toString', 'hasOwnProperty'])}`),
    otherType: () => {
      const key = int(4);
      const map = define('m', 'map', `new Map([[${key}, ${value(1)}], ['${key + 1}', ${value(1)}]])`);
      for (const one of [`'${key}'`, String(key + 1), `'${key + 1}'`])
        define('v', 'any', `${map}.${pick(['get', 'has'])}(${one})`);
    },
    otherElement: () => {
      const list = define('l', 'array', `[${int(4)}, '${int(4)}', ${value(1)}]`);
      const wanted = pick([String(int(4)), `'${int(4)}'`]);
      define('v', 'any', `${list}.${pick(['includes', 'indexOf', 'lastIndexOf'])}(${wanted})`);
    },
  };

  /** Values that a review found wrong answers for. */
  const rare = {
    /** Keys that are no names, and keys that are hard to tell apart. */
    keys: () => {
      const keys = fresh('k');
      const same = `Symbol('${keys}of${seed}')`;
      const long = `'q'.repeat(4500)`;
      declare(
        [[keys, 'any']],
        `const ${keys} = [${same}, ${same}, ${long} + 'a', ${long} + 'b', '#n', '#fff', 'Symbol(${keys}of${seed})'];`,
      );
      const target = define('o', 'object', object());
      const map = define('m', 'map', 'new Map()');
      const key = () => `${keys}[${int(7)}]`;
      const uses = [
        () => line(`${target}[${key()}] = ${value(1)};`),
        () => line(`${target}[${key()}] = ${value(1)};`),
        () => line(`${map}.set(${key()}, ${value(1)});`),
        () => line(`${map}.set(${key()}, ${value(1)});`),
        () => line(`delete ${target}[${key()}];`),
        () => line(`${map}.delete(${key()});`),
        () => define('v', 'any', `${target}[${key()}]`),
        () => define('v', 'any', `${map}.get(${key()})`),
        () => define('o', 'object', `{ ...${target}, [${key()}]: ${value(1)} }`),
        () => define('o', 'object', `Object.assign({}, ${target})`),
        () => define('l', 'array', `Reflect.ownKeys(${target})`),
        () => {
          const [taken, rest] = [fresh('v'), fresh('o')];
          declare(
            [
              [taken, 'any'],
              [rest, 'object'],
            ],
            `const { [${key()}]: ${taken}, ...${rest} } = ${target};`,
          );
        },
      ];
      for (let i = 0; i < 8; i++) pick(uses)();
    },
    /** Two private fields with one name in one object. */
    brands: () => {
      const [base, child] = [fresh('C'), fresh('C')];
      declare(
        [[base, 'class']],
        `class ${base} { #n = ${primitive()}; constructor(p) { this.#n = p; } get a() { return this.#n; } set a(v) { this.#n = v; } bump(by) { this.#n = by; return this; } }`,
      );
      declare(
        [[child, 'class']],
        `class ${child} extends ${base} { #n = [${primitive()}]; constructor(p, q) { super(q); this.q = p; } get own() { return this.#n; } keep(v) { this.#n = v; return this; } }`,
      );
      const one = define('i', 'instance', `new ${child}(${value(1)}, ${numeric()})`);
      const uses = [`${one}.a = ${value(1)};`, `${one}.keep(${value(1)});`, `${one}.bump(${numeric()});`];
      line(pick(uses));
      line(pick(uses));
      for (const name of ['a', 'own']) define('v', 'any', `${one}.${name}`);
    },
    /** A list whose elements have no origin of their own, in an object that other code has as well. */
    released: () => {
      const list = define(
        'l',
        'array',
        pick([
          `${text()}.split('')`,
          `'a b c d'.split(' ')`,
          `[...'xyz']`,
          `JSON.parse('[1,[2],{"a":3}]')`,
          `Object.keys(${some('object')})`,
        ]),
      );
      const moves = [
        'push(5)',
        'push(5)',
        'shift()',
        'unshift(6)',
        'pop()',
        'splice(1, 1)',
        'splice(1, 0, 7)',
      ];
      const move = () => line(`${list}.${pick([...moves, 'reverse()', 'sort()'])};`);
      move();
      line(`${make.revived()}.${pick(KEYS)} = ${list};`);
      for (let i = 0; i < 2; i++) {
        line(`' '.split('');`);
        define('v', 'any', list);
        move();
      }
    },
    /** Iterators that are awaited, looped over and handed on. */
    iterators: () => {
      const from = some('array', 'set', 'map');
      if (!from) return;
      const [steps, pass, out] = [fresh('y'), fresh('g'), fresh('y')];
      declare([[steps, 'proxy']], `const ${steps} = ${from}.${pick(['values', 'entries', 'keys'])}();`);
      declare([[pass, 'function']], `function* ${pass}(it) { yield* it; yield 1; }`);
      declare([[out, 'proxy']], `const ${out} = ${pass}(${steps});`);
      const step = () => define('v', 'any', `${pick([steps, out])}.next()${pick(['', '.value'])}`);
      step();
      step();
      block('(async () => {', [], () => {
        const [same, item] = [fresh('y'), fresh('x')];
        declare(
          [[same, 'proxy']],
          `const ${same} = await ${pick([steps, out, `Promise.resolve(${steps})`])};`,
        );
        define('v', 'any', `${same}.next().value`);
        block(
          `for await (const ${item} of ${pick([same, `[${steps}, ${value(1)}]`, `[Promise.resolve(${steps})]`])}) {`,
          [{ name: item, type: 'any' }],
          () => {
            if (chance(0.5)) line('break;');
            if (chance(0.5)) define('v', 'any', `${steps}.next().value`);
          },
        );
        step();
      });
      lines.at(-1).code = '})();';
    },
    /** A promise that is awaited twice, and whose result changes in between. */
    twice: () => {
      block('(async () => {', [], () => {
        const [promise, first, second] = [fresh('w'), fresh('l'), fresh('l')];
        const inputs = `[${value(1)}, Promise.resolve(${value(1)})]`;
        const how = pick(['allSettled', 'allSettled', 'all']);
        const made = `Promise.${how}(${inputs})`;
        declare([[promise, 'proxy']], `const ${promise} = ${pick([made, `(async () => ${made})()`])};`);
        declare([[first, 'array', { frozen: true }]], `const ${first} = await ${promise};`);
        const changes = [`${first}[${int(2)}] = ${value(1)};`, `${first}.push(5);`, `${first}.reverse();`];
        if (how === 'allSettled') changes.push(`${first}[${int(2)}].value = ${value(1)};`);
        line(pick(changes));
        declare([[second, 'array', { frozen: true }]], `const ${second} = await ${promise};`);
        define('v', 'any', `${second}[${int(2)}]${how === 'allSettled' ? '?.value' : ''}`);
      });
      lines.at(-1).code = '})();';
    },
    /** A property that is a value and a getter in turns. */
    accessors: () => {
      const target = define('o', 'object', object());
      const key = pick(KEYS);
      const redefine = (what) =>
        `Object.defineProperty(${target}, '${key}', { ${what}, enumerable: true, configurable: true });`;
      for (let i = 0; i < 4; i++) {
        line(
          pick([
            redefine(`get: () => ${primitive()}`),
            redefine(`value: ${value(1)}, writable: true`),
            `${target}.${key} = ${value(1)};`,
            `delete ${target}.${key};`,
          ]),
        );
        define('v', 'any', target);
      }
    },
  };

  const groups = [make, make, change, change, change, read, flow];
  for (const first of [make.array, make.object, make.parsedObject, make.class, make.map]) first();
  const wanted = 24 + int(20);
  for (let i = 0; i < wanted; i++) {
    pick(Object.values(pick(groups)))();
    // Another name for an object shows how it looks at that moment.
    if (chance(0.45)) make.alias();
  }
  // These came later. With numbers of their own, the lines before stay the same for every seed.
  random = randomFrom(seed ^ 0x2545f491);
  for (let i = 0; i < 4; i++) {
    pick(Object.values(lookups))();
    if (chance(0.45)) make.alias();
  }
  random = randomFrom(seed ^ 0x9b05688c);
  for (let i = 0; i < 3; i++) {
    pick(Object.values(rare))();
    if (chance(0.45)) make.alias();
  }
  return lines;
}

/** The program as text. With `probe`, every line also reports the variables; lines keep their numbers. */
export function programText(lines, probe = null) {
  return lines
    .map(({ code, names, inside, probes, isLast }, i) => {
      if (!probe || isLast) return code;
      const before = probes.length
        ? `${probe}.before(${i + 1}, { ${probes.map((p) => `${JSON.stringify(p)}: ${p}`).join(', ')} }); `
        : '';
      if (/^\}/.test(code)) return `${code} ${probe}.after(${i + 1}, { ${names.join(', ')} });`;
      return `${before}${code} ${probe}.after(${i + 1}, { ${(inside ?? names).join(', ')} });`;
    })
    .join('\n');
}
