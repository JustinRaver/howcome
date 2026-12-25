const session = { user: { name: 'Ada' }, token: 'abc' };

function clean(target) {
  for (const key of Object.keys(target)) {
    if (key.length < 5) delete target[key];
  }
}

clean(session);
console.log(session.user.name);
