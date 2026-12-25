const d = require('domain').create();
d.on('error', (e) => console.log('domain', e.message));
d.run(() => {
  setTimeout(() => {
    undefined.y;
  }, 1);
});
setTimeout(() => console.log('still'), 20);
