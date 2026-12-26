import { resolve } from 'node:path';
import type { Node } from '../instrument/scope.js';
import type { TraceFile } from '../trace/format.js';
import { SiteKind } from '../instrument/sites.js';
import type { LeftAlone } from '../instrument/index.js';
import { CallFlag, EventKind, Tag } from '../trace/kinds.js';
import type { Trace } from '../trace/read.js';
import type { HiddenFailure } from '../hooks/failures.js';
import { engineOffset, EngineReasons } from './engine.js';
import { Explainer } from './explain.js';
import { shorten } from './facts.js';
import { nearest, oneLine } from './format.js';
import { Graph } from './graph.js';
import { Notes } from './notes.js';
import { type Had, Places } from './places.js';
import { OVERFLOW_MESSAGE } from '../runtime/messages.js';
import { Reach } from './reach.js';
import { type Row, RowBuilder } from './rows.js';

/** An answer in the form that `--json` prints. */
export interface Answer {
  question: string;
  /** One sentence that answers the question, or says why there is no answer. */
  summary: string;
  error?: { name: string; message: string };
  steps: Row[];
  /** When several processes were recorded: which one the answer is about, from 1. */
  process?: number;
  /** Further facts that the reader should know, for example that old events were dropped. */
  remarks: string[];
}

export interface ValueList {
  question: string;
  summary: string;
  /** `expression` is what had the value. */
  values: { event: number; line: number; code: string; expression: string; value: string }[];
  /** Number of values, also of those that are not listed. */
  count: number;
  process?: number;
  remarks: string[];
}

/** Why nothing is known about the place of an error. */
const unknownPlace = ({ event, isHidden }: HiddenFailure): string =>
  event > 0
    ? 'The events that led to this error were dropped.'
    : isHidden
      ? 'It is not known where this error was thrown, because the program has its own Error.prepareStackTrace.'
      : 'This error was thrown by code that is not recorded, so its cause is unknown.';

/** A question that cannot be answered from the trace, with the reason. */
export class NoAnswer extends Error {}

export interface Location {
  path: string;
  line: number;
  column: number | null;
}

interface LineEvent {
  id: number;
  node: Node | undefined;
  start: number;
  size: number;
  column: number;
}

const DEFAULT_LINES = 16;
/** Four times what Node gives a program, in kilobytes; the main thread has 8 MB on Linux and macOS. */
const ENOUGH_STACK = 3900;

/** Answers questions about the recorded run of one process. */
export class Investigation {
  readonly graph: Graph;
  readonly notes: Notes;
  readonly explainer: Explainer;
  readonly rows: RowBuilder;
  lines = DEFAULT_LINES;

  constructor(readonly trace: Trace) {
    this.graph = new Graph(trace);
    this.notes = new Notes(this.graph);
    const reasons = new EngineReasons(this.graph);
    this.explainer = new Explainer(this.graph, this.notes, reasons);
    this.rows = new RowBuilder(this.graph, this.notes, this.explainer, reasons);
  }

  private remarks(): string[] {
    const { header } = this.trace;
    const remarks: string[] = [];
    if (header.firstEvent > 1) {
      remarks.push(
        `The run had ${header.nextEvent - 1} events; the first ${header.firstEvent - 1} were dropped. ` +
          'Record with --events and a larger number to keep more.',
      );
    }
    // Also when the program or a builtin caught the error.
    if (this.trace.strings.includes(OVERFLOW_MESSAGE))
      remarks.push(
        'Recorded calls need three to four times as much stack. If the program works without howcome, ' +
          `give it more: howcome node --stack-size=${ENOUGH_STACK} app.js`,
      );
    for (const { path, reason } of header.notRecorded)
      remarks.push(`${this.rows.relative(path)} was not recorded: ${reason}.`);
    for (const file of header.files)
      for (const part of file.leftAlone) remarks.push(`${this.leftAloneText(file, part)}.`);
    return remarks;
  }

  /** Counts of events do not include those that were dropped. */
  private keptText(): string {
    return this.trace.header.firstEvent > 1 ? ' that were kept' : '';
  }

  failure(failure: HiddenFailure): Answer {
    const { event, name, message } = failure;
    const error = { name, message };
    const known = event !== 0 && this.trace.has(event);
    const steps = known ? this.rows.rows([event], this.lines) : [];
    const summary = `${name || 'The thrown value'}: ${message}`;
    const remarks = this.remarks();
    if (!known) remarks.unshift(unknownPlace(failure));
    if (failure.kind === 'swallowed' && !/^Assertion/.test(name))
      remarks.unshift(
        'This error was caught by code that is not recorded. If another one matters, see --failure 2.',
      );
    return { question: 'why did it fail', summary, error, steps, remarks };
  }

  /** For a program that a signal has ended. */
  stopped(): Answer {
    const { signal, event, at } = this.trace.header.stopped!;
    const [, path = '', line] = /^(?:file:\/\/)?(.*):(\d+)$/.exec(at ?? '') ?? [];
    const place = at ? `while it was running ${this.rows.relative(path)}:${line}` : 'while it was waiting';
    const steps = this.trace.has(event) ? this.rows.rows([event], this.lines) : [];
    const summary = `${signal} ended the program ${place}.`;
    return { question: 'why did it fail', summary, steps, remarks: this.remarks() };
  }

  /** For a program that failed without an error: where it caught the last one, or where it ended itself. */
  ending(): { error: string | null; place: string } | null {
    const { trace } = this;
    let found = 0;
    for (let id = trace.end - 1; id >= trace.first && !found; id--) {
      const isExit = trace.kind(id) === EventKind.NativeCall && trace.extra(id).t === 'process.exit';
      if (isExit || trace.kind(id) === EventKind.Catch) found = id;
    }
    // `process.exit` in a `catch` block: the error is the reason.
    let reason = found;
    while (trace.has(reason) && trace.kind(reason) !== EventKind.Catch) reason = trace.decision(reason);
    if (trace.has(reason)) found = reason;
    const place = found ? this.explainer.place(found) : null;
    if (!place) return null;
    const error = trace.kind(found) === EventKind.Catch ? this.notes.format.origin(found, found) : null;
    return { error, place: `${this.rows.path(place.file)}:${place.line}` };
  }

  event(id: number): Answer {
    if (!this.trace.has(id)) throw new NoAnswer(`There is no event #${id} in the last run.`);
    const steps = this.rows.rows([id], this.lines);
    return { question: `why #${id}`, summary: this.notes.note(id), steps, remarks: this.remarks() };
  }

  /** Where a value comes from; its origin can also be a place that always gives the same value. */
  origin(id: number): Answer {
    const answer = id > 0 ? this.event(id) : null;
    if (answer?.summary) return answer;
    const site = this.trace.site(this.trace.siteId(id));
    if (!site) throw new NoAnswer(`There is no place #${id} in the last run.`);
    const what = (id < 0 && site[3]?.t) || this.notes.code(id);
    return this.explained(`why #${id}`, `${what} is ${this.notes.format.origin(id, id)}`, [id]);
  }

  printed(text: string): Answer | null {
    const { trace } = this;
    for (let id = trace.end - 1; id >= trace.first; id--) {
      if (trace.kind(id) === EventKind.Print && trace.stringOf(trace.value(id))?.includes(text))
        return this.print(id, text);
    }
    return null;
  }

  /** One print, given by its event. `text` is the part of it that the question is about. */
  print(id: number, text: string): Answer {
    const { trace, graph } = this;
    if (!trace.has(id))
      throw new NoAnswer(`${JSON.stringify(text)} was printed before the first event that is kept.`);
    const call = trace.a(id);
    // A text that is written there tells nothing about why it was printed.
    const isWritten = (part: number): boolean => part < 0 && trace.siteKind(part) === SiteKind.Literal;
    const parts = graph.arguments(call).filter((part) => !isWritten(part));
    const matching = parts.filter((part) =>
      this.notes.format.origin(part, id, 1000).includes(JSON.stringify(text).slice(1, -1)),
    );
    const roots = matching.length ? matching : [call];
    const steps = this.rows.rows([...roots], this.lines, id);
    const place = this.explainer.place(call);
    const where = place ? ` at ${this.rows.path(place.file)}:${place.line}` : '';
    const summary = `${shorten(JSON.stringify(trace.stringOf(trace.value(id))), 80)} was printed${where} (#${call}).`;
    return { question: `why was ${JSON.stringify(text)} printed`, summary, steps, remarks: this.remarks() };
  }

  /** Everything that was loaded from a path. A file can be loaded several times, with separate variables. */
  files(path: string): TraceFile[] {
    const { files } = this.trace.header;
    const full = resolve(path);
    const same = files.filter((f) => f.path === full);
    return same.length ? same : files.filter((f) => f.path.endsWith(`/${path}`));
  }

  /** The same location at the start of the smallest expression with a value around a column. */
  private atExpression(file: TraceFile, location: Location): Location {
    const { line, column } = location;
    if (column === null) return location;
    const { length } = this.trace.lineText(file, line);
    if (column > length) throw new NoAnswer(`Line ${line} has only ${length} characters.`);
    const all = this.eventsOn(file, { ...location, column: null });
    if (all.some((one) => one.column === column)) return location;
    const isBehind = (offset: number): boolean => {
      const place = this.trace.placeAt(file, offset);
      return place.line > line || (place.line === line && place.column > column);
    };
    const around = all.filter(({ start, size }) => !isBehind(start) && isBehind(start + size));
    const [smallest] = around.sort((x, y) => x.size - y.size);
    return smallest ? { ...location, column: smallest.column } : location;
  }

  /** Events on a line, with the code that they stand for. */
  private eventsOn(file: TraceFile, location: Location): LineEvent[] {
    const found: LineEvent[] = [];
    const source = this.graph.source(file);
    file.sites.forEach(([, start, end], i) => {
      const siteId = file.siteBase + i;
      const events = this.graph.eventsAt(siteId);
      if (events.length === 0) return;
      const place = this.trace.placeAt(file, start);
      const at = place.line === location.line ? place : this.explainer.place(events[0]!);
      if (!at || at.line !== location.line) return;
      if (location.column !== null && at.column !== location.column) return;
      for (const id of events)
        found.push({ id, node: source.node(siteId), start, size: end - start, column: at.column });
    });
    return found;
  }

  /** The operands of an event together with the code that produced them. */
  operands(id: number): [Node, number][] {
    const { trace, graph } = this;
    const node = graph.node(id);
    if (!node) return [];
    const a = trace.a(id);
    const b = trace.b(id);
    switch (node.type) {
      case 'BinaryExpression':
      case 'LogicalExpression':
        return trace.kind(id) === EventKind.Pick
          ? [[node.right, a]]
          : [
              [node.left as Node, a],
              [node.right, b],
            ];
      case 'AssignmentExpression':
        // The decision of `??=` is about the old value on the left.
        if (trace.kind(id) === EventKind.Branch) return [[node.left as Node, a]];
        return [[node.right, IN_A.has(trace.kind(id)) ? a : b]];
      case 'MemberExpression':
        return [[node.object, a]];
      case 'UnaryExpression':
      case 'UpdateExpression':
      case 'AwaitExpression':
        return [[node.argument, a]];
      case 'ThrowStatement':
        return trace.kind(id) === EventKind.Throw && engineOffset(trace, id) === null
          ? [[node.argument, a]]
          : [];
      case 'SwitchStatement':
        return trace.kind(id) === EventKind.Branch ? [[node.discriminant, a]] : [];
      case 'ReturnStatement':
        return node.argument ? [[node.argument, a]] : [];
      case 'IfStatement':
      case 'WhileStatement':
      case 'DoWhileStatement':
      case 'ConditionalExpression':
        return trace.kind(id) === EventKind.Branch ? [[node.test, a]] : [];
      case 'ForOfStatement':
      case 'ForInStatement':
        return [[node.right, a]];
      case 'TemplateLiteral': {
        const at = trace.c(id);
        return node.expressions.map((e, i): [Node, number] => [e, trace.list(at, 1 + i)]);
      }
      case 'CallExpression':
      case 'NewExpression': {
        const kind = trace.kind(id);
        if (kind !== EventKind.Call && kind !== EventKind.NativeCall) return [];
        const pairs: [Node, number][] = [];
        const { callee } = node;
        const hasSpread = node.arguments.some((x) => x.type === 'SpreadElement');
        if (trace.list(trace.c(id), 0) & CallFlag.Unwrapped && callee.type === 'MemberExpression') {
          pairs.push([callee.object, a]);
          const isCall = callee.property.type === 'Identifier' && callee.property.name === 'call';
          const passed = isCall ? graph.arguments(id) : [];
          if (!hasSpread)
            [graph.receiver(id), ...passed].forEach(
              (origin, i) => node.arguments[i] && pairs.push([node.arguments[i], origin]),
            );
          return pairs;
        }
        if (!hasSpread) {
          graph
            .arguments(id)
            .forEach((origin, i) => node.arguments[i] && pairs.push([node.arguments[i], origin]));
        }
        if (node.callee.type === 'MemberExpression') pairs.push([node.callee.object, graph.receiver(id)]);
        return pairs;
      }
      default:
        return [];
    }
  }

  /** What a line stored, or else all that it computed, in the order of the run. */
  private computed(file: TraceFile, location: Location): Had[] {
    const { trace } = this;
    const all = this.eventsOn(file, location);
    const stored = new Set(
      all.map(({ id, node }) => this.targetOf(id, node)).filter((name) => name !== null),
    );
    const ids = stored.size
      ? [...stored].flatMap((name) => this.occurrences(file, location, name)).map(({ origin }) => origin)
      : all
          .filter(({ id }) => VALUE_KINDS.has(trace.kind(id)) && !this.isCallbackOf(id))
          .filter(({ id, node }) => !this.isSideEffect(id, node))
          .filter(({ id }) => trace.kind(id) !== EventKind.Branch && trace.value(id)?.tag !== Tag.Open)
          .map(({ id }) => id);
    return [...new Set(ids)].sort((x, y) => x - y).map((id) => ({ id, origin: id }));
  }

  /** What had the value of an event; for a statement, that is its condition. */
  private codeOf(id: number): string {
    const node = id > 0 ? this.graph.node(id) : undefined;
    const test = node?.type.endsWith('Statement') && 'test' in node ? node.test : null;
    if (!test || this.trace.kind(id) !== EventKind.Branch) return this.notes.code(id);
    return oneLine(this.graph.source(this.trace.fileOfSite(this.trace.siteId(id))!).text(test));
  }

  private labelOf(id: number): string {
    const target = id > 0 ? this.targetOf(id, this.graph.node(id)) : null;
    return target ?? shorten(this.notes.code(id), 40);
  }

  /** For an expression that is not on the line: what is there instead. */
  private unmatched(file: TraceFile, location: Location, expression: string): string {
    const source = this.graph.source(file);
    const names = new Set(this.fixedNames(file, location.line).map(({ name }) => name));
    for (const { id, node } of this.eventsOn(file, location)) {
      const texts = [this.targetOf(id, node), ...this.operands(id).map(([part]) => source.text(part))];
      const text = node && oneLine(source.text(node));
      if (this.trace.kind(id) !== EventKind.Throw) texts.push(text ?? null);
      else if (text?.includes(expression))
        return `No value was recorded for ${expression} on line ${location.line}, which failed.`;
      for (const text of texts) if (text && /^[\w$#]+(\.[\w$#]+)*$/.test(text)) names.add(text);
    }
    for (const word of KEYWORDS) names.delete(word);
    const known = [...names].filter((name) => !/^\d/.test(name)).sort();
    const similar = nearest(expression, known);
    const hint = similar ? ` Did you mean ${similar}?` : '';
    const has = known.length ? ` These have values there: ${shorten(known.join(', '), 100)}.` : '';
    return `Nothing on line ${location.line} matches ${expression}.${hint}${has}`;
  }

  private readonly placesOf = new Map<TraceFile, Places>();
  places(file: TraceFile): Places {
    let places = this.placesOf.get(file);
    if (!places) this.placesOf.set(file, (places = new Places(this, file)));
    return places;
  }

  /** The values that an expression had on a line, in the order of the run. */
  private occurrences(file: TraceFile, location: Location, expression: string | null): Had[] {
    const { trace } = this;
    if (expression !== null) return this.valuesOf(file, location, oneLine(expression));
    const all = this.eventsOn(file, location).filter(
      ({ id, node }) => trace.kind(id) !== EventKind.Entry && !this.isSideEffect(id, node),
    );
    const ranked = all.filter(({ id }) => VALUE_KINDS.has(trace.kind(id)));
    const best = ranked.reduce<(typeof ranked)[number] | null>(
      (x, y) => (!x || y.size > x.size ? y : x),
      null,
    );
    const target = this.mainTarget(file, location);
    if (target) return this.occurrences(file, location, target);
    const site = best && trace.siteId(best.id);
    // A call also has the events of what the builtin did there: what it changed, printed, and which callbacks it called.
    const own = ranked.filter(({ id }) => trace.siteId(id) === site && !this.isCallbackOf(id));
    // The condition of `a ? b : c` is not its value.
    const results = own.filter(({ id }) => trace.kind(id) !== EventKind.Branch);
    const same = results.length ? results : own;
    // What a method of `console` returned is of no interest next to what it printed.
    const printed = all.filter(({ id }) => trace.siteId(id) === site && trace.kind(id) === EventKind.Print);
    return (printed.length ? printed : same)
      .map(({ id }) => ({ id: this.graph.doneAt(id), origin: id }))
      .sort((x, y) => x.id - y.id);
  }

  /** The variable or property that a line is about when nobody asks for an expression; null when it stores nothing. */
  private mainTarget(file: TraceFile, location: Location): string | null {
    const { trace } = this;
    const all = this.eventsOn(file, location).filter(({ id, node }) => !this.isSideEffect(id, node));
    const stored = all.find(({ id }) => STORING_KINDS.has(trace.kind(id)));
    if (stored) return this.targetOf(stored.id, stored.node);
    // `n++` and the variable of a loop have no event of their own for what they store.
    const [largest] = all.filter(({ id }) => VALUE_KINDS.has(trace.kind(id))).sort((x, y) => y.size - x.size);
    return largest && !PARAMETERS.has(trace.kind(largest.id))
      ? this.targetOf(largest.id, largest.node)
      : null;
  }

  private valuesOf(file: TraceFile, { line }: Location, text: string): Had[] {
    const places = this.places(file);
    const matching = places.matching(line, text);
    // What a line stores says more than what it had before.
    const targets = matching.filter(({ isTarget }) => isTarget);
    return (targets.length ? targets : matching)
      .flatMap((known) => places.valuesOf(known))
      .sort((x, y) => x.id - y.id);
  }

  /** Whether an event tells what a call of a builtin changed, and not what it gave. */
  isSideEffect(id: number, node: Node | undefined): boolean {
    const isCall = node?.type === 'CallExpression' || node?.type === 'NewExpression';
    return isCall && STORING_KINDS.has(this.trace.kind(id));
  }

  /** Leaves out what a parameter got when a default replaced it, and an operand that was converted first. */
  finalValues(events: number[]): number[] {
    const { trace } = this;
    const isAssigned = events.some((id) => trace.kind(id) === EventKind.Assign);
    const isParameter = (id: number): boolean =>
      trace.kind(id) === EventKind.Param || trace.kind(id) === EventKind.ForeignParam;
    // `"5"++` first makes a number, and the next event uses it.
    const isConversion = (id: number): boolean =>
      trace.kind(id) === EventKind.Operation &&
      trace.has(id + 1) &&
      trace.siteId(id + 1) === trace.siteId(id) &&
      trace.a(id + 1) === id;
    return events.filter((id) => !(isAssigned && isParameter(id)) && !isConversion(id));
  }

  isCallbackOf(id: number): boolean {
    const kind = this.trace.kind(id);
    return (kind === EventKind.Call || kind === EventKind.NativeCall) && this.graph.isCallback(id);
  }

  /** The variable or property that an event gave a value to, as the source writes it; null for other events. */
  targetOf(id: number, node: Node | undefined): string | null {
    const { trace } = this;
    const source = this.graph.source(trace.fileOfSite(trace.siteId(id))!);
    switch (trace.kind(id)) {
      case EventKind.Assign:
      case EventKind.Param:
      case EventKind.ForeignParam:
      case EventKind.Catch:
        return source.boundName(trace.siteId(id))?.name ?? null;
      case EventKind.Item:
        // Patterns and builtins hand out items too, but do not store them.
        return node?.type === 'ForOfStatement' || node?.type === 'ForInStatement'
          ? (source.boundName(trace.siteId(id))?.name ?? null)
          : null;
      case EventKind.Write:
      case EventKind.Attempt:
        if (node?.type === 'AssignmentExpression') return oneLine(source.text(node.left));
        return node?.type === 'UpdateExpression' ? oneLine(source.text(node.argument)) : null;
      case EventKind.Operation:
      case EventKind.Pick:
        // `count++` and `total += price` have no other event when the target is a variable.
        return node?.type === 'UpdateExpression' || node?.type === 'AssignmentExpression'
          ? (source.boundName(trace.siteId(id))?.name ?? null)
          : null;
      default:
        return null;
    }
  }

  private explained(question: string, summary: string, roots: number[], moment = 0): Answer {
    return { question, summary, steps: this.rows.rows(roots, this.lines, moment), remarks: this.remarks() };
  }

  at(file: TraceFile, given: Location, expression: string | null): Answer {
    const location = this.atExpression(file, given);
    const origins = this.occurrences(file, location, expression);
    const asked = expression ?? this.mainTarget(file, location);
    const question = `why ${location.path}:${location.line}${expression ? ` ${expression}` : ''}`;
    if (origins.length === 0) {
      const ran = this.reach(file).at(location.line).kind === 'ran';
      const fixed = this.fixedNames(file, location.line).find(({ name }) => name === expression);
      if (ran && fixed) {
        const value = this.notes.format.origin(fixed.origin, 0);
        return this.explained(question, `${fixed.name} is ${value}`, [fixed.origin]);
      }
      if (ran && expression) throw new NoAnswer(this.unmatched(file, location, expression));
      return this.whyNot(file, location, 'why');
    }
    const { id, origin: last, isAttempt } = origins[origins.length - 1]!;
    if (isAttempt) return this.explained(question, this.notes.note(last), [last]);
    return this.explained(question, this.headline(last, id, asked, origins.length), [last], id);
  }

  private headline(origin: number, moment: number, expression: string | null, count: number): string {
    const { trace, notes } = this;
    const kind = expression === null && origin > 0 ? trace.kind(origin) : null;
    // A call that threw or never ended has no value.
    const isOpen = (kind === EventKind.Call || kind === EventKind.NativeCall) && !this.hasResult(origin);
    if (isOpen) return notes.told(origin, notes.fact(origin));
    const code = expression ?? shorten(this.codeOf(origin), 50);
    const text =
      kind === EventKind.Return
        ? 'the function returns'
        : `${code} ${kind === EventKind.Print ? 'prints' : 'is'}`;
    const value = notes.format.origin(origin, moment);
    const isKept = trace.header.firstEvent <= 1;
    return notes.told(origin, { kind: 'headline', text, value, count, isKept });
  }

  private hasResult = (id: number): boolean => this.trace.value(id)?.tag !== Tag.Open;

  values(file: TraceFile, given: Location, expression: string | null, most: number): ValueList {
    const location = this.atExpression(file, given);
    const found = expression === null ? this.computed(file, location) : [];
    const all = found.length ? found : this.occurrences(file, location, expression);
    const had = all.filter(({ isAttempt }) => !isAttempt);
    const ran = this.hasEvents(file, location) || this.reach(file).at(location.line).kind === 'ran';
    const fixed = this.fixedNames(file, location.line).find(({ name }) => name === expression);
    if (all.length === 0 && ran && fixed) had.push({ id: 0, origin: fixed.origin });
    const question = `values ${location.path}:${location.line}${expression ? ` ${expression}` : ''}`;
    if (had.length === 0) {
      if (all.length > 0) throw new NoAnswer(`Nothing was stored: ${this.notes.note(all.at(-1)!.origin)}.`);
      throw new NoAnswer(
        ran && expression
          ? this.unmatched(file, location, expression)
          : `No value was recorded for ${expression ?? `line ${location.line}`}.`,
      );
    }
    const values = had.slice(0, most).map(({ id, origin }) => {
      const place = this.explainer.place(origin);
      return {
        event: Math.max(origin, 0),
        line: place?.line ?? 0,
        code: place ? oneLine(this.trace.lineText(place.file, place.line)) : '',
        expression: expression ?? this.labelOf(origin),
        value: this.notes.format.origin(origin, id, 100),
      };
    });
    const summary = `${had.length} value${had.length === 1 ? '' : 's'}${this.keptText()}`;
    return { question, summary, values, count: had.length, remarks: this.remarks() };
  }

  private readonly reaches = new Map<TraceFile, Reach>();
  reach(file: TraceFile): Reach {
    let reach = this.reaches.get(file);
    if (!reach) {
      reach = new Reach(this.graph, this.notes, this.explainer, file);
      this.reaches.set(file, reach);
    }
    return reach;
  }

  hasValues(file: TraceFile, location: Location, expression: string | null): boolean {
    return this.occurrences(file, this.atExpression(file, location), expression).length > 0;
  }

  hasEvents(file: TraceFile, location: Location): boolean {
    return this.eventsOn(file, this.atExpression(file, location)).some(
      ({ id }) => this.trace.kind(id) !== EventKind.Entry,
    );
  }

  /** How near a file came to a line that it did not run: 0 when not even the function around it was called. */
  closeness(file: TraceFile, { line }: Location): number {
    const reached = this.reach(file).at(line);
    if (reached.kind !== 'missed') return reached.kind === 'empty' ? 0 : 3;
    if (file.counts.length === 0) return 0;
    return /never called/.test(this.reach(file).whyMissed(reached.mark).text) ? 1 : 2;
  }

  /** What a line did that has no recorded value, or that did not run. */
  whyNot(file: TraceFile, location: Location, question = 'why-not', times?: number): Answer {
    const { line } = location;
    const answer = (summary: string, roots: number[]): Answer => ({
      question: `${question} ${location.path}:${line}`,
      summary,
      steps: this.rows.rows(roots, this.lines),
      remarks: this.remarks(),
    });
    const reached = this.reach(file).at(line);
    switch (reached.kind) {
      case 'empty': {
        const { length } = (file.original?.source ?? file.source).replace(/\n$/, '').split('\n');
        if (line > length)
          throw new NoAnswer(`${location.path} has only ${length} line${length === 1 ? '' : 's'}.`);
        throw new NoAnswer(`Line ${line} has no code of its own that runs.`);
      }
      case 'unrecorded':
        throw new NoAnswer(`Nothing is known about line ${line}: ${this.leftAloneText(file, reached.part)}.`);
      case 'function':
        if (reached.times === 0) return answer(`The function on line ${line} was never called.`, []);
        return answer(`The function on line ${line} was called${timesText(times ?? reached.times)}.`, []);
      case 'case': {
        const { text, roots } = this.reach(file).whyMissed(reached.mark);
        const space = text && !text.startsWith(':') ? ' ' : '';
        return answer(`The case on line ${line} was not chosen${space}${text}.`, roots);
      }
      case 'missed': {
        const { text, roots } = this.reach(file).whyMissed(reached.mark);
        const space = text && !text.startsWith(':') ? ' ' : '';
        return answer(`Line ${line} did not run${space}${text}.`, roots);
      }
      case 'ran': {
        const last = this.eventsOn(file, location)
          .filter(({ id }) => this.trace.kind(id) !== EventKind.Entry)
          .at(-1);
        const fixed = last ? '' : this.fixedValues(file, line);
        if (fixed && question === 'why') return answer(fixed, []);
        const what = fixed ? `: ${fixed}` : '';
        return answer(
          `Line ${line} did run${timesText(times ?? reached.times)}${what}.`,
          last ? [last.id] : [],
        );
      }
    }
  }

  private leftAloneText(file: TraceFile, { start, reason }: LeftAlone): string {
    return `${this.rows.path(file)}:${this.trace.placeAt(file, start).line} was not recorded: ${reason}`;
  }

  /** Names on a line that always have the same value, which therefore has no event. */
  private fixedNames(file: TraceFile, line: number): { name: string; origin: number }[] {
    const found = new Map<string, number>();
    file.sites.forEach(([kind, start, , extra], i) => {
      if (!FIXED_KINDS.has(kind) || !extra?.t || this.trace.placeAt(file, start).line !== line) return;
      if (kind === SiteKind.Function && extra.f && !extra.f.name) return;
      if (!found.has(extra.t)) found.set(extra.t, -(file.siteBase + i));
    });
    return [...found].map(([name, origin]) => ({ name, origin }));
  }

  private fixedValues(file: TraceFile, line: number): string {
    return this.fixedNames(file, line)
      .map(({ name, origin }) => `${name} is ${this.notes.format.origin(origin, 0)}`)
      .join(', ');
  }
}

const FIXED_KINDS = new Set<SiteKind>([
  SiteKind.Constant,
  SiteKind.Function,
  SiteKind.Class,
  SiteKind.Declaration,
]);
const KEYWORDS = ['true', 'false', 'null', 'undefined', 'this'];
const timesText = (times: number): string => (times > 1 ? ` (${times} times)` : '');

const STORING_KINDS = new Set<EventKind>([EventKind.Assign, EventKind.Write, EventKind.Attempt]);
/** Assignments of variables; the others have the target there. */
const IN_A = new Set<EventKind>([EventKind.Assign, EventKind.Pick]);
const PARAMETERS = new Set<EventKind>([EventKind.Param, EventKind.ForeignParam, EventKind.Catch]);
const VALUE_KINDS = new Set<EventKind>([
  ...[EventKind.Assign, EventKind.Operation, EventKind.Read, EventKind.ReadComputed, EventKind.Write],
  ...[EventKind.Call, EventKind.NativeCall, EventKind.Return, EventKind.Param, EventKind.ForeignParam],
  ...[EventKind.Pick, EventKind.Create, EventKind.Text, EventKind.Item, EventKind.Await, EventKind.Yield],
  ...[EventKind.Branch, EventKind.Catch],
]);
