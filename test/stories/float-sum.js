const cart = [0.1, 0.2, 0.3];
let sum = 0;
for (const price of cart) sum += price;
if (sum !== 0.6) throw new Error(`The sum is ${sum}`);
