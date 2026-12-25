process.on('uncaughtExceptionMonitor', (e, o) => console.log('mine', e.message, o));
process.on('exit', (c) => console.log('exit', c));
null.x;
