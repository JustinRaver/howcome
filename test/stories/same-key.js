const shirts = [
  { sku: 'A-1', size: 'M', stock: 4 },
  { sku: 'A-1', size: 'L', stock: 0 },
  { sku: 'B-7', size: 'M', stock: 9 },
];

function indexBy(list, key) {
  const index = new Map();
  for (const item of list) index.set(item[key], item);
  return index;
}

const { stock } = indexBy(shirts, 'sku').get('A-1');
if (stock !== 4) throw new Error(`A-1 has ${stock} left`);
