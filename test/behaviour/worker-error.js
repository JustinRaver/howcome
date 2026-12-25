const { Worker, isMainThread } = require('worker_threads');
if (isMainThread) {
  const w = new Worker(__filename);
  w.on('error', (e) => console.log('got', e.message, e.name));
  w.on('exit', (c) => console.log('exit', c));
} else {
  const x = JSON.parse('null');
  x.name;
}
