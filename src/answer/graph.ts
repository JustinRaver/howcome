import type { Node } from '../instrument/scope.js';
import type { TraceFile } from '../trace/format.js';
import { CallFlag, EventKind, ObjectKind, Tag } from '../trace/kinds.js';
import type { EncodedValue, Trace } from '../trace/read.js';
import { SKIPPED_THROW } from './facts.js';
import type { Focus } from './focus.js';
import { Lineage } from './lineage.js';
import { Objects } from './objects.js';
import { decidingNode, Omissions } from './omissions.js';
import { SourceFile } from './source.js';
import { Variables } from './variables.js';
import { Ways } from './ways.js';

type AddEdge = (to: number, kind: EdgeKind, mode?: Mode, skips?: string) => void;

/** Why one event depends on another. */
export type EdgeKind =
  /** The value itself was passed on. */
  | 'move'
  /** An operand of a computation. */
  | 'operand'
  /** The object, key or function that was used to get at the value. */
  | 'access'
  /** Contents of an object that a builtin looked at. */
  | 'content'
  /** The decision under which the event ran. */
  | 'decision'
  /** A decision that kept something else from being stored. */
  | 'omission';

export interface Edge {
  to: number;
  kind: EdgeKind;
  mode: Mode;
  /** Only a part of the text matters, because the rest is as expected. */
  focus?: Focus;
  /** For a decision that skipped a change: what would have changed. Undefined when that is not certain. */
  skips?: string;
  /** Next to an edge that explains the difference: this one probably has nothing to do with it. */
  isElsewhere?: boolean;
  /** It decided what the question is about, such as whether an element is in a list. */
  isDecisive?: boolean;
}
/**
 * What matters about an event: its whole value, only which object it is and how that is arranged (`object`), or
 * only the fact that it happened (`run`).
 */
export type Mode = 'value' | 'object' | 'run';

const MOST_CONTENTS = 400;
/** The recorded events as a graph from effects to causes. */
export class Graph {
  readonly objects: Objects;
  readonly lineage = new Lineage(this);
  readonly omissions = new Omissions(this);
  readonly variables = new Variables(this);
  private readonly sources = new Map<TraceFile, SourceFile>();

  constructor(readonly trace: Trace) {
    this.objects = new Objects(trace);
    const isCall = (id: number): boolean =>
      trace.kind(id) === EventKind.Call || trace.kind(id) === EventKind.Entry;
    this.callWays = new Ways(
      trace,
      (id) => (isCall(id) ? id : undefined),
      (id) => id,
    );
  }

  source(file: TraceFile): SourceFile {
    let source = this.sources.get(file);
    if (!source) this.sources.set(file, (source = new SourceFile(file)));
    return source;
  }

  node(id: number): Node | undefined {
    const siteId = this.trace.siteId(id);
    const file = this.trace.fileOfSite(siteId);
    return file && this.source(file).node(siteId);
  }

  private readonly callWays: Ways<number>;
  /** The recorded call that is an event itself or is around it; otherwise what is above the last event on the way. */
  callAround(id: number): number {
    return this.callWays.from(id);
  }

  // Arguments of calls

  isCallback(id: number): boolean {
    return (this.trace.list(this.trace.c(id), 0) & CallFlag.Callback) !== 0;
  }
  receiver(id: number): number {
    return this.trace.list(this.trace.c(id), 1);
  }
  arguments(id: number): number[] {
    const at = this.trace.c(id);
    const count = this.trace.list(at, 2);
    return Array.from({ length: count }, (_, i) => this.trace.list(at, 3 + i));
  }
  /** Whether a call got an object from the program. */
  takes(call: number, object: number): boolean {
    if (!this.trace.has(call)) return false;
    return [this.receiver(call), ...this.arguments(call)].some((origin) => this.objectId(origin) === object);
  }

  /**
   * Name of the builtin that was called: `Array.from`, or `filter` for a method of an array, a Set or a Map. Null for
   * all others.
   */
  builtin(call: number): string | null {
    const { trace } = this;
    if (!trace.has(call) || trace.kind(call) !== EventKind.NativeCall) return null;
    const flags = trace.list(trace.c(call), 0);
    if ((flags & CallFlag.Builtin) === 0) return null;
    let callee = (trace.extra(call).t ?? '').replace(/\s+/g, '');
    if (flags & CallFlag.Unwrapped) callee = callee.replace(/\??\.(call|apply)$/, '');
    if (/^(Array\.from|Object\.(keys|values|entries)|Set|Map)$/.test(callee)) return callee;
    const receiver = this.objects.kindOf(this.objectId(this.receiver(call)));
    return LISTS.has(receiver) ? (/\.(\w+)$/.exec(callee)?.[1] ?? null) : null;
  }

  /** Position of the element that a callback of an array method got; null when it is not known. */
  element(id: number): number | null {
    const at = this.trace.c(id);
    if ((this.trace.list(at, 0) & CallFlag.Element) === 0) return null;
    return this.trace.list(at, 3 + this.trace.list(at, 2));
  }

  private allThrows: number[] | null = null;
  private throws(): number[] {
    if (!this.allThrows) {
      this.allThrows = [];
      const { trace } = this;
      for (let at = trace.first; at < trace.end; at++)
        if (trace.kind(at) === EventKind.Throw) this.allThrows.push(at);
    }
    return this.allThrows;
  }

  private throwing: Map<number, number> | null = null;
  /** The exception that came out of a call or an await; 0 when none did. */
  throwFrom(id: number): number {
    if (!this.throwing) {
      this.throwing = new Map();
      const { trace } = this;
      for (const at of this.throws()) if (trace.b(at) > 0) this.throwing.set(trace.b(at), at);
    }
    return this.throwing.get(id) ?? 0;
  }

  private children: Map<number, number[]> | null = null;
  /** Results of the functions that a builtin called, for example of the callback of `map`. */
  callbacks(id: number): number[] {
    if (!this.children) {
      this.children = new Map();
      const { trace } = this;
      for (let at = trace.first; at < trace.end; at++) {
        const kind = trace.kind(at);
        let parent = 0;
        if (kind === EventKind.Call || kind === EventKind.NativeCall) {
          if (this.isCallback(at)) parent = trace.decision(at);
        } else if (kind === EventKind.Return) {
          // A builtin without a model, such as `replace`, called the function itself.
          const entry = trace.b(at);
          if (trace.has(entry) && trace.kind(entry) === EventKind.Entry) parent = trace.a(entry);
        }
        if (parent === 0) continue;
        const known = this.children.get(parent);
        if (known) known.push(at);
        else this.children.set(parent, [at]);
      }
    }
    return this.children.get(id) ?? [];
  }

  private readonly ends = new Map<number, number>();
  /** The last event inside a call. Everything that a call does runs under a decision as late as the call itself. */
  endOfCall(id: number): number {
    let end = this.ends.get(id);
    if (end === undefined) {
      const { trace } = this;
      end = id;
      while (end + 1 < trace.end && trace.decision(end + 1) >= id) end++;
      this.ends.set(id, end);
    }
    return end;
  }

  private resumed: Map<number, number> | null = null;
  /** The last event before the value of an event was there. Calls and awaits begin long before they give a value. */
  doneAt(id: number): number {
    const { trace } = this;
    if (id <= 0 || !trace.has(id)) return id;
    const kind = trace.kind(id);
    if (kind === EventKind.Await) return (this.resumed ??= this.findResumed()).get(id) ?? trace.momentOf(id);
    if (kind === EventKind.Call && trace.b(id) > id) return trace.b(id);
    return trace.momentOf(id);
  }

  /** For each await the event before the next one of the same call. */
  private findResumed(): Map<number, number> {
    const { trace } = this;
    const calls = new Int32Array(trace.end - trace.first);
    for (let id = trace.first; id < trace.end; id++) {
      const decision = trace.decision(id);
      const kind = trace.has(decision) ? trace.kind(decision) : undefined;
      const isCall = kind === undefined || kind === EventKind.Call || kind === EventKind.Entry;
      calls[id - trace.first] = isCall ? decision : calls[decision - trace.first]!;
    }
    const resumed = new Map<number, number>();
    const next = new Map<number, number>();
    for (let id = trace.end - 1; id >= trace.first; id--) {
      const call = calls[id - trace.first]!;
      if (trace.kind(id) === EventKind.Await && next.has(call)) resumed.set(id, next.get(call)! - 1);
      next.set(call, id);
    }
    return resumed;
  }

  private bySite: Map<number, number[]> | null = null;
  eventsAt(siteId: number): number[] {
    if (!this.bySite) {
      this.bySite = new Map();
      const { trace } = this;
      for (let id = trace.first; id < trace.end; id++) {
        const site = trace.siteId(id);
        const known = this.bySite.get(site);
        if (known) known.push(id);
        else this.bySite.set(site, [id]);
      }
    }
    return this.bySite.get(siteId) ?? [];
  }

  // Dependencies

  /** Everything that an event depends on directly. Unknown origins (0) and dropped events are left out. */
  edges(id: number, mode: Mode = 'value'): Edge[] {
    if (id < 0 || !this.trace.has(id)) return [];
    const edges: Edge[] = [];
    const add: AddEdge = (to, kind, toMode, skips) => {
      if (to === 0 || (to > 0 && !this.trace.has(to))) return;
      const inherited = kind === 'move' && mode !== 'run' ? mode : 'value';
      const edge: Edge = {
        to,
        kind,
        mode: toMode ?? (kind === 'access' && this.objectId(to) ? 'object' : inherited),
      };
      if (skips !== undefined) edge.skips = skips;
      edges.push(edge);
    };
    this.collect(id, mode, add);
    const decision = this.trace.decision(id);
    if (decision !== 0 && this.trace.kind(id) !== EventKind.Pick) add(decision, 'decision', 'run');
    return edges;
  }

  private collect(id: number, mode: Mode, add: AddEdge): void {
    const { trace } = this;
    const a = trace.a(id);
    const b = trace.b(id);
    switch (trace.kind(id)) {
      case EventKind.Assign:
      case EventKind.Return:
        add(a, 'move');
        break;
      case EventKind.Param:
        add(a, 'move');
        add(b, 'decision', 'run');
        break;
      case EventKind.Pick:
        add(a, 'move');
        add(b, 'decision');
        break;
      case EventKind.Operation:
      case EventKind.Case:
        add(a, 'operand');
        add(b, 'operand');
        break;
      case EventKind.Branch:
        add(a, 'operand');
        break;
      case EventKind.Text: {
        const count = trace.list(trace.c(id), 0);
        for (let i = 0; i < count; i++) add(trace.list(trace.c(id), 1 + i), 'operand');
        break;
      }
      case EventKind.Read:
      case EventKind.ReadComputed:
        this.collectRead(id, add);
        break;
      case EventKind.Write:
      case EventKind.EntryWrite:
        add(b, 'move');
        add(a, 'access');
        add(trace.list(trace.c(id), 2), 'access');
        break;
      case EventKind.Call:
        if (mode !== 'run') add(b, 'move');
        add(a, 'access');
        break;
      case EventKind.NativeCall:
        this.collectNativeCall(id, mode, add);
        break;
      case EventKind.Create: {
        add(a, 'operand');
        // How many elements a spread gave follows the elements themselves in the list.
        const at = trace.c(id) + 2 + 2 * trace.list(trace.c(id), 1);
        for (let i = 0; i < b; i++) {
          add(trace.list(at, i), 'operand', 'object');
          this.addStructure(trace.list(at, i), id, add);
        }
        break;
      }
      case EventKind.Throw:
        add(a, b ? 'operand' : 'move');
        if (this.isOverflow(id)) {
          if (trace.kind(b) === EventKind.Call)
            for (const argument of this.arguments(b)) add(argument, 'operand');
        } else add(b, 'operand');
        // Code that caught the error before may have changed its message.
        for (const change of this.objects.changesOf(this.objectId(id)))
          if (change < id && this.objects.keyOfWrite(change) === 'message') add(change, 'content');
        // `assert.throws` fails with an error of its own when the function threw a wrong one.
        if (b > 0 && trace.has(b)) add(this.lastThrowInside(b, id), 'operand');
        if (b > 0 && trace.has(b))
          for (const to of this.avoidedThrows(id, b)) add(to, 'omission', 'run', SKIPPED_THROW);
        break;
      case EventKind.Entry:
        add(a, 'decision', 'run');
        break;
      case EventKind.ForeignParam:
        // An error that recorded code threw before.
        add(b, 'move');
        add(a, 'operand');
        break;
      case EventKind.Item:
        add(b, 'move');
        add(a, 'access');
        if (b === 0) this.addContents(a, id, add);
        break;
      case EventKind.ItemsEnd:
        add(a, 'operand');
        this.addStructure(a, id, add);
        break;
      case EventKind.Await:
        add(b, 'move');
        add(a, b ? 'access' : 'move');
        break;
      case EventKind.Yield:
        add(a, 'move');
        add(b, 'move');
        break;
      case EventKind.Delete:
        add(a, 'access');
        add(trace.list(trace.c(id), 2), 'access');
        break;
      case EventKind.Splice:
      case EventKind.Refill:
        add(trace.decision(id), 'operand', 'object');
        break;
      case EventKind.Part:
        add(a, 'move');
        break;
      case EventKind.Attempt:
        add(b, 'operand');
        add(a, 'access');
        break;
      case EventKind.Foreign:
        add(a, 'operand');
        add(b, 'operand');
        break;
      case EventKind.Catch:
        add(a, 'move');
        break;
      case EventKind.Print:
        add(a, 'operand');
        break;
    }
  }

  private collectRead(id: number, add: AddEdge): void {
    const { trace } = this;
    const stored = trace.b(id);
    add(stored, 'move');
    add(trace.a(id), 'access');
    if (trace.kind(id) === EventKind.ReadComputed) add(trace.list(trace.c(id), 2), 'access');
    // A length, or a property that nobody stored, depends on everything that shaped the object.
    const object = this.objectId(trace.a(id));
    if (!object) return;
    if (stored === 0) this.addStructure(trace.a(id), id, add);
    else if (trace.kind(id) === EventKind.ReadComputed && this.objects.kindOf(object) === ObjectKind.Array) {
      // What stands at a position also depends on everything that moved elements.
      const moves = this.movesIn(object);
      for (const change of latest(moves, id, MOST_MOVES)) add(change, 'content', 'run');
    }
  }

  private readonly moves = new Map<number, number[]>();
  private movesIn(object: number): number[] {
    let moves = this.moves.get(object);
    if (!moves) {
      moves = this.objects.changesOf(object).filter((change) => this.movesElements(change));
      this.moves.set(object, moves);
    }
    return moves;
  }

  private movesElements(change: number): boolean {
    const { trace } = this;
    const kind = trace.kind(change);
    if (kind !== EventKind.Splice) return kind === EventKind.Refill;
    return (
      trace.list(trace.c(change), 2) !== trace.list(trace.c(change), 3) &&
      trace.list(trace.c(change), 1) === 0
    );
  }

  private collectNativeCall(id: number, mode: Mode, add: AddEdge): void {
    const { trace } = this;
    add(trace.a(id), 'access');
    add(trace.b(id), 'move');
    const receiver = this.receiver(id);
    const moved = trace.b(id) !== 0;
    // An array that a builtin made is arranged like its source, whatever the elements are.
    const operand = moved || mode !== 'value' ? 'access' : 'operand';
    add(receiver, operand);
    const values = this.arguments(id);
    if (mode === 'object' && trace.extra(id).t === 'Array.of') return;
    for (const argument of values) add(argument, operand);
    if (mode === 'run') return;
    // `map` puts the results of its callback into the array, but they do not decide how it is arranged.
    const isMap = mode === 'object' && /\bmap$/.test(trace.extra(id).t ?? '');
    if (!isMap) for (const callback of this.callbacks(id)) add(callback, 'operand');
    if (!moved && mode === 'value')
      for (const origin of [receiver, ...values]) this.addContents(origin, id, add);
  }

  /**
   * For an assertion that expected an exception: the decisions that led around a `throw` during the call.
   */
  private avoidedThrows(id: number, call: number): number[] {
    const { trace } = this;
    if (!/^Missing expected/.test(trace.stringOf(this.messageOf(id)) ?? '')) return [];
    const found: number[] = [];
    for (let at = call; at <= this.endOfCall(call); at++) {
      if (trace.kind(at) !== EventKind.Branch && trace.kind(at) !== EventKind.Case) continue;
      const file = trace.fileOfSite(trace.siteId(at));
      const node = this.node(at);
      if (!file || !node) continue;
      const source = this.source(file);
      const arms = source.arms(decidingNode(source, node, trace.siteKind(at)!));
      const skipped = arms && (this.isTrue(at) ? arms.no : arms.yes);
      if (skipped?.some((part) => source.changes(part).throws)) found.push(at);
    }
    return found.slice(-MOST_CONTENTS);
  }

  /** The last exception during an unrecorded call, before the call itself threw at `end`. */
  private lastThrowInside(call: number, end: number): number {
    const { trace } = this;
    if (trace.kind(call) !== EventKind.NativeCall) return 0;
    const throws = this.throws();
    const last = throws[lastBefore(throws, end)] ?? 0;
    return last > call ? last : 0;
  }

  private messageOf(thrown: number): EncodedValue | undefined {
    const error = this.objectId(thrown);
    return error ? this.objects.stateAt(error, thrown).named.get('message')?.value : undefined;
  }

  /** The object that an origin stands for; 0 for a primitive value. */
  objectId(origin: number): number {
    const value = origin === 0 ? undefined : this.trace.value(origin);
    return value?.tag === Tag.Object ? value.payload : 0;
  }

  /** The changes that made the object in the answer to a question what it was at that moment. */
  changesFor(root: number): Edge[] {
    const { trace } = this;
    if (root <= 0 || !trace.has(root) || trace.kind(root) === EventKind.Throw) return [];
    const object = this.objectId(root);
    if (!object || this.objects.kindOf(object) === ObjectKind.Error) return [];
    const moment = trace.momentOf(root);
    const isDate = this.objects.kindOf(object) === ObjectKind.Date;
    return (isDate ? this.handedTo(object) : this.objects.changesOf(object))
      .filter((change) => change <= moment && change !== root)
      .slice(-MOST_CONTENTS)
      .map((to) => ({ to, kind: 'content', mode: 'value' }));
  }

  /** What shaped an object: its creation and the changes to it, without the stored values themselves. */
  private addStructure(origin: number, moment: number, add: AddEdge): void {
    const object = this.objectId(origin);
    if (!object) return;
    const changes = latest(this.objects.changesOf(object), moment + 1, MOST_CONTENTS);
    for (const change of changes) add(change, 'content', 'run');
    for (const { to, skips } of this.omissions.ofContents(object, moment)) add(to, 'omission', 'run', skips);
    if (this.objects.kindOf(object) !== ObjectKind.Object) return;
    for (const fixed of this.objects.fixedAt(object, moment)) add(fixed, 'content');
  }

  /** Everything inside an object that unrecorded code could see at that moment. */
  private addContents(origin: number, moment: number, add: AddEdge): void {
    const root = this.objectId(origin);
    if (!root) return;
    const seen = new Set<number>([root]);
    let count = 0;
    for (const object of seen) {
      const state = this.objects.stateAt(object, moment);
      if (state.kind === ObjectKind.Function) continue;
      for (const change of this.objects.changesOf(object))
        if (change <= moment) add(change, 'content', 'run');
      for (const { to, skips } of this.omissions.ofContents(object, moment))
        add(to, 'omission', 'run', skips);
      for (const slot of [...state.elements.known(), ...state.named.values(), ...state.entries]) {
        if (!slot || ++count > MOST_CONTENTS) continue;
        add(slot.origin, 'content');
        if (slot.value?.tag === Tag.Object) seen.add(slot.value.payload);
      }
      for (const call of this.handedTo(object)) if (call < moment) add(call, 'content');
    }
  }

  private handed: Map<number, number[]> | null = null;
  /** Unrecorded calls that got an object whose changes cannot be seen, such as a Date. */
  private handedTo(object: number): number[] {
    if (!this.handed) {
      this.handed = new Map();
      const { trace } = this;
      for (let id = trace.first; id < trace.end; id++) {
        if (trace.kind(id) !== EventKind.NativeCall) continue;
        const receiver = this.objectId(this.receiver(id));
        if (!receiver || !HIDES_STATE.has(this.objects.kindOf(receiver))) continue;
        const known = this.handed.get(receiver);
        if (known) known.push(id);
        else this.handed.set(receiver, [id]);
      }
    }
    return this.handed.get(object) ?? [];
  }

  /** Whether an error came from a full stack; its event then names the last call. */
  isOverflow(id: number): boolean {
    const { trace } = this;
    const call = trace.b(id);
    if (trace.kind(id) !== EventKind.Throw || call <= 0 || !trace.has(call)) return false;
    return trace.kind(call) === EventKind.Call || trace.kind(call) === EventKind.Entry;
  }

  /** How many recorded calls were running at an event. */
  depth(id: number): number {
    const { trace } = this;
    let calls = 0;
    for (let at = id; at > 0 && trace.has(at); at = trace.decision(at))
      if (trace.kind(at) === EventKind.Call || trace.kind(at) === EventKind.Entry) calls++;
    return calls;
  }

  /** Which way a decision went. */
  isTrue(id: number): boolean {
    const { trace } = this;
    if (trace.kind(id) === EventKind.Item) return true;
    if (trace.kind(id) === EventKind.ItemsEnd) return false;
    const value = trace.value(id);
    const extra = trace.extra(id);
    if (extra.t === '??') return !isNullish(value);
    return isTruthy(value, trace);
  }
}

const LISTS = new Set<ObjectKind>([ObjectKind.Array, ObjectKind.Set, ObjectKind.Map]);
const HIDES_STATE = new Set<ObjectKind>([
  ObjectKind.Date,
  ObjectKind.RegExp,
  ObjectKind.Object,
  ObjectKind.Other,
  ObjectKind.Module,
]);
/** Moves of array elements that are listed for one read. */
const MOST_MOVES = 20;
export const isNullish = (value: EncodedValue | undefined): boolean =>
  value?.tag === Tag.Undefined || value?.tag === Tag.Null;

export function isTruthy(value: EncodedValue | undefined, trace: Trace): boolean {
  if (!value) return false;
  switch (value.tag) {
    case Tag.True:
    case Tag.Object:
    case Tag.Symbol:
      return true;
    case Tag.Number:
      return value.payload !== 0 && value.payload === value.payload;
    case Tag.String:
      return trace.strings[value.payload] !== '';
    case Tag.BigInt:
      return trace.strings[value.payload] !== '0';
    default:
      return false;
  }
}

/** At most `most` of the events before `moment` in an ascending list, the last ones. */
function latest(events: number[], moment: number, most: number): number[] {
  const end = lastBefore(events, moment) + 1;
  return events.slice(Math.max(0, end - most), end);
}

/** Position of the last event before `moment` in an ascending list; -1 when there is none. */
export function lastBefore(events: number[], moment: number): number {
  let low = 0;
  let high = events.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (events[middle]! < moment) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}
