import type { Binding, Node } from '../instrument/scope.js';
import { SiteKind } from '../instrument/sites.js';
import { EventKind, ObjectKind } from '../trace/kinds.js';
import type { Graph } from './graph.js';
import { canRunOthers } from './kept.js';
import type { Notes } from './notes.js';
import type { SourceFile } from './source.js';

/** `key` is null when it is about the contents. */
interface ChangedObject {
  id: number;
  key: string | null;
}

/** What a statement evaluates before it decides for the first time. */
function headOf(node: Node, source: SourceFile): Node[] {
  switch (node.type) {
    case 'IfStatement':
    case 'WhileStatement':
    case 'DoWhileStatement':
    case 'ConditionalExpression':
      return [node.test];
    case 'ForStatement':
      return [node.init, node.test].filter((part) => !!part);
    case 'ForOfStatement':
    case 'ForInStatement':
      return [node.right];
    case 'LogicalExpression':
      return [node.left];
    case 'SwitchStatement':
      return [node.discriminant, ...node.cases.map((one) => one.test).filter((test) => !!test)];
    case 'SwitchCase': {
      const all = source.parent(node);
      return all ? headOf(all, source) : [];
    }
    default:
      return [];
  }
}

/** Whether the code of a node itself changes something of this name. */
function changes(node: Node, name: string, source: SourceFile): boolean {
  const { bindings, contents, properties } = source.changes(node);
  const isIt = (one: Binding | string): boolean => (typeof one === 'string' ? one : one.name) === name;
  return properties.has(name) || [...bindings, ...contents].some(isIt);
}

const LOOPS = new Set<SiteKind | undefined>([SiteKind.Loop, SiteKind.ForOf, SiteKind.ForIn]);
const NAMES_KEY = new Set<EventKind>([EventKind.Write, EventKind.Delete, EventKind.Foreign]);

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
    const file = trace.fileOfSite(trace.siteId(end));
    const node = this.graph.node(end);
    if (!file || !node) return null;
    const source = this.graph.source(file);
    const head = headOf(node, source);
    const firstRound = LOOPS.has(trace.siteKind(end)) ? this.firstRound(end) : 0;
    if (firstRound === 0 && !head.some((part) => changes(part, name, source) || canRunOthers(part, source)))
      return false;
    if (firstRound === null || use <= 0 || !trace.has(use)) return null;
    const last = this.lastChange(end, name, use, source);
    if (last === null || last <= 0) return last === null ? null : false;
    return this.isInHead(last, firstRound || end, head) || (firstRound > 0 && this.isInRound(last, end));
  }

  /** The last change before a decision; 0 when there was none, and null when it is not known. */
  private lastChange(end: number, name: string, use: number, source: SourceFile): number | null {
    const { objects, variables } = this.graph;
    const object = this.objectWith(name, end, use);
    if (object) {
      const isIt = (id: number): boolean => id < end && this.isOf(id, object);
      return objects.changesOf(object.id).findLast(isIt) ?? 0;
    }
    const binding = this.bindingOf(end, name);
    return binding && variables.storeBefore(end, binding, source);
  }

  /** Whether a change of an object is one of its property `key`. */
  private isOf(change: number, { id, key }: ChangedObject): boolean {
    const { objects, trace } = this.graph;
    if (key === null || !NAMES_KEY.has(trace.kind(change))) return true;
    const isLength = key === 'length' && objects.kindOf(id) === ObjectKind.Array;
    return isLength || objects.keyText(trace.list(trace.c(change), 1)) === key;
  }

  /** Whether an event belongs to what a statement has done before its first decision, or to a call made there. */
  private isInHead(id: number, first: number, head: Node[]): boolean {
    const { trace } = this.graph;
    const file = trace.fileOfSite(trace.siteId(first));
    const start = trace.decision(first);
    for (let at = id; trace.has(at) && at > start; at = trace.decision(at)) {
      if (trace.decision(at) !== start) continue;
      const siteId = trace.siteId(at);
      const [, from, to] = trace.site(siteId) ?? [0, -1, -1];
      return trace.fileOfSite(siteId) === file && head.some((part) => from >= part.start && to <= part.end);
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
  private objectWith(name: string, end: number, use: number): ChangedObject | null {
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
}
