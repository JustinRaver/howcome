process.on('exit', (c) => {
  const cfg = JSON.parse('{}');
  cfg.a.b;
});
