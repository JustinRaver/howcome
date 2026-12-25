// The language itself throws when the stack is full, so the recorder has to work out which calls filled it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { howcome, temporaryFolder } from './helpers/record.mjs';

const WALK = `const walk = (node, parent) => {
  for (const child of node.nodes ?? []) walk(node, child);
  return parent;
};
const tree = { nodes: [{}] };
`;

function why(t, program, ...command) {
  const folder = temporaryFolder(t, { 'main.js': program });
  const { status, stderr } = howcome(folder, ...command, 'main.js');
  assert.equal(status, 1);
  return stderr;
}

test('a recursion without end that ends the program', (t) => {
  const answer = why(t, `${WALK}walk(tree);`, 'node');
  assert.match(answer, /RangeError: Maximum call stack size exceeded\n\n#\d+ +main\.js:2 /);
  assert.match(answer, /the stack is full: \d{3,} calls/);
});

test('a recursion without end inside a test', (t) => {
  const answer = why(t, `${WALK}require('node:test')('walk', () => { walk(tree); });`, 'node', '--test');
  assert.match(answer, /#\d+ +main\.js:2 /);
  assert.match(answer, /the stack is full: \d{3,} calls/);
});

test('a recursion without end that is caught', (t) => {
  const answer = why(
    t,
    `${WALK}let reason = 'none';
try { walk(tree); } catch (error) { reason = error.message; }
throw new Error(reason);`,
    'node',
  );
  assert.match(answer, /^Error: Maximum call stack/m);
  assert.match(answer, /#\d+ +main\.js:2 /);
});

test('a full stack that recorded code did not fill', (t) => {
  const answer = why(
    t,
    `const { runInThisContext } = require('node:vm');
runInThisContext('(function endless() { endless(); })')();`,
    'node',
  );
  assert.doesNotMatch(answer, /the stack is full/);
});
