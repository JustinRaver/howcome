import assert from 'node:assert/strict';

const load = async (id) => ({ id, name: `user ${id}` });

const names = [];
[1, 2].forEach(async (id) => {
  const { name } = await load(id);
  names.push(name);
});
assert.deepEqual(names, ['user 1', 'user 2']);
