// Two lamps and four bulbs. Why does Ada pay NaN?
const order = {
  customer: { name: 'Ada', since: 2019 },
  items: [
    { name: 'lamp', price: 40, count: 2 },
    { name: 'bulb', price: 3, qty: 4 },
  ],
};

const sum = (items) => items.reduce((total, item) => total + item.price * item.count, 0);

function discountFor(total, customer) {
  if (total > 50 && customer.since < 2020) return 0.1;
  return 0;
}

const total = sum(order.items);
const discount = discountFor(total, order.customer);
console.log(`${order.customer.name} pays ${total * (1 - discount)}`);
