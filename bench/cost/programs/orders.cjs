// Business logic: parse, join, group, sort and format 20,000 orders.
let seed = 7;
const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
const text = JSON.stringify(
  Array.from({ length: 20_000 }, (_, id) => ({
    id,
    customer: `c${random(500)}`,
    country: ['EU', 'US', 'UK'][random(3)],
    items: Array.from({ length: 1 + random(4) }, () => ({
      sku: `s${random(100)}`,
      price: random(9000) / 100,
    })),
  })),
);

const tax = { EU: 0.2, US: 0.07, UK: 0.2 };
const orders = JSON.parse(text);
const totals = new Map();
for (const { customer, country, items } of orders) {
  const net = items.reduce((sum, item) => sum + item.price, 0);
  const entry = totals.get(customer) ?? { customer, orders: 0, gross: 0 };
  totals.set(customer, { ...entry, orders: entry.orders + 1, gross: entry.gross + net * (1 + tax[country]) });
}
const best = [...totals.values()].sort((a, b) => b.gross - a.gross).slice(0, 10);
for (const { customer, orders: count, gross } of best) console.log(customer, count, gross.toFixed(2));
