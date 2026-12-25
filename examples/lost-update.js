// 4 + 6 + 5 is 15. Why is the total 5?
const prices = { tea: 4, cake: 6, jam: 5 };
let total = 0;

async function priceOf(name) {
  await null; // as if it came from a server
  return prices[name];
}

async function add(name) {
  total += await priceOf(name);
}

await Promise.all([add('tea'), add('cake'), add('jam')]);
console.log(`Total: ${total}`);
