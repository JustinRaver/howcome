const accounts = { ada: 100 };

const load = async (name) => accounts[name];
const store = async (name, balance) => (accounts[name] = balance);

async function withdraw(name, amount) {
  const balance = await load(name);
  await store(name, balance - amount);
}

await Promise.all([withdraw('ada', 30), withdraw('ada', 50)]);
if (accounts.ada !== 20) throw new Error(`Ada has ${accounts.ada} left`);
