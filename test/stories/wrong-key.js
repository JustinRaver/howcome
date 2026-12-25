const prices = { small: 4, medium: 6, large: 9 };

function priceOf(order) {
  return prices[order.size] * order.count;
}

const orders = [
  { size: 'small', count: 2 },
  { size: 'Medium', count: 1 },
];
const total = orders.reduce((sum, order) => sum + priceOf(order), 0);
if (Number.isNaN(total)) throw new Error(`Total is ${total}`);
