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
