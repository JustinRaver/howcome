// A chain can be longer than a line. An error in it has to show the line that it shows without howcome.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { howcome, temporaryFolder } from './helpers/record.mjs';

const CHAINS = [
  'text\n.a.id++',
  '--text\n.a.id',
  'text\n.a.id += 1',
  'text\n.a.id ??= 1',
  'text\n.a[key]++',
  'text\n.a[\nkey] += 1',
  'text\n.a.id = 1',
  'delete text\n.a.id',
  'delete text\n.a[key]',
  'nothing()\n.id++',
  'delete text\n.at(9)\n.id',
  'text?.length(5)\n.b',
];

const SOURCE = `const text = 'x', key = 'id', nothing = () => undefined;
const lineOf = (error) => error.stack.split('\\n').find((line) => line.includes('main.js')).match(/:(\\d+):/)[1];
${CHAINS.map((code) => `try {\n${code};\n} catch (error) { console.log(lineOf(error)); }`).join('\n')}`;

test('an error in a chain over several lines has the line that it has without howcome', (t) => {
  const folder = temporaryFolder(t, { 'main.js': SOURCE });
  const plain = spawnSync(process.execPath, ['main.js'], { cwd: folder, encoding: 'utf8' }).stdout;
  assert.equal(plain.trim().split('\n').length, CHAINS.length);
  assert.equal(howcome(folder, '--quiet', 'node', 'main.js').stdout, plain);
});

/** Statements that fail, with every place that V8 chooses by another rule. */
const FAILING = [
  ...[
    'none.id;',
    'none[key];',
    'text.none.id;',
    'text.at(9).id;',
    'text?.none.id;',
    'none.id();',
    'text.none();',
  ],
  ...['text.at(0).none();', 'text[key]();', '(text.none)();', 'text.delete();', 'text.none`x`;', 'none();'],
  ...['none.id = 1;', 'none[key] = 1;', 'none[key] += 1;', 'none.id++;', '--none.id;', 'delete none[key];'],
  ...['one.n += 1n;', 'one.n *= big;', 'one.n -= one.n + big;', 'one.n + 1 + big;', '(one.n) * big;'],
  ...['this.none.id;', 'new none();', 'new (text.at(9))();', 'print(...one);', 'print(...one, 1);'],
  ...[
    '[1, ...one.n];',
    '[...none];',
    'for (const x of one.n);',
    'for (const x of one.n + 1);',
    'const [a] = one.n;',
  ],
  ...[
    'let a; [a] = one.n;',
    'const { a } = one.none;',
    '(([a]) => a)(5);',
    'const { a: [b] } = one;',
    'const { n: [b] } = one;',
    'const { a: { b: c } } = one;',
    'const { a: b } = none;',
  ],
  ...[
    '(function named(x, [a]) {})(5);',
    'class A extends one.n {}',
    'class A extends none {}',
    'missing.id;',
  ],
  ...[
    'return missing;',
    'return missing.id;',
    'return -missing;',
    'return [missing];',
    'return big + missing;',
  ],
  ...[
    'throw missing;',
    'if (missing) a;',
    'const b = missing.id;',
    'print(missing);',
    'return later; let later;',
  ],
  ...['class A { #p; m() { this.#p(); } } new A().m();', 'class A { #p; m(x) { x.#p; } } new A().m(one);'],
  ...['class A { #p; m(x) { x.#p = 1; } } new A().m(one);', 'yield* one.n;', 'return yield* one.at;'],
];

test('errors have the line, the column and the message that they have without howcome', (t) => {
  const source = `const text = 'x', key = 'id', none = undefined, one = { n: 1 }, big = 1n, print = () => {};
const show = (f, error) => console.log(error.message, error.stack.split('\\n').find((l) => l.includes('main.js')).match(/:\\d+:\\d+/)[0]);
${FAILING.map((code, i) => {
  const isYield = code.includes('yield');
  const call = isYield ? `[...f${i}.call({})]` : `f${i}.call({})`;
  return `function${isYield ? '*' : ''} f${i}() { ${code} }\ntry { ${call}; console.log('no error'); } catch (error) { show(f${i}, error); }`;
}).join('\n')}`;
  const folder = temporaryFolder(t, { 'main.js': source });
  const plain = spawnSync(process.execPath, ['main.js'], { cwd: folder, encoding: 'utf8' }).stdout;
  assert.equal(plain.trim().split('\n').length, FAILING.length);
  assert.deepEqual(howcome(folder, '--quiet', 'node', 'main.js').stdout.split('\n'), plain.split('\n'));
});

test('an error with the text of a function in its message shows no frames of the recorder', (t) => {
  const folder = temporaryFolder(t, {
    'main.js': `const base = () => 1;
[1].forEach(function () {
  class Other extends base {}
});`,
  });
  const linesOf = (text) => text.replace(/(:\d+):\d+/g, '$1').replace(/^ *\^$/m, '^');
  const plain = spawnSync(process.execPath, ['main.js'], { cwd: folder, encoding: 'utf8' }).stderr;
  assert.match(plain, /Class extends value \(\) => 1 is not a constructor/);
  assert.equal(linesOf(howcome(folder, '--quiet', 'node', 'main.js').stderr), linesOf(plain));
});
