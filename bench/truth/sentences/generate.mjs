// Random programs for the check of sentences: all that answers make statements about, in small pieces.
import { randomFrom } from '../generate.mjs';

const KEYS = ['a', 'b', 'c', 'id', 'name', 'port'];
const WORDS = ['x', 'eu', 'host', '', '12', '7up'];

/** A package that is not recorded. It says what it changes when the plain run asks for it. */
export const OTHER = `
const changed = globalThis.__changed ?? (() => {});
const put = (object, key, value) => { object[key] = value; changed(object, key, value); };
const inner = (object) => Object.values(object).find((x) => typeof x === 'object' && x !== null && !Array.isArray(x));
let kept = null;
let count = 0;
const other = {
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
};
for (const name of Object.keys(other)) {
  exports[name] = (...args) => other[name](...args);
  exports[name].isOther = true;
}
`;

/** The text of a program. It never ends with an error, and every rejection is dealt with. */
export function sentences(seed) {
  const random = randomFrom(seed);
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
      const name = `process.env.HOWCOME_${pick(['A', 'B', 'C'])}`;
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

  for (const first of [make.object, make.nested, make.list, make.number, make.map]) first();
  const groups = [make, properties, properties, change, outside, outside, calls, calls, flow, flow, waiting];
  for (let i = 0; i < 22; i++) pick(Object.values(pick(groups)))();
  return lines.join('\n');
}
