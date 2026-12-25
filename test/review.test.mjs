// Sentences that once were false: each program shows the cause of one of them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { howcome, temporaryFolder } from './helpers/record.mjs';

const flat = (text) => text.replace(/\s+/g, ' ');

/** Records `main.js` (or the file in `run`), then asks. Every answer has to match, and none of `never`. */
function told(name, files, asks, { never, args = [], node = [], run = 'main.js' } = {}) {
  test(name, (t) => {
    const all = typeof files === 'string' ? { [run]: files } : files;
    const folder = temporaryFolder(t, all);
    howcome(folder, '--quiet', ...args, 'node', ...node, run);
    for (const [question, pattern] of asks) {
      const { stdout, stderr } = howcome(folder, ...question.split(' '));
      assert.match(flat(stdout + stderr), pattern, question);
      if (never) assert.doesNotMatch(flat(stdout + stderr), never, question);
    }
  });
}

told(
  'a rejected await is not a call that threw',
  `const fs = require('node:fs/promises');\nasync function read(path) {\n  return await fs.readFile(path, 'utf8');\n}\nread('/none');`,
  [['why', /the promise was rejected/]],
  { never: /\) threw/ },
);

told(
  'reject() does not throw',
  `new Promise((_, reject) => reject(new Error('no')));`,
  [['why', /reject\(Error: no\) rejects the promise/]],
  { never: /threw/ },
);

told(
  'Promise.reject() does not throw',
  `const e = new Error('no');\nPromise.reject(e);`,
  [['why', /Promise\.reject\(Error: no\) rejects the promise/]],
  { never: /threw|gave a Promise/ },
);

for (const [name, handled] of Object.entries({
  'an awaited rejection': `const get = () => Promise.reject(new Error('no id'));\nasync function name() { try { return await get(); } catch (e) { return 'guest'; } }\nawait name();`,
  'a rejection without a binding': `try { await Promise.reject(new Error('no id')); } catch {}`,
  'a rejection with a second callback': `await Promise.reject(new Error('no id')).then(null, () => 1);`,
  'a rejection of several': `await Promise.all([1, Promise.reject(new Error('no id'))]).catch(() => 1);`,
  'the losers of a race': `await Promise.race([1, Promise.reject(new Error('no id'))]);`,
}))
  told(
    `${name} that is handled is not why the run failed`,
    `${handled}\nprocess.exitCode = 1;`,
    [['why', /ended with code 1, but howcome saw no error that came out of it/]],
    { run: 'main.mjs' },
  );

told(
  'an empty rest parameter is not a missing argument',
  `function format(text, ...rest) {\n  if (rest.length === 0) throw new Error(text);\n}\nformat('hello');`,
  [['why main.js:1 rest', /rest is \[\]/]],
  { never: /passed only/ },
);

told(
  'a file with the syntax of a module is recorded, whatever its name says',
  { 'main.js': `import { sep } from 'node:path';\nconst n = 3;\nconst m = n * 2;\nconsole.log(m, sep);` },
  [['why main.js:3 m', /3 \* 2 = 6/]],
  { never: /was not recorded/ },
);

told(
  'a module that is loaded with require is recorded',
  {
    'lib.js': `export const twice = (x) => x * 2;`,
    'main.js': `const { twice } = require('./lib.js');\nconst v = twice(4);`,
  },
  [['why main.js:2 v', /4 \* 2 = 8/]],
  { never: /was not recorded/ },
);

const noise = `let noise = 0;\nfor (let i = 0; i < 100000; i++) noise = (noise + i) % 7;`;
told(
  'contents are complete after old events were dropped',
  `const settings = { size: 40 }; settings.speed = 2;\nconst seen = new Map(); seen.set('start', 1);\nconst list = []; list.push('a');\n${noise}\nconst now = settings;\nconst visited = seen;\nconst all = list;\nconst miss = settings.zz;`,
  [
    ['why main.js:6 now', /now is \{ size: 40, speed: 2 \}/],
    ['why main.js:7 visited', /visited is Map \{ "start" → 1 \}/],
    ['why main.js:8 all', /all is \["a"\]/],
    ['why main.js:9 miss', /the object has no "zz", it has "size", "speed"/],
    ['why main.js:5 noise', /values that were kept/],
  ],
  { args: ['--events', '0.1'] },
);

told(
  'a date and an expression inside of other objects are described',
  `const at = structuredClone({ list: [{ when: new Date(5), what: /a+/g }] });\nconst rows = [[[new Date(NaN), new Error('deep')]]];\nconst got = at.list;`,
  [
    ['why main.js:3 got', /when: Date 1970-01-01T00:00:00\.005Z/],
    ['why main.js:1 at', /Date|\{…\}|\[1 element\]/],
  ],
  { never: /when: Invalid Date/ },
);

const undefinedOnes = `const { groups } = /(?<x>a)|(?<y>b)/.exec('a');
const group = groups.y;
const code = process.exitCode;
const { value } = [][Symbol.iterator]().next();
const error = new Error('hi', { cause: undefined });
const cause = error.cause;
const reason = new AbortController().signal.reason;
const inherited = Object.create({ x: undefined }).x;
const own = { x: undefined }.x;`;
told(
  'a property that is there with the value undefined is not missing',
  undefinedOnes,
  ['2 group', '3 code', '4 value', '6 cause', '7 reason', '8 inherited', '9 own'].map((at) => [
    `why main.js:${at}`,
    /is undefined/,
  ]),
  { never: /has no "|nothing was ever/ },
);

told(
  'entries of collections are not properties',
  `const config = new Map([['port', 80]]);\nconst port = config.port;\nconst host = config.host;\nconst weak = new WeakMap();\nconst key = weak.key;\nconst set = new Set(['a']);\nconst a = set.a;`,
  [
    ['why main.js:2 port', /this is a Map, and the entry "port" is read with \.get\("port"\)/],
    ['why main.js:3 host', /this is a Map, whose entries are read with \.get\(\)/],
    ['why main.js:5 key', /this is a WeakMap/],
    ['why main.js:7 a', /this is a Set, whose members are found with \.has\(\)/],
  ],
);

told(
  'process.env turns what it gets into text',
  `process.env.HOWCOME_TEST_DEBUG = true;\nif (process.env.HOWCOME_TEST_DEBUG !== true) throw new Error('off');`,
  [['why', /becomes "true", because process\.env only holds texts/]],
  { never: /has no effect/ },
);

told(
  'builtins as callbacks are shown with what they got',
  `const sizes = ['10', '11'].map(parseInt);\nconst flags = ['0', ''].filter(Boolean);`,
  [
    ['why main.js:1 sizes', /parseInt\("10", 0, \["10", "11"\]\) gave 10/],
    ['why main.js:2 flags', /Boolean\("0", 0/],
  ],
  { never: /\?,/ },
);

told(
  'the element of a search is the one that the callback got',
  `const small = [5, 3, 8, 3, 9].findLast((m) => m < 4);\nconst seven = [, , 7, 1].some((x) => x === 7);`,
  [
    ['why main.js:1 small', /true for element 3/],
    ['why main.js:2 seven', /true for element 2/],
  ],
);

told(
  'only arrays sort as text and search with conditions',
  {
    'node_modules/db/index.js': `exports.sort = () => 'nothing';\nexports.find = (list, test) => { test(list[0]); return 'any'; };`,
    'main.js': `const db = require('db');\nconst numbers = new Float64Array([10, 9]).toSorted();\nconst sorted = db.sort();\nconst found = db.find([4, 5], (x) => x === 9);`,
  },
  [
    ['why main.js:2 numbers', /\.toSorted\(\) gave Float64Array \[9, 10\]/],
    ['why main.js:3 sorted', /db\.sort\(\) gave "nothing"/],
    ['why main.js:4 found', /db\.find\(.*\) gave "any"/],
  ],
  { never: /as text|the condition was/ },
);

told(
  'an assignment through super keeps its origin',
  `class Base { set size(v) { this.kept = v; } }\nclass Child extends Base { set size(v) { super.size = v * 2; } }\nconst c = new Child();\nc.size = 4;\nconst got = c.kept;`,
  [['why main.js:5 got', /4 \* 2 = 8/]],
  { never: /passed in by/ },
);

told(
  'the reason why a line did not run is the decision',
  `let level = 0;\nlevel++;\nswitch (level) {\n  case 0:\n    console.log('zero');\n}\nlet n = 1;\nn--;\nwhile (n--)\n  console.log('never');\nconst none = null;\nnone?.call(\n  n);`,
  [
    ['why-not main.js:5', /decision on line 4: 1 === 0 is false/],
    ['why-not main.js:10', /decision on line 9: (goes from 0 to -1|the loop ends \(0\))/],
    ['why-not main.js:13', /decision on line 12: null in front of \?\. makes the result undefined/],
  ],
);

const race = (kind) => `const { promise: end, resolve: finish } = Promise.withResolvers();
async function slow() { await end; return 'ok'; }
async function fast() { await null; return 'ok'; }
const first = Promise.${kind}([slow(), fast()]);
finish(await first), await end;
const answer = await first;`;
for (const kind of ['race', 'any'])
  told(
    `Promise.${kind} is traced to the promise that settled first`,
    race(kind),
    [['why main.mjs:6 answer', /main\.mjs:3 async function fast/]],
    { run: 'main.mjs', never: /main\.mjs:2 async function slow/ },
  );

told(
  'a skipped change of another object is not a cause',
  `const debug = false;\nconst stats = { total: 0 };\nconst order = { total: 10 };\nif (debug) stats.total = 5;\nif (debug) order.total = 7;\nconst t = order.total;`,
  [['why main.js:6 t', /main\.js:5 .*the condition is false, so total was not changed here/]],
  { never: /main\.js:4/ },
);

told(
  'contents are looked at again after a direct eval and a with statement',
  `const cart = { price: 10 };\nconst before = cart;\neval('cart.price = 99');\nconst after = cart;\n(function () { with (cart) { price = 5; } })();\nconst last = cart;`,
  [
    ['why main.js:4 after', /after is \{ price: 99 \}/],
    ['why main.js:6 last', /last is \{ price: 5 \}/],
  ],
);

told(
  'an answer says when a name fits several files',
  {
    'a/util.js': `exports.run = (n) => {\n  const out = n + 5;\n  return out;\n};`,
    'b/util.js': `exports.run = (n) => {\n  const out = n * 5;\n  return out;\n};`,
    'main.js': `require('./a/util').run(1);\nrequire('./b/util').run(1);`,
  },
  [
    ['why util.js:2 out', /This is about a\/util\.js\. The same name also fits b\/util\.js/],
    ['values util.js:2 out', /The same name also fits b\/util\.js/],
  ],
);

told(
  'an answer says when several processes have one, and the others can be asked',
  {
    'lib.js': `exports.price = (n) => {\n  const total = n * 2;\n  return total;\n};`,
    'child.js': `require('./lib').price(8);`,
    'main.js': `require('./lib').price(5);\nrequire('node:child_process').execFileSync(process.execPath, ['child.js']);`,
  },
  [
    ['why lib.js:2 total', /total is 10 .*one of 2 processes .*--process 2/],
    ['why lib.js:2 total --process 2', /total is 16/],
  ],
);

told(
  'recursion through callbacks: the answer names the stack that recording needs',
  `const down = (n) => [n].map(() => down(n + 1));\ndown(0);`,
  [['why', /three to four times as much stack.*--stack-size=3900/]],
);

told(
  'the stack size that the answer names is enough',
  `const down = (n) => (n === 0 ? 0 : [n].map(() => down(n - 1))[0]);\nconst depth = down(1000);`,
  [['why main.js:2 depth', /depth is 0/]],
  { node: ['--stack-size=3900'], never: /RangeError/ },
);

test('a crash inside of Node is shown at the call in the program', (t) => {
  const folder = temporaryFolder(t, {
    'none.js': `// first\nrequire('./none-such');`,
    'code.js': `new Function('null.q')();`,
    'event.js': `new (require('node:events'))().emit('error', new Error('ev'));`,
  });
  const run = (file) => howcome(folder, '--quiet', 'node', file).stderr;
  assert.match(run('none.js'), /none\.js:2\nrequire\('\.\/none-such'\);/);
  assert.match(run('none.js'), /at Object\.<anonymous> \(.*none\.js:2:1\)/);
  assert.match(run('code.js'), /code\.js:1\nnew Function/);
  assert.match(run('event.js'), /Emitted 'error' event at:\n {4}at Object\.<anonymous>/);
  for (const file of ['none.js', 'event.js']) assert.doesNotMatch(run(file), /dist\/runtime/);
});

told(
  'steps that unrecorded code takes are not counted wrongly',
  `const it = [1, 2, 2, 3].values();\nit.take(1).toArray();\nconst step = it.next().value;`,
  [['why main.js:3 step', /is 2/]],
  { never: /element 0/ },
);

told(
  'fixed names and the variable of a catch have values',
  `const limit = 5;\nfunction g() {\n  try { null.x; } catch (e) {\n    throw e;\n  }\n}\ntry { g(); } catch {}\nconst frozen = Object.freeze({ n: 1 });\nfrozen.n = 2;`,
  [
    ['values main.js:1 limit', /5/],
    ['why main.js:4 e', /e is TypeError/],
    ['values main.js:9 frozen.n', /Nothing was stored: the assignment of 2 to frozen\.n has no effect/],
  ],
);

told(
  'a function that is called with call or apply is shown with its arguments',
  `function f(a, b) {\n  return a;\n}\nconst one = f.call(null, 1);\nconst two = f.apply(null, [2, undefined]);`,
  [
    ['why main.js:4 one', /f\(1\)/],
    ['why main.js:5 two', /f\(2, undefined\)/],
  ],
  { never: /f\.(call|apply)\((1|2, undefined)\)/ },
);
