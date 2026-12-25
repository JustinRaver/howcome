async function loadUser(id) {
  await null;
  return { id, name: 'Ada' };
}

async function greet(id) {
  const user = loadUser(id);
  return `Hello ${user.name.toUpperCase()}`;
}

greet(7);
