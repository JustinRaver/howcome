import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sentences, OTHER } from '../bench/truth/sentences/generate.mjs';
import { EventKind } from '../dist/trace/kinds.js';
import { investigate, temporaryFolder } from './helpers/record.mjs';

const { Write, Delete, Splice, Refill, EntryWrite, Foreign } = EventKind;
const CHANGES = new Set([Write, Delete, Splice, Refill, EntryWrite, Foreign]);

const special = `
class A { #p = 1; field = 2; set(v) { this.#p = v; } }
new A().set(3);
const set = new Set([1]);
set.add(2);
set.delete(1);
set.clear();
const map = new Map();
map.set('a', 1).delete('a');
const list = [3, 1, 2];
list.push(4);
list.splice(1, 1);
list.sort();
const object = { a: 1 };
Object.assign(object, { b: 2 });
Reflect.set(object, 'c', 3);
Reflect.deleteProperty(object, 'a');
delete object.b;
delete new Proxy(object, {}).c;
`;

test('every description knows the first event that changed the object after it', (t) => {
  const seeds = [11, 12, 13, 14, 15, 16];
  const files = {
    'node_modules/other/index.js': OTHER,
    'special.js': special,
    'main.js': ['special', ...seeds.map((seed) => `s${seed}`)]
      .map((name) => `require('./${name}.js');`)
      .join('\n'),
  };
  for (const seed of seeds) files[`s${seed}.js`] = sentences(seed);
  const { trace } = investigate(temporaryFolder(t, files), 'node', 'main.js').investigation;
  const { objects, moments, changes } = trace.heap;
  const expected = new Int32Array(objects.length);
  const next = new Map();
  let row = 1;
  const seen = new Set();
  for (let id = trace.first; id < trace.end; id++) {
    // Even times are just before an event, odd ones just after.
    for (; row < objects.length && moments[row] <= 2 * id; row++) next.set(objects[row], row);
    if (!CHANGES.has(trace.kind(id))) continue;
    seen.add(trace.kind(id));
    const description = next.get(trace.list(trace.c(id), 0));
    if (description && !expected[description]) expected[description] = id;
  }
  assert.deepEqual(seen, CHANGES);
  // Row 0 stands for objects that are not described yet.
  assert.deepEqual([...changes.subarray(1)], [...expected.subarray(1)]);
});
