// Object.assign with a source that contains the target, while getters of the program run in the middle of it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventKind } from '../dist/trace/kinds.js';
import { investigate, temporaryFolder } from './helpers/record.mjs';

test('a source that contains the target', (t) => {
  const folder = temporaryFolder(t, {
    'main.js': `const target = JSON.parse('{"a":[1,{"b":2}]}', (key, x) => x);
const other = { get name() { return "12"; }, get b() { return 2; } };
const first = { ...target, ...other, get c() { return -0; } };
Object.assign(target, first, { me: target, b: false });`,
  });
  const { trace } = investigate(folder, 'node', 'main.js').investigation;
  const kinds = Array.from({ length: trace.header.nextEvent - 1 }, (_, i) => trace.kind(i + 1));
  assert.ok(kinds.includes(EventKind.Write));
  assert.ok(!kinds.includes(EventKind.Foreign), 'a change by code that is not recorded');
});
