// Loaded into the plain run: collects what every variable of the programs holds after every line.
import { writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { show, tree } from './reference.mjs';

const reports = {};
const describe = (values) =>
  Object.fromEntries(
    Object.entries(values).map(([name, value]) => [
      name,
      { long: show(value, 100), short: show(value, 60), tree: tree(value) },
    ]),
  );

/** The program that calls, found by the place of the call. */
function callerOf(fn) {
  const holder = {};
  const { prepareStackTrace } = Error;
  Error.prepareStackTrace = (_, frames) => basename(frames[0].getFileName() ?? '');
  Error.captureStackTrace(holder, fn);
  const { stack } = holder;
  Error.prepareStackTrace = prepareStackTrace;
  return stack;
}

function note(when, line, values, fn) {
  const lines = (reports[callerOf(fn)] ??= {});
  const own = (lines[line] ??= { before: [], after: [] });
  own[when].push(describe(values));
}

globalThis.__truth = {
  before: (line, values) => note('before', line, values, globalThis.__truth.before),
  after: (line, values) => note('after', line, values, globalThis.__truth.after),
};
process.on('exit', () => writeFileSync('reports.json', JSON.stringify(reports)));
