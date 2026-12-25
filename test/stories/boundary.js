import assert from 'node:assert/strict';

const DAY = 24 * 60 * 60 * 1000;
const overdue = (invoices, today) => invoices.filter(({ sent }) => today - sent > 30 * DAY);

const invoices = [
  { number: 1, sent: Date.UTC(2026, 0, 1) },
  { number: 2, sent: Date.UTC(2026, 0, 30) },
  { number: 3, sent: Date.UTC(2026, 1, 20) },
];
const numbers = overdue(invoices, Date.UTC(2026, 2, 1)).map(({ number }) => number);
assert.deepEqual(numbers, [1, 2]);
