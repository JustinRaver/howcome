// Runs random programs with and without howcome and compares everything that they print, and how they end.
// usage: node bench/behaviour/run.mjs [first seed] [number of programs] [number of programs that die] [differences to print]
//        [--part 1/10] [--json file]
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { batches, measurement } from '../parts.mjs';
import { crash, program } from './generate.mjs';

const CLI = fileURLToPath(new URL('../../dist/cli/main.js', import.meta.url));
const { positionals, share, save } = measurement('behaviour');
const [first = 1, count = 500, deaths = 100, SHOWN = 12] = positionals.map(Number);
const BATCH = 25;

const folder = join(tmpdir(), `howcome-behaviour-${process.pid}`);
rmSync(folder, { recursive: true, force: true });
mkdirSync(folder, { recursive: true });

const run = (...args) => {
  const env = { ...process.env, NO_COLOR: '1' };
  const { status, stdout, stderr } = spawnSync(process.execPath, args, {
    cwd: folder,
    encoding: 'utf8',
    env,
  });
  return { status, stdout, stderr };
};
const both = (file) => [run(file), run(CLI, '--quiet', 'node', file)];

let different = 0;
let columns = 0;
let words = 0;
let places = 0;
/** Leaves the line of a place and drops its column, and the marks under a line of source, which show columns too. */
const withoutColumns = (text) => text.replace(/(?<=:\d+|\b\d+):\d+\b/g, '').replace(/^ *\^+$/gm, '^');
let lines = 0;
/** Also drops the message of a TypeError, which can quote the code; its type and its line stay. */
const withoutWords = (text) =>
  withoutColumns(text)
    .replace(/^TypeError \| .* \| (?=TypeError )/gm, '')
    .replace(/^TypeError: .*$/gm, 'TypeError');
/** What a program that dies shows in front of the error: a place and the code there. */
const HEAD = /^(exit code \d+)\n([^]*?)\n(?=\w*Error\b)/;
/** For an error that comes from inside Node, howcome shows the line of the program. */
const isShownInside = (text) => /^\n*(node:|<anonymous_script>)/.test(HEAD.exec(text)?.[2] ?? '');
const withoutHead = (text) => withoutWords(text).replace(HEAD, '$1\n');
/** Prints the first lines that are not the same. */
function compare(name, plain, recorded) {
  const [x, y] = [plain.split('\n'), recorded.split('\n')];
  lines += x.length;
  if (plain === recorded) return;
  if (withoutColumns(plain) === withoutColumns(recorded)) return void columns++;
  if (withoutWords(plain) === withoutWords(recorded)) {
    const at = x.findIndex((line, i) => withoutColumns(line) !== withoutColumns(y[i]));
    if (++words <= SHOWN) console.log(`${name}, other words:\n  without: ${x[at]}\n  with:    ${y[at]}`);
    return;
  }
  if (isShownInside(plain) && withoutHead(plain) === withoutHead(recorded)) return void places++;
  if (++different > SHOWN) return;
  const at = x.findIndex((line, i) => withoutColumns(line) !== withoutColumns(y[i] ?? ''));
  console.log(`${name}, line ${at + 1} of the output\n  without: ${x[at]}\n  with:    ${y[at]}`);
}

const MARK = '=== program ';
const own = share(batches(first, count, BATCH));
for (const seeds of own) {
  const [seed] = seeds;
  const files = seeds.map((s) => `./program${s}.${s % 3 ? 'js' : 'mjs'}`);
  seeds.forEach((s, i) => writeFileSync(join(folder, files[i]), program(s, s % 3 === 0)));
  const main = files.map(
    (file, i) =>
      `console.log('${MARK}${seeds[i]}');\nawait (await import('${file}')).run();\nawait new Promise(setImmediate);`,
  );
  writeFileSync(join(folder, 'main.mjs'), main.join('\n'));
  const [plain, recorded] = both('main.mjs');
  const parts = recorded.stdout.split(MARK);
  plain.stdout
    .split(MARK)
    .forEach((part, i) => compare(`program ${part.split('\n')[0]}`, part, parts[i] ?? ''));
  const end = ({ status, stderr }) => `exit code ${status}\n${stderr}`;
  compare(`programs ${seed} to ${seeds.at(-1)}`, end(plain), end(recorded));
}
const dying = share(batches(first, deaths, 1)).flat();
for (const seed of dying) {
  writeFileSync(join(folder, 'program0.js'), crash(seed));
  const [plain, recorded] = both('program0.js').map((r) => `exit code ${r.status}\n${r.stderr}${r.stdout}`);
  compare(`dying program ${seed}`, plain, recorded);
}
rmSync(folder, { recursive: true, force: true });
const programs = own.flat().length + dying.length;
save({ first, count, deaths }, { programs, lines, different, places, words, columns });
console.log(
  `${programs} programs from seed ${first}, ${lines} lines of output: ${different} with a difference, ${places} only in the place that is shown for an error from inside Node, ${words} only in the words of a TypeError, ${columns} only in the column of an error`,
);
process.exitCode = different ? 1 : 0;
