// Random programs for the behaviour check: asynchronous code in any order, and mistakes with their error messages.
import { generate as statements, randomFrom } from '../truth/generate.mjs';

const KEYS = ['a', 'b', 'id', 'name'];

/** Expressions and statements that often throw. They only use the names that `SETTING` declares. */
function mistakes(random) {
  const int = (n) => Math.floor(random() * n);
  const pick = (list) => list[int(list.length)];
  const literal = () =>
    pick([
      'null',
      'undefined',
      '5',
      "'text'",
      'true',
      '{}',
      '[]',
      '[1, null]',
      '10n',
      '() => 1',
      'Symbol("s")',
    ]);
  const name = () =>
    pick(['nothing', 'none', 'five', 'text', 'object', 'list', 'arrow', 'Thing', 'frozen', 'proxy']);
  const access = (depth = 0) => {
    const base = depth > 1 || random() < 0.5 ? name() : value(depth + 1);
    const link = pick([
      () => `.${pick(KEYS)}`,
      () => `?.${pick(KEYS)}`,
      () => `[${int(3)}]`,
      () => `['${pick(KEYS)}']`,
      () => `[text]`,
      () => `\n    .${pick(KEYS)}`,
      () => `?.[five]`,
    ]);
    return `${base}${link()}`;
  };
  const args = () => pick(['', 'five', '...list', '...nothing', '...five', 'none, ...object', '...text, 1']);
  function value(depth = 0) {
    if (depth > 2) return name();
    return pick([
      name,
      name,
      () => access(depth),
      () => `${access(depth)}(${args()})`,
      () => `${name()}(${args()})`,
      () => `new ${name()}(${args()})`,
      () =>
        `(${value(depth + 1)} ${pick(['+', '-', '*', '<', '==', '&&', '||', '??', ','])} ${value(depth + 1)})`,
      () => `(${literal()})`,
      () => `[${args()}]`,
      () => `\`<\${${value(depth + 1)}}>\``,
      () => `(${name()} ? ${value(depth + 1)} : ${value(depth + 1)})`,
      () => `${pick(['typeof ', '-', '!', 'void ', 'delete ', '~', '+'])}${access(depth)}`,
    ])();
  }
  const pattern = () =>
    pick([
      '{ a }',
      '{ a: { b } }',
      '[a]',
      '[a, , b]',
      '{ a = 1, ...b }',
      '[a = 2, ...b]',
      '[{ a }]',
      '{ a: [b] }',
    ]);
  const made = () =>
    pick([
      () => value(1),
      () => access(),
      () => `(() => ${access()})()`,
      () => `[1].map(() => ${pick(['this.none.a', access()])})`,
      () => `[1, 2].map((x) => ${access()} + x).concat(${value(1)})`,
      () => `() => ${access()}`,
      () => `this.${pick(KEYS)}.${pick(KEYS)}`,
      () => `new (class Inner { b = ${access()}; })()`,
    ])();
  const member = () =>
    pick([
      () => `a = ${made()};`,
      () => `b = ${made()};`,
      () => `#p = ${made()};`,
      () => `static a = ${made()};`,
      () => `static { ${access()}; }`,
      () => `[${pick(["'i' + 'd'", 'five', value(1)])}] = ${made()};`,
      () => `id;`,
      () => `get id() { return ${made()}; }`,
      () => `set id(x) { ${access()}; }`,
      () => `[Symbol.toPrimitive]() { return ${made()}; }`,
      () => `static 'quoted name'() { return ${made()}; }`,
      () => `static #q = 1; static ask() { return this.#r(); } static #r() { return ${made()}; }`,
    ])();
  const someClass = () => {
    const members = Array.from({ length: 1 + int(4) }, member).join('\n    ');
    const parent = pick(['', '', ' extends Thing', ' extends Error']);
    return `class ${pick(['', 'Own'])}${parent} {\n    ${members}\n  }`;
  };
  const statement = pick([
    () =>
      `const Made = ${someClass()};\n  const made = new Made(${args()});\n  return ${pick(['made.a', 'made.id', 'made.b?.()', '(made.id = 1)', '`${made}`', "Made['quoted name']()", 'Made.ask?.()', 'Object.keys(made)'])};`,
    () => `const made = new (${someClass()})(five); return [made.a?.(), made.id];`,
    () => `return ${value()};`,
    () => `return ${value()};`,
    () => `return ${value()};`,
    () => `const ${pattern()} = ${value(1)}; return [typeof a, typeof b];`,
    () => `var a, b; (${pattern()} = ${value(1)}); return [a, b];`,
    () => `return ((${pattern()}) => 1)(${value(1)});`,
    () => `for (const ${pick(['a', pattern()])} of ${value(1)}) seen.push(1);`,
    () => `for (const a in ${value(1)}) seen.push(a);`,
    () => `const a = 1; a ${pick(['=', '+=', '??='])} ${value(1)};`,
    () => `${access()} ${pick(['=', '+=', '??=', '||='])} ${value(1)};`,
    () => `${access()}++;`,
    () => `return ${value(1)} instanceof ${name()};`,
    () => `return ${value(1)} in ${name()};`,
    () => `return early; let early = ${value(1)};`,
    () => `return missing${int(3)}.${pick(KEYS)};`,
    () => `class Other extends ${value(1)} {} return new Other().a;`,
    () => `return new (class { #p = 1; static read(o) { return o.#p; } })().constructor.read(${name()});`,
    () =>
      `throw ${pick(['new RangeError(text)', 'none', 'five', 'object', 'Object.assign(new Error("e"), { code: 1 })'])};`,
    () => `return JSON.parse(${pick(["'{'", "'[1,]'", 'text', 'nothing', "''"])});`,
    () =>
      `return structuredClone({ x: ${pick(['arrow', 'Thing', 'proxy', 'object', '{ m() { return 1; } }'])} });`,
    () => `return [].reduce(${name()});`,
    () => `return list.map(${name()});`,
    () => `return new Array(${pick(['-1', '1.5', 'five'])}).length;`,
    () => `return Reflect.construct(${name()}, ${pick(['[]', 'none', 'list'])});`,
    () => `return Object.defineProperty(${name()}, 'a', { get: ${name()} });`,
    () => `return ${name()}.toString().length > 0 && String(${name()});`,
    () => `return ${name()}\`a\${${value(1)}}b\`;`,
    () => `try { ${access()}(); } finally { seen.push('finally'); }`,
    () => `try { throw ${value(1)}; } catch ({ message }) { return typeof message; }`,
  ]);
  return statement();
}

/** An asynchronous function that logs what it reaches. */
function asynchronous(random, id) {
  const int = (n) => Math.floor(random() * n);
  const pick = (list) => list[int(list.length)];
  let step = 0;
  const log = () => `log('${id}.${++step}');`;
  const promise = (depth = 0) =>
    pick([
      () => `later(${int(9)})`,
      () => `Promise.resolve(${int(9)})`,
      () => `Promise.reject(new Error('r${int(9)}'))`,
      () => `${int(9)}`,
      () => `{ then(done) { log('then'); done(${int(9)}); } }`,
      () => `new Promise((done) => queueMicrotask(() => done(${int(9)})))`,
      () => `new Promise((done, fail) => ${pick(['done', 'fail'])}(${int(9)}))`,
      () => `new Promise((done) => process.nextTick(done, ${int(9)}))`,
      () =>
        depth
          ? 'later(1)'
          : `Promise.${pick(['all', 'allSettled', 'race', 'any'])}([${promise(1)}, ${promise(1)}])`,
      () => (depth ? 'later(2)' : `(async () => { ${log()} return ${promise(1)}; })()`),
      () => (depth ? 'later(3)' : `later(4).then((x) => x * 2).finally(() => ${promise(1)})`),
      () => (depth ? 'later(5)' : `${promiseObject()}.then((x) => [x], (e) => String(e))`),
      () => (depth ? 'later(6)' : `${promiseObject()}.catch((e) => { log('caught'); throw e; })`),
    ])();
  const promiseObject = () => pick([`later(${int(9)})`, `Promise.reject(${int(9)})`, `Promise.resolve([1])`]);
  const statement = (depth) =>
    pick([
      log,
      () => `show(await ${promise()});`,
      () => `show(await ${promise()});`,
      () => (depth > 1 ? log() : `if (${int(2)}) { ${body(depth + 1)} } else { ${body(depth + 1)} }`),
      () => (depth > 1 ? log() : `for (let i = 0; i < ${1 + int(3)}; i++) { ${body(depth + 1)} }`),
      () => (depth > 1 ? log() : `try { ${body(depth + 1)} } catch (e) { show(e); } finally { ${log()} }`),
      () =>
        `for await (const x of ${pick(['numbers(3)', `[${promise()}, 2]`, 'new Set([1, later(2)])'])}) { show(x); ${pick(['', 'break;', 'continue;'])} }`,
      () =>
        `const g${++step} = numbers(4); show(await g${step}.next()); show(await g${step}.${pick(['next(5)', 'return(6)', "throw(new Error('g')).catch(String)"])});`,
      () => `${promiseObject()}.then(show, show);`,
      () => `await null; ${log()}`,
    ])();
  const body = (depth = 0) => Array.from({ length: 1 + int(4) }, () => statement(depth)).join('\n  ');
  return `async function task${id}() {
  ${body()}
}`;
}

const SETTING = `const seen = [];
const nothing = undefined, none = null, five = 5, text = 'text';
const object = { a: 1, b: { id: 2 }, name() { return this.a; } };
const list = [1, { a: 2 }, 'x'];
const arrow = (x) => x;
class Thing { constructor(x) { this.a = x; } b() { return this.a.b.c; } get id() { throw new Error('getter'); } }
const frozen = Object.freeze({ a: 1, b: [1] });
const proxy = new Proxy({ a: 1 }, { get: (of, key) => (seen.push(String(key)), of[key]) });
const later = (x) => new Promise((done) => setImmediate(done, x));
async function* numbers(n) { try { for (let i = 0; i < n; i++) yield i === 1 ? later(i) : i; } finally { log('closed'); } }
/** The names in the stack trace, without the functions that all programs have. */
const names = (e) => (typeof e.stack === 'string' ? e.stack : '').split('\\n')
  .map((line) => /^ {4}at (.*?) ?\\(?(?:file:|\\/)\\S*program\\d+\\.m?js:/.exec(line)?.[1]).filter((name) => name !== undefined)
  .join().replace(/,?(attempt|values|(async )?(exports\\.run|Module\\.<anonymous>|Object\\.run)).*/, '');
const place = (e) => /program\\d+\\.m?js:(\\d+:\\d+)/.exec(e?.stack ?? '')?.[1];
const log = (text) => console.log(text);
const show = (x) => x instanceof Error
  ? console.log(x.name, '|', x.message, '|', x.constructor.name, place(x), Object.keys(x), names(x))
  : console.log(x);
const attempt = (run) => {
  let result;
  try { result = run(); } catch (e) { show(e); return; }
  try { console.log(result, seen.splice(0).join()); } catch (e) { show(e); }
};`;

/** The text of a program that exports a function `run`. */
export function program(seed, isModule) {
  const random = randomFrom(seed);
  const names = [0, 1, 2];
  const state = statements(seed);
  const inner = state.map(({ code }) => code).join('\n');
  const last = state.at(-1)?.names ?? [];
  const parts = [
    isModule ? '' : random() < 0.5 ? "'use strict';" : '',
    SETTING,
    ...Array.from({ length: 12 }, () => `attempt(() => {\n  ${mistakes(random)}\n});`),
    ...names.map((id) => asynchronous(random, id)),
    `function values() {\n${inner}\nconsole.log(${last.map((name) => `{ ${name} }`).join(', ')});\n}`,
    `${isModule ? 'export const run =' : 'exports.run ='} async () => {
  try { values(); } catch (e) { show(e); }
  await Promise.allSettled([${names.map((id) => `task${id}().catch(show)`).join(', ')}]);
};`,
  ];
  return `${parts.filter(Boolean).join('\n')}\n`;
}

/** A program that dies: of the first mistake that throws, or of a rejection that nobody handles. */
export function crash(seed) {
  const random = randomFrom(seed);
  const wrap = [
    (code) => `(() => {\n  ${code}\n})();`,
    (code) => `(async () => {\n  ${code}\n})();`,
    (code) => `setImmediate(() => {\n  ${code}\n});`,
    (code) => `later(1).then(() => {\n  ${code}\n});`,
    (code) => `[1].forEach(function () {\n  ${code}\n});`,
  ];
  const parts = Array.from({ length: 12 }, () => wrap[Math.floor(random() * wrap.length)](mistakes(random)));
  return `${SETTING}\n${parts.join('\n')}\n`;
}
