// Random programs for the check of sentences: all that answers make statements about, in small pieces.
import { randomFrom } from '../generate.mjs';

const KEYS = ['a', 'b', 'c', 'id', 'name', 'port'];
const WORDS = ['x', 'eu', 'host', '', '12', '7up'];

/** A package that is not recorded. It says what it changes when the plain run asks for it. */
export const CAUGHT_BY_OTHER = 'too large';
export const OTHER = `
const changed = globalThis.__changed ?? (() => {});
const put = (object, key, value) => { object[key] = value; changed(object, key, value); };
const inner = (object) => Object.values(object).find((x) => typeof x === 'object' && x !== null && !Array.isArray(x));
let kept = null;
let count = 0;
globalThis.__loads = (globalThis.__loads ?? 0) + 1;
const own = { a: 1, part: { b: 2 }, [Symbol('own' + globalThis.__loads)]: 3 };
exports.own = own;
const other = {
  advance: (key, value) => put(own, key, value),
  advancePart: (key, value) => put(own.part, key, value),
  read: (object) => JSON.stringify(object)?.length,
  touch: (object, key, value) => put(object, key, value),
  deep: (object, key, value) => { const part = inner(object); if (part) put(part, key, value); },
  keep: (object) => { kept = object; },
  late: (key, value) => { if (kept && !Object.isFrozen(kept)) put(kept, key, value); },
  row: () => ({ id: ++count, at: new Date(86400000 * count), tags: [{ when: new Date(5) }, /a+/g] }),
  boom: (text) => { throw new Error(text); },
  fail: (text) => Promise.reject(new Error(text)),
  find: (list, test) => { for (const x of list) if (test(x)) return x; return 'none'; },
  sort: (list) => list,
  each: (list, visit) => { list.forEach((x) => visit(x)); },
  likes: (mine, yours) => mine.length + yours.length,
  mergeDeep: (mine, yours) => [...mine, ...yours],
  attempt: (run, ...args) => { try { return run(...args); } catch { return 'failed'; } },
  callOn: (self, run, ...args) => run.apply(self, args),
};
exports.Parent = class Parent {
  constructor(n, visit) {
    if (n > 6) throw new Error('${CAUGHT_BY_OTHER}');
    this.n = n;
    this.begin?.(n, 2);
    if (typeof visit === 'function') visit(n + 1);
    this.begin?.(2, n);
  }
};
for (const name of Object.keys(other)) {
  exports[name] = (...args) => other[name](...args);
  exports[name].isOther = true;
}
`;

/** Marks the only reason for the difference that the next line finds. */
export const CAUSE = '// the cause';

/** Comparisons that need more than equal elements of short lists: which values count, and which lists are compared. */
function specialComparisons(seed, line) {
  const random = randomFrom(seed ^ 0x5be0cd19);
  const int = (n) => Math.floor(random() * n);
  const pick = (list) => list[int(list.length)];
  const listOf = (length, element) => `[${Array.from({ length }, element).join(', ')}]`;

  /** The recorder does not describe the last elements of such lists. */
  const long = (name) => {
    const length = 101 + int(200);
    line(`const ${name} = Array.from({ length: ${length} }, (_, i) => ${pick(['i', 'i % 90', '[i]'])});`);
    const step = pick([
      `.filter((x, i) => i !== ${int(length)})`,
      '.map((x) => x)',
      '.slice()',
      `.slice(${int(5)})`,
      `.concat(${name})`,
      '.toSorted(() => 0)',
    ]);
    for (const which of ['a', 'b']) line(`const ${name}${which} = ${name}${step};`);
    if (random() < 0.4) for (const which of ['a', 'b']) line(`${name}${which}.shift();`);
    const position = random() < 0.5 ? int(3) : `${name}a.length - ${1 + int(3)}`;
    line(`${name}a[${position}] = -7; ${CAUSE}`);
    line(`try { assert.deepStrictEqual(${name}a, ${name}b); } catch {}`);
  };
  const mixed = (name) => {
    const value = () =>
      pick(["'1'", '1', 'true', 'null', 'undefined', '0', '-0', "'x'", '2', "'2'", "'1.0'"]);
    line(`const ${name}a = ${listOf(1 + int(4), value)}, ${name}b = ${listOf(1 + int(4), value)};`);
    const compare = pick(['deepEqual', 'deepEqual', 'strict.deepEqual', 'deepStrictEqual']);
    line(`try { assert.${compare}(${name}a, ${name}b); } catch {}`);
  };
  const unseen = (name) => {
    const element = () => pick(['{ k: 1 }', '{ k: 2 }', '[1]', '[2]']);
    for (const which of ['a', 'b']) {
      line(`const ${name}${which} = ${listOf(1 + int(3), element)};`);
      const change = pick([
        '{ value: 5 }',
        '{ value: 5, enumerable: true }',
        '{ value: 5, enumerable: false }',
      ]);
      line(`Object.defineProperty(${name}${which}[0], '${pick(['k', 'tag'])}', ${change});`);
      if (random() < 0.4) line(`${name}${which}.at(-1).tag = ${int(2)};`);
    }
    line(`try { assert.${pick(['deepEqual', 'deepStrictEqual'])}(${name}a, ${name}b); } catch {}`);
  };
  /** The names of these functions sound as if they compared something. */
  const other = (name) => {
    line(`const ${name}a = ${listOf(2, () => int(4))}, ${name}b = ${listOf(2, () => int(4))};`);
    line(
      `try { if (other.${pick(['likes', 'mergeDeep'])}(${name}a, ${name}b) !== 5) throw new Error('5'); } catch {}`,
    );
  };
  if (random() < 0.1) long('long');
  mixed('mixed');
  mixed('more');
  unseen('unseen');
  if (random() < 0.3) other('taken');
}

/** The text of a program. It never ends with an error, and every rejection is dealt with. */
export function sentences(seed) {
  let random = randomFrom(seed);
  const int = (n) => Math.floor(random() * n);
  const pick = (list) => list[int(list.length)];
  const chance = (p) => random() < p;
  let count = 0;
  const fresh = (prefix) => `${prefix}${++count}`;
  const lines = [`const other = require('other');`];
  const names = { object: [], list: [], number: [], map: [], any: [] };
  const line = (code) => lines.push(code);
  const have = (type) => (names[type].length ? pick(names[type]) : null);
  const define = (type, code) => {
    const name = fresh(type[0]);
    line(`${chance(0.6) ? 'const' : 'let'} ${name} = ${code};`);
    names[type].push(name);
    return name;
  };

  const number = () => pick([String(int(9)), String(int(9)), '0.5', '300', '-1']);
  const text = () => `'${pick(WORDS)}'`;
  const simple = () => pick([number, text, number, () => pick(['true', 'null', 'undefined'])])();
  const key = () => pick(KEYS);
  const value = () =>
    pick([simple, simple, () => have('any') ?? simple(), () => have('number') ?? number()])();
  const flatList = () =>
    `[${Array.from({ length: 2 + int(4) }, () => (chance(0.12) ? '' : int(5))).join(', ')}, ${int(9)}]`;
  const object = () => `{ ${[...new Set([key(), key()])].map((k) => `${k}: ${value()}`).join(', ')} }`;
  const caught = (code) => {
    const name = fresh('w');
    line(`let ${name} = 0;`);
    line(`try { ${name} = ${code}; } catch (e${count}) { ${name} = e${count}.message; }`);
  };
  /** Runs statements in an async function whose errors are dealt with. */
  const later = (body) => line(`(async () => { ${body} })().catch((e) => e.message);`);

  const make = {
    object: () => define('object', object()),
    nested: () => define('object', `{ ${key()}: ${value()}, inner: ${object()} }`),
    list: () => define('list', flatList()),
    number: () => define('number', `${have('number') ?? number()} ${pick(['+', '-', '*', '%'])} ${number()}`),
    map: () => define('map', `new Map([['${key()}', ${value()}]])`),
  };

  const properties = {
    read: () => define('any', `${have('object')}.${key()}`),
    computed: () =>
      define('any', `${have('object')}[${pick([`'${key()}'`, `'${key()}'`, have('list'), '{}'])}]`),
    element: () => define('any', `${have('list')}[${int(9)}]`),
    entry: () => define('any', `${have('map') ?? 'new Set()'}.${pick([key(), 'size', 'x1'])}`),
    weak: () => define('any', `new ${pick(['WeakMap', 'WeakSet', 'Set'])}().${key()}`),
    inherited: () => define('any', `Object.create({ ${key()}: undefined, a: 1 }).${key()}`),
    regexp: () => {
      const name = fresh('m');
      line(`const ${name} = /(?<a>x)|(?<b>y)|(z)/.exec('${pick(['x', 'y', 'z'])}');`);
      define('any', `${name}[${int(5)}]`);
      define('any', `${name}.groups.${pick(['a', 'b', 'c'])}`);
    },
    step: () => {
      const name = fresh('i');
      line(`const ${name} = ${have('list')}.values();`);
      if (chance(0.5)) line(`${name}.take(${1 + int(2)}).toArray();`);
      for (let i = 0; i < 2; i++) define('any', `${name}.next().value`);
    },
    exit: () => define('any', `process.${pick(['exitCode', 'nothing', 'arch'])}`),
    environment: () => {
      const name = `process.env.HOWCOME_${seed}_${pick(['A', 'B', 'C'])}`;
      if (chance(0.7)) line(`${name} = ${pick([number(), 'true', text(), 'undefined'])};`);
      define('any', name);
    },
    promise: () => define('any', `Promise.resolve(${object()}).${key()}`),
    descriptor: () =>
      define(
        'any',
        `Object.getOwnPropertyDescriptor(${have('object')}, '${key()}')?.${pick(['set', 'value'])}`,
      ),
    cause: () => define('any', `new Error('m', { cause: ${simple()} }).${pick(['cause', 'code'])}`),
    getter: () => define('any', `({ get a() { return ${simple()}; }, b: 1 }).${pick(['a', 'b', 'c'])}`),
  };

  const change = {
    write: () => line(`${have('object')}.${key()} = ${value()};`),
    computed: () => line(`${have('object')}['${key()}'] = ${value()};`),
    delete: () => {
      const target = have('object');
      const name = key();
      line(`delete ${target}.${name};`);
      if (chance(0.7)) define('any', `${target}.${name}`);
    },
    entry: () =>
      have('map') && line(`${have('map')}.${pick([`set('${key()}', ${value()})`, `delete('${key()}')`])};`),
    push: () =>
      line(
        `${have('list')}.${pick([`push(${int(9)})`, 'pop()', 'shift()', `unshift(${int(9)})`, 'reverse()'])};`,
      ),
    frozen: () => {
      const name = fresh('z');
      line(`const ${name} = Object.${pick(['freeze', 'seal'])}(${object()});`);
      line(`${name}.${key()} = ${value()};`);
      line(`const ${fresh('v')} = ${name};`);
    },
    bytes: () => {
      const name = fresh('u');
      line(`const ${name} = new ${pick(['Uint8Array', 'Float64Array'])}([10, 9, ${number()}]);`);
      line(`${name}[${int(3)}] = ${number()};`);
      define('any', `${name}[${int(5)}]`);
      line(`const ${fresh('v')} = ${name}.${pick(['toSorted()', 'sort()', `find((x) => x < ${int(12)})`])};`);
    },
    setter: () => {
      const [base, child, made] = [fresh('B'), fresh('C'), fresh('k')];
      line(`class ${base} { set size(v) { this.kept = v; } get twice() { return this.kept * 2; } }`);
      line(
        `class ${child} extends ${base} { set size(v) { super.size = v * ${1 + int(4)}; } bump() { return this.kept; } }`,
      );
      line(`const ${made} = new ${pick([base, child])}();`);
      line(`${made}.size = ${number()};`);
      define('any', `${made}.${pick(['kept', 'twice', 'size'])}`);
    },
  };

  const outside = {
    read: () => line(`other.read(${have('object')});`),
    touch: () => {
      const target = have('object');
      const name = key();
      line(`other.read(${target});`);
      line(`other.touch(${target}, '${name}', ${value()});`);
      if (chance(0.5)) line(`other.read(${target});`);
      define('any', `${target}.${name}`);
    },
    deep: () => {
      const target = make.nested();
      const name = key();
      for (const step of [`read(${target})`, `deep(${target}, '${name}', ${value()})`, `read(${target})`])
        if (chance(0.8)) line(`other.${step};`);
      define('any', `${target}.inner.${name}`);
    },
    attached: () => {
      const [outer, target] = [fresh('h'), fresh('h')];
      const name = key();
      line(`const ${outer} = {};`);
      line(`other.read(${outer});`);
      line(`const ${target} = ${object()};`);
      line(`${outer}.part = ${target};`);
      line(`other.deep(${outer}, '${name}', ${value()});`);
      define('any', `${target}.${name}`);
    },
    late: () => {
      const target = have('object');
      const name = key();
      line(`other.keep(${target});`);
      if (chance(0.5)) change.write();
      line(`other.late('${name}', ${value()});`);
      define('any', `${target}.${name}`);
    },
    row: () => {
      const name = fresh('r');
      line(`const ${name} = [other.row(), other.row()];`);
      line(`const ${fresh('v')} = ${name};`);
      define('any', `${name}[${int(3)}]?.${pick(['at', 'tags', 'id', 'none'])}`);
      line(`const ${fresh('v')} = structuredClone({ list: [${name}[0].at] });`);
    },
    boom: () => caught(`other.boom(${text()})`),
    find: () => define('any', `other.find(${have('list')}, (x) => x > ${int(6)})`),
    sort: () => line(`const ${fresh('v')} = other.sort(${have('list')});`),
    each: () => {
      const name = fresh('n');
      line(`let ${name} = 0;`);
      line(`other.each(${have('list')}, (x) => { ${name} = x; });`);
    },
  };

  const calls = {
    search: () =>
      define(
        'any',
        `${have('list')}.${pick(['find', 'findLast', 'findIndex', 'findLastIndex', 'filter', 'some', 'every'])}((x) => x ${pick(['===', '>', '<', '!=='])} ${int(6)})`,
      ),
    native: () =>
      define(
        'any',
        pick([
          `['10', '11', '${int(30)}'].map(parseInt)`,
          `[${value()}, ${value()}].filter(Boolean)`,
          `['${int(9)}', ${text()}].map(Number)`,
          `[${int(9)}, ${int(9)}].map(String)`,
        ]),
      ),
    order: () =>
      define(
        'any',
        `[${int(200)}, ${int(20)}, ${int(9)}].${pick(['sort()', 'toSorted()', 'sort((p, q) => p - q)'])}`,
      ),
    reduce: () => define('any', `${have('list')}.reduce((p, x) => p + x${pick(['', ', 0', `, ''`])})`),
    month: () => define('any', `${pick(['new Date', 'Date.UTC'])}(2024, ${int(12)}, 3)`),
    thrown: () =>
      caught(
        pick([
          `JSON.parse('${pick(['{', '[1]', '{"a":1}'])}')`,
          `${pick(['null', '{}'])}.${key()}.b`,
          `'ab'.repeat(${int(3) - 1})`,
          `new Array(${int(4) - 1}).length`,
          `BigInt(${pick(['1.5', '2'])})`,
        ]),
      ),
    rest: () => {
      const name = fresh('f');
      line(
        `function ${name}(p, q = ${simple()}, ...rest) { const all = rest.length; return all ? rest : p; }`,
      );
      for (let i = 0; i < 2; i++)
        define('any', `${name}(${Array.from({ length: int(5) }, value).join(', ')})`);
      define(
        'any',
        `${name}.${pick([`call(null, ${value()})`, `apply(null, [${value()}, undefined, ${value()}])`])}`,
      );
    },
    text: () => define('any', `\`\${${value()}}-\${${number()}}\``),
    logical: () => define('any', `${value()} ${pick(['||', '&&', '??'])} ${value()}`),
    choice: () => define('any', `${value()} ? ${value()} : ${value()}`),
    unary: () => define('any', `${pick(['!', '- ', 'typeof '])}${have('any') ?? number()}`),
  };

  const flow = {
    skipped: () => {
      const [target, bystander] = [make.object(), make.object()];
      const name = key();
      line(`if (${value()}) ${bystander}.${name} = ${value()};`);
      line(`if (${value()}) ${target}.${name} = ${value()};`);
      line(
        `if (${value()}) { ${pick([target, bystander])}.${name} = ${value()}; } else { ${pick([target, bystander])}.${name} = ${value()}; }`,
      );
      define('any', `${target}.${name}`);
    },
    contents: () => {
      const [target, bystander] = [make.list(), make.list()];
      line(`if (${value()}) ${bystander}.push(${int(9)});`);
      line(`if (${value()}) ${target}.push(${int(9)});`);
      define('any', `${target}.length`);
    },
    variable: () => {
      const name = fresh('n');
      line(`let ${name} = ${number()};`);
      line(`if (${value()}) ${name} = ${value()};`);
      define('any', name);
    },
    switch: () => {
      const name = fresh('n');
      line(`let ${name} = ${int(3)};`);
      if (chance(0.5)) line(`${name}${pick(['++', '--', ' += 1'])};`);
      line(`switch (${name}) {`);
      const order = [0, 1, 2].sort(() => random() - 0.5);
      for (const one of order) {
        line(`  case ${one}:`);
        line(`    ${name} = ${int(9)};`);
        if (chance(0.8)) line('    break;');
      }
      if (chance(0.5)) {
        line('  default:');
        line(`    ${name} = 'd';`);
      }
      line('}');
    },
    loop: () => {
      const [left, last] = [fresh('n'), fresh('n')];
      line(`let ${left} = ${int(4)}, ${last} = 0;`);
      line(`while (${left}--)`);
      line(`  ${last} = ${left};`);
      line(`for (const x of ${have('list')}) { if (x > ${int(5)}) break; ${last} = x; }`);
      line(`for (let i = 0; i < ${int(4)}; i++) ${last} += i;`);
    },
    optional: () => {
      const target = have('object');
      line(`const ${fresh('v')} = ${target}.${key()}?.${key()}?.(`);
      line(`  ${number()});`);
      line(`const ${fresh('v')} = ${pick(['null', 'undefined', '[3, 4]'])}?.at(`);
      line(`  ${int(3)});`);
    },
    guard: () => {
      const name = fresh('f');
      line(`function ${name}(p) {`);
      line(`  if (p ${pick(['===', '>', '<'])} ${int(5)}) return 'early';`);
      line(`  const twice = p * 2;`);
      line(`  if (twice === ${int(9)}) {`);
      line(`    return 'half';`);
      line('  }');
      line('  return twice;');
      line('}');
      define('any', `${name}(${value()})`);
    },
  };

  const waiting = {
    handled: () => {
      const name = fresh('n');
      line(`let ${name} = 0;`);
      const failing = pick([
        `Promise.reject(new Error(${text()}))`,
        `new Promise((_, reject) => reject(new Error(${text()})))`,
        `other.fail(${text()})`,
        `Promise.all([1, Promise.reject(new Error('one'))])`,
        `Promise.any([Promise.reject(new Error('one'))])`,
      ]);
      later(
        pick([
          `try { ${name} = await ${failing}; } catch (e) { ${name} = e.message; }`,
          `try { await ${failing}; } catch { ${name} = 1; }`,
          `${name} = await ${failing}.then(null, (e) => e.message);`,
          `${name} = await ${failing}.catch((e) => e.name);`,
          `await ${failing}.finally(() => { ${name} = 2; });`,
        ]),
      );
    },
    race: () => {
      const wait = fresh('f');
      line(`const ${wait} = async (turns) => { for (let i = 0; i < turns; i++) await null; return 'ok'; };`);
      later(
        `const first = await Promise.${pick(['race', 'any'])}([${wait}(${int(6)}), ${wait}(${int(6)})]); const seen = first;`,
      );
    },
    value: () =>
      later(
        `const got = await ${pick([value(), `Promise.resolve(${value()})`, `Promise.all([${value()}, ${value()}])`])}; const more = got;`,
      ),
  };

  const updates = {
    /**
     * Calls that change the same variable or property in turns. `instrument.mjs` counts the versions of everything
     * that is called `shared…`.
     */
    shared: () => {
      const [shared, wait, task, bump] = [fresh('shared'), fresh('f'), fresh('f'), fresh('f')];
      const isProperty = chance(0.5);
      const name = isProperty ? `${shared}.n` : shared;
      const isNested = chance(0.4);
      const more = () => pick([String(int(4)), `await ${wait}(p, ${int(3)})`, `await ${wait}(p, turns)`]);
      const turn = () => pick(['', `  await ${wait}(p, ${int(3)});`]);
      const bodies = [
        [`${name} += ${more()};`],
        [`const before = ${name};`, turn(), `${name} = before + ${more()};`],
        [`const got = ${more()};`, `${name} = ${name} + got;`],
        [`${name} = ${more()};`],
        [`${name}++;`],
        [`const before = ${name};`, turn(), `${name} = before;`],
        [`${name} += ${bump}();`],
        [`${name} = \`\${${name}}\${${more()}}\`;`],
      ];
      const start = isProperty ? `{ n: ${int(9)} }` : int(9);
      line(`const ${wait} = async (x, turns) => { for (let i = 0; i < turns; i++) await null; return x; };`);
      const group = isNested ? fresh('f') : null;
      if (group) line(`async function ${group}(q) {`);
      line(`let ${shared} = ${start};`);
      line(`function ${bump}() {`);
      line(`  ${name} += ${int(3)};`);
      line(`  return ${int(3)};`);
      line('}');
      line(`async function ${task}(p, turns) {`);
      if (chance(0.5)) line(`  await ${wait}(p, turns);`);
      const first = pick(bodies);
      for (const step of first) if (step) line(`  ${step}`);
      // `++` makes a number of a text first, which the check does not follow.
      const others = first === bodies.at(-1) ? [bodies[0]] : [bodies[0], bodies[4], bodies[6]];
      if (chance(0.4)) for (const step of pick(others)) line(`  ${step}`);
      line('}');
      const calls = Array.from({ length: 2 + int(2) }, () => `${task}(${int(9)}, ${int(4)})`);
      line(`await Promise.all([${calls.join(', ')}]);`.replace(/^await /, group ? 'await ' : ''));
      if (group) {
        line(`return ${name};`);
        line('}');
        line(`${group}(1);`);
        line(`${group}(2);`);
      }
    },
  };

  const lookups = {
    dictionary: () => {
      const name = pick(['constructor', 'toString', 'valueOf', 'map', 'a', '__proto__']);
      const from = pick([have('object'), have('object'), have('list'), 'Object.create(null)', '{ a: 1 }']);
      const code = from.startsWith('{') ? `(${from})` : from;
      define('any', `${code}${pick([`['${name}']`, `[\`${name}\`]`, `.${name}`])}`);
    },
    called: () => define('any', `${have('object')}.${pick(['toString', 'valueOf'])}()`),
    own: () => {
      const target = have('object');
      line(`${target}['constructor'] = ${simple()};`);
      define('any', `${target}['constructor']`);
    },
    otherType: () => {
      const wanted = int(4);
      const map = define('map', `new Map([[${wanted}, ${simple()}], ['${wanted + 1}', ${simple()}]])`);
      for (const one of [`'${wanted}'`, String(wanted + 1), `'${wanted + 1}'`, `'0${wanted}'`])
        define('any', `${map}.${pick(['get', 'has'])}(${one})`);
      define('any', `new Set([${int(3)}, '${int(3)}']).has(${pick([int(3), `'${int(3)}'`])})`);
    },
    otherElement: () => {
      const method = pick(['includes', 'indexOf', 'lastIndexOf']);
      const from = method !== 'lastIndexOf' && chance(0.2) ? ', 1' : '';
      define(
        'any',
        `[${int(3)}, '${int(3)}', ${simple()}].${method}(${pick([int(3), `'${int(3)}'`])}${from})`,
      );
    },
  };

  /** Errors that the language itself throws in the middle of the code, in one of several calls of a function. */
  const engine = {
    /** Hidden names cannot be used where the wrong one is. */
    name: () => {
      const id = ++count;
      const isHidden = chance(0.3);
      if (isHidden) line(`function around${id}() { const hidden${id} = 1; return hidden${id}; }`);
      else line(`const total${id} = ${int(9)};`);
      const wrong = isHidden ? `hiden${id}` : pick([`totl${id}`, `Total${id}`, `totak${id}`]);
      failing((p) => `return ${wrong} + ${p};`);
    },
    constant: () => {
      const name = fresh('fixed');
      line(`const ${name} = ${int(9)};`);
      failing((p) => pick([`${name} = ${p};`, `${name}++;`, `${name} += 2;`]));
    },
    early: () => {
      const name = fresh('soon');
      failing((p) => `const early = ${name} + ${p}; let ${name} = 2; return early;`);
    },
    class: () => {
      const name = fresh('Kind');
      line(`class ${name} { constructor() { this.a = 1; } }`);
      failing(() => `return ${name}();`);
    },
  };
  /** Calls a function several times, and only calls with a large number come to the code that throws. */
  const failing = (code) => {
    const name = fresh('f');
    const least = int(6);
    const isAsync = chance(0.3);
    line(`${isAsync ? 'async ' : ''}function ${name}(p) {`);
    if (isAsync && chance(0.5)) line('  await null;');
    line(`  if (p > ${least}) {`);
    line(`    ${code('p')}`);
    line('  }');
    line('  return p;');
    line('}');
    for (let i = 0; i < 3; i++) {
      if (isAsync) line(`${name}(${int(9)}).catch((e) => e.message);`);
      else caught(`${name}(${int(9)})`);
    }
  };

  /** Loops whose rounds change something always, sometimes or never. */
  const rounds = () => {
    const [target, items, last, step] = [make.object(), make.list(), fresh('n'), fresh('n')];
    const name = key();
    line(`let ${last} = ${int(9)}, ${step} = 0;`);
    const bodies = [`${target}.${name} = x;`, `${items}.push(x);`, `${last} = x;`];
    const guarded = () => `${chance(0.6) ? `if (x > ${int(7)}) ` : ''}${pick(bodies)}`;
    const values = Array.from({ length: int(4) }, () => int(9)).join(', ');
    if (chance(0.5)) {
      line(`for (const x of [${values}])`);
      line(`  { ${guarded()} ${guarded()} }`);
    } else {
      line(`while (${step} < ${int(4)})`);
      line(`  { const x = ${step}++; ${guarded()} ${guarded()} }`);
    }
    for (const code of [`${target}.${name}`, `${items}.length`, `${last}`, `${items}.at(-1)`])
      define('any', code);
  };

  /** Causes that the code does not show, next to code that looks the same without them. */
  const hidden = {
    board: () => {
      const name = fresh('board');
      line(`const ${name} = ${pick(['Array(3).fill([])', 'Array.from({ length: 3 }, () => [])'])};`);
      const [one, other] = [int(3), int(3)];
      line(`${name}[${one}].push(${int(9)});`);
      if (chance(0.5)) line(`${name}[${other}].push(${int(9)});`);
      define('any', `${name}[${other}].length`);
      define('any', `${name}[${other}]`);
    },
    settings: () => {
      const [base, one, two] = [fresh('base'), fresh('user'), fresh('user')];
      line(`const ${base} = { size: ${int(9)} };`);
      const own = () => pick([base, base, `{ size: ${int(9)} }`]);
      line(`const ${one} = { part: ${own()} }, ${two} = { part: ${own()}, more: ${own()} };`);
      line(`${pick([`${one}.part`, `${two}.part`, base])}.size = ${int(9)};`);
      line(`${pick([`${two}.more`, `${two}.part`])}.size = ${int(9)};`);
      for (const path of [`${one}.part`, `${two}.part`, `${two}.more`]) define('any', `${path}.size`);
    },
    field: () => {
      const [parent, child, made] = [fresh('Base'), fresh('Box'), fresh('box')];
      line(`class ${parent} { constructor(p) { this.setup(p); } setup(p) {`);
      line(`  this.size = ${int(9)};`);
      line(`} }`);
      line(`class ${child} extends ${parent} { ${pick(['size', 'size', 'other'])} = ${int(9)}; }`);
      line(`const ${made} = new ${child}(1);`);
      define('any', `${made}.size`);
    },
    shadow: () => {
      const name = fresh('total');
      line(`let ${name} = ${int(9)};`);
      line(`for (const x of [${int(9)}, ${int(9)}]) {`);
      line(`  ${pick([`let ${name} = 1;`, `let ${name} = 1;`, 'let own = 1;'])}`);
      line(`  ${name} += x;`);
      line('}');
      define('any', name);
    },
    late: () => {
      const shared = fresh('shared');
      const isProperty = chance(0.5);
      const name = isProperty ? `${shared}.n` : shared;
      const wait = () => pick(['await null;', 'await null;', '']);
      line(`let ${shared} = ${isProperty ? '{ n: 1 }' : '1'};`);
      line(`[${int(9)}, ${int(9)}].forEach(async (p) => {`);
      line(`  ${wait()}`);
      line(`  ${name} += p;`);
      line('});');
      define('any', name);
      if (chance(0.3)) line(`${name} = ${int(9)};`);
    },
    walk: () => {
      const list = fresh('walk');
      line(`const ${list} = [${Array.from({ length: 2 + int(4) }, () => int(9)).join(', ')}];`);
      const step = pick([
        `${list}.splice(${list}.indexOf(x), 1)`,
        `${list}.pop()`,
        `${list}.length < 8 && ${list}.push(x)`,
        `${list}.shift()`,
      ]);
      const test = `if (x > ${int(9)}) ${step};`;
      if (chance(0.5)) line(`for (const x of ${list}) { ${test} }`);
      else line(`${list}.${pick(['forEach', 'map', 'filter'])}((x) => { ${test} });`);
      define('any', `${list}.length`);
      define('any', `${list}.join()`);
    },
    empty: () => {
      const [make, steps] = [fresh('f'), fresh('i')];
      line(`function* ${make}() { ${pick(['', 'yield 1;', 'yield 1; yield 2;'])} }`);
      line(`const ${steps} = ${pick([`${make}()`, `[${int(9)}].values()`, `[${int(9)}]`, `new Set([1])`])};`);
      const last = fresh('n');
      line(`let ${last} = 0;`);
      for (let i = 0; i < 2; i++) line(`for (const x of ${steps}) { ${last} = x; }`);
      define('any', last);
    },
  };

  /** What people write every day: names from a list, helper functions around a value, a test that does not wait. */
  const everyday = {
    merge: () => {
      const [from, base] = [make.object(), make.object()];
      const target = fresh('merged');
      const isOther = chance(0.3);
      const names = pick([
        `Object.keys(${from})`,
        `['${key()}', '${key()}', '${key()}', '${key()}']`,
        `[${int(3)}, '${key()}', '${key()}']`,
      ]);
      const test = pick([`${from}[k]`, `${from}[k] !== undefined`, `k !== '${key()}'`, `!${from}[k]`]);
      const store = `${target}[k] = ${pick([`${from}[k]`, number(), 'k'])};`;
      const body = pick([
        `if (${test}) ${store}`,
        `{ if (${test}) { ${store} } else { ${target}.other = 1; } }`,
        `{ if (${test}) continue; ${store} }`,
        `{ const name = k; if (${test}) ${target}[name] = 2; }`,
        `{ if (${test}) { k = '${key()}'; ${store} } }`,
      ]);
      const isChanged = body.includes(`k = '`);
      const loop = pick([
        `for (${isChanged ? 'let' : 'const'} k of ${names}) ${body}`,
        `for (${isChanged ? 'let' : 'const'} k in ${from}) ${body}`,
        `${names}.forEach((k) => { ${body.replace('continue;', 'return;').replace(/^\{(.*)\}$/, '$1')} });`,
      ]);
      const copy = pick([`{ ...${base} }`, `{ a: 1, id: 2, port: 3 }`]);
      if (isOther) {
        // The same code for several objects.
        const fill = fresh('f');
        line(`function ${fill}(${target}) {`);
        line(`  ${loop}`);
        line(`  return ${target};`);
        line('}');
        const all = [define('object', `${fill}(${copy})`), define('object', `${fill}({ b: 1, name: 2 })`)];
        for (const one of all) for (let i = 0; i < 2; i++) define('any', `${one}.${key()}`);
        return;
      }
      line(`const ${target} = ${copy};`);
      line(loop);
      for (let i = 0; i < 4; i++) define('any', pick([`${target}.${key()}`, `${target}['${key()}']`]));
    },
    places: () => {
      const list = fresh('places');
      line(`const ${list} = [${int(9)}, ${int(9)}, ${int(9)}, ${int(9)}];`);
      line(
        pick([
          `for (let i = 0; i < ${1 + int(4)}; i++) if (${list}[i] > ${int(9)}) ${list}[i] = 0;`,
          `for (const i of [0, 2, 3]) { if (${list}[i] < ${int(9)}) ${list}[i] = 0; }`,
        ]),
      );
      for (let i = 0; i < 3; i++) define('any', `${list}[${int(4)}]`);
    },
    /** Functions that the rounds of a loop have made run after it, each with the values of its own round. */
    closures: () => {
      const [from, target, places, all] = [make.object(), fresh('merged'), fresh('places'), fresh('all')];
      line(`const ${target} = { a: 1, id: 2, port: 3 };`);
      line(`const ${places} = [${int(9)}, ${int(9)}, ${int(9)}];`);
      line(`const ${all} = [];`);
      const three = [key(), key(), key()];
      const names = `['${three.join(`', '`)}']`;
      const test = pick([`${from}[k]`, `!${from}[k]`, `k !== '${pick(three)}'`]);
      const store = `if (${test}) ${target}[k] = ${number()};`;
      const place = `if (${places}[i] > ${int(6)}) ${places}[i] = 0;`;
      // The function has a name, because an answer shows the code of one without a name.
      const keep = (body) => `function act() { ${body} } ${all}.push(act);`;
      line(
        pick([
          `for (const k of ${names}) { ${keep(store)} }`,
          `${names}.forEach((k) => { ${keep(store)} });`,
          `${names}.forEach((k, i) => { ${keep(`${store} ${place}`)} });`,
          `for (let i = 0; i < 3; i++) { ${keep(place)} }`,
          `for (let i = 0; i < 3; i++) { const k = ${names}[i]; ${keep(store)} }`,
        ]),
      );
      line(pick([`for (const run of ${all}) run();`, `${all}.reverse().forEach((run) => run());`]));
      for (const name of three) define('any', `${target}.${name}`);
      define('any', `${places}[${int(3)}]`);
    },
    /** The same code for several objects and lists. */
    fill: () => {
      const [fill, spare] = [fresh('f'), make.object()];
      const [first, second] = [key(), key()];
      const test = () => `p ${pick(['<', '>', '!==', '==='])} ${int(9)}`;
      line(`function ${fill}(target, list, p) {`);
      line(`  if (${test()}) target.${first} = p;`);
      line(`  if (${test()}) list.push(p);`);
      if (chance(0.4)) line(`  if (${test()}) { target = ${spare}; target.${second} = p; }`);
      if (chance(0.4)) line(`  if (${test()}) return;`);
      line(`  target.${second} = -p;`);
      line('}');
      const all = [0, 1].map(() => ({ target: make.object(), list: define('list', '[]') }));
      for (let i = 0; i < 5; i++) {
        const { target, list } = pick(all);
        line(`${fill}(${target}, ${list}, ${int(9)});`);
      }
      for (const { target, list } of all)
        for (const code of [`${target}.${first}`, `${target}.${second}`, `${list}.length`, `${list}[0]`])
          define('any', code);
    },
    instances: () => {
      const name = `Box${++count}`;
      const test = () => `p ${pick(['<', '>', '!==', '==='])} ${int(9)}`;
      line(`class ${name} {`);
      line(`  constructor(p) { this.v = p; this.all = []; this.inner = { w: p }; }`);
      line(`  put(p) { if (${test()}) this.v = p; }`);
      line(`  add(p) { if (${test()}) return; this.all.push(p); }`);
      line(`  deep(p) { [p].forEach((x) => { if (${test()}) this.inner.w = x; }); }`);
      line('}');
      const all = [0, 1].map(() => define('object', `new ${name}(${int(9)})`));
      for (let i = 0; i < 6; i++) line(`${pick(all)}.${pick(['put', 'add', 'deep'])}(${int(9)});`);
      for (const one of all)
        for (const path of ['v', 'all.length', 'all[0]', 'inner.w']) define('any', `${one}.${path}`);
    },
    /** `own` is another number for each task, and `instrument.mjs` sees all functions with the same one as one. */
    helpers: () => {
      const [shared, take, put, task] = [fresh('shared'), fresh('f'), fresh('f'), fresh('f')];
      const wait = () => pick(['await null;', 'await null;', 'await null; await null;', '']);
      line(`const ${shared} = { n: ${int(9)} };`);
      line(`const ${take} = async (own) => { ${wait()} return ${shared}.n; };`);
      const isSum = chance(0.8);
      const value = isSum ? 'sum' : 'kept';
      line(`const ${put} = async (own, ${value}) => { ${wait()} ${shared}.n = ${value}; };`);
      const next = isSum ? pick([`before + p`, `before * 2 - p`, `Math.max(before, p)`]) : 'before';
      const inner = chance(0.3) ? fresh('f') : null;
      if (inner) line(`async function ${inner}(p, own) { return ${take}(own); }`);
      line(`async function ${task}(p, own) {`);
      line(`  const before = await ${inner ? `${inner}(p, own)` : `${take}(own)`};`);
      line(`  ${wait()}`);
      line(`  await ${put}(own, ${next});`);
      if (chance(0.3)) line(`  await ${put}(own, ${isSum ? `${next} + 1` : next});`);
      line('}');
      const calls = Array.from({ length: 1 + int(3) }, () => `${task}(${int(9)}, ${++count})`);
      line(`Promise.all([${calls.join(', ')}]);`);
    },
    test: () => {
      const [assert, shared] = [fresh('assert'), fresh('shared')];
      line(`const ${assert} = require('node:assert');`);
      line(`const ${shared} = { n: ${int(9)} };`);
      line(
        `[${int(9)}, ${int(9)}].forEach(async (p) => { ${pick(['await null;', ''])} ${shared}.n += p; });`,
      );
      caught(`${assert}.${pick(['equal', 'strictEqual'])}(${shared}.n, ${int(20)})`);
      caught(`${assert}.deepStrictEqual(${shared}, { n: ${int(20)} })`);
    },
  };

  /**
   * Functions that see other variables than their callers, and skipped code that first changes the variable, the key or
   * the object of its own next change.
   */
  const state = {
    /** Every counter has a variable of its own. */
    counters: () => {
      const [make, shared] = [fresh('f'), fresh('shared')];
      const wait = () => pick(['', 'await null;', 'await null; await null;']);
      const test = () => `p ${pick(['<', '>', '!==', '==='])} ${int(9)}`;
      line(`function ${make}(first) {`);
      line(`  let ${shared} = first;`);
      line('  return {');
      line(`    async add(p) { const before = ${shared}; ${wait()} ${shared} = before + p; },`);
      line(`    set: (p) => { if (${test()}) ${shared} = p; },`);
      line(`    bump() { ${pick(['', `if (${shared} > ${int(9)}) return;`])} ${shared}++; },`);
      line(`    read: () => ${shared},`);
      line('  };');
      line('}');
      const all = [fresh('counter'), fresh('counter')];
      for (const one of all) line(`const ${one} = ${make}(${int(9)});`);
      const step = () => `${pick(all)}.${pick([`set(${int(9)})`, `set(${int(9)})`, 'bump()'])}`;
      for (let i = 0; i < 3; i++) line(`${step()};`);
      line(`other.each([${int(9)}, ${int(9)}], ${pick(all)}.set);`);
      for (const one of all) define('any', `${one}.read()`);
      const calls = Array.from({ length: 2 + int(3) }, () => `${pick(all)}.add(${int(9)})`);
      line(
        `Promise.all([${calls.join(', ')}]).then(() => { const end = ${pick(all)}.read(); return end; });`,
      );
    },
    /** Functions in lists and objects that run much later, from code with variables of the same names. */
    hooks: () => {
      const [target, hooks, run] = [fresh('merged'), fresh('all'), fresh('f')];
      const [first, second] = [key(), key()];
      const test = pick([`p > ${int(9)}`, `p < ${int(9)}`, 'p', '!p']);
      const change = pick([`${target}[k] = p;`, `last = p;`, `{ last = p; ${target}[k] = last; }`]);
      line(`const ${target} = { a: 1, id: 2, port: 3 };`);
      line(`const ${hooks} = [];`);
      line(`for (const k of ['${first}', '${second}']) {`);
      line(`  let last = ${int(9)};`);
      line(`  ${hooks}.push(function hook(p) { if (${test}) ${change} return last; });`);
      line('}');
      line(`function ${run}(p, last) { const k = '${key()}'; return ${hooks}[p](last); }`);
      for (let i = 0; i < 4; i++) {
        const call = [
          `${run}(${int(2)}, ${int(9)})`,
          `${hooks}[${int(2)}](${int(9)})`,
          `${hooks}.map((one) => one(${int(9)}))`,
          `${hooks}.toReversed().map((one, i) => one(i))`,
        ];
        define('any', pick(call));
      }
      for (const name of [first, second]) define('any', `${target}.${name}`);
    },
    remembered: () => {
      const make = fresh('f');
      line(`function ${make}(first) {`);
      line('  let last = first;');
      line(
        `  return function step(p) { const old = last; ${pick(['if (p) ', `if (p > ${int(9)}) `, ''])}last = p; return old; };`,
      );
      line('}');
      const all = [fresh('step'), fresh('step')];
      for (const one of all) line(`const ${one} = ${make}(${int(9)});`);
      for (let i = 0; i < 5; i++) define('any', `${pick(all)}(${int(9)})`);
    },
    moved: () => {
      const [list, at, box, next, reset] = [fresh('l'), fresh('n'), fresh('o'), fresh('f'), fresh('f')];
      line(`const ${list} = [${int(9)}, ${int(9)}, ${int(9)}, ${int(9)}];`);
      line(`let ${at} = ${int(3)};`);
      line(`let ${box} = { items: [${int(9)}], part: { n: ${int(9)} }, n: ${int(9)} };`);
      line(`function ${next}() { ${pick([`${at}++;`, `${at} = ${int(4)};`, ''])} return ${at}; }`);
      const renewed = [
        `${box} = { items: [${int(9)}], part: { n: ${int(9)} }, n: ${int(9)} };`,
        `${box}.items = [${int(9)}];`,
        `${box}.part = { n: ${int(9)} };`,
        '',
      ];
      line(`function ${reset}() { ${pick(renewed)} }`);
      const isAsync = chance(0.4);
      const before = () =>
        pick([
          ...['', '', '', `${next}();`, `${reset}();`, `${at} = ${int(4)};`, pick(renewed)],
          `if (${int(2)}) ${at} = ${int(4)};`,
          ...(isAsync ? ['await null;', 'await null;'] : []),
        ]);
      const change = () =>
        pick([
          `${list}[${at}] = ${int(9)};`,
          `${list}[${next}()] = ${int(9)};`,
          `${box}.items.push(${int(9)});`,
          `${box}.part.n = ${int(9)};`,
          `${box}.n = ${int(9)};`,
          `${at} = ${int(4)};`,
          `for (${at} of [${int(4)}, ${int(4)}]) ${list}[${at}] = ${int(9)};`,
          `for (const x of ${pick([list, '[]', `${box}.items`])}) ${box}.part.n = x;`,
        ]);
      const test = () =>
        pick([value, value, () => `${value()} && (${at} = ${int(4)})`, () => `${next}() > ${int(4)}`])();
      const step = () =>
        pick([
          `if (${test()}) { ${before()} ${change()} ${chance(0.4) ? change() : ''} }`,
          `if (${test()}) { ${before()} ${change()} }`,
          `if (${test()}) { if (${test()}) { ${before()} ${change()} } else ${change()} }`,
          `${value()} && (${at} = ${int(4)}, ${list}[${at}] = ${int(9)});`,
          `${value()} ? (${box}.n = ${int(9)}) : (${box}.part.n = ${int(9)});`,
        ]);
      const read = () =>
        pick([
          `${list}[${int(4)}]`,
          `${list}[${int(4)}]`,
          `${box}.items.length`,
          `${box}.items[${int(2)}]`,
          `${box}.part.n`,
          `${box}.n`,
          at,
        ]);
      if (isAsync) {
        // Two tasks that change the same things in turns.
        for (let i = 0; i < 2; i++)
          later(`${step()} await null; ${step()} const seen = ${read()}; return seen;`);
        return;
      }
      for (let i = 0; i < 2 + int(4); i++) line(step());
      for (let i = 0; i < 5; i++) define('any', read());
    },
    /** Values that go into an object or a list, and are found there later, also by other functions. */
    stored: () => {
      const [rows, prices, sums, add] = [fresh('rows'), fresh('prices'), fresh('sums'), fresh('f')];
      line(`const [${rows}, ${prices}] = [[], []];`);
      line(`const ${sums} = { n: 0 };`);
      line(`function ${add}(row) { ${pick(['', `${rows}.push(row);`])} ${sums}.n += row.price; }`);
      const change = () =>
        `if (p ${pick(['<', '>', '!==', '==='])} ${int(9)}) ${pick([`price = ${int(9)};`, 'price += p;', 'price++;'])}`;
      const store = () =>
        pick([
          `${rows}.push({ price });`,
          `${rows}.push({ p, price });`,
          `${rows}.push({ p: price, price: p });`,
          `${prices}.push(price);`,
          `${prices}.push(p, price);`,
          `${prices}.unshift(price);`,
          `${add}({ price, p });`,
          `${add}({ price: price });`,
          `${sums}.n += price;`,
          `${rows}[${int(3)}] = { price };`,
        ]);
      line(`for (const p of [${int(9)}, ${int(9)}, ${int(9)}]) {`);
      line(`  let price = ${pick(['p', 'p', 'p * 2', int(9)])};`);
      for (const one of [pick(['', '', store()]), change(), store(), pick(['', change(), change()])])
        line(`  ${one}`);
      line('}');
      const read = () =>
        pick([
          `${rows}[${int(3)}]?.price`,
          `${rows}.map((row) => row.price)`,
          `${rows}.reduce((sum, row) => sum + (row?.price ?? 0), 0)`,
          `${prices}[${int(3)}]`,
          `${prices}.at(-1)`,
          `${prices}.reduce((sum, one) => sum + one, 0)`,
          `${prices}.map((one) => one * 2)`,
          `${sums}.n`,
        ]);
      for (let i = 0; i < 4; i++) define('any', read());
      line(`let ${sums}b = 0; for (const one of ${prices}) ${sums}b += one;`);
    },
    /** An index in which one entry can replace another one, and a merge in which one value can replace another one. */
    index: () => {
      const [rows, byId, name] = [fresh('rows'), fresh('byId'), fresh('merged')];
      const row = () => `{ id: ${int(3)}, n: ${int(9)} }`;
      const isMap = chance(0.5);
      line(`const ${rows} = [${row()}, ${row()}, ${row()}, ${row()}];`);
      line(`const ${byId} = ${isMap ? 'new Map()' : '{}'};`);
      const put = (key, value) => (isMap ? `${byId}.set(${key}, ${value});` : `${byId}[${key}] = ${value};`);
      const get = (key) => (isMap ? `${byId}.get(${key})` : `${byId}[${key}]`);
      const [value, part] = pick([
        ['row.n', ''],
        ['row', '?.n'],
        [`(${get('row.id')} ?? 0) + row.n`, ''],
        [`row.n > ${int(9)} ? row.n : ${get('row.id')}`, ''],
      ]);
      line(
        pick([
          `for (const row of ${rows}) ${put('row.id', value)}`,
          `${rows}.forEach((row) => { ${put('row.id', value)} });`,
          `for (const row of ${rows}) if (row.n !== ${int(9)}) ${put('row.id', value)}`,
        ]),
      );
      if (chance(0.3)) line(put(int(3), pick(['undefined', 'null', int(9)])));
      for (let i = 0; i < 3; i++) define('any', `${get(i)}${part}`);
      line(`const ${name} = {};`);
      const source = () => `{ ${key()}: ${int(9)}, ${key()}: ${int(9)} }`;
      line(`for (const from of [${source()}, ${source()}]) {`);
      line(
        `  for (const k of Object.keys(from)) ${pick(['', `if (!(k in ${name})) `])}${name}[k] = from[k];`,
      );
      line('}');
      for (let i = 0; i < 2; i++) define('any', `${name}.${key()}`);
    },
    /** Functions that work with some values and fail with others. */
    failing: () => {
      const f = fresh('f');
      const body = pick([
        'o.n',
        'o[k]',
        'o.n.n',
        'o?.n.n',
        'o.at(k)',
        'k in o',
        '[...o, k]',
        '{ o.n = k; }',
        '{ o[k] = k; }',
        '{ o.n += 1; }',
        '{ o[k]++; }',
        '{ o?.push(k); }',
        '{ const { n } = o; return n; }',
        '{ const [first] = o; return first; }',
        '{ for (const x of o) k += x; return k; }',
      ]);
      line(`const ${f} = (o, k) => ${body};`);
      const given = () => pick(['undefined', 'null', '[1, 2]', `{ n: ${int(9)} }`, '{ n: { n: 1 } }']);
      for (let i = 0; i < 4; i++) line(`try { ${f}(${given()}, ${int(3)}); } catch {}`);
      define('any', `(() => { try { return ${f}(${given()}, ${int(3)}); } catch { return 'failed'; } })()`);
    },
    /** Callbacks that run often, so that the text of one value begins with the text of another one. */
    often: () => {
      const [first, second] = [fresh('l'), fresh('l')];
      const count = 11 + int(4);
      line(
        `const ${first} = Array.from({ length: ${count} }, (_, i) => ${pick(['i', `i + ${int(9)}`, 'i * 10'])});`,
      );
      line(
        `const ${second} = ${first}.map((n${pick(['', ', i'])}) => ${pick(['n', `n * ${int(9)}`, `n + 1`])});`,
      );
      for (const list of [first, second]) for (let i = 0; i < 2; i++) define('any', `${list}[${int(count)}]`);
    },
    /** Functions that change what they get, one that calls itself with something else, and one that gets replaced. */
    given: () => {
      const [add, put, visit] = [fresh('f'), fresh('f'), fresh('f')];
      const test = () => `x ${pick(['<', '>', '!==', '==='])} ${int(9)}`;
      const [one, two] = [define('list', '[]'), define('list', '[]')];
      const [first, second] = [make.object(), make.object()];
      const body = `(items, x) { ${pick(['', `if (${test()}) `, 'if (items) '])}items?.push(x); }`;
      const way = pick(['function', 'function', 'function', 'replaced', 'generator', 'declared twice']);
      const replaced = way === 'replaced' ? int(7) : -1;
      if (way === 'replaced') line(`let ${add} = ${body.replace(') {', ') => {')};`);
      else line(`function${way === 'generator' ? '*' : ''} ${add}${body}`);
      if (way === 'declared twice') line(`function ${add}(items, x) { return x; }`);
      line(`function ${put}(target, x, name = 'n') { if (${test()}) target[name] = x; return target; }`);
      line(`function ${visit}(node, items) {`);
      line(`  if (node.next) ${visit}(node.next, ${pick(['items', '[]', two])});`);
      line(`  if (node.n > ${int(9)}) items.push(node.n);`);
      line('}');
      for (let i = 0; i < 7; i++) {
        if (i === replaced)
          line(`${add} = (items, x) => { ${pick(['return x;', 'items.length = 0;', `${one}.push(-x);`])} };`);
        line(
          pick([
            `${add}(${pick([one, two, 'undefined'])}, ${int(9)});`,
            `if (${value()}) ${add}(${pick([one, two])}, ${int(9)});`,
            `${put}(${pick([first, second])}, ${int(9)}${chance(0.5) ? `, '${key()}'` : ''});`,
            `if (${value()}) ${put}(${pick([first, second])}, ${int(9)});`,
            `${visit}({ n: ${int(9)}, next: { n: ${int(9)} } }, ${pick([one, two])});`,
            `if (${value()}) ${visit}({ n: ${int(9)} }, ${pick([one, two])});`,
          ]),
        );
      }
      for (const items of [one, two])
        for (const end of ['.length', '[0]', '.at(-1)']) define('any', items + end);
      for (const target of [first, second])
        for (const name of ['n', key()]) define('any', `${target}.${name}`);
    },
    methods: () => {
      const name = `Form${++count}`;
      const test = () => `p ${pick(['<', '>', '!==', '==='])} ${int(9)}`;
      const check = pick([
        '',
        'this.state = { saved: 0, all: [] };',
        'this.n++;',
        `this.state.saved = ${int(9)};`,
      ]);
      line(`class ${name} {`);
      line(
        `  constructor(p) { this.n = p; this.state = { saved: p, all: [] }; this.on = () => { this.n = p; }; }`,
      );
      line(`  check(p) { ${check} return ${test()}; }`);
      line(`  submit(p) { if (${test()}) { ${pick(['', 'this.check(p);'])} this.state.saved = p; } }`);
      line(`  later(p) { if (this.check(p)) this.state.all.push(p); else this.n = p; }`);
      line(`  each(items) { items.forEach((p) => { if (${test()}) this.state.saved = p; }); }`);
      line(`  reset(p) { if (${test()}) this.on(); }`);
      line('}');
      const all = [fresh('form'), fresh('form')];
      for (const one of all) line(`const ${one} = new ${name}(${int(9)});`);
      const call = () =>
        pick([`submit(${int(9)})`, `later(${int(9)})`, `each([${int(9)}, ${int(9)}])`, `reset(${int(9)})`]);
      for (let i = 0; i < 6; i++) line(`${pick(all)}.${call()};`);
      for (const one of all)
        for (const path of ['n', 'state.saved', 'state.all.length', 'state.all[0]'])
          define('any', `${one}.${path}`);
    },
    /** Functions that hand on what they get. */
    passed: () => {
      const [add, both, put, box] = [fresh('f'), fresh('f'), fresh('f'), fresh('o')];
      const test = () => `x ${pick(['<', '>', '!==', '==='])} ${int(9)}`;
      const first = pick(['', '', '', `if (${test()}) items = [];`, `if (${test()}) return;`]);
      const other = pick(['', '', '', 'state.items = [];', "name = 'k';"]);
      line(`function ${add}(items, x) { ${first} items.push(x); }`);
      line(`function ${put}(target, name, x) { target[name] = x; }`);
      line(`function ${both}(state, x, name) {`);
      line(`  ${other} ${add}(state.items, x); ${put}(state.part, name, x);`);
      line('}');
      line(`const ${box} = { items: [${int(9)}], other: [], part: { n: ${int(9)}, k: ${int(9)} } };`);
      const own = define('list', `${box}.other`);
      const list = () => pick([`${box}.items`, `${box}.other`, own]);
      const name = () => pick(["'n'", "'k'"]);
      const step = () =>
        pick([
          `${add}(${list()}, ${int(9)});`,
          `${put}(${box}.part, ${name()}, ${int(9)});`,
          `${both}(${box}, ${int(9)}, ${name()});`,
        ]);
      for (let i = 0; i < 7; i++)
        line(
          pick([
            step(),
            `if (${value()}) ${step()}`,
            `if (${value()}) ${step()}`,
            `if (${value()}) { ${step()} ${step()} }`,
            `${value()} && ${add}(${list()}, ${int(9)});`,
            `for (const x of [${int(4)}, ${int(4)}]) if (x > ${int(3)}) ${add}(${list()}, x);`,
          ]),
        );
      for (const items of [`${box}.items`, own])
        for (const end of ['.length', '[0]', '.at(-1)']) define('any', items + end);
      for (const key of ['n', 'k']) define('any', `${box}.part.${key}`);
    },
    /** An object that gives another list each time. */
    getter: () => {
      if (chance(0.8)) return state.moved();
      const [lists, box] = [fresh('all'), fresh('o')];
      line(`const ${lists} = [[], []];`);
      line(`const ${box} = { n: 0, get items() { return ${lists}[this.n++ % 2]; } };`);
      for (let i = 0; i < 3; i++) line(`if (${value()}) ${box}.items.push(${int(9)});`);
      for (const at of [0, 1]) define('any', `${lists}[${at}].length`);
    },
  };

  /** An object that the package has made, and changes without being given it. */
  const ownedByOther = () => {
    const isInside = chance(0.4);
    const name = fresh('own');
    const part = key();
    const advance = () =>
      line(`other.advance${isInside ? 'Part' : ''}('${pick([part, part, key()])}', ${value()});`);
    const steps = [
      advance,
      advance,
      () => line(`other.read(${name});`),
      () => line(`${name}.${part} = ${value()};`),
      () => define('any', `${name}.${part}`),
      () => define('any', name),
    ];
    line(`const ${name} = other.own${isInside ? '.part' : ''};`);
    for (let i = 0; i < 5; i++) pick(steps)();
    define('any', `${name}.${part}`);
  };

  /** Values that change in the middle of an expression, in the condition itself, or only after a wait. */
  const passing = {
    count: () => {
      const [n, items] = [fresh('n'), fresh('items')];
      line(`let ${n} = ${pick([`${int(4)}`, `${int(4)}`, `'${int(4)}'`, 'null', '0.5'])};`);
      line(`const ${items} = [${int(9)}, ${int(9)}, ${int(9)}, ${int(9)}];`);
      const step = () => pick(['++', '--']);
      const steps = [
        () => define('any', `${n}${step()} ${pick(['+', '-', '*', '<'])} ${n}`),
        () =>
          define('any', `(${n} ${pick(['+=', '-=', '*='])} ${int(4)}) ${pick(['>', '+', '*'])} ${int(9)}`),
        () => define('any', `${items}[${n}${step()}]`),
        () => define('any', `[${n}${step()}, ${n}]`),
        () => define('any', `\`\${${n}${step()}} of \${${n}}\``),
        () => define('any', `other.read(${n}${step()}, ${n})`),
        () => line(`${items}[${n}++] = ${int(9)};`),
        () => line(`if (${n}${step()} > ${int(4)}) ${items}.push(${n});`),
        () => line(`if (${n}${step()} > ${int(4)}) ${n} = ${int(9)};`),
      ];
      for (let i = 0; i < 4; i++) pick(steps)();
      define('any', n);
      define('any', `${items}.length`);
    },
    condition: () => {
      const [list, seen, box] = [make.list(), fresh('seen'), fresh('box')];
      line(`const ${seen} = new Map([['a', ${int(9)}], ['b', ${int(9)}]]), ${box} = { n: ${int(9)} };`);
      const steps = [
        () => line(`if (${list}.push(${int(9)}) > ${2 + int(6)}) ${list}.pop();`),
        () => line(`if (${list}.pop() > ${int(9)}) ${list}.push(${int(9)});`),
        () => line(`if (${list}.shift() > ${int(9)}) ${list}.unshift(${int(9)});`),
        () => line(`if (${seen}.delete('${pick(['a', 'b', 'c'])}')) ${seen}.set('a', ${int(9)});`),
        () => line(`if (${seen}.set('c', 1).size > ${1 + int(3)}) ${seen}.delete('c');`),
        () => line(`if (${seen}.get('b') > ${int(9)}) ${seen}.clear();`),
        () => line(`if ((${box}.n += ${int(4)}) > ${int(9)}) ${box}.n = 0;`),
        () => line(`if (${box}.n++ > ${int(9)}) ${box}.n = 0;`),
        () => line(`if ((${box}.n = ${int(9)}) > ${int(9)}) ${box}.n = 0; else ${box}.last = 1;`),
      ];
      for (let i = 0; i < 5; i++) pick(steps)();
      const values = [`${list}.length`, `${list}[0]`, `${seen}.get('a')`, `${seen}.size`, `${box}.n`];
      for (const one of values) define('any', one);
    },
    order: () => {
      const [n, box] = [fresh('n'), fresh('box')];
      line(`let ${n} = ${int(4)}; const ${box} = { n: 0 };`);
      line(`switch (${pick([n, `${n}++`, `${n} + 1`])}) {`);
      const cases = [0, 1, 2].map((one) => `case ${one}:`);
      cases.splice(int(4), 0, 'default:');
      for (const one of cases) {
        const change = pick([`${n} = ${int(9)};`, `${n} += 2;`, `${box}.n = ${int(9)};`, `${box}.n++;`, '']);
        line(`  ${one}`);
        line(`    ${change}${chance(0.5) ? ' break;' : ''}`);
      }
      line('}');
      define('any', n);
      define('any', `${box}.n`);
    },
    /** No answer may say that a value with such a name was not changed by code that waits before it does. */
    wait: () => {
      const name = fresh('tooLate');
      const isProperty = chance(0.4);
      const place = isProperty ? `${name}.n` : name;
      line(`let ${name} = ${isProperty ? `{ n: ${int(9)} }` : int(9)};`);
      const change = `await ${pick(['null', '1', 'Promise.resolve()'])}; ${place} = ${int(9)};`;
      later(pick([`if (${value()}) { ${change} }`, `if (${value()}) return; ${change}`]));
      define('any', place);
    },
    fields: () => {
      const [name, made] = [fresh('Part'), fresh('part')];
      line(`class ${name} {`);
      line(`  a = ${value()};`);
      line(`  b = ${pick(['this.a', 'this.a + 1', value()])};`);
      line(`  constructor(p) {`);
      line(`    if (p) this.${pick(['a', 'b'])} = ${int(9)};`);
      line('  }');
      line('}');
      line(`const ${made} = new ${name}(${value()});`);
      line(`if (${value()}) ${made}.${pick(['a', 'b'])} = ${value()};`);
      define('any', `${made}.a`);
      define('any', `${made}.b`);
    },
  };

  /** What `this` is in places where no call of the program tells it. */
  const selves = {
    fields: () => {
      // The reference cannot see private fields, and knows that objects with such names have some.
      const [name, made] = [fresh('C'), fresh('part')];
      const isChild = chance(0.5);
      if (isChild) line(`class ${name}Base { base = [${int(9)}]; first = this.base.length; }`);
      line(`class ${name}${isChild ? ` extends ${name}Base` : ''} {`);
      const fields = [
        `  a = ${value()};`,
        `  ask = () => this.${pick(['a', 'n'])};`,
        `  n = [this].length + ${int(9)};`,
        `  text = \`\${this.a} of \${this.n}\`;`,
        `  list = [1, 2].map((x) => x + this.n);`,
        `  #n = this.a;`,
        `  ['key' + ${int(3)}] = ${pick(['() => this.n', 'this.n', '[this.a]'])};`,
        `  none;`,
        `  static named = this.name;`,
        `  static { this.count = ${int(9)}; }`,
        `  own() { return this.#n; }`,
      ];
      const kept = fields.filter(() => chance(0.7));
      for (const field of kept) line(field);
      if (!kept.some((field) => field.includes(' #n'))) line('  #n = 0;');
      if (chance(0.6)) {
        line('  constructor(p) {');
        if (isChild) line(`    ${pick(['super();', 'super(p);', '(() => super(p))();'])}`);
        line(`    this.${pick(['a', 'n', 'p'])} = p;`);
        line('  }');
      }
      line('}');
      line(
        `const ${made} = ${pick([`new ${name}(${value()})`, `new ${name}(${value()})`, `Reflect.construct(${name}, [${value()}])`])};`,
      );
      for (const one of ['a', 'n', 'text', 'list', 'ask?.()', 'own?.()']) define('any', `${made}.${one}`);
      define('any', `${name}.${pick(['named', 'count'])}`);
    },
    parent: () => {
      const [name, seen, made] = [fresh('Child'), fresh('seen'), fresh('child')];
      line(`const ${seen} = [];`);
      line(`class ${name} extends other.Parent {`);
      if (chance(0.5)) line(`  mark = ${pick(['this.n', '[this.n, this.a]', '() => this.n'])};`);
      if (chance(0.7)) {
        line('  begin(a, b) {');
        line(`    ${pick(['this.a = a + b;', `${seen}.push(a, b);`, 'this.a = [a, b];'])}`);
        line('  }');
      }
      if (chance(0.6)) {
        line('  constructor(p, q) {');
        line(
          `    super(p, ${pick(['q', `(x) => ${seen}.push(x)`, `function visit(x) { ${seen}.push(x); }`])});`,
        );
        line('    this.done = p;');
        line('  }');
      }
      line('}');
      line(`const ${made} = new ${name}(${int(7)}, ${int(9)});`);
      for (const key of ['n', 'a', 'done']) define('any', `${made}.${key}`);
      // The parent class can throw, and only the package catches the error.
      const tried = fresh('tried');
      line(`function ${tried}(p) {`);
      line(`  if (p > ${int(9)}) ${seen}.push(p);`);
      line(`  const one = new ${name}(p, ${int(9)});`);
      line('  return one.n;');
      line('}');
      for (let i = 0; i < 3; i++) define('any', `other.attempt(${tried}, ${int(10)})`);
      define('any', `${seen}.length`);
    },
    ofLanguage: () => {
      const [name, made] = [fresh('Own'), fresh('own')];
      const parent = pick(['Error', 'Array', 'Map', 'Set', 'Object', 'null']);
      line(`class ${name} extends ${parent === 'null' ? '(class {})' : parent} {`);
      line(`  a = ${value()};`);
      const own = { Error: 'this.message', Array: 'this.length', Map: 'this.size', Set: 'this.size' };
      line(`  n = ${pick(['this.a', '[this.a].length', own[parent] ?? 'this.a'])};`);
      if (chance(0.5)) line(`  ask = () => ${pick(['this.a', '[this.n]', 'this'])};`);
      const hasConstructor = chance(0.5);
      if (hasConstructor) line(`  constructor(p) { super(); this.p = ${pick(['p', '[this.a, p]'])}; }`);
      line('}');
      line(`const ${made} = new ${name}(${parent === 'Error' && !hasConstructor ? text() : ''});`);
      for (const one of ['a', 'n', 'p', 'ask?.()']) define('any', `${made}.${one}`);
      define('any', made);
    },
    called: () => {
      const [self, result] = [fresh('self'), fresh('called')];
      line(`const ${self} = { n: ${int(9)} };`);
      line(`const ${result} = other.callOn(${self}, function (x) {`);
      line(`  this.n ${pick(['+=', '='])} x;`);
      line(`  return ${pick(['this', 'this.n', '[1].map(() => this.n)'])};`);
      line(`}, ${int(9)});`);
      define('any', result);
      define('any', `${self}.n`);
    },
  };

  /** Comparisons of two lists that come from the same elements in different ways. */
  const comparison = () => {
    const isObjects = chance(0.3);
    const element = () => (isObjects ? `{ n: ${int(6)}, s: ${text()} }` : pick([String(int(9)), text()]));
    const from = fresh('l');
    line(`const ${from} = [${Array.from({ length: 2 + int(6) }, element).join(', ')}];`);
    const part = isObjects ? '.n' : '';
    const test = (x) =>
      pick([`${x}${part} > ${int(6)}`, `${x}${part} !== ${int(6)}`, `${x}${part} < ${2 + int(7)}`]);
    const compare = () => {
      const [x, y] = chance(0.5) ? ['p', 'q'] : ['q', 'p'];
      return `(p, q) => ${x}${part} ${pick(['>', '>', '>', '<', '-'])} ${y}${part}`;
    };
    const steps = [
      () => `.filter((x) => ${test('x')})`,
      () => `.filter((x) => ${test('x')})`,
      () => `.toSorted(${compare()})`,
      () => `.toSorted(${compare()})`,
      () => `.slice(${int(3)}${chance(0.5) ? `, ${pick([-1, 3, 4])}` : ''})`,
      () => `.concat(${pick([from, element(), `[${element()}, ${element()}]`])})`,
      () => pick(['.toReversed()', '.flat()', '.map((x) => x)', `.toSpliced(${int(3)}, 1)`]),
      () => `.flatMap((x) => ${test('x')} ? [x] : [])`,
    ];
    const way = () => {
      const name = fresh('l');
      const chain = Array.from({ length: 1 + int(2) }, () => pick(steps)()).join('');
      const kind = int(5);
      if (kind === 0) {
        line(`const ${name} = [];`);
        line(
          `for (const x of ${from}) { if (${test('x')}) ${name}.${pick(['push', 'push', 'unshift'])}(x); }`,
        );
      } else if (kind === 1) {
        line(`const ${name} = [...${from}];`);
        line(
          `${name}.${pick([`sort(${compare()})`, `sort(${compare()})`, `splice(${int(4)}, 1)`, 'pop()', 'shift()', 'reverse()'])};`,
        );
      } else line(`const ${name} = ${kind === 2 ? 'Array.from' : ''}(${from}${chain});`);
      return name;
    };
    const [first, second] = [way(), chance(0.3) ? from : way()];
    const [open, close] = pick([
      ['', ''],
      ['', ''],
      ['', ''],
      ['new Set(', ')'],
      ['{ a: [1], b: ', ' }'],
      ['[0, ', ']'],
    ]);
    line(
      `try { assert.${pick(['deepEqual', 'deepStrictEqual'])}(${open}${first}${close}, ${open}${second}${close}); } catch {}`,
    );
  };

  for (const first of [make.object, make.nested, make.list, make.number, make.map]) first();
  const groups = [make, properties, properties, change, outside, outside, calls, calls, flow, flow, waiting];
  for (let i = 0; i < 22; i++) pick(Object.values(pick(groups)))();
  // These came later. With numbers of their own, the lines before stay the same for every seed.
  random = randomFrom(seed ^ 0x2545f491);
  for (let i = 0; i < 5; i++) pick([updates.shared, updates.shared, ...Object.values(lookups)])();
  random = randomFrom(seed ^ 0x51ab07e3);
  for (let i = 0; i < 2; i++) pick(Object.values(engine))();
  for (let i = 0; i < 2; i++) rounds();
  for (let i = 0; i < 4; i++) pick(Object.values(hidden))();
  const date = `new Date('2026-0${1 + int(9)}-0${1 + int(9)}T0${int(10)}:${10 + int(50)}Z')`;
  const local = ['getDate()', 'getDay()', 'getHours()', 'toString()', 'toLocaleDateString()', 'getUTCDate()'];
  define('any', `${date}.${pick(local)}`);
  line(`${pick(['function*', 'async function*'])} steps() { yield 1; }`);
  define('any', pick(['steps()', '[1].values()', `[steps(), ${int(3)}]`, 'new Set([2]).values()']));
  random = randomFrom(seed ^ 0x3c6ef372);
  everyday.merge();
  for (const one of Object.values(everyday)) one();
  random = randomFrom(seed ^ 0x1f83d9ab);
  line(`const assert = require('node:assert');`);
  for (let i = 0; i < 4; i++) comparison();
  specialComparisons(seed, line);
  random = randomFrom(seed ^ 0x5be0cd19);
  for (let i = 0; i < 4; i++) pick(Object.values(state))();
  random = randomFrom(seed ^ 0x9b05688c);
  ownedByOther();
  random = randomFrom(seed ^ 0xc67178f2);
  for (let i = 0; i < 5; i++) pick(Object.values(passing))();
  random = randomFrom(seed ^ 0xca273ece);
  for (let i = 0; i < 4; i++) pick(Object.values(selves))();
  return lines.join('\n');
}
