// The lamp is in stock. Why is it unknown?
const stock = new Map([
  [17, 'lamp'],
  [23, 'bulb'],
]);

function reserve({ id, amount }) {
  const item = stock.get(id);
  if (!item) return `There is no item ${id}`;
  return `${amount} x ${item}`;
}

const request = JSON.parse('{ "id": "17", "amount": 2 }');
console.log(reserve(request));
