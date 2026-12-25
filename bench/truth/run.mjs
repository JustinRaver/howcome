// Asks howcome about generated programs and compares every answer with what the programs really did.
// usage: node bench/truth/run.mjs [first seed] [number of programs]
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rmSync } from 'node:fs';
import { check } from './check.mjs';

const first = Number(process.argv[2] ?? 1);
const count = Number(process.argv[3] ?? 1000);
const BATCH = 50;
const SHOWN = 20;

const folder = join(tmpdir(), `howcome-truth-${process.pid}`);
let answers = 0;
let unanswered = 0;
const wrong = [];
for (let seed = first; seed < first + count; seed += BATCH) {
  const seeds = Array.from({ length: Math.min(BATCH, first + count - seed) }, (_, i) => seed + i);
  const found = check(folder, seeds);
  answers += found.answers;
  unanswered += found.unanswered;
  wrong.push(...found.wrong);
}
rmSync(folder, { recursive: true, force: true });
for (const { seed, line, code, what, said, truth } of wrong.slice(0, SHOWN))
  console.log(`seed ${seed}, line ${line}: ${code}\n  ${what}\n  said:  ${said}\n  truth: ${truth}`);
console.log(
  `${count} programs from seed ${first}: ${answers} answers, ${wrong.length} wrong; ${unanswered} questions without an answer`,
);
process.exitCode = wrong.length ? 1 : 0;
