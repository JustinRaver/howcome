process.on('unhandledRejection', (e) => console.log('rej', e.message));
Promise.reject(new Error('a'));
setTimeout(() => {
  Promise.reject(new Error('b'));
}, 1);
