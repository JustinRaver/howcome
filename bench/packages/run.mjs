// Runs the test suites of real packages with and without howcome and compares the result of every single test.
// usage: node bench/packages/run.mjs [package] [--part 1/9] [--json file]
import { join } from 'node:path';
import { folder, howcome, libraries, prepare, testCommand } from '../libraries.mjs';
import { measurement, timed } from '../parts.mjs';

const { positionals, share, save } = measurement('packages');
const [wanted = null] = positionals;
const own = share(libraries.filter(({ name }) => !wanted || name === wanted));
prepare(own);

/** Test title → whether it passed. */
function results(library, output) {
  const tests = new Map();
  if (library.runner === 'node:test') {
    for (const [, not, title] of output.matchAll(/^ *(not )?ok \d+ - (.*)$/gm)) tests.set(title, !not);
    return tests;
  }
  const report = JSON.parse(output.slice(output.search(/^\{$/m)));
  for (const test of report.tests) tests.set(test.fullTitle, Object.keys(test.err).length === 0);
  return tests;
}

/** CPU time and not wall time: it does not depend on what else the computer is doing. */
function run(library, recorded) {
  const command = [
    process.execPath,
    ...(recorded ? [howcome, '--quiet', 'node'] : []),
    ...testCommand(library),
  ];
  const { stdout, seconds } = timed(command, { cwd: join(folder, library.name), timeout: 1_800_000 });
  return { tests: results(library, stdout), seconds };
}

const found = {};
let total = 0;
let different = 0;
for (const library of own) {
  const plain = run(library, false);
  const recorded = run(library, true);
  const changed = [...plain.tests].filter(([title, passed]) => recorded.tests.get(title) !== passed);
  total += plain.tests.size;
  different += changed.length;
  const passed = [...plain.tests.values()].filter(Boolean).length;
  found[library.name] = {
    tests: plain.tests.size,
    passed,
    changed: changed.map(([title, before]) => ({ title, before })),
    seconds: [plain.seconds, recorded.seconds],
  };
  const time = `${plain.seconds.toFixed(1)} s → ${recorded.seconds.toFixed(1)} s`;
  console.log(
    `${library.name.padEnd(10)} ${passed} of ${plain.tests.size} pass without howcome, ${changed.length} differ with it (CPU time ${time})`,
  );
  for (const [title, passedBefore] of changed) {
    console.log(`  ${passedBefore ? 'fails or is missing now' : 'passes now'}: ${title}`);
  }
}
save({ wanted }, found);
console.log(`${total} tests, ${different} with another result`);
