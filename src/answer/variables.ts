import type { Binding, Node } from '../instrument/scope.js';
import type { TraceFile } from '../trace/format.js';
import { CallFlag, EventKind, Tag } from '../trace/kinds.js';
import type { EncodedValue } from '../trace/read.js';
import { type Graph, lastBefore } from './graph.js';
import type { SourceFile } from './source.js';
import { Ways } from './ways.js';

export const ENTERS = new Set<EventKind>([EventKind.Call, EventKind.Entry]);
export const LOOPS = /^(While|DoWhile|For|ForOf|ForIn)Statement$/;
/** These make their variables anew for each round. */
const ITERATIONS = /^For(Of|In)Statement$/;
/** `count++` and `total += price` have no other event when the target is a variable. */
export const ASSIGNS = new Set<EventKind>([EventKind.Assign, EventKind.Operation, EventKind.Pick]);
const STORES = new Set<EventKind>([
  ...ASSIGNS,
  EventKind.Param,
  EventKind.ForeignParam,
  EventKind.Item,
  EventKind.Catch,
]);
/** So many stores of other calls with a variable of the same name are passed over. */
const MOST_PASSED = 50;

/** Knows which call or which round of a loop a variable belongs to, and what it held at some moment. */
export class Variables {
  constructor(private readonly graph: Graph) {}

  /** By the node of the scope. */
  private readonly homes = new Map<Node, Ways<number | null>>();

  /** The call or the round of a loop that made the variables of a scope for an event; 0 for those of the file. */
  homeOf(id: number, source: SourceFile, scope: Node): number | null {
    let homes = this.homes.get(scope);
    if (!homes) this.homes.set(scope, (homes = this.homesOf(source, scope)));
    return id > 0 ? homes.from(id) : 0;
  }

  private homesOf(source: SourceFile, scope: Node): Ways<number | null> {
    const { trace } = this.graph;
    const isAround = (node: Node | undefined): boolean =>
      !!node && node.start <= scope.start && node.end >= scope.end;
    const nodeOf = (siteId: number): Node | undefined =>
      trace.fileOfSite(siteId) === source.file ? source.node(siteId) : undefined;
    /** Whether the function around a place makes the variables. */
    const isInOwner = remembered((siteId: number): boolean => {
      const node = nodeOf(siteId);
      const owner = node && source.enclosingFunction(node);
      return !!owner && owner.type !== 'Program' && isAround(owner);
    });
    const isLoopAround = remembered((siteId: number): boolean => {
      const loop = nodeOf(siteId);
      return !!loop && LOOPS.test(loop.type) && loop !== scope && isAround(loop);
    });
    const isRound = (id: number): boolean =>
      ITERATIONS.test(scope.type) && trace.kind(id) === EventKind.Item && nodeOf(trace.siteId(id)) === scope;
    const answer = (at: number): number | null | undefined => {
      if (isRound(at)) return at;
      const next = trace.decision(at);
      if (next <= 0) return 0;
      if (!trace.has(next)) return null;
      const isHome = ENTERS.has(trace.kind(next))
        ? isInOwner(trace.siteId(at))
        : isLoopAround(trace.siteId(next));
      return isHome ? next : undefined;
    };
    return new Ways(trace, answer, () => null);
  }

  private readonly sitesOf = new Map<TraceFile, Map<Binding, number[]>>();
  /** The places in a file that give a value to each variable. */
  storesIn(file: TraceFile): Map<Binding, number[]> {
    let sites = this.sitesOf.get(file);
    if (sites) return sites;
    this.sitesOf.set(file, (sites = new Map()));
    const source = this.graph.source(file);
    for (let i = 0; i < file.sites.length; i++) {
      const name = source.boundName(file.siteBase + i);
      const binding = name && source.bindings.get(name);
      if (!binding) continue;
      const known = sites.get(binding);
      if (known) known.push(file.siteBase + i);
      else sites.set(binding, [file.siteBase + i]);
    }
    return sites;
  }

  /** Whether an event stored a value in the variable of one call or round. */
  isStore(id: number, binding: Binding, source: SourceFile, home: number): boolean {
    const { trace } = this.graph;
    if (!this.storesIn(source.file).get(binding)?.includes(trace.siteId(id))) return false;
    return id < 0 || (STORES.has(trace.kind(id)) && this.homeOf(id, source, binding.scope.node) === home);
  }

  /**
   * The event that stored the value that a variable had just before another event; 0 when there was none, and null
   * when it is not known.
   */
  storeBefore(id: number, binding: Binding, source: SourceFile): number | null {
    const home = this.homeOf(id, source, binding.scope.node);
    if (home === null) return null;
    let last = 0;
    for (const site of this.storesIn(source.file).get(binding) ?? []) {
      const events = this.graph.eventsAt(site);
      let passed = 0;
      for (let i = lastBefore(events, id); i >= 0 && events[i]! > last; i--) {
        if (this.isStore(events[i]!, binding, source, home)) last = events[i]!;
        else if (++passed > MOST_PASSED) return null;
      }
    }
    return last;
  }

  /** What `name`, `this` or `user.id` stood for just before an event; null when it is not known. */
  valueBefore(id: number, node: Node, source: SourceFile): EncodedValue | null {
    if (node.type === 'Identifier') {
      const binding = source.bindings.get(node);
      if (!binding || binding.isUntracked || this.isOfOtherRound(id, binding, source)) return null;
      const store = this.storeBefore(id, binding, source);
      if (store === null) return null;
      return this.graph.trace.value(store || this.firstValue(binding, source)) ?? null;
    }
    if (node.type === 'ThisExpression') return this.thisIn(id, node, source);
    if (node.type !== 'MemberExpression' || node.computed || node.property.type !== 'Identifier') return null;
    const holder = this.valueBefore(id, node.object, source);
    if (holder?.tag !== Tag.Object) return null;
    return this.graph.objects.propertyAt(holder.payload, node.property.name, id)?.value ?? null;
  }

  /** The text of a key just before an event. */
  keyBefore(id: number, node: Node, source: SourceFile): string | null {
    if (node.type === 'Literal') return String(node.value);
    const value = this.valueBefore(id, node, source);
    return value?.tag === Tag.Number ? String(value.payload) : this.graph.trace.stringOf(value ?? undefined);
  }

  private thisIn(id: number, node: Node, source: SourceFile): EncodedValue | null {
    const { trace } = this.graph;
    let owner = source.enclosingFunction(node);
    while (owner.type === 'ArrowFunctionExpression') owner = source.enclosingFunction(owner);
    const call = owner.type === 'Program' ? 0 : this.homeOf(id, source, owner);
    if (!call || trace.kind(call) !== EventKind.Call) return null;
    const isNew = (trace.list(trace.c(call), 0) & CallFlag.Construct) !== 0;
    return trace.value(isNew ? call : this.graph.receiver(call)) ?? null;
  }

  /** The origin of the fixed value that a variable starts with, which has no event; 0 when there is none. */
  private firstValue(binding: Binding, source: SourceFile): number {
    const sites = this.storesIn(source.file).get(binding) ?? [];
    return -(sites.find((site) => source.node(site) === binding.value) ?? 0);
  }

  /** A function that a round of `for (let i = 0; …)` has made keeps the `i` of this round, and `i++` is not for it. */
  private isOfOtherRound(id: number, binding: Binding, source: SourceFile): boolean {
    const loop = binding.scope.node;
    const node = this.graph.node(id);
    return (
      loop.type === 'ForStatement' &&
      (!node || source.enclosingFunction(node) !== source.enclosingFunction(loop))
    );
  }
}

function remembered<K, V>(find: (key: K) => V): (key: K) => V {
  const known = new Map<K, V>();
  return (key) => {
    let value = known.get(key);
    if (value === undefined) known.set(key, (value = find(key)));
    return value;
  };
}
