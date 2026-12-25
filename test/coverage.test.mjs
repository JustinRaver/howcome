// Whether a line ran, as howcome tells it, against what V8 counted. `bench/coverage` does the same with the tests of
// real packages.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { compareCoverage } from '../bench/coverage/compare.mjs';
import { cases } from './helpers/flows.mjs';
import { temporaryFolder } from './helpers/record.mjs';

const PROGRAMS = {
  'constants and classes': `const limit = 10;
const table = {
  a: 1,
  b: limit > 5
    ? 'large'
    : 'small',
};
class Shape {
  static count = 0;
  #size = 1;
  name =
    'shape';
  static {
    Shape.count++;
  }
  constructor(size) {
    this.#size = size;
  }
  get size() {
    return this.#size;
  }
  never() {
    return 'never';
  }
}
class Round extends Shape {
  round() {
    return true;
  }
}
new Round(3).size;
const unused = () => {
  return limit;
};
let later;
later ??=
  limit;`,
  'early ends': `function first(list) {
  if (!list) return;
  for (const x of list) {
    if (x < 0) continue;
    if (x > 2) {
      break;
    }
    if (x === 2) return x;
    list.length;
  }
  return null;
}
first();
first([1, 2, 3]);
first([5]);
outer: for (let i = 0; i < 3; i++) {
  for (const j of [1, 2]) {
    if (i === 1) continue outer;
    if (i === 2) break outer;
    i + j;
  }
  i;
}
while (false) {
  first;
}
do {
  first;
} while (false);
function after() {
  return 1;
  function hoisted() {
    return 2;
  }
}
after();`,
  generators: `function* count(limit) {
  try {
    for (let i = 0; i < limit; i++) {
      yield i;
      i;
    }
    count;
  } finally {
    limit = 0;
  }
  return 5;
}
for (const n of count(5)) if (n === 1) break;
[...count(1)];
const stopped = count(2);
async function* more() {
  yield* [1, 2];
  yield 3;
  more;
}
(async () => {
  for await (const x of more()) {
    if (x === 3)
      break;
    x;
  }
  await null;
  x: {
    if (stopped) break x;
    await 1;
  }
})();`,
  exceptions: `function fail(kind) {
  try {
    if (kind) throw new Error(kind);
    fail;
  } catch {
    kind = 1;
    return kind;
  } finally {
    kind = 2;
  }
  return 0;
}
fail('x');
fail();
try {
  JSON.parse('{}');
} catch (error) {
  error;
}
function nested() {
  try {
    try {
      throw 1;
    } finally {
      nested;
    }
  } catch (n) {
    if (n === 2) {
      n;
    }
  }
}
nested();`,
  switches: `function kind(x) {
  switch (x) {
    case 1:
      x;
    case 2:
      x = 5;
      break;
    case 3: {
      return 3;
    }
    default:
      x = 0;
  }
  return x;
}
kind(1);
kind(2);
kind(9);
switch (kind) {
  case null:
    kind;
}`,
};

const all = { ...PROGRAMS };
for (const [name, code] of Object.entries(cases)) all[name] = code;

test('the lines of small programs', (t) => {
  const names = Object.keys(all);
  const folder = temporaryFolder(t, {
    'main.cjs': [
      'globalThis.probe = (value) => value;',
      ...names.map((_, i) => `require('./program-${i}.cjs');`),
    ].join('\n'),
    ...Object.fromEntries(names.map((name, i) => [`program-${i}.cjs`, all[name]])),
  });
  const { lines, different } = compareCoverage([process.execPath, 'main.cjs'], {
    cwd: folder,
    scratch: join(folder, 'coverage'),
  });
  assert.deepEqual(different, []);
  assert.ok(lines > 400, String(lines));
});

// V8 has no counters of its own for these two; it gives them the count of the code around them.
test('code that V8 counts although it is skipped', (t) => {
  const folder = temporaryFolder(t, {
    'main.cjs': `let later = 10;
const table = {};
later ||=
  Number('1');
table.c?.d
  .e();
if (later !== 10) throw new Error('not skipped');
`,
  });
  const { different } = compareCoverage([process.execPath, 'main.cjs'], {
    cwd: folder,
    scratch: join(folder, 'coverage'),
  });
  assert.deepEqual(
    different.map(({ line, said, v8 }) => ({ line, said, v8 })),
    [
      { line: 4, said: false, v8: 1 },
      { line: 6, said: false, v8: 1 },
    ],
  );
});
