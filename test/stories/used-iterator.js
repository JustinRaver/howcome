const prices = new Map([
  ['apple', 3],
  ['pear', 4],
]).values();

const most = Math.max(...prices);
let sum = 0;
for (const price of prices) sum += price;
if (sum !== 7) throw new Error(`The highest price is ${most}, and the sum is ${sum}`);
