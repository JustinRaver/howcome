// Loaded into the plain run: writes what the programs did into `sentences.json`.
const { writeFileSync } = require('node:fs');
const { show } = require('../reference.mjs');
const { watch } = require('./watch.cjs');

const reports = {};
globalThis.__watch = (name) => {
  const program = watch();
  reports[name] = program.records;
  return program;
};

process.on('exit', () => {
  for (const report of Object.values(reports))
    report.versions = report.versions.map(({ latest: { value, line } }) => ({
      value: show(value, 60),
      line,
    }));
  writeFileSync('sentences.json', JSON.stringify(reports));
});
