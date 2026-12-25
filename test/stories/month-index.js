function dueDate(year, month, day) {
  return new Date(Date.UTC(year, month, day));
}

const due = dueDate(2024, 2, 15);
const text = due.toISOString().slice(0, 10);
if (text !== '2024-02-15') throw new Error(`Due on ${text}`);
