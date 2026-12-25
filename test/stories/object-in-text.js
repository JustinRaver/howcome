class Address {
  constructor(street, city) {
    Object.assign(this, { street, city });
  }
}

const customer = { name: 'Ada', address: new Address('Main Street 1', 'London') };
const label = `${customer.name}, ${customer.address}`;
if (label.includes('[object')) throw new Error(`Bad label: ${label}`);
