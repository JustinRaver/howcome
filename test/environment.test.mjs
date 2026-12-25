// The names and values of environment variables are private: people paste answers into bug reports.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { howcome, temporaryFolder } from './helpers/record.mjs';

const everything = (folder) => {
  const last = join(folder, '.howcome', 'last');
  return readdirSync(last)
    .map((name) => readFileSync(join(last, name), 'latin1'))
    .join();
};

test('process.env is shown without its contents', (t) => {
  process.env.HOWCOME_TEST_SECRET = 'hidden-value';
  t.after(() => delete process.env.HOWCOME_TEST_SECRET);
  const folder = temporaryFolder(t, {
    'main.js': `const { env } = process;
const isMap = require('node:util').types.isMap(env);
if (!isMap) throw new Error('found');`,
  });
  const { stderr } = howcome(folder, 'node', 'main.js');
  assert.match(stderr, /process\.env/);
  const answers =
    stderr + howcome(folder, 'why', '--json').stdout + howcome(folder, 'why', 'main.js:1').stdout;
  assert.doesNotMatch(answers, /HOWCOME_TEST_SECRET|hidden-value|PATH/);
  assert.doesNotMatch(everything(folder), /HOWCOME_TEST_SECRET|hidden-value/);
});

test('one property of process.env that was asked about', (t) => {
  const folder = temporaryFolder(t, {
    'main.js': `const port = process.env.HOWCOME_TEST_PORT;
if (port === undefined) throw new Error('no port');`,
  });
  const { stderr } = howcome(folder, 'node', 'main.js');
  assert.match(stderr, /process\.env has no "HOWCOME_TEST_PORT"/);
});
