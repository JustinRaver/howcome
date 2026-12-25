import { EventKind } from '../trace/kinds.js';
import { type Graph, lastBefore } from './graph.js';
import { ASSIGNS } from './variables.js';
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
  /** Null when it is not known. */
  isOlder: (id: number) => boolean | null;
}

/** A search for the older value ends here, without an answer. */
const MOST_VISITED = 500;

/**
 * Finds lost updates: one call reads a variable or a property, another one changes it, and then the first one stores
 * what it calculated from the value that it had read.
 */
export class Updates {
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
    const older = this.olderSource(id, version, this.taskOf(id, version.replaced));
    return older === 0 ? null : { replaced: version.replaced, older };
  }

  /** The recorded call that an event belongs to; 0 for the code of a file. */
  private callOf(id: number): number {
    return this.graph.callAround(this.graph.trace.decision(id));
  }

  /**
   * The call around an event that did all of its work: `add` and not `write` when `add` has called a function `write`.
   * It is the outermost one that has nothing to do with another event.
   */
  private taskOf(id: number, other: number): number {
    let task = this.callOf(id);
    for (;;) {
      const next = task > 0 ? this.callOf(task) : 0;
      if (next <= 0 || this.isInside(other, next)) return task;
      task = next;
    }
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
    const { trace, variables } = this.graph;
    if (!ASSIGNS.has(trace.kind(id))) return null;
    const file = trace.fileOfSite(trace.siteId(id));
    if (!file) return null;
    const source = this.graph.source(file);
    const type = this.graph.node(id)?.type;
    if (type !== 'AssignmentExpression' && type !== 'UpdateExpression') return null;
    const name = source.boundName(trace.siteId(id));
    const binding = name && source.bindings.get(name);
    if (!binding) return null;
    const home = variables.homeOf(id, source, binding.scope.node);
    const replaced = variables.storeBefore(id, binding, source);
    if (home === null || !replaced) return null;
    const isStore = (at: number): boolean | null => variables.isStore(at, binding, source, home);
    return { replaced, isOlder: (at) => at < replaced && isStore(at) };
  }

  /**
   * The older version that a call calculated the value of an event from; 0 when there is none, when the value also
   * comes from the version that it replaces, or when the search takes too long.
   */
  private olderSource(id: number, { replaced, isOlder }: Version, call: number): number {
    const { trace } = this.graph;
    const seen = new Set<string>();
    const open = [{ at: id, isCalculated: false, isOwn: true }];
    let older = 0;
    for (let step = open.pop(); step; step = open.pop()) {
      const { at, isCalculated, isOwn } = step;
      const isOther = at === replaced ? null : isOlder(at);
      if (isOther === null) return 0;
      if (isOther) {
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
