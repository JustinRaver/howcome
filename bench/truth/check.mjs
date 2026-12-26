// Runs generated programs twice, plain with reports of all variables and recorded, and compares every answer.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Run } from '../../dist/answer/run.js';
import { isPrivateKey, isSymbolKey, plainKey } from '../../dist/instrument/sites.js';
import { lastRun, readRecording } from '../../dist/trace/folder.js';
import { hashOf } from '../../dist/runtime/log.js';
import { EventKind, ObjectKind, Tag } from '../../dist/trace/kinds.js';
import { generate, programText } from './generate.mjs';
import { LONGEST, SYMBOL } from './reference.mjs';

const CLI = fileURLToPath(new URL('../../dist/cli/main.js', import.meta.url));
const REPORTER = new URL('./reporter.mjs', import.meta.url).href;

/** Names that get a value on a line of a program. */
function assignedOn({ code }) {
  const loop = /^for (?:await )?\((?:const|let) (.*?) (?:of|in|=) /.exec(code)?.[1];
  const declared = /^(?:const|let) (.*?) = /.exec(code)?.[1];
  const changed = /^(\w+) (?:[-+*]|)= /.exec(code)?.[1];
  const target = loop ?? declared ?? changed ?? '';
  // Defaults inside of patterns are not names.
  return [...target.replace(/ = .*?(?=, \.\.\.|\])/, '').matchAll(/(\w+:\s*)?\b([a-z]+\d+)\b/g)].map(
    (m) => m[2],
  );
}

/**
 * A print from the outside cannot see the private field `#n` that some classes have. An answer lists it, or counts it
 * in the "… 2 more" at the end of an instance, which is then one more than the print has. It can also make an instance
 * so long that a list ends before it.
 */
export function showsPrivate(said, truth) {
  if (said.includes('#n: ')) return true;
  return [...said.matchAll(/, … (\d+) more/g)].some(({ 0: text, 1: count, index }) => {
    if (!truth.startsWith(said.slice(0, index))) return false;
    if (truth.startsWith(', ', index) && /\bC\d+ \{/.test(itemAt(truth, index + 2))) return true;
    if (!/\bC\d+ $/.test(said.slice(0, openingBrace(said, index)))) return false;
    // The list can also end earlier, because there is one more to count.
    let [end, more] = [index, 0];
    while (truth.startsWith(', ', end)) {
      const item = itemAt(truth, end + 2);
      more += Number(/^… (\d+) more ?$/.exec(item)?.[1] ?? 1);
      end += 2 + item.trimEnd().length;
    }
    return more === count - 1 && said.slice(index + text.length) === truth.slice(end);
  });
}

/** An element of a printed list, from its first character to the comma or the bracket behind it. */
function itemAt(text, start) {
  let depth = 0;
  for (const { 0: found, index } of text.slice(start).matchAll(/"(?:[^"\\]|\\.)*"?|[[\](){},]/g))
    if ('[({'.includes(found)) depth++;
    else if (found === ',' ? depth === 0 : '])}'.includes(found) && depth-- === 0)
      return text.slice(start, start + index);
  return text.slice(start);
}

/** Where the braces begin that are open at a position. */
function openingBrace(text, position) {
  let depth = 0;
  for (let i = position - 1; i >= 0; i--) {
    if (text[i] === '}') depth++;
    else if (text[i] === '{' && depth-- === 0) return i;
  }
  return 0;
}

/** Runs the programs of some seeds. The result lists everything that howcome says and the run contradicts. */
export function check(folder, seeds) {
  rmSync(folder, { recursive: true, force: true });
  const programs = seeds.map((seed) => ({ seed, lines: generate(seed), name: `p${seed}.js` }));
  for (const [part, probe] of [
    ['plain', '__truth'],
    ['recorded', null],
  ]) {
    mkdirSync(join(folder, part), { recursive: true });
    for (const { name, lines } of programs)
      writeFileSync(join(folder, part, name), programText(lines, probe));
    const start = programs.map(({ name }) => `try { require('./${name}'); } catch {}\n`).join('');
    writeFileSync(join(folder, part, 'main.js'), start);
  }
  const run = (part, ...args) => {
    const { status, stderr } = spawnSync(process.execPath, args, {
      cwd: join(folder, part),
      encoding: 'utf8',
    });
    if (status !== 0) throw new Error(`the ${part} programs ended with ${status}: ${stderr}`);
  };
  run('plain', '--import', REPORTER, 'main.js');
  run('recorded', CLI, '--quiet', 'node', 'main.js');
  const reports = JSON.parse(readFileSync(join(folder, 'plain', 'reports.json'), 'utf8'));
  const [investigation] = new Run(readRecording(lastRun(join(folder, 'recorded')))).all;
  const found = { answers: 0, unanswered: 0, wrong: [] };
  for (const program of programs) compare(investigation, program, reports[program.name] ?? {}, found);
  return found;
}

function compare(investigation, { seed, lines, name }, reports, found) {
  const [file] = investigation.files(name);
  const wrong = (line, what, said, truth) =>
    found.wrong.push({ seed, line, code: lines[line - 1]?.code, what, said, truth });
  const equal = (line, what, said, truths) => {
    // The text of a function shows the reports that only the plain program has.
    if (truths.some((truth) => truth.includes('__truth'))) return;
    found.answers++;
    if (!truths.includes(said)) wrong(line, what, said, truths[0]);
  };
  lines.forEach((line, i) => {
    const number = i + 1;
    const { before = [], after = [] } = reports[number] ?? {};
    const location = { path: name, line: number, column: null };
    if (after.length === 0 || line.code === '})();') return;
    for (const variable of assignedOn(line)) {
      const truths = after.map((report) => report[variable]).filter(Boolean);
      let values;
      try {
        ({ values } = investigation.values(file, location, variable, Infinity));
      } catch {
        found.unanswered++;
        continue;
      }
      // The counter of a loop also has a value at the end, when the body does not run any more.
      const isCounter = line.code.startsWith('for (let');
      if (values.length !== truths.length + Number(isCounter))
        wrong(number, `number of values of ${variable}`, values.length, truths.length);
      values.forEach(({ value, event }, k) => {
        const truth = truths[k];
        if (!truth) return;
        // A print from the outside cannot see private fields; getters show them.
        if (!showsPrivate(value, truth.long)) equal(number, variable, value, [truth.long]);
        const { trace } = investigation;
        const given = event && trace.kind(event) === EventKind.Assign ? trace.a(event) : 0;
        if (trace.has(given) && trace.kind(given) === EventKind.NativeCall) {
          const note = investigation.notes.note(given);
          const isSaid = !note.includes(' gave ') || note.includes(` gave ${truth.short}`);
          if (!note.split(' gave ').some((part) => showsPrivate(part, truth.short)))
            equal(number, `${variable} from a call`, isSaid ? truth.short : note, [truth.short]);
        }
        const recorded = event ? trace.value(event) : undefined;
        if (recorded?.tag === Tag.Object)
          equal(number, `${variable} in full`, JSON.stringify(treeOf(investigation, recorded, event)), [
            JSON.stringify(asRecorded(truth.tree)),
          ]);
      });
    }
    let answer;
    try {
      answer = investigation.at(file, location, null);
    } catch {
      return;
    }
    const [, subject, last] = /^(\w+) is (.*?)(?: \(the last of \d+ values\))?$/s.exec(answer.summary) ?? [];
    const lastTruth = subject && after.at(-1)[subject]?.short;
    // After a loop its counter has one more value.
    if (lastTruth && !line.code.startsWith('for (let') && !showsPrivate(last, lastTruth))
      equal(number, `the summary for ${subject}`, last, [lastTruth]);
    for (const step of answer.steps)
      for (const note of step.notes) {
        if (/ by code that is not recorded/.test(note) && !/itself or by/.test(note))
          wrong(step.line, 'a recorded change', note, '');
        const [, subject, said] =
          /^([\w.[\]]+) (?:is|becomes) (.*?)(?: \((?:the key is|element) .*)?$/s.exec(note) ?? [];
        if (!subject || step.file !== file.path) continue;
        // A parameter with a default, before the default is used.
        if (step.code.startsWith('function') && said.startsWith('undefined')) continue;
        const own = reports[step.line] ?? {};
        const known = [...(own.before ?? []), ...(own.after ?? [])]
          .map((report) => report[subject]?.short)
          .filter((truth) => truth !== undefined);
        if (known.some((truth) => showsPrivate(said, truth))) continue;
        // "x is undefined: the object has no x" says more than the value.
        if (known.length)
          equal(
            step.line,
            subject,
            said
              .replace(/^undefined(:|,| \().*/s, 'undefined')
              .replace(', and null does not use the default', ''),
            known,
          );
      }
  });
}

/** Of long texts only the beginning is recorded, and for a key also a hash of all of it. */
function asRecorded(tree) {
  const cut = (text, more = '') =>
    text.length > LONGEST ? `${text.slice(0, LONGEST)}… (${text.length} characters${more})` : text;
  if (typeof tree === 'string') return cut(tree);
  if (Array.isArray(tree)) return tree.map(asRecorded);
  if (typeof tree !== 'object' || tree === null) return tree;
  const exact = (key) => cut(key, `, hash ${hashOf(key).toString(36)}`);
  return Object.fromEntries(
    sorted(Object.entries(tree).map(([key, part]) => [exact(key), asRecorded(part)])),
  );
}

const sorted = (entries) => entries.sort(([a], [b]) => (a < b ? -1 : 1));

const KINDS = Object.fromEntries(Object.entries(ObjectKind).map(([name, kind]) => [kind, name]));

/** The same form as `tree` in the reference, from the recording. */
function treeOf(investigation, value, moment, level = 0) {
  const { trace, graph } = investigation;
  if (!value) return ['not kept'];
  switch (value.tag) {
    case Tag.Undefined:
      return ['undefined'];
    case Tag.Null:
      return ['null'];
    case Tag.False:
      return ['false'];
    case Tag.True:
      return ['true'];
    case Tag.Number:
      return ['number', Object.is(value.payload, -0) ? '-0' : String(value.payload)];
    case Tag.String:
      return ['string', trace.strings[value.payload]];
    case Tag.Symbol:
      return ['symbol', plainKey(trace.strings[value.payload])];
    case Tag.BigInt:
      return ['bigint', trace.strings[value.payload]];
    case Tag.Getter:
      return ['getter'];
  }
  const state = graph.objects.stateAt(value.payload, moment);
  const kind = KINDS[state.kind];
  const inside = (slot) => {
    if (slot === null) return null;
    const { origin } = slot ?? {};
    if (slot && !slot.value && origin < 0) return ['Function', trace.extra(origin).t ?? ''];
    return treeOf(investigation, slot?.value, moment, level + 1);
  };
  if (kind === 'Function') return [kind, state.className];
  if (kind === 'Proxy' || kind === 'Promise') return [kind];
  if (kind === 'Date') return [kind, state.named.get('time').value.payload];
  if (kind === 'RegExp')
    return [
      kind,
      trace.strings[state.named.get('source').value.payload],
      state.named.get('lastIndex').value.payload,
    ];
  if (kind === 'Array') {
    if (level === 2) return [kind, state.className, state.size];
    return [kind, state.className, state.size, Array.from(state.elements.slice(0, 100), inside)];
  }
  if (level === 2) return [kind, state.className];
  if (kind === 'Map')
    return [
      kind,
      state.className,
      state.entries.map((e) => [inside({ value: e.key, origin: 0 }), inside(e)]),
    ];
  if (kind === 'Set') return [kind, state.className, state.entries.map((e) => inside(e))];
  const names = [...state.named.keys()].filter((name) => !isPrivateKey(name));
  return [
    kind,
    state.className,
    Object.fromEntries(
      sorted(
        names.map((name) => [
          (isSymbolKey(name) ? SYMBOL : '') + plainKey(name),
          inside(state.named.get(name)),
        ]),
      ),
    ),
  ];
}
