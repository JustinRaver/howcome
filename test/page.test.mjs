// The answer that the page shows first for an example has to contain the mistake.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { temporaryFolder } from './helpers/record.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

/** The line with the mistake, and what the answer says there. */
const MISTAKES = {
  'lost-update': ['total += await priceOf(name);', /0 \+ 5 = 5/],
  'last-index': ['if (isNumber.test(word)) count++;', /test\("34"\) gave false .*lastIndex 2/],
  'shared-settings': ['if (user.isAdmin) settings.limits.perPage = 500;', /perPage becomes 500/],
  'unknown-item': ['const item = stock.get(id);', /stock\.get\("17"\) gave undefined/],
  'not-a-number': ["{ name: 'bulb', price: 3, qty: 4 },", null],
  'old-results': ["search('ca', 60); // the first answer takes longer", /called here: search\("ca", 60\)/],
  'one-board': ["return Array(size).fill(Array(size).fill('.'));", /\.fill\(/],
  median: ['const sorted = [...numbers].sort();', /compares elements as text/],
  constructor: ['if (cache[word]) return cache[word];', /"constructor"/],
};

let examples;
const answers = new Map();
before(() => {
  const folder = temporaryFolder({ after });
  execFileSync(process.execPath, ['tools/page.mjs', folder], { cwd: root });
  examples = JSON.parse(readFileSync(join(folder, 'examples.json'), 'utf8'));
  const flags = ['--no-warnings', '--experimental-vm-modules'];
  const worker = join(root, 'test/helpers/worker.mjs');
  const programs = join(folder, 'examples.json');
  // The worker takes the name of a program from `name`; the examples have one, too.
  const output = execFileSync(process.execPath, [...flags, worker, programs], {
    encoding: 'utf8',
    maxBuffer: 1e9,
  });
  for (const [i, { failure, why }] of JSON.parse(output).entries())
    answers.set(examples[i].id, failure ?? why.at(-1));
});

test('the page has an example for every mistake, and each asks a question', () => {
  assert.deepEqual(
    examples.map(({ id }) => id),
    Object.keys(MISTAKES),
  );
  for (const { question } of examples) assert.match(question, /\?$/);
});

for (const [id, [code, note]] of Object.entries(MISTAKES))
  test(`the answer shows the mistake: ${id}`, () => {
    const { steps } = answers.get(id);
    const step = steps.find((one) => one.code === code);
    assert.ok(step, `no step with ${code} in\n${steps.map((one) => one.code).join('\n')}`);
    if (note) assert.match(step.notes.join('; '), note);
  });
