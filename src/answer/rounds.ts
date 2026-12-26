import type { Binding, Node } from '../instrument/scope.js';
import { SiteKind } from '../instrument/sites.js';
import { EventKind } from '../trace/kinds.js';
import type { Graph } from './graph.js';
import type { Notes } from './notes.js';

/** Events of a loop that are looked at. */
const MOST_SEARCHED = 200_000;
const LOOPS = new Set<SiteKind | undefined>([SiteKind.Loop, SiteKind.ForOf, SiteKind.ForIn]);
const STORES = new Set<EventKind>([EventKind.Assign, EventKind.Operation, EventKind.Item]);

/** What a decision looks at. */
function testOf(node: Node): Node | null | undefined {
  switch (node.type) {
    case 'IfStatement':
    case 'WhileStatement':
    case 'DoWhileStatement':
    case 'ForStatement':
    case 'ConditionalExpression':
      return node.test;
    case 'LogicalExpression':
      return node.left;
    default:
      return null;
  }
}

/** Tells whether something was changed just before a decision: by its condition, or by the rounds of the loop. */
export class Rounds {
  constructor(
    private readonly graph: Graph,
    private readonly notes: Notes,
  ) {}

  /**
   * Whether the condition of the decision `end` has changed `name`, as in `if (!(match = next())) match = last`, or
   * a loop before its end; null when it is not known. `use`: the event that depends on the variable, the property or
   * the object of this name.
   */
  changed(end: number, name: string, use: number): boolean | null {
    const { trace } = this.graph;
    const test = this.testThatChanges(end, name);
    const firstRound = LOOPS.has(trace.siteKind(end)) ? this.firstRound(end) : 0;
    if (firstRound === 0 && !test) return false;
    if (firstRound === null || use <= 0 || !trace.has(use)) return null;
    const first = firstRound || Math.max(trace.decision(end), 0);
    const isBefore = (id: number): boolean =>
      id > first &&
      id < end &&
      ((firstRound > 0 && this.isInRound(id, end)) || (!!test && this.isInTest(id, end, test)));
    const object = this.objectWith(name, end, use);
    if (object) {
      const isOwn = (id: number): boolean => object.key === null || this.keyOf(id) === object.key;
      return this.graph.objects.changesOf(object.id).some((id) => isOwn(id) && isBefore(id));
    }
    const binding = this.bindingOf(end, name);
    if (!binding || end - first > MOST_SEARCHED) return null;
    for (let id = end - 1; id > first; id--)
      if (STORES.has(trace.kind(id)) && this.stores(id, binding) && isBefore(id)) return true;
    return false;
  }

  /** The condition of a decision, when its code can change something of this name. */
  private testThatChanges(end: number, name: string): Node | null {
    const { trace } = this.graph;
    const file = trace.fileOfSite(trace.siteId(end));
    const node = this.graph.node(end);
    const test = node && testOf(node);
    if (!file || !test) return null;
    const { bindings, contents, properties } = this.graph.source(file).changes(test);
    const isIt = (one: Binding | string | null): boolean =>
      (one === null || typeof one === 'string' ? one : one.name) === name;
    return properties.has(name) || [...bindings, ...contents].some(isIt) ? test : null;
  }

  /** Whether an event belongs to the condition of this run of a decision, or to a call that the condition made. */
  private isInTest(id: number, end: number, test: Node): boolean {
    const { trace } = this.graph;
    const file = trace.fileOfSite(trace.siteId(end));
    const start = trace.decision(end);
    for (let at = id; trace.has(at) && at > start; at = trace.decision(at)) {
      if (trace.decision(at) !== start) continue;
      const siteId = trace.siteId(at);
      const [, from, to] = trace.site(siteId) ?? [0, -1, -1];
      return trace.fileOfSite(siteId) === file && from >= test.start && to <= test.end;
    }
    return false;
  }

  /** The first round of the loop that ended; 0 when there was none, and null when it was dropped. */
  private firstRound(end: number): number | null {
    const { trace } = this.graph;
    const site = trace.siteId(end);
    if (trace.kind(end) === EventKind.Branch) {
      let first = 0;
      let at = trace.decision(end);
      // Every round is a decision that the round before has led to.
      for (; at > 0 && trace.has(at) && trace.siteId(at) === site; at = trace.decision(at)) first = at;
      return at > 0 && !trace.has(at) ? null : first;
    }
    const decision = trace.decision(end);
    const rounds = this.graph.eventsAt(site);
    const found = rounds.find((id) => id < end && trace.decision(id) === decision);
    if (found !== undefined) return found;
    return trace.kind(end) === EventKind.ItemsEnd && trace.c(end) > 0 ? null : 0;
  }

  private isInRound(id: number, end: number): boolean {
    const { trace } = this.graph;
    const site = trace.siteId(end);
    const isChain = trace.kind(end) === EventKind.Branch;
    for (let at = trace.decision(id); trace.has(at); at = trace.decision(at))
      if (trace.siteId(at) === site && (isChain || trace.decision(at) === trace.decision(end))) return true;
    return false;
  }

  /** The object of a skipped change; `key` is null when its contents would have changed. */
  private objectWith(name: string, end: number, use: number): { id: number; key: string | null } | null {
    const { graph } = this;
    const { trace } = graph;
    const kind = trace.kind(use);
    const isRead = kind === EventKind.Read || kind === EventKind.ReadComputed;
    if (isRead && this.notes.keyOf(use) === name) return { id: this.notes.objectOf(use), key: name };
    const isCall = kind === EventKind.Call || kind === EventKind.NativeCall;
    const origins = [use, trace.a(use), ...(isCall ? [graph.receiver(use), ...graph.arguments(use)] : [])];
    const objects = new Set(origins.map((origin) => graph.objectId(origin)).filter(Boolean));
    if (isRead) objects.add(this.notes.objectOf(use));
    for (const id of objects)
      if (graph.omissions.ofContents(id, use).some(({ to, skips }) => to === end && skips === name))
        return { id, key: null };
    return null;
  }

  private keyOf(change: number): string | null {
    return this.graph.objects.keyOfWrite(change);
  }

  /** The variable of this name that the skipped code changes. */
  private bindingOf(end: number, name: string): Binding | null {
    const { trace } = this.graph;
    const file = trace.fileOfSite(trace.siteId(end));
    const node = this.graph.node(end);
    if (!file || !node) return null;
    const source = this.graph.source(file);
    const { yes, no } = source.arms(node) ?? { yes: [], no: [] };
    const found = [...yes, ...no].flatMap((part) => [...source.changes(part).bindings]);
    return found.find((binding) => binding.name === name) ?? null;
  }

  private stores(id: number, binding: Binding): boolean {
    const { trace } = this.graph;
    const siteId = trace.siteId(id);
    const file = trace.fileOfSite(siteId);
    const source = file && this.graph.source(file);
    const name = source?.boundName(siteId);
    return !!name && source!.bindings.get(name) === binding;
  }
}
