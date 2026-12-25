import type { Binding, Node } from '../instrument/scope.js';
import type { TraceFile } from '../trace/format.js';
import { EventKind } from '../trace/kinds.js';
import { type Graph, lastBefore } from './graph.js';
import { Ways } from './ways.js';

/** An assignment that threw away a newer value, because it was calculated from an older one. */
export interface StaleUpdate {
  /** The event that stored the value that is lost. */
  replaced: number;
  /** The event with the older value. */
  older: number;
}

interface Version {
  /** The variable or the property that an event stored to. */
  replaced: number;
  isOlder: (id: number) => boolean;
}

/** A search for the older value ends here, without an answer. */
const MOST_VISITED = 500;
/** So many stores of other calls with a variable of the same name are passed over. */
const MOST_PASSED = 50;
/** `count++` and `total += price` have no other event when the target is a variable. */
const ASSIGNS = new Set<EventKind>([EventKind.Assign, EventKind.Operation, EventKind.Pick]);
const STORES = new Set<EventKind>([
  ...ASSIGNS,
  EventKind.Param,
  EventKind.ForeignParam,
  EventKind.Item,
  EventKind.Catch,
]);

/**
 * Finds lost updates: one call reads a variable or a property, another one changes it, and then the first one stores
 * what it calculated from the value that it had read.
 */
export class Updates {
  private readonly sitesOf = new Map<TraceFile, Map<Binding, number[]>>();
  private readonly found = new Map<number, StaleUpdate | null>();

  constructor(private readonly graph: Graph) {}

  stale(id: number): StaleUpdate | null {
    let found = this.found.get(id);
    if (found === undefined) this.found.set(id, (found = this.find(id)));
    return found;
  }

  /** The event whose value an assignment has replaced; 0 when that is not known. */
  replacedBy(id: number): number {
    const isWrite = this.graph.trace.kind(id) === EventKind.Write;
    return (isWrite ? this.propertyVersion(id) : this.variableVersion(id))?.replaced ?? 0;
  }

  callAt(id: number): number {
    return this.callOf(id);
  }

  private find(id: number): StaleUpdate | null {
    if (id <= 0) return null;
    const isWrite = this.graph.trace.kind(id) === EventKind.Write;
    const version = isWrite ? this.propertyVersion(id) : this.variableVersion(id);
    // A function that sets a variable aside and puts it back later does so on purpose.
    if (!version || this.callOf(version.replaced) === this.callOf(id)) return null;
    const older = this.olderSource(id, version);
    return older === 0 ? null : { replaced: version.replaced, older };
  }

  /** The recorded call that an event belongs to; 0 for the code of a file. */
  private callOf(id: number): number {
    return this.graph.callAround(this.graph.trace.decision(id));
  }

  private propertyVersion(id: number): Version | null {
    const { trace, objects } = this.graph;
    const object = trace.list(trace.c(id), 0);
    const key = trace.list(trace.c(id), 1);
    const changes = objects.changesOf(object);
    let passed = 0;
    for (let i = lastBefore(changes, id); i >= 0 && passed < MOST_VISITED; i--, passed++) {
      const change = changes[i]!;
      const kind = trace.kind(change);
      if (kind === EventKind.Write || kind === EventKind.Delete) {
        if (trace.list(trace.c(change), 1) !== key) continue;
        if (kind === EventKind.Delete) return null;
        return { replaced: change, isOlder: (at) => at < change && this.isRead(at, object, key) };
      }
      // Elements have moved, or code that is not recorded made the change.
      return null;
    }
    return null;
  }

  private isRead(id: number, object: number, key: number): boolean {
    if (id < 0) return false;
    const { trace, objects } = this.graph;
    const kind = trace.kind(id);
    const at = trace.c(id);
    if (kind === EventKind.Read) return at === object && trace.extra(id).t === objects.keyText(key);
    return kind === EventKind.ReadComputed && trace.list(at, 0) === object && trace.list(at, 1) === key;
  }

  private variableVersion(id: number): Version | null {
    const { trace, omissions } = this.graph;
    if (!ASSIGNS.has(trace.kind(id))) return null;
    const file = trace.fileOfSite(trace.siteId(id));
    if (!file) return null;
    const source = this.graph.source(file);
    const type = this.graph.node(id)?.type;
    if (type !== 'AssignmentExpression' && type !== 'UpdateExpression') return null;
    const name = source.boundName(trace.siteId(id));
    const binding = name && source.bindings.get(name);
    if (!binding) return null;
    const scope: Node = binding.scope.node;
    const home = omissions.homeOf(id, source, scope);
    if (home === null) return null;
    const sites = this.storesIn(file).get(binding) ?? [];
    const isStore = (at: number): boolean =>
      sites.includes(trace.siteId(at)) &&
      (at < 0 || (STORES.has(trace.kind(at)) && omissions.homeOf(at, source, scope) === home));
    let replaced = 0;
    for (const site of sites) {
      const events = this.graph.eventsAt(site);
      let passed = 0;
      for (let i = lastBefore(events, id); i >= 0 && events[i]! > replaced; i--) {
        if (isStore(events[i]!)) replaced = events[i]!;
        else if (++passed > MOST_PASSED) return null;
      }
    }
    if (replaced === 0) return null;
    return { replaced, isOlder: (at) => at < replaced && isStore(at) };
  }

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

  /**
   * The older version that the call of an event calculated its value from; 0 when there is none, when the value also
   * comes from the version that it replaces, or when the search takes too long.
   */
  private olderSource(id: number, { replaced, isOlder }: Version): number {
    const { trace } = this.graph;
    const call = this.callOf(id);
    const seen = new Set<string>();
    const open = [{ at: id, isCalculated: false, isOwn: true }];
    let older = 0;
    for (let step = open.pop(); step; step = open.pop()) {
      const { at, isCalculated, isOwn } = step;
      if (at === replaced) return 0;
      if (isOlder(at)) {
        if (isCalculated && isOwn) older = Math.max(older, at) || at;
        continue;
      }
      // Only what happened after the replaced version can come from it.
      if (at < 0 || (at < replaced && !isOwn)) continue;
      const key = `${at} ${isCalculated} ${isOwn}`;
      if (seen.has(key)) continue;
      if (seen.size >= MOST_VISITED) return 0;
      seen.add(key);
      const stays = isOwn && this.isInside(at, call);
      for (const { to, kind } of this.graph.edges(at)) {
        if (kind !== 'move' && kind !== 'operand') continue;
        if (to > 0 && !trace.has(to)) return 0;
        open.push({ at: to, isCalculated: isCalculated || kind === 'operand', isOwn: stays });
      }
    }
    return older;
  }

  private readonly insideOf = new Map<number, Ways<boolean>>();

  /** Whether an event ran in a call, or in one that this call made. The code of a file only counts itself. */
  private isInside(id: number, call: number): boolean {
    if (call <= 0) return this.callOf(id) === call;
    let ways = this.insideOf.get(call);
    if (!ways) {
      const isCall = (at: number): boolean => at === call;
      ways = new Ways(this.graph.trace, (at) => (at <= call ? isCall(at) : undefined), isCall);
      this.insideOf.set(call, ways);
    }
    return ways.from(id);
  }
}
