process.on('uncaughtException', (e, o) => console.log('handler', e.message, o));
setTimeout(() => console.log('still'), 1);
null.x;
