// The limits of bench/answers in a small version: three times as many rounds may take about three times as much work.
// Work is counted and not measured, so that a slow computer changes nothing.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { SHAPES } from '../bench/answers/programs.mjs';
import { Trace } from '../dist/trace/read.js';
import { CLI, openLastRun, temporaryFolder } from './helpers/record.mjs';

/** Some searches give up after 1,000 steps: up to there their work grows faster. */
const ROUNDS = 1000;
const GROWTH = 3;
/** Far from the nine times of a search that starts again in every round. */
const MOST = 1.5 * GROWTH;
/** Everything that goes over many events or many properties looks at them with one of these. */
const COUNTED = [
  [Trace.prototype, ['kind', 'decision', 'list', 'value']],
  [Map.prototype, ['get']],
  [Set.prototype, ['add']],
];

function workOf(run) {
  let work = 0;
  const originals = [];
  for (const [prototype, names] of COUNTED)
    for (const name of names) {
      const original = prototype[name];
      originals.push(() => (prototype[name] = original));
      prototype[name] = function (x, y) {
        work++;
        return original.call(this, x, y);
      };
    }
  try {
    run();
  } finally {
    for (const restore of originals) restore();
  }
  return work;
}

async function recorded(t, source) {
  const folder = temporaryFolder(t, { 'program.js': source });
  const command = [CLI, '--quiet', 'node', 'program.js'];
  await once(spawn(process.execPath, command, { cwd: folder, stdio: 'ignore' }), 'exit');
  return openLastRun(folder).all[0];
}

test('the work for an answer grows with the rounds', { concurrency: 4 }, async (t) => {
  const checks = Object.entries(SHAPES).map(([name, source]) =>
    t.test(name, async (t) => {
      const work = [];
      for (const rounds of [ROUNDS, ROUNDS * GROWTH]) {
        const investigation = await recorded(t, source(rounds));
        const [failure] = investigation.trace.header.failures;
        work.push({
          answer: workOf(() => assert.ok(investigation.failure(failure).steps.length > 0)),
          slice: workOf(() => assert.ok(investigation.explainer.slice([failure.event]).events.size > 0)),
        });
      }
      const [few, many] = work;
      for (const kind of ['answer', 'slice'])
        assert.ok(many[kind] <= MOST * few[kind], `${kind}: from ${few[kind]} to ${many[kind]} steps`);
    }),
  );
  await Promise.all(checks);
});
