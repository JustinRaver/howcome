// What answers say about single steps.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { Run } from '../dist/answer/run.js';
import { lastRun } from '../dist/trace/folder.js';
import { howcome, investigate, temporaryFolder } from './helpers/record.mjs';

/** Records a program and gives a function that asks about a line and joins all notes of the answer. */
function ask(t, program) {
  const folder = temporaryFolder(t, { 'main.js': program });
  const { investigation } = investigate(folder, 'node', 'main.js');
  const [file] = investigation.trace.header.files;
  return (line, expression = null) => {
    const { summary, steps } = investigation.at(file, { path: 'main.js', line, column: null }, expression);
    return [summary, ...steps.flatMap(({ notes }) => notes)].join('\n');
  };
}

test('where a regular expression started', (t) => {
  const why = ask(
    t,
    `const plain = /b/;
plain.lastIndex = 2;
const one = plain.test('abab');
const all = /b/g;
all.lastIndex = 2;
const two = all.test('abab');
const three = all.test('ababab');`,
  );
  assert.doesNotMatch(why(3), /started at/);
  assert.match(why(6), /all\.test\("abab"\) gave true \(it started at lastIndex 2\)/);
  assert.match(why(7), /gave true \(it started at lastIndex 4, where the match before ended\)/);
});

test('an argument that then() ignores', (t) => {
  const why = ask(
    t,
    `const load = async (x) => x;
(async () => {
  const a = await load(1).then(Promise.resolve(2));
  const b = await load(1).then((x) => x + 1);
  const c = await load(1).then(undefined);
})();`,
  );
  assert.match(why(3), /then\(\) ignores this argument, because it is not a function/);
  assert.doesNotMatch(why(4), /ignores/);
  assert.doesNotMatch(why(5), /ignores/);
});

test('a function as a key', (t) => {
  const why = ask(
    t,
    `const rates = { eu: 1 };\nconst region = String('EU');\nconst rate = rates[region.toLowerCase];`,
  );
  const answer = why(3);
  assert.match(answer, /the key is function toLowerCase, not a text; the object has "eu"/);
  assert.doesNotMatch(answer, /native code/);
});

test('what a builtin gives to a callback', (t) => {
  const why = ask(t, `const names = [{ id: 'b' }].map((account) => {\n  return account.id;\n});`);
  assert.match(why(2), /the function gave "b" for \{ id: "b" \}|called by \[.*\]\.map for \{ id: "b" \}/);
});

test('texts are stored in small programs', (t) => {
  const folder = temporaryFolder(t, {
    'main.js': `const e = new (require('events'))(); e.on('x', () => {}); if (e.listenerCount('x') === 1 && e) e.nope.boom;`,
  });
  const { stdout } = (howcome(folder, '--quiet', 'node', 'main.js'), howcome(folder, 'why'));
  assert.match(stdout, /e\.nope is undefined: the object has no "nope"/);
  assert.doesNotMatch(stdout, /not stored/);
});

test('an error in an exit handler of the program', (t) => {
  const folder = temporaryFolder(t, {
    'main.js': `const o = JSON.parse('{}');\nprocess.on('exit', () => {\n  o.a.b;\n});`,
  });
  assert.equal(howcome(folder, '--quiet', 'node', 'main.js').status, 1);
  const { stdout } = howcome(folder, 'why');
  assert.match(stdout, /Cannot read properties of undefined \(reading 'b'\)/);
  assert.match(stdout, /main\.js:3 +o\.a\.b;/);
});

test('names on a line', (t) => {
  const folder = temporaryFolder(t, {
    'main.js': `let count = 0;\nfor (const n of [1, 2]) count += n;\nconsole.log(count + 1, count * 2);`,
  });
  howcome(folder, '--include', 'nothere', 'node', 'main.js');
  assert.equal(
    howcome(folder, 'why', 'main.js:2', 'cuont').stderr,
    'howcome: Nothing on line 2 matches cuont. Did you mean count? These have values there: count, n.\n',
  );
  const { values } = JSON.parse(howcome(folder, 'values', 'main.js:3', '--json').stdout);
  assert.deepEqual(
    values.map(({ expression, value }) => `${expression}: ${value}`),
    ['count + 1: 4', 'count * 2: 6', 'console.log(count + 1, count * 2): undefined'],
  );
});

test('a package that was not there', (t) => {
  const folder = temporaryFolder(t, { 'main.js': `const a = Number('1');` });
  const { status, stderr } = howcome(folder, '--include', 'nothere', 'node', 'main.js');
  assert.equal(status, 0);
  assert.equal(stderr, '\nhowcome: --include nothere: no file of a package with that name ran.\n');
});

test('a long line is cut around the step', (t) => {
  const start = Array.from({ length: 12 }, (_, i) => `const value${i} = ${i};`).join(' ');
  const folder = temporaryFolder(t, { 'main.js': `${start} const o = {}; o.missing.name;` });
  howcome(folder, '--quiet', 'node', 'main.js');
  assert.match(howcome(folder, 'why').stdout, /main\.js:1 +…[^\n]*o\.missing\.name;\n/);
});

/** Translates `€` to `let` in front of code of its own, first for a look at the file and then to run it. */
const TOOL = `
const { readFileSync } = require('node:fs');
const VLQ = 'AACA';
const translate = (source, path) => {
  const { length } = source.split('\\n');
  const mappings = ';;AAAA' + (';' + VLQ).repeat(length - 1);
  const map = JSON.stringify({ version: 3, sources: [path], names: [], mappings });
  return '/* added */(() => {\\nconst __help = (x) => x;\\n' + source.replaceAll('€', 'let') + '})();' +
    '\\n//# sourceMappingURL=data:application/json;base64,' + Buffer.from(map).toString('base64');
};
const load = (path) => translate(readFileSync(path, 'utf8'), path);
require('node:module').registerHooks({
  load: (url, context, next) =>
    url.endsWith('.euro')
      ? { format: 'commonjs', shortCircuit: true, source: load(require('node:url').fileURLToPath(url)) }
      : next(url, context),
});
require.extensions['.euro'] = (module, path) => module._compile(load(path), path);`;

test('a tool that prepares a file twice', (t) => {
  const folder = temporaryFolder(t, {
    'tool.cjs': TOOL,
    // Node asks the hooks for the file, and then the tool reads it again.
    'main.cjs': `import('./program.euro');`,
    'program.euro': `€ list = [1, 2];\n€ last = list[2];\nlast.toFixed();\n`,
  });
  const { stderr } = howcome(folder, 'node', '--require', './tool.cjs', 'main.cjs');
  assert.match(stderr, /program\.euro:3\nlast\.toFixed\(\);\n/);
  assert.match(stderr, /at .*program\.euro:3:\d+/);
  const rows = stderr.split('\n').filter((line) => /^#?\d* +program\.euro/.test(line));
  assert.deepEqual(
    rows.map((row) => /euro:(\d+)/.exec(row)[1]),
    ['3', '2', '1'],
  );
  assert.doesNotMatch(stderr, /called here/);
  const files = new Run(lastRun(folder)).all[0].trace.header.files.map(({ path }) => path);
  assert.deepEqual(
    files,
    ['tool.cjs', 'main.cjs', 'program.euro'].map((name) => join(folder, name)),
  );
});
