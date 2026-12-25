// Runs the test suites of real packages and compares the lines that howcome says did or did not run with V8.
// usage: node bench/coverage/run.mjs [package]
import { join, relative, sep } from 'node:path';
import { cache, folder, libraries, prepare, testCommand } from '../libraries.mjs';
import { compareCoverage } from './compare.mjs';

prepare();
const wanted = process.argv[2];
let total = 0;
let different = 0;
for (const library of libraries.filter(({ name }) => !wanted || name === wanted)) {
  const cwd = join(folder, library.name);
  const result = compareCoverage([process.execPath, ...testCommand(library)], {
    cwd,
    scratch: join(cache, 'coverage'),
    isWanted: (path) => path.startsWith(cwd + sep) && !path.includes(`${sep}node_modules${sep}`),
  });
  total += result.lines;
  different += result.different.length;
  console.log(
    `${library.name.padEnd(10)} ${result.lines} lines, ${result.different.length} with another result`,
  );
  for (const { path, line, said, v8, code } of result.different.slice(0, 40))
    console.log(
      `  ${relative(cwd, path)}:${line} howcome: ${said ? 'ran' : 'did not run'}, V8: ${v8}  ${code.slice(0, 90)}`,
    );
}
console.log(`${total} lines, ${different} with another result`);
