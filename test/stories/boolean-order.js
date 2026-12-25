import assert from 'node:assert/strict';

const people = [
  { name: 'Eve', age: 40 },
  { name: 'Bob', age: 9 },
  { name: 'Ann', age: 31 },
];
const byAge = people.toSorted((a, b) => a.age > b.age);
assert.deepEqual(
  byAge.map(({ name }) => name),
  ['Bob', 'Ann', 'Eve'],
);
