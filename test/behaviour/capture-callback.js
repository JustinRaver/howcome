process.setUncaughtExceptionCaptureCallback((e) => console.log('captured', e.message));
setTimeout(() => console.log('still'), 1);
null.x;
