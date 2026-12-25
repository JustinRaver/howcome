import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Node } from '../instrument/scope.js';
import type { Failure, TraceFile } from '../trace/format.js';
import { EventKind, Tag } from '../trace/kinds.js';
import { Trace } from '../trace/read.js';
import { Explainer } from './explain.js';
import { oneLine, shorten } from './format.js';
import { Graph } from './graph.js';
import { Notes } from './notes.js';
import { type Row, RowBuilder } from './rows.js';

/** An answer in the form that `--json` prints. */
export interface Answer {
  question: string;
  /** One sentence that answers the question, or says why there is no answer. */
  summary: string;
  error?: { name: string; message: string };
  steps: Row[];
  /** Further facts that the reader should know, for example that old events were dropped. */
  remarks: string[];
}

export interface ValueList {
  question: string;
  summary: string;
  values: { event: number; line: number; code: string; value: string }[];
  /** Number of values, also of those that are not listed. */
  count: number;
  remarks: string[];
}

/** A question that cannot be answered from the trace, with the reason. */
export class NoAnswer extends Error {}

export interface Location {
  path: string;
  line: number;
  column: number | null;
}

const DEFAULT_LINES = 16;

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
    this.explainer = new Explainer(this.graph, this.notes);
    this.rows = new RowBuilder(this.graph, this.notes, this.explainer);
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
    for (const { path, reason } of header.notRecorded) remarks.push(`${path} was not recorded: ${reason}.`);
    return remarks;
  }

  failure(failure: Failure): Answer {
    const { event, name, message } = failure;
    const error = { name, message };
    const known = event !== 0 && this.trace.has(event);
    const steps = known ? this.rows.rows([event], this.lines) : [];
    const summary = known
      ? `${name || 'The thrown value'}: ${message}`
      : `${name}: ${message} was thrown by code that is not recorded, so its cause is unknown.`;
    const remarks = this.remarks();
    if (failure.kind === 'swallowed' && !/^Assertion/.test(name))
      remarks.unshift(
        'This error was caught by code that is not recorded. If another one matters, see --failure 2.',
      );
    return { question: 'why did it fail', summary, error, steps, remarks };
  }

  event(id: number): Answer {
    if (!this.trace.has(id)) throw new NoAnswer(`There is no event #${id} in the last run.`);
    const steps = this.rows.rows([id], this.lines);
    return { question: `why #${id}`, summary: this.notes.note(id), steps, remarks: this.remarks() };
  }

  printed(text: string): Answer | null {
    const { trace, graph } = this;
    for (let id = trace.end - 1; id >= trace.first; id--) {
      if (trace.kind(id) !== EventKind.Print || !trace.stringOf(trace.value(id))?.includes(text)) continue;
      const call = trace.a(id);
      const parts = graph.arguments(call);
      const matching = parts.filter((part) =>
        this.notes.format.origin(part, id, 1000).includes(JSON.stringify(text).slice(1, -1)),
      );
      const roots = matching.length ? matching : [call];
      const steps = this.rows.rows([...roots], this.lines);
      const place = this.explainer.place(call);
      const where = place ? ` at ${this.rows.path(place.file)}:${place.line}` : '';
      const summary = `${shorten(JSON.stringify(trace.stringOf(trace.value(id))), 80)} was printed${where} (#${call}).`;
      return { question: `why was ${JSON.stringify(text)} printed`, summary, steps, remarks: this.remarks() };
    }
    return null;
  }

  findFile(path: string): TraceFile | undefined {
    const { files } = this.trace.header;
    const full = resolve(path);
    return files.find((f) => f.path === full) ?? files.find((f) => f.path.endsWith(`/${path}`));
  }

  /** Events on a line, with the code that they stand for. */
  private eventsOn(
    file: TraceFile,
    location: Location,
  ): { id: number; node: Node | undefined; start: number; size: number }[] {
    const found: { id: number; node: Node | undefined; start: number; size: number }[] = [];
    const source = this.graph.source(file);
    file.sites.forEach(([, start, end], i) => {
      const siteId = file.siteBase + i;
      const events = this.graph.eventsAt(siteId);
      if (events.length === 0) return;
      const place = this.trace.placeAt(file, start);
      const at = place.line === location.line ? place : this.explainer.place(events[0]!);
      if (!at || at.line !== location.line) return;
      if (location.column !== null && Math.abs(at.column - location.column) > 0) return;
      for (const id of events) found.push({ id, node: source.node(siteId), start, size: end - start });
    });
    return found;
  }

  /** The operands of an event together with the code that produced them. */
  private operands(id: number): [Node, number][] {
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
        return [
          [node.right, trace.kind(id) === EventKind.Operation || trace.kind(id) === EventKind.Write ? b : a],
        ];
      case 'MemberExpression':
        return [[node.object, a]];
      case 'UnaryExpression':
      case 'UpdateExpression':
      case 'AwaitExpression':
        return [[node.argument, a]];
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
        if (!node.arguments.some((x) => x.type === 'SpreadElement')) {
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

  /** Origins of the values that an expression had on a line, in the order of the run. */
  private occurrences(file: TraceFile, location: Location, expression: string | null): number[] {
    const { trace } = this;
    const source = this.graph.source(file);
    const all = this.eventsOn(file, location).filter(({ id }) => trace.kind(id) !== EventKind.Entry);
    if (expression === null) {
      const ranked = all.filter(({ id }) => VALUE_KINDS.has(trace.kind(id)));
      const best = ranked.reduce<(typeof ranked)[number] | null>(
        (x, y) => (!x || y.size > x.size ? y : x),
        null,
      );
      const main = ranked.filter(
        (e) => trace.kind(e.id) === EventKind.Assign || trace.kind(e.id) === EventKind.Write,
      );
      const site = main[0] ? trace.siteId(main[0].id) : best && trace.siteId(best.id);
      return all.filter(({ id }) => trace.siteId(id) === site).map(({ id }) => id);
    }
    const wanted = oneLine(expression);
    const found = new Map<number, number>();
    for (const { id, node } of all) {
      const name = source.boundName(trace.siteId(id))?.name;
      const isValue = VALUE_KINDS.has(trace.kind(id));
      if (isValue && (name === wanted || (node && oneLine(source.text(node)) === wanted))) found.set(id, id);
      for (const [operand, origin] of this.operands(id)) {
        if (origin !== 0 && oneLine(source.text(operand)) === wanted) found.set(id, origin);
      }
      if (node?.type === 'AssignmentExpression' && isValue && oneLine(source.text(node.left)) === wanted)
        found.set(id, id);
    }
    const origins = [...found].sort(([x], [y]) => x - y).map(([, origin]) => origin);
    // `const x = f()` has one value, although the call and the assignment are two events.
    const moved = new Set(
      origins.flatMap((id) => this.graph.edges(id).filter((e) => e.kind === 'move')).map(({ to }) => to),
    );
    return origins.filter((origin, i) => origin !== origins[i - 1] && !moved.has(origin));
  }

  at(location: Location, expression: string | null): Answer {
    const file = this.requireFile(location.path);
    const origins = this.occurrences(file, location, expression);
    const what = expression ?? 'this line';
    const question = `why ${location.path}:${location.line}${expression ? ` ${expression}` : ''}`;
    if (origins.length === 0) {
      if (this.eventsOn(file, location).length > 0)
        throw new NoAnswer(`Nothing on line ${location.line} matches ${what}.`);
      return this.whyNot(location);
    }
    const last = origins[origins.length - 1]!;
    const value = this.notes.format.origin(last, this.trace.end);
    const times = origins.length > 1 ? ` (the last of ${origins.length} values)` : '';
    const summary = `${expression ?? shorten(this.notes.code(last), 50)} is ${value}${times}`;
    return { question, summary, steps: this.rows.rows([last], this.lines), remarks: this.remarks() };
  }

  values(location: Location, expression: string | null, most: number): ValueList {
    const file = this.requireFile(location.path);
    const origins = this.occurrences(file, location, expression);
    const question = `values ${location.path}:${location.line}${expression ? ` ${expression}` : ''}`;
    if (origins.length === 0)
      throw new NoAnswer(`No value was recorded for ${expression ?? `line ${location.line}`}.`);
    const values = origins.slice(0, most).map((id) => {
      const place = this.explainer.place(id);
      return {
        event: Math.max(id, 0),
        line: place?.line ?? 0,
        code: place ? oneLine(this.trace.lineText(place.file, place.line)) : '',
        value: this.notes.format.origin(id, id, 100),
      };
    });
    const summary = `${origins.length} value${origins.length === 1 ? '' : 's'}`;
    return { question, summary, values, count: origins.length, remarks: this.remarks() };
  }

  private requireFile(path: string): TraceFile {
    const file = this.findFile(path);
    if (file) return file;
    const skipped = this.trace.header.notRecorded.find((f) => f.path === resolve(path));
    throw new NoAnswer(
      skipped ? `${path} was not recorded: ${skipped.reason}.` : `${path} did not run in the last recording.`,
    );
  }

  whyNot(location: Location): Answer {
    const { trace, graph } = this;
    const file = this.requireFile(location.path);
    const source = graph.source(file);
    const question = `why-not ${location.path}:${location.line}`;
    const answer = (summary: string, roots: number[]): Answer => ({
      question,
      summary,
      steps: this.rows.rows(roots, this.lines),
      remarks: this.remarks(),
    });
    const ran = this.eventsOn(file, location).filter(({ id }) => trace.kind(id) !== EventKind.Entry);
    if (ran.length > 0) {
      const most = Math.max(
        ...[...Map.groupBy(ran, ({ id }) => trace.siteId(id)).values()].map((l) => l.length),
      );
      return answer(`Line ${location.line} did run${most > 1 ? ` (${most} times)` : ''}.`, [
        ran[ran.length - 1]!.id,
      ]);
    }
    const target = this.nodeOnLine(file, location.line);
    if (!target) throw new NoAnswer(`Line ${location.line} has no code that could run.`);
    // The answer is the innermost decision that went the other way.
    const deciding: { id: number; node: Node; size: number }[] = [];
    file.sites.forEach((_site, i) => {
      const siteId = file.siteBase + i;
      const events = graph.eventsAt(siteId).filter((id) => DECISION_KINDS.has(trace.kind(id)));
      const node = events.length ? source.node(siteId) : undefined;
      const owner = node && (source.parent(node)?.type === 'SwitchCase' ? source.parent(node)! : node);
      const arms = owner && source.arms(owner);
      if (!arms || !node) return;
      const inYes = arms.yes.find((part) => contains(part, target));
      const inNo = arms.no.find((part) => contains(part, target));
      const part = inYes ?? inNo;
      if (!part || (inYes && inNo)) return;
      const away = events.findLast((id) => graph.isTrue(id) !== Boolean(inYes));
      if (away) deciding.push({ id: away, node, size: node.end - node.start });
    });
    const outer = source.enclosingFunction(target);
    const last = deciding
      .filter(({ node }) => source.enclosingFunction(node) === outer)
      .toSorted((x, y) => x.size - y.size)[0]?.id;
    if (last) {
      const place = this.explainer.place(last)!;
      return answer(
        `Line ${location.line} did not run because of the decision on line ${place.line}: ${this.decisionText(last)}.`,
        [last],
      );
    }
    return this.functionNeverReached(file, outer, location, answer);
  }

  private decisionText(id: number): string {
    const test = this.trace.a(id);
    const isOperation = test > 0 && this.trace.has(test) && this.trace.kind(test) === EventKind.Operation;
    return this.notes.note(isOperation ? test : id);
  }

  private functionNeverReached(
    file: TraceFile,
    fn: Node,
    location: Location,
    answer: (summary: string, roots: number[]) => Answer,
  ): Answer {
    const { trace } = this;
    if (fn.type === 'Program') {
      const thrown = trace.header.failures.find((f) => f.event !== 0 && f.kind !== 'swallowed');
      if (thrown)
        return answer(`Line ${location.line} did not run because the program stopped before it.`, [
          thrown.event,
        ]);
      return answer(`Line ${location.line} did not run, and no recorded decision led away from it.`, []);
    }
    const inside = file.sites.flatMap(([, start, end], i) =>
      start >= fn.start && end <= fn.end ? this.graph.eventsAt(file.siteBase + i) : [],
    );
    const line = trace.placeAt(file, fn.start).line;
    if (inside.length === 0)
      return answer(`Line ${location.line} did not run: the function on line ${line} was never called.`, []);
    const thrown = inside
      .filter((id) => trace.kind(id) === EventKind.Throw || trace.value(id)?.tag === Tag.Open)
      .sort((x, y) => x - y)
      .pop();
    if (thrown)
      return answer(`Line ${location.line} did not run because an exception left the function first.`, [
        thrown,
      ]);
    return answer(`Line ${location.line} did not run, and no recorded decision led away from it.`, []);
  }

  private nodeOnLine(file: TraceFile, line: number): Node | null {
    const source = this.graph.source(file);
    let found: Node | null = null;
    for (const [, start, end] of file.sites) {
      if (this.trace.placeAt(file, start).line !== line) continue;
      if (!found || end - start > found.end - found.start) {
        found =
          source.node(file.siteBase + file.sites.findIndex((s) => s[1] === start && s[2] === end)) ?? found;
      }
    }
    return found;
  }
}

const VALUE_KINDS = new Set<EventKind>([
  ...[EventKind.Assign, EventKind.Operation, EventKind.Read, EventKind.ReadComputed, EventKind.Write],
  ...[EventKind.Call, EventKind.NativeCall, EventKind.Return, EventKind.Param, EventKind.ForeignParam],
  ...[EventKind.Pick, EventKind.Create, EventKind.Text, EventKind.Item, EventKind.Await, EventKind.Yield],
  ...[EventKind.Branch, EventKind.Catch],
]);
const DECISION_KINDS = new Set<EventKind>([
  EventKind.Branch,
  EventKind.Case,
  EventKind.Item,
  EventKind.ItemsEnd,
]);

const contains = (outer: Node, inner: Node): boolean => outer.start <= inner.start && outer.end >= inner.end;

/** The traces of the last run, one per process, in the order in which the processes started. */
export function loadTraces(folder: string): Trace[] {
  let names: string[];
  try {
    names = readdirSync(folder).filter((name) => name.endsWith('.trace'));
  } catch {
    names = [];
  }
  return names
    .map((name) => new Trace(join(folder, name)))
    .sort((x, y) => x.header.startedAt - y.header.startedAt || x.header.pid - y.header.pid);
}

/**
 * Processes that failed come first. When a process and another one that it started both failed, the inner one
 * goes before: its failure is usually the cause of the outer one.
 */
export function byFailure(traces: Trace[]): Trace[] {
  const failed = new Map(traces.filter((t) => t.header.failures.length > 0).map((t) => [t.header.pid, t]));
  const depth = (trace: Trace): number => {
    let count = 0;
    for (let at = failed.get(trace.header.parent); at && count < 10; at = failed.get(at.header.parent))
      count++;
    return count;
  };
  const rank = (trace: Trace): number => {
    if (trace.header.failures.some(isCertain)) return -depth(trace);
    return failed.has(trace.header.pid) ? 1 : 2;
  };
  return traces.toSorted((x, y) => rank(x) - rank(y));
}

const isCertain = (failure: Failure): boolean => failure.kind !== 'swallowed';

/** The failures of a run in the order in which they are explained: those with a known place first. */
export function failuresOf(
  all: Investigation[],
  runFailed: boolean,
): { investigation: Investigation; failure: Failure }[] {
  const failures = all.flatMap((investigation) =>
    investigation.trace.header.failures.map((failure) => ({ investigation, failure })),
  );
  const certain = all.flatMap((one) => one.trace.header.failures).some(isCertain);
  // Without any other explanation of a failed run, an assertion that a test runner caught is the reason.
  const chosen = failures.filter(({ failure }) => isCertain(failure) || (runFailed && !certain));
  return chosen.toSorted((x, y) => Number(x.failure.event === 0) - Number(y.failure.event === 0));
}
