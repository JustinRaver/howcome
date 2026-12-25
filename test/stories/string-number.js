const form = new Map([
  ['net', '100'],
  ['tax', '7.5'],
]);

function grandTotal(fields) {
  const net = fields.get('net');
  const tax = Number(fields.get('tax'));
  return net + tax;
}

const total = grandTotal(form);
if (total > 1000) throw new RangeError(`Too expensive: ${total}`);
