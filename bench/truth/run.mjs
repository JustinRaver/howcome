// Asks howcome about generated programs and compares every answer with what the programs really did.
// usage: node bench/truth/run.mjs [first seed] [number of programs] [--part 1/10] [--json file]
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rmSync } from 'node:fs';
import { batches, measurement } from '../parts.mjs';
import { check } from './check.mjs';

const { positionals, share, save } = measurement('truth');
const [first = 1, count = 1000] = positionals.map(Number);
const BATCH = 50;
const SHOWN = 20;

const folder = join(tmpdir(), `howcome-truth-${process.pid}`);
let answers = 0;
let unanswered = 0;
const wrong = [];
const own = share(batches(first, count, BATCH));
for (const seeds of own) {
  const found = check(folder, seeds);
  answers += found.answers;
  unanswered += found.unanswered;
  wrong.push(...found.wrong);
}
rmSync(folder, { recursive: true, force: true });
for (const { seed, line, code, what, said, truth } of wrong.slice(0, SHOWN))
  console.log(`seed ${seed}, line ${line}: ${code}\n  ${what}\n  said:  ${said}\n  truth: ${truth}`);
const programs = own.flat().length;
save({ first, count }, { programs, answers, unanswered, wrong });
console.log(
  `${programs} programs from seed ${first}: ${answers} answers, ${wrong.length} wrong; ${unanswered} questions without an answer`,
);
process.exitCode = wrong.length ? 1 : 0;
