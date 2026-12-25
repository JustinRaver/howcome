// Checks the sentences of answers about generated programs against a plain run of the same programs.
// usage: node bench/truth/sentences/run.mjs [first seed] [number of programs] [events to keep, in millions]
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkSentences } from './check.mjs';

const first = Number(process.argv[2] ?? 1);
const count = Number(process.argv[3] ?? 500);
const events = process.argv[4] ? Number(process.argv[4]) : null;
// When old events are dropped, only the last programs of a batch are left.
const BATCH = events ? 2 : 25;
const SHOWN = 20;

const folder = join(tmpdir(), `howcome-sentences-${process.pid}`);
const total = { sentences: {}, unchecked: {}, steps: 0, updates: 0, wrong: [] };
let dropped = 0;
for (let seed = first; seed < first + count; seed += BATCH) {
  const seeds = Array.from({ length: Math.min(BATCH, first + count - seed) }, (_, i) => seed + i);
  const found = checkSentences(folder, seeds, events);
  for (const part of ['sentences', 'unchecked'])
    for (const [kind, n] of Object.entries(found[part])) total[part][kind] = (total[part][kind] ?? 0) + n;
  total.steps += found.steps;
  total.updates += found.updates;
  total.wrong.push(...found.wrong);
  dropped += Number(found.hasDropped);
  if (process.env.SHOW_UNCHECKED) console.log(found.samples.join('\n'));
}
rmSync(folder, { recursive: true, force: true });
for (const { seed, line, code, note, said, truth } of total.wrong.slice(0, SHOWN))
  console.log(`seed ${seed}, line ${line}: ${code}\n  ${note}\n  said:  ${said}\n  truth: ${truth}`);
const listed = (counts) =>
  Object.entries(counts)
    .sort(([, x], [, y]) => y - x)
    .map(([kind, n]) => `${kind} ${n}`)
    .join(', ');
const sum = (counts) => Object.values(counts).reduce((x, y) => x + y, 0);
console.log(`checked:   ${listed(total.sentences)}`);
console.log(
  `also:      ${total.steps} steps name an earlier one, ${total.updates} assignments tell whether an update was lost`,
);
console.log(`unchecked: ${listed(total.unchecked)}`);
console.log(
  `${count} programs from seed ${first}${events ? `, old events dropped in ${dropped} batches` : ''}: ` +
    `${sum(total.sentences)} sentences checked, ${total.wrong.length} wrong; ${sum(total.unchecked)} without a reference`,
);
process.exitCode = total.wrong.length ? 1 : 0;
