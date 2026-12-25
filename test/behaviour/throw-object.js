process.on('uncaughtExceptionMonitor', () => {});
const none = null;
const report = (run) => {
  try {
    run();
  } catch (error) {
    console.log(error.message, error.stack.split('\n')[1].match(/:(\d+):\d+/)[1]);
  }
};
report(() => {
  none
    .count++;
});
report(() => none(...[1], 2));
report(() => new none(...[1], 2));
[1].forEach(() => {
  throw Object.create(null);
});
