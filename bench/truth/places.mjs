// Compares every place in generated programs, and what `values` lists for it, with the values that the expressions had
// in a run without howcome.
// usage: node bench/truth/places.mjs [first seed] [number of programs] [--part 1/10] [--json file]
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as acorn from 'acorn';
import { lastRun, readRecording } from '../../dist/trace/folder.js';
import { NoAnswer } from '../../dist/answer/questions.js';
import { Run } from '../../dist/answer/run.js';
import { batches, measurement } from '../parts.mjs';
import { showsPrivate } from './check.mjs';
import { generate, programText } from './generate.mjs';
import { OTHER, sentences } from './sentences/generate.mjs';

const CLI = fileURLToPath(new URL('../../dist/cli/main.js', import.meta.url));
const REPORTER = new URL('./place-reporter.mjs', import.meta.url).href;
const MOST = 20;

/** Children that are not evaluated for their value, or not by themselves. */
const NO_VALUE = {
  AssignmentExpression: ['left'],
  AssignmentPattern: ['left'],
  BreakStatement: ['label'],
  CallExpression: ['callee'],
  CatchClause: ['param'],
  ChainExpression: ['expression'],
  ClassDeclaration: ['id'],
  ClassExpression: ['id'],
  ContinueStatement: ['label'],
  ForInStatement: ['left'],
  ForOfStatement: ['left'],
  FunctionDeclaration: ['id', 'params'],
  FunctionExpression: ['id', 'params'],
  ArrowFunctionExpression: ['params'],
  LabeledStatement: ['label'],
  MetaProperty: ['meta', 'property'],
  NewExpression: ['callee'],
  TaggedTemplateExpression: ['tag', 'quasi'],
  UpdateExpression: ['argument'],
  VariableDeclarator: ['id'],
};
const KEYS = new Set(['MemberExpression', 'Property', 'MethodDefinition', 'PropertyDefinition']);
/** Values that the source shows anyway are no places. */
const isFixed = ({ type, name, operator, argument }) =>
  type === 'Identifier'
    ? /^(undefined|NaN|Infinity|process)$/.test(name) || (/^[A-Z]|^parse/.test(name) && name in globalThis)
    : type === 'UnaryExpression' && operator === '-' && argument.type === 'Literal';
const isValue = (node) =>
  /Expression$|^Identifier$|^TemplateLiteral$/.test(node.type) &&
  !/^(Arrow)?Function|^Class/.test(node.type) &&
  !isFixed(node);

/** Lets every expression of a program report its value. Made apart from `src/instrument`. */
export function watched(source) {
  const at = (node) => `'${node.start}:${node.end}'`;
  const text = (node) => source.slice(node.start, node.end);
  /** The text of a node whose children are replaced. */
  const around = (node, change) => {
    const parts = [];
    for (const [key, value] of Object.entries(node))
      for (const child of Array.isArray(value) ? value : [value])
        if (child && typeof child.type === 'string') parts.push([child, key]);
    let result = '';
    let from = node.start;
    for (const [child, key] of parts.sort(([x], [y]) => x.start - y.start)) {
      if (child.start < from) continue;
      result += source.slice(from, child.start) + change(child, key);
      from = child.end;
    }
    return result + source.slice(from, node.end);
  };
  /** With a report in the middle of `a?.b.c`, the end of the chain would not be skipped any more. */
  const inChains = new WeakSet();
  /** `isTarget`: the node gets a value, or its value is not used by itself. */
  const go = (node, isTarget = false) => {
    if (node.type === 'ChainExpression') inChains.add(node.expression);
    const inner = inChains.has(node) && (node.type === 'MemberExpression' ? node.object : node.callee);
    if (inner && /^(Member|Call)Expression$/.test(inner.type)) inChains.add(inner);
    if (node.type === 'Property' && node.shorthand)
      return isTarget ? text(node) : `${node.key.name}: ${go(node.value)}`;
    if (node.type === 'VariableDeclarator' && node.init && node.id.type === 'Identifier') {
      const init = go(node.init);
      // A function gets its name from the variable.
      return `${text(node.id)} = ${isValue(node.init) ? `__p.value(${at(node.id)}, ${init})` : init}`;
    }
    const object = node.type === 'AssignmentExpression' && node.operator === '=' && node.left.object;
    // An answer shows the object right before the assignment, after what the right side has done to it.
    const isLate = object?.type === 'Identifier' && /\bawait\b/.test(text(node.right));
    const code = around(node, (child, key) => {
      if (isLate && key === 'left') return text(child);
      if (isLate && key === 'right') return `__p.before(${go(child)}, ${at(object)}, () => ${text(object)})`;
      const isKey = key === (node.type === 'MemberExpression' ? 'property' : 'key');
      const isName = KEYS.has(node.type) && isKey && !node.computed;
      const isOperand = node.type === 'UnaryExpression' && /^(delete|typeof)$/.test(node.operator);
      const isPart = /^(ObjectPattern|ArrayPattern|RestElement)$/.test(node.type);
      const isBound = node.type === 'Property' && isTarget && key === 'value';
      const hasNone = !!NO_VALUE[node.type]?.includes(key);
      return go(child, isName || isOperand || isPart || isBound || hasNone || inChains.has(child));
    });
    if (isTarget || !isValue(node)) return code;
    if (node.type === 'UpdateExpression') {
      if (node.argument.type !== 'Identifier') return `__p.value(${at(node)}, ${code})`;
      return `__p.updated(${at(node)}, ${at(node.argument)}, ${code}, ${text(node.argument)})`;
    }
    const isSimple = node.type === 'AssignmentExpression' && !/^(&&|\|\||\?\?)/.test(node.operator);
    if (isSimple && node.left.type === 'Identifier')
      return `__p.stored(${at(node)}, ${at(node.left)}, ${code})`;
    // `a, b` would be two arguments.
    return `__p.value(${at(node)}, ${node.type === 'SequenceExpression' ? `(${code})` : code})`;
  };
  return go(acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'script' }));
}

/** The two programs that a seed makes. */
export const programsOf = (seed) => [
  { seed, name: `s${seed}.js`, source: sentences(seed) },
  { seed, name: `t${seed}.js`, source: programText(generate(seed)) },
];

/** Runs programs, plain and recorded. */
export function checkPlaces(folder, programs) {
  rmSync(folder, { recursive: true, force: true });
  // Some messages quote the source, which is another one in the watched program.
  const start = programs
    .map(
      ({ name }) => `try { require('./${name}'); } catch (error) { console.log('${name}', error.name); }\n`,
    )
    .join('');
  for (const part of ['plain', 'recorded']) {
    mkdirSync(join(folder, part, 'node_modules', 'other'), { recursive: true });
    writeFileSync(join(folder, part, 'node_modules', 'other', 'index.js'), OTHER);
    for (const { name, source } of programs)
      writeFileSync(
        join(folder, part, name),
        part === 'plain' ? `const __p = globalThis.__places('${name}'); ${watched(source)}` : source,
      );
    writeFileSync(join(folder, part, 'main.js'), start);
  }
  const run = (part, ...args) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, args, {
      cwd: join(folder, part),
      encoding: 'utf8',
    });
    if (status !== 0) throw new Error(`the ${part} programs ended with ${status}: ${stderr}`);
    return stdout;
  };
  const plain = run('plain', '--import', REPORTER, 'main.js');
  const recorded = run('recorded', CLI, '--quiet', 'node', 'main.js');
  if (plain !== recorded) throw new Error(`the programs behave differently:\n${plain}\n${recorded}`);
  const reports = JSON.parse(readFileSync(join(folder, 'plain', 'places.json'), 'utf8'));
  const [investigation] = new Run(readRecording(lastRun(join(folder, 'recorded')))).all;
  const found = { places: 0, lists: 0, missing: [], wrong: [] };
  for (const program of programs) compare(investigation, program, reports[program.name] ?? {}, found);
  return found;
}

/** Contents that nobody has looked at while the program ran are left out. */
const leavesOut = (said, truth) =>
  said.includes('{…}') &&
  new RegExp(`^${said.split('{…}').map(RegExp.escape).join('\\{.*\\}')}$`, 's').test(truth);

/** The text of a function shows the reports that only the plain program has. */
const isSame = (said, truth) =>
  said === truth ||
  showsPrivate(said, truth) ||
  leavesOut(said, truth) ||
  // The contents of a timer depend on the clock.
  /^(?:.* is )?(?:Timeout|Immediate) \{/.test(truth) ||
  // An answer can show the source of a function that has no name.
  (/\ba function\b/.test(truth) && /=>|\bfunction \(/.test(said)) ||
  truth.includes('__p.') ||
  /\bclass \w+( extends \w+)? \{/.test(truth) ||
  truth.includes('=>');

function compare(investigation, { seed, name, source }, reports, found) {
  const [file] = investigation.files(name);
  const lines = source.split('\n');
  const starts = [0];
  for (const line of lines) starts.push(starts.at(-1) + line.length + 1);
  const places = new Map();
  for (const place of investigation.places(file).list())
    places.set(
      `${starts[place.line - 1] + place.column - 1}:${starts[place.endLine - 1] + place.endColumn - 1}`,
      place,
    );
  for (const [range, { count, last }] of Object.entries(reports)) {
    const [from, to] = range.split(':').map(Number);
    const text = source.slice(from, to);
    const line = starts.findLastIndex((start) => start <= from) + 1;
    const wrong = (what, said, truth) =>
      found.wrong.push({ seed, line, code: lines[line - 1], what: `${what} of ${text}`, said, truth });
    // Nobody wants to see the environment.
    if (/^process\b/.test(text)) continue;
    const place = places.get(range);
    found.places++;
    if (!place) {
      found.missing.push(`seed ${seed}, line ${line}: ${lines[line - 1]}\n  ${text} was ${last.at(-1).long}`);
      continue;
    }
    if (place.count !== count) wrong('number of values', place.count, count);
    else
      place.values.forEach(({ value }, i) => {
        if (!isSame(value, last[i].long)) wrong(`value ${i}`, value, last[i].long);
      });
    if (place.values.at(-1).value !== place.value || place.values.at(-1).event !== place.event)
      wrong('the last value', place.value, place.values.at(-1).value);
    if (text.includes('\n') || lines[line - 1].split(text).length !== 2) continue;
    found.lists++;
    const location = { path: name, line, column: null };
    try {
      const listed = investigation.values(file, location, text, Infinity);
      if (listed.count !== place.count) wrong('listed number', listed.count, place.count);
      else
        listed.values.slice(-MOST).forEach(({ value }, i) => {
          if (value !== place.values[i].value) wrong(`listed value ${i}`, value, place.values[i].value);
        });
      const { summary } = investigation.at(file, location, text);
      const said = summary.replace(/ \(the last of \d+ values\)$/, '');
      const truth = `${text} is ${last.at(-1).short}`;
      if (!isSame(said, truth)) wrong('the summary', said, truth);
    } catch (error) {
      if (!(error instanceof NoAnswer)) throw error;
      wrong('the answer', error.message, place.value);
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { positionals, share, save } = measurement('places');
  const [first = 1, count = 500] = positionals.map(Number);
  const BATCH = 25;
  const SHOWN = 20;
  const folder = join(tmpdir(), `howcome-places-${process.pid}`);
  const total = { places: 0, lists: 0, missing: [], wrong: [] };
  const own = share(batches(first, count, BATCH));
  for (const seeds of own) {
    const { places, lists, missing, wrong } = checkPlaces(folder, seeds.flatMap(programsOf));
    total.places += places;
    total.lists += lists;
    total.missing.push(...missing);
    total.wrong.push(...wrong);
  }
  rmSync(folder, { recursive: true, force: true });
  for (const { seed, line, code, what, said, truth } of total.wrong.slice(0, SHOWN))
    console.log(`seed ${seed}, line ${line}: ${code}\n  ${what}\n  said:  ${said}\n  truth: ${truth}`);
  if (process.env.SHOW_MISSING) console.log(total.missing.join('\n'));
  // Every seed makes two programs.
  const programs = 2 * own.flat().length;
  save({ first, count }, { ...total, programs, missing: total.missing.length });
  console.log(
    `${programs / 2} seeds from ${first}: ${total.places} places, ${total.lists} of them asked for by their text, ${total.wrong.length} wrong; ` +
      `${total.missing.length} values without a place`,
  );
  process.exitCode = total.wrong.length ? 1 : 0;
}
