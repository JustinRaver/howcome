// Checks the sentences of answers about generated programs against a plain run of the same programs.
// usage: node bench/truth/sentences/run.mjs [first seed] [number of programs] [events to keep, in millions, such as 0.1]
//        [--part 1/10] [--json file]
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addCounts, batches, measurement } from '../../parts.mjs';
import { checkSentences } from './check.mjs';

const { positionals, share, save } = measurement('sentences');
const [first = 1, count = 500, events = null] = positionals.map(Number);
// When old events are dropped, only the last programs of a batch are left.
const BATCH = events ? 2 : 25;
const SHOWN = Number(process.env.SHOWN ?? 20);

const folder = join(tmpdir(), `howcome-sentences-${process.pid}`);
const total = { sentences: {}, unchecked: {}, turned: {}, steps: 0, updates: 0, wrong: [] };
let dropped = 0;
const own = share(batches(first, count, BATCH));
for (const seeds of own) {
  const found = checkSentences(folder, seeds, events);
  for (const part of ['sentences', 'unchecked', 'turned']) addCounts(total[part], found[part]);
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
const programs = own.flat().length;
save({ first, count, events }, { programs, dropped, ...total });
console.log(`checked:   ${listed(total.sentences)}`);
console.log(
  `also:      ${total.steps} steps name an earlier one, ${total.updates} assignments tell whether an update was lost`,
);
console.log(
  `turned:    ${total.turned.right} skipped changes happened when only the decision went the other way, ` +
    `${total.turned.open} had too many ways or needed another value`,
);
console.log(`unchecked: ${listed(total.unchecked)}`);
console.log(
  `${programs} programs from seed ${first}${events ? `, old events dropped in ${dropped} batches` : ''}: ` +
    `${sum(total.sentences)} sentences checked, ${total.wrong.length} wrong; ${sum(total.unchecked)} without a reference`,
);
const isPointless = events !== null && dropped === 0;
if (isPointless) console.log('No old events were dropped: keep fewer.');
process.exitCode = total.wrong.length || isPointless ? 1 : 0;
