function discount(customer) {
  let rate = 0;
  if (customer.orders > 10) {
    rate = 0.1;
  }
  return rate;
}

const customer = { name: 'Ada', orders: 10 };
const price = 50 * (1 - discount(customer));
if (price !== 45) throw new Error(`The price is ${price}`);
