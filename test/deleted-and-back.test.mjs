import assert from 'node:assert/strict';
import { test } from 'node:test';
import { howcome, temporaryFolder } from './helpers/record.mjs';

test('a deleted property that a package puts back with the value undefined is not deleted', (t) => {
  const folder = temporaryFolder(t, {
    'main.js': `const { read, put } = require('other');
const object = { a: 1, b: null };
const map = new Map([['b', 1]]);
read(object, map);
delete object.b;
map.delete('b');
put(object, map);
const value = object.b;
const has = Object.hasOwn(object, 'b');`,
    'node_modules/other/index.js': `exports.read = () => {};
exports.put = (object, map) => { object.b = undefined; map.set('b', undefined); };`,
  });
  assert.equal(howcome(folder, '--quiet', 'node', 'main.js').status, 0);
  const why = howcome(folder, 'why', 'main.js:8', 'value').stdout.replace(/\s+/g, ' ');
  assert.match(why, /"b" is undefined: it was changed by code that is not recorded/);
  assert.match(why, /put\(/);
  assert.doesNotMatch(why, /deleted/);
});
