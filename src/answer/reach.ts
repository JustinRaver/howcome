import type { Node } from '../instrument/scope.js';
import { isFunction } from '../instrument/scope.js';
import { MarkKind, SiteKind } from '../instrument/sites.js';
import type { LeftAlone } from '../instrument/index.js';
import type { TraceFile } from '../trace/format.js';
import { EventKind, Tag } from '../trace/kinds.js';
import type { Explainer } from './explain.js';
import { say } from './facts.js';
import type { Graph } from './graph.js';
import type { Notes } from './notes.js';
import type { SourceFile } from './source.js';
import { Ways } from './ways.js';

/** Whether a line ran, from the counters in the program. */
export type Reached =
  /** `times` is how often the code at the start of the line ran. */
  | { kind: 'ran' | 'missed'; mark: number; times: number }
  /** The line is the head of a case that the switch did not choose, although it may have compared the value. */
  | { kind: 'case'; mark: number; times: 0 }
  /** The line is the head of a function: it does not run itself. */
  | { kind: 'function'; mark: number; times: number }
  | { kind: 'unrecorded'; part: LeftAlone }
  | { kind: 'empty' };

export interface Reason {
  text: string;
  roots: number[];
}

/** Says which lines of a file ran, and what kept the others from running. */
export class Reach {
  private readonly source: SourceFile;
  private readonly byRange = new Map<string, number>();
  private readonly byLine = new Map<number, number[]>();

  constructor(
    private readonly graph: Graph,
    private readonly notes: Notes,
    private readonly explainer: Explainer,
    private readonly file: TraceFile,
  ) {
    this.source = graph.source(file);
    file.marks.forEach(([kind, start, end], i) => {
      if (kind === MarkKind.Statement || kind === MarkKind.Function) this.byRange.set(`${start}:${end}`, i);
      const { line } = graph.trace.placeAt(file, start);
      const known = this.byLine.get(line);
      if (known) known.push(i);
      else this.byLine.set(line, [i]);
    });
  }

  private count(mark: number): number {
    return this.file.counts[mark] ?? 0;
  }

  at(line: number): Reached {
    const { file } = this;
    const placeOf = (offset: number): number => this.graph.trace.placeAt(file, offset).line;
    const part = file.leftAlone.find((p) => placeOf(p.start) <= line && line <= placeOf(p.end - 1));
    if (part) return { kind: 'unrecorded', part };
    const marks = this.byLine.get(line) ?? [];
    const running = marks.filter((i) => file.marks[i]![0] !== MarkKind.Function);
    const outer = (list: number[]): number => list.reduce((x, y) => (this.isOutside(y, x) ? y : x));
    // Of a function that was called, the only other code on the line can be a default that was not needed.
    const isUnusedDefault =
      marks.length > 0 &&
      this.file.marks[outer(marks)]![0] === MarkKind.Function &&
      this.count(outer(marks)) > 0 &&
      running.every((i) => this.count(i) === 0);
    if (running.length > 0 && !isUnusedDefault) {
      const outermost = outer(running);
      if (this.count(outermost) === 0 && this.isCase(outermost))
        return { kind: 'case', mark: outermost, times: 0 };
      const mark = this.count(outermost) > 0 ? outermost : running.find((i) => this.count(i) > 0);
      if (mark === undefined) return { kind: 'missed', mark: outermost, times: 0 };
      return { kind: 'ran', mark, times: this.count(mark) };
    }
    if (marks.length === 0) return { kind: 'empty' };
    const head = isUnusedDefault ? outer(marks) : marks[0]!;
    return { kind: 'function', mark: head, times: this.count(head) };
  }

  /** The lines of code that did not run, or of functions that were never called. */
  skipped(): number[] {
    return [...this.byLine.keys()]
      .filter((line) => {
        const reached = this.at(line);
        return (
          reached.kind === 'missed' ||
          reached.kind === 'case' ||
          (reached.kind === 'function' && reached.times === 0)
        );
      })
      .sort((x, y) => x - y);
  }

  private isCase(mark: number): boolean {
    const [, start, end] = this.file.marks[mark]!;
    const node = this.source.nodeAt(start, end);
    const parent = node?.type === 'SwitchCase' ? this.source.parent(node) : null;
    return !!parent && !!this.statementCount(parent);
  }

  private isOutside(one: number, other: number): boolean {
    const [, start, end] = this.file.marks[one]!;
    const [, otherStart, otherEnd] = this.file.marks[other]!;
    return start < otherStart || (start === otherStart && end > otherEnd);
  }

  private lineOf(node: { start: number }): number {
    return this.graph.trace.placeAt(this.file, node.start).line;
  }

  /** Why the code at a mark that was never reached did not run. */
  whyMissed(mark: number): Reason {
    const [kind, start, end, decision] = this.file.marks[mark]!;
    const node = this.source.nodeAt(start, end);
    if (kind === MarkKind.Statement && node) return this.statement(node);
    if (decision) {
      // The result of the expression is an event of the same place.
      const away = this.graph
        .eventsAt(decision)
        .findLast((id) => this.graph.trace.kind(id) !== EventKind.Pick);
      if (away) return this.decided(away);
    }
    // The part of an expression: it is reached unless something around or in front of it stops.
    const around = this.markAround(mark);
    if (around === null) return this.program();
    const [outerKind, outerStart, outerEnd] = this.file.marks[around]!;
    const outer = this.source.nodeAt(outerStart, outerEnd) ?? { start: outerStart, end: outerEnd };
    if (outerKind === MarkKind.Function) {
      if (this.count(around) === 0) return this.neverCalled(outer);
      return this.stopped(outer);
    }
    return this.count(around) > 0 ? this.stopped(outer) : this.whyMissed(around);
  }

  /** The innermost mark around another one. */
  private markAround(mark: number): number | null {
    let found: number | null = null;
    for (let i = 0; i < this.file.marks.length; i++) {
      if (i === mark || !this.contains(i, mark)) continue;
      if (found === null || this.contains(found, i)) found = i;
    }
    return found;
  }

  private contains(outer: number, inner: number): boolean {
    const [outerKind, start, end] = this.file.marks[outer]!;
    const [kind, innerStart, innerEnd] = this.file.marks[inner]!;
    if (start > innerStart || end < innerEnd) return false;
    return start < innerStart || end > innerEnd || ORDER[outerKind] < ORDER[kind];
  }

  private statementCount(node: Node): number | null {
    if (node.type === 'LabeledStatement') return this.statementCount(node.body);
    if (node.type === 'BlockStatement') {
      const counts = node.body.map((child) => this.statementCount(child)).filter((n) => n !== null);
      return counts.length ? counts[0]! : null;
    }
    if (node.type === 'FunctionDeclaration') return null;
    const mark = this.byRange.get(`${node.start}:${node.end}`);
    return mark === undefined ? null : this.count(mark);
  }

  private statement(node: Node): Reason {
    const { source } = this;
    const parent = source.parent(node);
    if (!parent) return this.program();
    if (node.type === 'SwitchCase') return this.switchCase(node);
    const list = source.listOf(parent);
    if (list) {
      for (const before of list.slice(0, list.indexOf(node)).reverse())
        if (this.statementCount(before)) return this.stopped(before);
    }
    switch (parent.type) {
      case 'Program':
        return this.program();
      case 'IfStatement':
        return this.ruled(parent, [EventKind.Branch]);
      case 'WhileStatement':
      case 'ForStatement':
        return this.ruled(parent, [EventKind.Branch]);
      case 'ForOfStatement':
      case 'ForInStatement':
        return this.ruled(parent, [EventKind.ItemsEnd]);
      case 'SwitchCase':
        return this.switchCase(parent);
      case 'CatchClause':
        return this.catchClause(parent);
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
        return this.functionBody(parent);
      default:
        if (this.statementCount(parent)) return this.stopped(parent);
        return this.statement(parent);
    }
  }

  /** The body of a statement that has a condition. */
  private ruled(node: Node, kinds: EventKind[]): Reason {
    if (!this.statementCount(node)) return this.statement(node);
    const away = this.eventsOf(node).findLast((id) => kinds.includes(this.graph.trace.kind(id)));
    if (away) return this.decided(away);
    if (node.type === 'ForInStatement')
      return { text: `because the object on line ${this.lineOf(node)} had nothing to go through`, roots: [] };
    return this.stopped(node);
  }

  /** The events of a node itself, without those of its parts. */
  private eventsOf(node: Node): number[] {
    const { file, graph } = this;
    return file.sites
      .flatMap(([, start, end], i) =>
        start === node.start && end === node.end ? graph.eventsAt(file.siteBase + i) : [],
      )
      .sort((x, y) => x - y);
  }

  private switchCase(node: Node & { type: 'SwitchCase' }): Reason {
    const parent = this.source.parent(node)!;
    if (!this.statementCount(parent)) return this.statement(parent);
    const events = node.test ? this.eventsOf(node.test) : [];
    const away = events.findLast((id) => this.graph.trace.kind(id) === EventKind.Case);
    if (away) return this.decided(away);
    const last = this.casesOf(parent).at(-1);
    if (last && this.graph.isTrue(last))
      return {
        text: `because the switch chose the case on line ${this.explainer.place(last)!.line}`,
        roots: [last],
      };
    return this.stopped(parent);
  }

  private casesOf(node: Node): number[] {
    if (node.type !== 'SwitchStatement') return [];
    return node.cases
      .flatMap((one) => (one.test ? this.eventsOf(one.test) : []))
      .filter((id) => this.graph.trace.kind(id) === EventKind.Case)
      .sort((x, y) => x - y);
  }

  private catchClause(node: Node): Reason {
    const parent = this.source.parent(node)!;
    if (!this.statementCount(parent)) return this.statement(parent);
    const caught = this.eventsOf(node).at(-1);
    if (caught) return this.stopped(node);
    return { text: `because nothing in the try block on line ${this.lineOf(parent)} threw`, roots: [] };
  }

  private functionBody(node: Node): Reason {
    const mark = this.byRange.get(`${node.start}:${node.end}`);
    if (mark === undefined || this.count(mark) === 0) return this.neverCalled(node);
    if (isFunction(node) && node.generator)
      return {
        text: `because nothing asked the generator on line ${this.lineOf(node)} for a value`,
        roots: [],
      };
    return this.stopped(node);
  }

  private neverCalled(node: { start: number }): Reason {
    return { text: `: the function on line ${this.lineOf(node)} was never called`, roots: [] };
  }

  /** The file itself did not get there. */
  private program(): Reason {
    if (this.file.counts.length === 0)
      return { text: `: the file was loaded, but it never started`, roots: [] };
    const thrown = this.graph.trace.header.failures.find((f) => f.event !== 0 && f.kind === 'crash');
    if (thrown) return { text: 'because the program stopped before it', roots: [thrown.event] };
    return { text: '', roots: [] };
  }

  private decided(event: number): Reason {
    const { line } = this.explainer.place(event)!;
    return {
      text: `because of the decision on line ${line}: ${this.decisionText(event)}`,
      roots: [event],
    };
  }

  private decisionText(id: number): string {
    const { trace } = this.graph;
    const test = trace.a(id);
    // The condition itself says more than its value, but only when it is not somewhere else.
    const isCondition =
      trace.kind(id) === EventKind.Branch &&
      test > 0 &&
      trace.has(test) &&
      trace.kind(test) === EventKind.Operation &&
      this.isPartOf(test, id);
    const fact = this.notes.fact(isCondition ? test : id);
    this.notes.onFact?.({ event: isCondition ? test : id, parent: 0, fact, note: say(fact) });
    return say(fact);
  }

  /** Whether the code of an event is inside that of another one, which ran later. */
  private isPartOf(id: number, whole: number): boolean {
    const inner = this.graph.node(id);
    const outer = this.graph.node(whole);
    return (
      !!inner &&
      !!outer &&
      this.graph.trace.fileOfSite(this.graph.trace.siteId(id)) === this.file &&
      inner.start >= outer.start &&
      inner.end <= outer.end
    );
  }

  /** `node` ran, but what comes after it did not. */
  private stopped(node: { start: number; end: number }): Reason {
    const { trace } = this.graph;
    const jump = this.lastJump(node);
    const events = this.eventsIn(node);
    const caught = new Set(
      events.filter((id) => trace.kind(id) === EventKind.Catch).map((id) => trace.a(id)),
    );
    const open = events.findLast((id) => trace.value(id)?.tag === Tag.Open);
    const thrown = Math.max(
      events.findLast((id) => trace.kind(id) === EventKind.Throw && !caught.has(id)) ?? 0,
      open ? this.thrownIn(open) : 0,
    );
    if (thrown && thrown > (jump?.event ?? 0)) {
      const { line } = this.explainer.place(thrown)!;
      return { text: `because an exception on line ${line} came first`, roots: [thrown] };
    }
    if (jump) {
      if (jump.event) return this.decided(jump.event);
      return { text: `because line ${jump.line} leaves before it`, roots: [] };
    }
    if (open) {
      const { line } = this.explainer.place(open)!;
      const isWait = trace.kind(open) === EventKind.Await;
      return {
        text: `because ${isWait ? 'the promise' : 'the call'} on line ${line} ${isWait ? 'gave no result' : 'did not return'}`,
        roots: [open],
      };
    }
    const yielded = events.findLast((id) => trace.siteKind(id) === SiteKind.Yield);
    if (yielded) {
      const { line } = this.explainer.place(yielded)!;
      return { text: `because the generator was not continued after line ${line}`, roots: [yielded] };
    }
    return {
      text: `: line ${this.lineOf(node)} ran, and nothing recorded tells why it stopped there`,
      roots: [],
    };
  }

  /** An exception that left the open call. */
  private thrownIn(call: number): number {
    const { trace } = this.graph;
    const inside = new Ways(
      trace,
      (at) => (at <= call ? at === call : undefined),
      () => false,
    );
    for (let id = trace.end - 1; id > call; id--)
      if (trace.kind(id) === EventKind.Throw && inside.from(id)) return id;
    return 0;
  }

  /** Events inside a node, without those of functions that are only defined there. */
  private eventsIn(node: { start: number; end: number }): number[] {
    const { file, graph, source } = this;
    const owner = source.functionAt(node);
    const found: number[] = [];
    file.sites.forEach(([, start, end], i) => {
      if (start < node.start || end > node.end) return;
      const events = graph.eventsAt(file.siteBase + i);
      if (events.length === 0) return;
      const at = source.node(file.siteBase + i);
      if (at && source.functionAt(at) === owner) for (const id of events) found.push(id);
    });
    return found.sort((x, y) => x - y);
  }

  /** The jump out of `node` that ran last, with the decision that led to it. */
  private lastJump(node: { start: number; end: number }): { line: number; event: number } | null {
    const { source, file } = this;
    const owner = source.functionAt(node);
    let found: { line: number; event: number } | null = null;
    file.marks.forEach(([kind, start, end], i) => {
      if (kind !== MarkKind.Statement || start < node.start || end > node.end || this.count(i) === 0) return;
      const jump = source.nodeAt(start, end);
      if (!jump || !/^(Return|Break|Continue)Statement$/.test(jump.type)) return;
      if (source.functionAt(jump) !== owner || !source.leaves(jump, node)) return;
      const event = this.decisionOver(jump, node);
      if (!found || event >= found.event) found = { line: this.lineOf(jump), event };
    });
    return found;
  }

  /** The last decision inside `limit` that let `node` run. */
  private decisionOver(node: Node, limit: { start: number; end: number }): number {
    const { source, graph } = this;
    for (let at: Node | undefined = node; at && at.start >= limit.start && at.end <= limit.end;) {
      const parent = source.parent(at);
      const kinds = parent && DECIDING.get(parent.type);
      if (parent && kinds) {
        const deciding = parent.type === 'SwitchCase' && parent.test ? parent.test : parent;
        const events = this.eventsOf(deciding).filter((id) => kinds.includes(graph.trace.kind(id)));
        const isYes = parent.type !== 'IfStatement' || parent.consequent === at;
        const taken = events.findLast((id) => graph.isTrue(id) === isYes);
        if (taken) return taken;
      }
      at = parent;
    }
    return 0;
  }
}

/** Marks with the same range: a function as a whole statement of an arrow function is inside of it, and so on. */
const ORDER: Record<MarkKind, number> = {
  [MarkKind.Statement]: 0,
  [MarkKind.Arm]: 1,
  [MarkKind.Part]: 2,
  [MarkKind.Function]: 3,
};
const DECIDING = new Map<string, EventKind[]>([
  ['IfStatement', [EventKind.Branch]],
  ['WhileStatement', [EventKind.Branch]],
  ['ForStatement', [EventKind.Branch]],
  ['ForOfStatement', [EventKind.Item]],
  ['ForInStatement', [EventKind.Item]],
  ['SwitchCase', [EventKind.Case]],
]);
