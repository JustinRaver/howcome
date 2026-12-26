import type { Binding, Node } from '../instrument/scope.js';
import type { TraceFile } from '../trace/format.js';
import { EventKind, momentBefore, ObjectKind, Tag } from '../trace/kinds.js';
import { type Cause, lineOf } from './explain.js';
import { type Fact, keyText } from './facts.js';
import { type Graph, lastBefore } from './graph.js';
import { addAll } from './lists.js';
import type { Notes } from './notes.js';
import type { Updates } from './updates.js';

/** Tells where an event is, as seen from the place of another one: `line 5` or `src/a.js:5`. */
export type Where = (id: number, from: TraceFile) => string | null;

/** What one property, element or entry was read from. */
interface Path {
  object: number;
  key: string;
  read: number;
}

/** Searches along the origins of a value, or along the decisions around an event, end here. */
const MOST_STEPS = 500;
const ALTERS = new Set<EventKind>([
  ...[EventKind.Write, EventKind.Delete, EventKind.Splice, EventKind.Refill, EventKind.EntryWrite],
]);
const READS = new Set<EventKind>([EventKind.Read, EventKind.ReadComputed]);
const CALLS = new Set<EventKind>([EventKind.Call, EventKind.NativeCall]);
const STARTS = new Set<EventKind>([...CALLS, EventKind.Entry]);
/** These go over all elements that an array has at the start. */
const GOES_OVER_ALL = /\.(forEach|map|filter|flatMap)$/;

/** Finds what the code of a cause does not show: other names of an object, other runs of a call, lost elements. */
export class Overlooked {
  constructor(
    private readonly graph: Graph,
    private readonly notes: Notes,
    private readonly updates: Updates,
    private readonly where: Where,
  ) {}

  /** `moment`: the event at which the question looks at the values of the first causes. */
  facts(cause: Cause, moment: number): Fact[] {
    const isNear = this.isNear(cause);
    const found = [
      this.replaced(cause),
      this.sameObject(cause),
      this.lostElements(cause),
      this.usedUp(cause),
      isNear ? this.shadowed(cause) : null,
      isNear ? this.changedLater(cause, moment) : null,
    ];
    return found.filter((fact) => fact !== null);
  }

  /** A value that the question is about, or that the line in question has used directly. */
  private isNear({ parent }: Cause): boolean {
    if (!parent) return true;
    let first = parent;
    while (first.parent) first = first.parent;
    for (let at = parent; at.parent; at = at.parent) if (lineOf(at) !== lineOf(first)) return false;
    return true;
  }

  /** An assignment over another value that the code does not show. */
  replaced({ id, file }: Pick<Cause, 'id' | 'file'>): Fact | null {
    if (id <= 0 || this.updates.stale(id)) return null;
    const before = this.withSameKey(id) || this.fromLaterCall(id);
    const tag = before > 0 ? this.graph.trace.value(before)?.tag : undefined;
    const isNothing = tag === undefined || tag === Tag.Undefined || tag === Tag.Null;
    if (isNothing || this.comesFrom(id, before)) return null;
    const value = this.notes.valueAt(before, momentBefore(id));
    const place = this.where(before, file);
    if (!place || value === this.notes.valueAt(id, id)) return null;
    return { kind: 'replaced', value, place, isHere: place === this.where(id, file) };
  }

  /** What the same code had stored under the same key, for example when two entries of a list have the same number. */
  private withSameKey(id: number): number {
    const { trace, objects } = this.graph;
    const kind = trace.kind(id);
    const node = this.graph.node(id);
    const isByKey =
      kind === EventKind.EntryWrite ||
      (kind === EventKind.Write &&
        node?.type === 'AssignmentExpression' &&
        node.operator === '=' &&
        node.left.type === 'MemberExpression' &&
        node.left.computed);
    const before = isByKey ? (objects.slotBefore(id)?.origin ?? 0) : 0;
    return before > 0 && trace.has(before) && trace.siteId(before) === trace.siteId(id) ? before : 0;
  }

  /** What a call has stored that started later, such as the answer to a newer request. */
  private fromLaterCall(id: number): number {
    const type = this.graph.node(id)?.type;
    if (type !== 'AssignmentExpression' && type !== 'PropertyDefinition') return 0;
    const before = this.updates.replacedBy(id);
    return before > 0 && this.updates.callAt(before) > Math.max(this.updates.callAt(id), 0) ? before : 0;
  }

  /** Whether a value was made with another one; also when that is not certain. */
  private comesFrom(id: number, source: number): boolean {
    const seen = new Set([id]);
    for (const at of seen) {
      if (at === source || seen.size > MOST_STEPS) return true;
      if (at < source) continue;
      for (const { to, kind } of this.graph.edges(at))
        if (kind !== 'decision' && kind !== 'omission') seen.add(to);
    }
    return false;
  }

  /** A change of the object that went through another property than the one where the parent has found it. */
  private sameObject({ id, parent }: Cause): Fact | null {
    const { trace, objects } = this.graph;
    if (id <= 0 || !parent || parent.id <= 0 || !ALTERS.has(trace.kind(id))) return null;
    const object = trace.list(trace.c(id), 0);
    const change = trace.kind(id) === EventKind.Write ? trace.a(id) : this.receiverOf(trace.decision(id));
    const isCall = trace.kind(parent.id) === EventKind.NativeCall;
    const uses = [parent.id, trace.a(parent.id)];
    if (isCall) addAll(uses, [this.graph.receiver(parent.id), ...this.graph.arguments(parent.id)]);
    const changed = this.pathOf(change, object);
    if (!changed) return null;
    const paths = uses.map((use) => this.pathOf(use, object)).filter((path) => path !== null);
    const [used] = paths;
    if (!used || paths.some((path) => path.object === changed.object && path.key === changed.key))
      return null;
    const name = this.textOf(changed);
    const other = this.textOf(used);
    const type = TYPES[objects.kindOf(object)] ?? 'object';
    return { kind: 'same object', name, other, type, isElsewhere: name === other };
  }

  private receiverOf(call: number): number {
    const { trace } = this.graph;
    return trace.has(call) && CALLS.has(trace.kind(call)) ? this.graph.receiver(call) : 0;
  }

  /** Where the code has read an object; variables and parameters only hand it on. */
  private pathOf(origin: number, object: number): Path | null {
    const { trace, objects } = this.graph;
    let at = origin;
    for (let steps = 0; steps < MOST_STEPS && at > 0 && trace.has(at); steps++) {
      if (this.graph.objectId(at) !== object) return null;
      const kind = trace.kind(at);
      if (kind === EventKind.Item && this.graph.node(at)?.type === 'ForOfStatement') {
        const list = this.graph.objectId(trace.a(at));
        const isArray = objects.kindOf(list) === ObjectKind.Array;
        return isArray ? { object: list, key: String(trace.c(at)), read: at } : null;
      }
      if (READS.has(kind)) return { object: this.notes.objectOf(at), key: this.notes.keyOf(at), read: at };
      if (kind !== EventKind.Assign && kind !== EventKind.Param) return null;
      at = trace.a(at);
    }
    return null;
  }

  /** `rows[i]` is told with the position that it had. */
  private textOf({ read, key }: Path): string {
    const node = this.graph.node(read);
    if (node?.type === 'ForOfStatement') return `${this.notes.partText(read, node.right)}[${key}]`;
    if (node?.type !== 'MemberExpression' || !node.computed) return this.notes.code(read, 40);
    const { objects } = this.graph;
    const isArray = objects.kindOf(this.notes.objectOf(read)) === ObjectKind.Array;
    return `${this.notes.partText(read, node.object)}[${isArray ? key : keyText(key)}]`;
  }

  /** An array that got shorter or longer while a loop or a method went over it. */
  private lostElements({ id }: Cause): Fact | null {
    const { trace, objects } = this.graph;
    if (id <= 0 || trace.kind(id) !== EventKind.Splice) return null;
    const array = trace.list(trace.c(id), 0);
    let at = trace.decision(id);
    for (let steps = 0; trace.has(at) && steps < MOST_STEPS; at = trace.decision(at), steps++) {
      const callbacks =
        trace.kind(at) === EventKind.NativeCall && this.isOver(at, array) ? this.graph.callbacks(at) : [];
      const isMethod = callbacks.length > 0;
      const isLoop = trace.kind(at) === EventKind.Item && this.graph.objectId(trace.a(at)) === array;
      if (!isMethod && !isLoop) continue;
      const round = isMethod ? null : this.loopAround(at);
      // After its first `await`, a callback goes on when the method has long ended.
      const isAsync = callbacks.some(
        (one) => objects.kindOf(this.graph.objectId(one)) === ObjectKind.Promise,
      );
      if (isMethod ? isAsync || trace.value(at)?.tag === Tag.Open : !round) return null;
      const before = objects.stateAt(array, (round?.first ?? at) - 1);
      const after = objects.stateAt(array, round?.end ?? this.graph.doneAt(callbacks.at(-1)!));
      const isKnown = [before, after].every(({ size, elements }) => size >= 0 && !elements.hasHoles());
      const count = round ? trace.c(round.end) : callbacks.length;
      const change = after.size - before.size;
      const isAffected = change < 0 ? count < before.size : change > 0 && count > before.size;
      const node = this.graph.node(at);
      if (!isKnown || !isAffected || !node) return null;
      const list = node.type === 'ForOfStatement' ? node.right : null;
      const callee = trace.extra(at).t ?? '';
      const by = list ? 'the loop' : callee.slice(callee.lastIndexOf('.') + 1);
      const name = list ? this.notes.partText(at, list) : callee.slice(0, callee.lastIndexOf('.'));
      return { kind: 'other length', name, by, change, count, expected: before.size };
    }
    return null;
  }

  private isOver(call: number, array: number): boolean {
    const isMethod = GOES_OVER_ALL.test(this.graph.trace.extra(call).t ?? '');
    return isMethod && this.graph.objectId(this.graph.receiver(call)) === array;
  }

  /** The first round and the end of the loop that a round belongs to; null when it did not come to its end. */
  private loopAround(round: number): { first: number; end: number } | null {
    const { trace } = this.graph;
    const all = this.graph
      .eventsAt(trace.siteId(round))
      .filter((id) => trace.decision(id) === trace.decision(round) && trace.a(id) === trace.a(round));
    const position = all.indexOf(round);
    const first = all.slice(0, position + 1).findLast((id) => trace.c(id) === 0);
    const end = all.slice(position + 1).find((id) => trace.kind(id) !== EventKind.Item || trace.c(id) === 0);
    if (first === undefined || end === undefined || trace.kind(end) !== EventKind.ItemsEnd) return null;
    return { first, end };
  }

  /** Object → the first event at which it had no more elements. */
  private ends: Map<number, number> | null = null;
  /** A generator or an iterator gives its elements only once. */
  private usedUp({ id, file }: Cause): Fact | null {
    const { trace } = this.graph;
    if (id <= 0 || trace.kind(id) !== EventKind.ItemsEnd || trace.c(id) !== 0) return null;
    const object = this.graph.objectId(trace.a(id));
    if (!object || !this.notes.format.isIterator(object)) return null;
    if (!this.ends) {
      this.ends = new Map();
      for (let at = trace.first; at < trace.end; at++) {
        const from = trace.kind(at) === EventKind.ItemsEnd ? this.graph.objectId(trace.a(at)) : 0;
        if (from && !this.ends.has(from)) this.ends.set(from, at);
      }
    }
    const first = this.ends.get(object) ?? id;
    const place = first < id ? this.where(first, file) : null;
    return place ? { kind: 'used up', place } : null;
  }

  /** The variable whose first value a cause is. */
  private bindingOf({ id, file }: Cause): Binding | null {
    const siteId = this.graph.trace.siteId(id);
    if (this.graph.trace.fileOfSite(siteId) !== file) return null;
    const source = this.graph.source(file);
    const name = source.boundName(siteId);
    if (name) return source.bindings.get(name) ?? null;
    const node = id < 0 ? source.node(siteId) : undefined;
    const holder = node && source.holderOfValue(node);
    return holder && typeof holder === 'object' ? holder : null;
  }

  /** A variable that keeps its first value, because the code sets another one of the same name inside. */
  private shadowed(cause: Cause): Fact | null {
    const own = this.bindingOf(cause);
    if (!own || own.assigned || own.scope.node === undefined) return null;
    if ((own.kind !== 'let' && own.kind !== 'var') || !isStart(own.value)) return null;
    const { trace } = this.graph;
    const outer = own.scope.node;
    for (const [binding, sites] of this.graph.variables.storesIn(cause.file)) {
      if (binding === own || binding.name !== own.name || !binding.assigned) continue;
      const inner = binding.scope.node;
      if (inner.start < outer.start || inner.end > outer.end) continue;
      for (const site of sites) {
        const type = this.graph.source(cause.file).node(site)?.type;
        if (type !== 'AssignmentExpression' && type !== 'UpdateExpression') continue;
        const [event] = this.graph.eventsAt(site);
        const place = event && trace.has(event) ? this.where(event, cause.file) : null;
        if (place) return { kind: 'shadowed', name: own.name, place };
      }
    }
    return null;
  }

  /** The last change of a variable or an object, when it came from a call that was started before and not waited for. */
  private changedLater(cause: Cause, moment: number): Fact | null {
    const { trace } = this.graph;
    const use = cause.parent ? cause.parent.id : moment;
    if (use <= 0 || !trace.has(use)) return null;
    const last = this.lastStore(cause, use);
    if (last && this.isStartedBefore(last, use)) {
      const name = this.bindingOf(cause)!.name;
      const place = this.where(last, cause.file);
      const value = this.notes.valueAt(last, last);
      return place ? { kind: 'later', name, value, place, isOutside: false } : null;
    }
    const isRead = cause.id > 0 && READS.has(trace.kind(cause.id));
    const node = isRead ? this.graph.node(cause.id) : undefined;
    // The row of the read tells it already.
    if (!isRead && cause.parent && READS.has(trace.kind(cause.parent.id))) return null;
    const name = isRead ? null : this.bindingOf(cause)?.name;
    if (!name && node?.type !== 'MemberExpression') return null;
    const object = isRead ? this.notes.objectOf(cause.id) : this.graph.objectId(cause.id);
    const change = this.graph.objects.changesOf(object).at(-1) ?? 0;
    const since = isRead ? cause.id : use;
    if (change <= since || !this.isStartedBefore(change, since)) return null;
    if (isRead && !this.concerns(change, cause.id)) return null;
    const isOutside = trace.kind(change) === EventKind.Foreign;
    // Such code can change its own objects at any time, which is no sign of a call that nobody waited for.
    if (isOutside && !this.graph.takes(trace.decision(change), object)) return null;
    const place = this.where(change, cause.file);
    const shown = { tag: Tag.Object, payload: object };
    const value = this.notes.format.value(shown, change);
    // What was added can have been removed again.
    if (!place || value === this.notes.format.value(shown, since)) return null;
    const text =
      name ?? (node?.type === 'MemberExpression' ? this.notes.partText(cause.id, node.object) : '');
    return { kind: 'later', name: text, value, place, isOutside };
  }

  /** Whether a change of an object can have an effect on what an event has read from it. */
  private concerns(change: number, read: number): boolean {
    const key = this.graph.objects.keyOfWrite(change);
    return key === null || key === this.notes.keyOf(read);
  }

  /** The last assignment to the variable of a cause, when it came after the use; otherwise 0. */
  private lastStore(cause: Cause, use: number): number {
    const binding = this.bindingOf(cause);
    if (!binding?.assigned) return 0;
    const { trace, variables } = this.graph;
    const source = this.graph.source(cause.file);
    const scope = binding.scope.node;
    // A fixed value has no event that tells which call made the variable.
    if (cause.id < 0 && scope.type !== 'Program') return 0;
    const home = cause.id < 0 ? 0 : variables.homeOf(cause.id, source, scope);
    let last = 0;
    for (const site of variables.storesIn(cause.file).get(binding) ?? []) {
      const events = this.graph.eventsAt(site);
      for (let i = events.length - 1, steps = 0; i > lastBefore(events, use + 1); i--) {
        if (events[i]! <= last || ++steps > MOST_STEPS) break;
        if (trace.value(events[i]!) && variables.homeOf(events[i]!, source, scope) === home)
          last = events[i]!;
      }
    }
    return home === null ? 0 : last;
  }

  /** Whether an event belongs to a call that the code around `use` had started before, without waiting for its end. */
  private isStartedBefore(id: number, use: number): boolean {
    const { trace } = this.graph;
    const around = this.updates.callAt(use);
    const own = new Set<number>();
    for (let at = use, steps = 0; at > 0 && trace.has(at) && steps < MOST_STEPS; steps++) {
      own.add(at);
      at = trace.decision(at);
    }
    let at = trace.decision(id);
    for (let steps = 0; trace.has(at) && steps < MOST_STEPS; at = trace.decision(at), steps++)
      if (at < use && STARTS.has(trace.kind(at)) && !own.has(at) && this.updates.callAt(at) === around)
        return true;
    return false;
  }
}

/** Whether a variable starts with nothing in it, such as `0`, `''` or `[]`, for something to be added later. */
function isStart(value: Node | null): boolean {
  switch (value?.type) {
    case undefined:
    case 'Literal':
      return true;
    case 'Identifier':
      return value.name === 'undefined';
    case 'ArrayExpression':
      return value.elements.length === 0;
    case 'ObjectExpression':
      return value.properties.length === 0;
    case 'NewExpression':
      return value.arguments.length === 0;
    default:
      return false;
  }
}

const TYPES: Partial<Record<ObjectKind, string>> = {
  [ObjectKind.Array]: 'array',
  [ObjectKind.Map]: 'Map',
  [ObjectKind.Set]: 'Set',
};
