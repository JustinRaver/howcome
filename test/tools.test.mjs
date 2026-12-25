// Tools like tsx and Babel translate files themselves. These tests use small tools of their own that turn `€` into
// `let` and add a line at the top, so that lines have to be mapped back.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { howcome, temporaryFolder } from './helpers/record.mjs';

const TRANSLATE = `
const translate = (source) => {
  // Every line comes from the line before it: ";AAAA" and then one line further each time.
  const map = JSON.stringify({ version: 3, sources: ['x'], names: [], mappings: ';AAAA' + ';AACA'.repeat(source.split('\\n').length - 1) });
  return '/* tool */\\n' + source.replaceAll('€', 'let') +
    '\\n//# sourceMappingURL=data:application/json;charset=utf-8;base64,' + Buffer.from(map).toString('base64');
};`;
const PROGRAM = `€ list = [1, 2];
€ last = list[2];
last.toFixed();`;

const COMMAND = {
  'a tool that replaces require.extensions': {
    'tool.cjs': `${TRANSLATE}
require.extensions['.euro'] = (module, path) =>
  module._compile(translate(require('node:fs').readFileSync(path, 'utf8')), path);`,
    'main.cjs': `require('./program.euro');`,
  },
  'a tool that registers module hooks': {
    'tool.cjs': `${TRANSLATE}
const { readFileSync } = require('node:fs');
require('node:module').registerHooks({
  load: (url, context, next) =>
    url.endsWith('.euro')
      ? { format: 'module', shortCircuit: true, source: translate(readFileSync(new URL(url), 'utf8')) }
      : next(url, context),
});`,
    'main.cjs': `import('./program.euro');`,
  },
};

for (const [name, files] of Object.entries(COMMAND)) {
  test(name, (t) => {
    const folder = temporaryFolder(t, { ...files, 'program.euro': PROGRAM });
    const { status, stderr } = howcome(folder, 'node', '--require', './tool.cjs', 'main.cjs');
    assert.equal(status, 1);
    assert.match(stderr, /program\.euro:3 +last\.toFixed\(\);/);
    assert.match(stderr, /program\.euro:2 +€ last = list\[2\];/);
    assert.match(stderr, /the index is 2, the array has 2 elements/);
  });
}
