// Stack traces and reports of crashes name the same places with and without howcome. The programs in `places` must
// not be formatted, because their lines and columns are what is compared.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cpSync, readdirSync } from 'node:fs';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CLI, temporaryFolder } from './helpers/record.mjs';

const PROGRAMS = fileURLToPath(new URL('places', import.meta.url));

function run(folder, ...args) {
  const env = { ...process.env, NO_COLOR: '1' };
  delete env.NODE_TEST_CONTEXT;
  return new Promise((resolve) => {
    const child = execFile(process.execPath, args, { cwd: folder, env }, (error, stdout, stderr) =>
      resolve({ status: error?.code ?? 0, stdout, stderr }),
    );
    child.stdin.end();
  });
}

describe('places in stack traces', { concurrency: 2 }, () => {
  for (const program of readdirSync(PROGRAMS)) {
    test(program, async (t) => {
      const folder = temporaryFolder(t);
      cpSync(PROGRAMS, folder, { recursive: true });
      const recorded = await run(folder, CLI, '--quiet', 'node', program);
      assert.deepEqual(recorded, await run(folder, program));
    });
  }

  test('tests of the test runner of Node', async (t) => {
    const folder = temporaryFolder(t, {
      'a.test.mjs': `import test, { describe, it } from 'node:test';

test('one', () => {
  throw new Error('a');
});
describe('group', () => {
  it('two', () => {
    throw new Error('b');
  });
});
test('three', async (t) => {
  await t.test('nested', () => {
    null.x;
  });
});
`,
    });
    const places = ({ stdout }) => stdout.match(/^test at .*$|^ +at .*a\.test\.mjs.*$/gm);
    const args = ['--test', '--test-reporter=spec', 'a.test.mjs'];
    const plain = places(await run(folder, ...args));
    assert.ok(plain.includes('test at a.test.mjs:12:11'), plain.join('\n'));
    assert.deepEqual(places(await run(folder, CLI, '--quiet', 'node', ...args)), plain);
  });
});
