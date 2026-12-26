import { type Binding, isFunction, type Node } from '../instrument/scope.js';
import type { TraceFile } from '../trace/format.js';
import { CallFlag, EventKind, Tag } from '../trace/kinds.js';
import type { EncodedValue } from '../trace/read.js';
import { Closures } from './closures.js';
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
  private readonly closures: Closures;

  constructor(private readonly graph: Graph) {
    this.closures = new Closures(graph);
  }

  /** By the node of the scope; null when the file makes its variables only once. */
  private readonly homes = new Map<Node, Ways<number | null> | null>();

  /**
   * The call or the round of a loop that made the variables of a scope for an event; 0 for those of the file, and null
   * when it is not known. A function sees the variables of the code that made it, and not of the code that calls it.
   */
  homeOf(id: number, source: SourceFile, scope: Node): number | null {
    let homes = this.homes.get(scope);
    if (homes === undefined) this.homes.set(scope, (homes = this.homesOf(source, scope)));
    return homes && id > 0 ? homes.from(id) : 0;
  }

  private homesOf(source: SourceFile, scope: Node): Ways<number | null> | null {
    const { closures } = this;
    const { trace } = this.graph;
    const owner = isFunction(scope) ? scope : source.runnerOf(scope);
    const loops = new Set<Node>();
    for (let at = source.parent(scope); at && scope !== owner && at !== owner; at = source.parent(at))
      if (LOOPS.test(at.type)) loops.add(at);
    const isOnce = loops.size === 0 && !ITERATIONS.test(scope.type);
    if (isOnce && owner?.type === 'Program') return null;
    const isInFile = (siteId: number): boolean => trace.fileOfSite(siteId) === source.file;
    const isLoopAround = (id: number): boolean => {
      const siteId = trace.siteId(id);
      const node = isInFile(siteId) ? source.node(siteId) : undefined;
      return !!node && loops.has(node);
    };
    const isRound = (id: number): boolean =>
      ITERATIONS.test(scope.type) &&
      trace.kind(id) === EventKind.Item &&
      source.node(trace.siteId(id)) === scope;
    const answer = (at: number): number | null | undefined => {
      const siteId = trace.siteId(at);
      const code = isInFile(siteId) ? this.codeAt(siteId) : null;
      if (!owner || !code) return null;
      const next = trace.decision(at);
      const isEntered = trace.has(next) && ENTERS.has(trace.kind(next));
      if (code !== owner) {
        if (code.start < owner.start || code.end > owner.end) return null;
        const isUnknown = isEntered && closures.madeAt(next, code) === null;
        return isUnknown ? (isOnce ? this.onlyRunOf(owner) : null) : undefined;
      }
      if (isRound(at)) return at;
      if (next <= 0) return owner.type === 'Program' ? 0 : null;
      if (!trace.has(next)) return null;
      return isEntered || isLoopAround(next) ? next : undefined;
    };
    const next = (at: number): number => {
      const up = trace.decision(at);
      if (!trace.has(up) || !ENTERS.has(trace.kind(up))) return up;
      return closures.madeAt(up, this.codeAt(trace.siteId(at))!) ?? 0;
    };
    return new Ways(trace, answer, () => null, next);
  }

  private readonly codeOfSite = new Map<number, Node | null>();
  /** The function that runs the code of a place. */
  private codeAt(siteId: number): Node | null {
    let code = this.codeOfSite.get(siteId);
    if (code === undefined) {
      const file = this.graph.trace.fileOfSite(siteId);
      const source = file && this.graph.source(file);
      const node = source?.node(siteId);
      code = node ? source!.runnerOf(node) : null;
      this.codeOfSite.set(siteId, code);
    }
    return code;
  }

  /** The call of each function that was called only once, and null for the others. */
  private onlyRuns: Map<Node, number | null> | null = null;
  private onlyRunOf(fn: Node): number | null {
    const { trace } = this.graph;
    if (trace.first > 1) return null;
    if (!this.onlyRuns) {
      this.onlyRuns = new Map();
      const isSeen = new Uint8Array(trace.end);
      for (let id = trace.first; id < trace.end; id++) {
        const call = trace.decision(id);
        if (call <= 0 || isSeen[call] || !ENTERS.has(trace.kind(call))) continue;
        const code = this.codeAt(trace.siteId(id));
        if (!code) continue;
        isSeen[call] = 1;
        this.onlyRuns.set(code, this.onlyRuns.has(code) ? null : call);
      }
    }
    return this.onlyRuns.get(fn) ?? null;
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

  /** Whether an event stored a value in the variable of one call or round; null when that is not known. */
  isStore(id: number, binding: Binding, source: SourceFile, home: number): boolean | null {
    const { trace } = this.graph;
    if (!this.storesIn(source.file).get(binding)?.includes(trace.siteId(id))) return false;
    if (id < 0) return true;
    if (!STORES.has(trace.kind(id))) return false;
    const own = this.homeOf(id, source, binding.scope.node);
    return own === null ? null : own === home;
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
        const isIt = this.isStore(events[i]!, binding, source, home);
        if (isIt) last = events[i]!;
        else if (isIt === null || ++passed > MOST_PASSED) return null;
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
    const key = node.type === 'MemberExpression' ? source.keyOf(node) : null;
    if (key === null || node.type !== 'MemberExpression') return null;
    const holder = this.valueBefore(id, node.object, source);
    if (holder?.tag !== Tag.Object) return null;
    return this.graph.objects.propertyAt(holder.payload, key, id)?.value ?? null;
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
