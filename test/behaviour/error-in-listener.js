process.on('uncaughtException', (e) => {
  throw new Error('again ' + e.message);
});
null.x;
