function connect({ host = 'localhost', port = 80 } = {}) {
  return `${host}:${port}`;
}

const settings = JSON.parse('{"host": null, "port": 8080}');
const address = connect(settings);
if (address.startsWith('null')) throw new Error(`Cannot connect to ${address}`);
