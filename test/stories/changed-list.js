import assert from 'node:assert/strict';

const tasks = ['done: a', 'done: b', 'open: c'];
tasks.forEach((task, i) => {
  if (task.startsWith('done')) tasks.splice(i, 1);
});
assert.deepEqual(tasks, ['open: c']);
