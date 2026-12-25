// Runs the test suites of real packages with and without howcome and compares the result of every single test.
// usage: node bench/packages/run.mjs [package]
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { folder, howcome, libraries, prepare, testCommand } from '../libraries.mjs';

prepare();
const wanted = process.argv[2];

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
  const { stdout, stderr } = spawnSync('/usr/bin/time', ['-p', ...command], {
    cwd: join(folder, library.name),
    encoding: 'utf8',
    maxBuffer: 1 << 30,
    timeout: 600_000,
  });
  const [, user, system] = /user +([\d.]+)\nsys +([\d.]+)\s*$/.exec(stderr) ?? [];
  return { tests: results(library, stdout), seconds: Number(user) + Number(system) };
}

let total = 0;
let different = 0;
for (const library of libraries.filter((l) => !wanted || l.name === wanted)) {
  const plain = run(library, false);
  const recorded = run(library, true);
  const changed = [...plain.tests].filter(([title, passed]) => recorded.tests.get(title) !== passed);
  total += plain.tests.size;
  different += changed.length;
  const passed = [...plain.tests.values()].filter(Boolean).length;
  const time = `${plain.seconds.toFixed(1)} s → ${recorded.seconds.toFixed(1)} s`;
  console.log(
    `${library.name.padEnd(10)} ${passed} of ${plain.tests.size} pass without howcome, ${changed.length} differ with it (CPU time ${time})`,
  );
  for (const [title, passedBefore] of changed) {
    console.log(`  ${passedBefore ? 'fails or is missing now' : 'passes now'}: ${title}`);
  }
}
console.log(`${total} tests, ${different} with another result`);
