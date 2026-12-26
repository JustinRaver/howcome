// Puts the results of all parts together and prints the tables and sentences of the README as Markdown.
// usage: node bench/summary.mjs FOLDER      reads every .json file in it that a measurement wrote with --json
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { figures } from './faults/figures.mjs';
import { addCounts } from './parts.mjs';

const [folder] = process.argv.slice(2);
if (!folder) {
  console.error('usage: node bench/summary.mjs FOLDER');
  process.exit(2);
}

const number = (n) => n.toLocaleString('en-US');
const percent = (share) => `${share.toFixed(1)} %`;
const sum = (counts) => Object.values(counts).reduce((x, y) => x + y, 0);
const total = (parts, key) => parts.reduce((n, data) => n + data[key], 0);
const wrongOnes = (n) => (n === 0 ? 'none is wrong' : `**${number(n)} ${n === 1 ? 'is' : 'are'} wrong**`);
const seeds = ({ first, count }) => `seeds ${first} to ${first + count - 1}`;
const table = (head, align, rows) =>
  [head, align, ...rows].map((cells) => `| ${cells.join(' | ')} |`).join('\n');

/** For each script: its place in the README, and the text for the data of all its parts. */
const SECTIONS = {
  faults(parts, { count, seed }) {
    const report = parts.flat();
    const judged = report.filter(({ outcome }) => outcome === 'judged');
    const present = judged.filter(({ kind }) => kind !== 'dropped statement');
    const [all, some] = [figures(judged), figures(present)];
    const libraries = [...Map.groupBy(judged, ({ library }) => library)].sort();
    const kinds = [...Map.groupBy(judged, ({ kind }) => kind)].sort();
    const row = (text, key) => [text, percent(all[key]), percent(some[key])];
    const left = Map.groupBy(
      report.filter(({ outcome }) => outcome !== 'judged' && outcome !== 'not noticed'),
      ({ outcome }) => outcome,
    );
    const detail = (name, list) => {
      const { all: n, full, short, stack, rows, slice, executed } = figures(list);
      return [name, n, percent(full), percent(short), percent(stack), rows, slice, executed];
    };
    return [
      `${judged.length} faults in ${libraries.length} libraries, at most ${count} each, seed ${seed}.`,
      table(
        ['Where', `All ${judged.length} faults`, `Without dropped statements (${present.length})`],
        ['---', '---:', '---:'],
        [
          row(`All causes that howcome knows (median ${all.slice} lines)`, 'full'),
          row(`The printed answer (at most 16 lines)`, 'short'),
          row('For comparison: the stack trace', 'stack'),
        ],
      ),
      `A median of ${all.executed} lines had run. In ${judged.length - present.length} faults a whole statement was removed. ` +
        `One answer with all its causes takes a median of ${all.seconds.toFixed(1)} s of CPU time.`,
      `Left out: ${[...left].map(([name, list]) => `${list.length} ${name}`).join(', ') || 'none'}.` +
        (left.get('hung when recorded') ?? [])
          .map(({ library, place, before, after }) => ` ${library} ${place}: \`${before}\` → \`${after}\`.`)
          .join(''),
      table(
        ['', 'faults', 'all causes', 'answer', 'stack', 'answer lines', 'all lines', 'lines that ran'],
        ['---', ...Array(7).fill('---:')],
        [...libraries, ...kinds].map(([name, list]) => detail(name, list)),
      ),
    ];
  },
  truth(parts, config) {
    const wrong = total(
      parts.map((p) => ({ wrong: p.wrong.length })),
      'wrong',
    );
    return [
      `${number(total(parts, 'programs'))} generated programs report all their variables themselves (${seeds(config)}). ` +
        `howcome gives ${number(total(parts, 'answers'))} answers about them; ${wrongOnes(wrong)}. ` +
        `${number(total(parts, 'unanswered'))} questions had no answer.`,
    ];
  },
  sentences(parts, config) {
    const checked = parts.reduce((all, p) => addCounts(all, p.sentences), {});
    const unchecked = parts.reduce((all, p) => addCounts(all, p.unchecked), {});
    const turned = parts.reduce((all, p) => addCounts(all, p.turned), { right: 0, open: 0 });
    const wrong = parts.flatMap((p) => p.wrong);
    const most = Object.entries(checked)
      .sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1))
      .map(([kind, n]) => `${kind} ${number(n)}`);
    return [
      `${number(total(parts, 'programs'))} programs (${seeds(config)}` +
        `${config.events ? `, old events dropped in ${number(total(parts, 'dropped'))} runs` : ''}): ` +
        `${number(sum(checked))} sentences were compared with a separate, simple instrumentation; ${wrongOnes(wrong.length)}. ` +
        `For ${number(sum(unchecked))} there is nothing to compare with.`,
      `Also: ${number(total(parts, 'steps'))} steps name an earlier step as the one that led to them. ` +
        `${number(total(parts, 'updates'))} assignments to what several calls change were checked for lost updates, ` +
        `and ${number(checked.stale ?? 0)} notes tell of one.`,
      `${number(turned.right + turned.open)} times an answer names something that skipped code did not change. Each ` +
        `program ran again with only this decision turned round: ${number(turned.right)} times the change happened, and ` +
        `${number(turned.open)} times that could not be decided.`,
      `Kinds: ${most.join(', ')}.`,
    ];
  },
  places(parts, config) {
    const wrong = parts.flatMap((p) => p.wrong);
    return [
      `${number(total(parts, 'programs'))} programs (${seeds(config)}): ${number(total(parts, 'places'))} expressions had a value, ` +
        `and ${wrongOnes(wrong.length)}. ${number(total(parts, 'lists'))} of them were also asked for by their text. ` +
        `${number(total(parts, 'missing'))} more had a value that howcome does not list.`,
    ];
  },
  coverage(parts) {
    const found = Object.entries(Object.assign({}, ...parts));
    const different = found.flatMap(([library, { different }]) => different.map((d) => ({ library, ...d })));
    return [
      `In the test suites of ${found.length} libraries, howcome and the coverage of V8 agree for all but ${different.length} of ` +
        `${number(found.reduce((n, [, { lines }]) => n + lines, 0))} lines whether the line ran.`,
      ...different.map(
        ({ library, path, line, said, v8, code }) =>
          `- ${library} ${path}:${line}, howcome: ${said ? 'ran' : 'did not run'}, V8: ${v8}. \`${code.slice(0, 80)}\``,
      ),
    ];
  },
  packages(parts) {
    const found = Object.entries(Object.assign({}, ...parts)).sort();
    const changed = found.flatMap(([name, one]) => one.changed.map((c) => ({ name, ...c })));
    return [
      `The test suites of ${found.map(([name]) => name).join(', ')} have ${number(found.reduce((n, [, { tests }]) => n + tests, 0))} tests; ` +
        `${changed.length === 0 ? 'all have the same result with howcome' : `${changed.length} have another result with howcome`}.`,
      ...changed.map(
        ({ name, title, before }) => `- ${name}: ${title} (${before ? 'passed' : 'failed'} without)`,
      ),
      table(
        ['Package', 'Tests', 'Pass without howcome', 'Other result', 'CPU time without', 'with'],
        ['---', ...Array(5).fill('---:')],
        found.map(([name, { tests, passed, changed: other, seconds }]) => [
          ...[name, number(tests), number(passed), other.length],
          ...seconds.map((s) => `${s.toFixed(1)} s`),
        ]),
      ),
    ];
  },
  behaviour(parts, config) {
    const kinds = ['words', 'places', 'columns', 'otherLines', 'names'];
    const known = kinds.reduce((n, key) => n + total(parts, key), 0);
    return [
      `${number(total(parts, 'programs'))} random programs (${seeds(config)}, and ${config.deaths} that die), ` +
        `${number(total(parts, 'lines'))} lines of output: ${number(total(parts, 'different'))} print something else. ${number(known)} have a known difference: ` +
        `${number(total(parts, 'words'))} quote the code in the message of a \`TypeError\` in other words, ` +
        `${number(total(parts, 'places'))} die of an error from inside Node, for which howcome shows the line of the program, ` +
        `${number(total(parts, 'columns'))} name another column for an error, ` +
        `${number(total(parts, 'otherLines'))} another line for one in front of a class, a loop or a pattern, ` +
        `and ${number(total(parts, 'names'))} another name for a function in a stack trace.`,
    ];
  },
  test262(parts) {
    const changed = parts.flatMap((p) => p.changed);
    const only = changed.filter(({ after }) => after === 'pass').length;
    const numeric = changed.filter(({ after, hasNumericKey }) => after !== 'pass' && hasNumericKey).length;
    return [
      `Of ${number(total(parts, 'runs'))} runs of test262 (${number(total(parts, 'files'))} files), ${number(changed.length)} change their result: ` +
        `${only} pass only with howcome, and ${numeric} of the others put getters, setters or values for numeric keys on ` +
        `built-in prototypes. ${number(total(parts, 'passBefore'))} pass without howcome. ` +
        `${number(total(parts, 'notRecorded'))} contain \`eval\` or \`with\`, and the code around it is left alone.`,
    ];
  },
  cost(parts) {
    const names = {
      server: 'Web server, 1,000 requests to express',
      interpreter: 'Interpreter for 4,000 expressions',
      orders: 'Grouping and sorting 20,000 orders',
      life: 'Tight numeric loops (Game of Life)',
      yaml: 'js-yaml writes and reads 3,000 entries',
    };
    const found = Object.assign({}, ...parts);
    const rows = Object.keys(names)
      .filter((name) => found[name])
      .map((name) => {
        const { seconds, memory, megabytes, isFull } = found[name];
        const slowdown = seconds[1] / seconds[0];
        return [
          names[name],
          ...seconds.map((s) => `${s.toFixed(2)} s`),
          `${slowdown.toFixed(slowdown < 10 ? 1 : 0)} ×`,
          `${memory.map((m) => m.toFixed(0)).join(' → ')} MB`,
          `${megabytes.toFixed(0)} MB${isFull ? ', full' : ''}`,
        ];
      });
    const head = ['Program', 'Without', 'With', 'Slowdown', 'Memory', 'Trace'];
    return [table(head, ['---', ...Array(5).fill('---:')], rows)];
  },
  answers(parts) {
    const all = parts.flat();
    const most = Math.max(...all.map(({ rounds }) => rounds));
    const names = [...new Set(all.map(({ name }) => name))];
    const found = names.flatMap((name) => all.filter((one) => one.name === name && one.rounds === most));
    const time = (seconds) => (seconds === null ? 'too long' : `${seconds.toFixed(1)} s`);
    // The slowest first; null stands for more than all others.
    const sorted = found.sort((x, y) => (y.answer ?? Infinity) - (x.answer ?? Infinity));
    const quick = sorted.filter(({ answer }) => answer !== null && answer < 3).length;
    return [
      `${sorted.length} programs repeat something small ${number(most)} times and then fail: ` +
        `\`howcome why\` explains ${quick === sorted.length ? 'each' : `${quick}`} of them in less than 3 s of CPU time.`,
      table(
        ['Program', 'Events', 'Recording', '`howcome why`', 'Memory of the answer'],
        ['---', ...Array(4).fill('---:')],
        sorted.map(({ name, events, recording, answer, memory }) => [
          ...[`\`${name}\``, `${(events / 1e6).toFixed(1)} M`, time(recording), time(answer)],
          memory === null ? '' : `${memory.toFixed(0)} MB`,
        ]),
      ),
    ];
  },
};

const files = readdirSync(folder, { recursive: true }).filter((name) => name.endsWith('.json'));
const results = files
  .sort()
  .map((name) => ({ name, ...JSON.parse(readFileSync(join(folder, name), 'utf8')) }))
  .filter(({ script, part }) => part && SECTIONS[script]);

const problems = [];
for (const [script, text] of Object.entries(SECTIONS)) {
  const own = results.filter((one) => one.script === script);
  if (own.length === 0) problems.push(`${script}: no results at all`);
  // Runs with other seeds, another Node or another division into parts do not belong together.
  const major = ({ node }) => node.split('.')[0];
  const groups = Map.groupBy(own, (one) => JSON.stringify([one.config, major(one), one.of]));
  for (const group of groups.values()) {
    const [{ config, of }] = group;
    const where = `${script} ${JSON.stringify(config)}, Node ${major(group[0])}`;
    const byPart = Map.groupBy(group, ({ part }) => part);
    const missing = Array.from({ length: of }, (_, i) => i + 1).filter((part) => !byPart.has(part));
    if (missing.length) problems.push(`${where}: without part ${missing.join(', ')} of ${of}`);
    for (const [part, same] of byPart)
      if (same.length > 1) problems.push(`${where}: part ${part} is there ${same.length} times, one is used`);
    const parts = [...byPart].sort(([x], [y]) => x - y).map(([, [one]]) => one);
    console.log(`## ${script}\n`);
    if (missing.length) console.log(`**Not complete: ${of - missing.length} of ${of} parts.**\n`);
    const paragraphs = text(
      parts.map(({ data }) => data),
      config,
    );
    console.log(`${paragraphs.join('\n\n').replace(/\n\n(?=- )/g, '\n')}\n`);
    const systems = [...new Set(parts.map(({ node, system }) => `Node ${node} on ${system}`))];
    console.log(`Measured with ${systems.join('; ')}.\n`);
  }
}
if (problems.length) {
  console.log(`## Missing\n\n${problems.map((problem) => `- ${problem}`).join('\n')}`);
  process.exitCode = 1;
}
