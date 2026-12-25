// Loaded into a program: writes the largest memory use of its process, in bytes, when it ends.
const { appendFileSync } = require('node:fs');
const write = () => {
  // Node gives kilobytes on every system.
  appendFileSync(process.env.MEMORY_FILE, `${process.resourceUsage().maxRSS * 1024}\n`);
};
// howcome writes its trace in a listener for `exit`; this one is added later and runs after it.
process.once('beforeExit', () => process.on('exit', write));
