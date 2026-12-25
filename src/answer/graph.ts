import type { Binding, Node } from '../instrument/scope.js';
import { SiteKind } from '../instrument/sites.js';
import type { TraceFile } from '../trace/format.js';
import { CallFlag, EventKind, ObjectKind, Tag } from '../trace/kinds.js';
import type { EncodedValue, Trace } from '../trace/read.js';
import { Objects } from './objects.js';
import { SourceFile } from './source.js';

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
  /** `run`: only the fact that the event happened matters, not its value. */
  mode: Mode;
}
export type Mode = 'value' | 'run';

interface BranchSite {
  siteId: number;
  arms: { yes: Node[]; no: Node[] };
}

const MOST_CONTENTS = 400;
/** Skipped changes that are listed per decision, latest first. */
const MOST_OMISSIONS = 40;

/** The recorded events as a graph from effects to causes. */
export class Graph {
  readonly objects: Objects;
  private readonly sources = new Map<TraceFile, SourceFile>();

  constructor(readonly trace: Trace) {
    this.objects = new Objects(trace);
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

  private children: Map<number, number[]> | null = null;
  /** Calls that a builtin made, for example of the callback of `map`. */
  callbacks(id: number): number[] {
    if (!this.children) {
      this.children = new Map();
      const { trace } = this;
      for (let at = trace.first; at < trace.end; at++) {
        const kind = trace.kind(at);
        if ((kind !== EventKind.Call && kind !== EventKind.NativeCall) || !this.isCallback(at)) continue;
        const parent = trace.decision(at);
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
    const add = (to: number, kind: EdgeKind, toMode: Mode = 'value'): void => {
      if (to < 0 || this.trace.has(to)) if (to !== 0) edges.push({ to, kind, mode: toMode });
    };
    this.collect(id, mode, add);
    const decision = this.trace.decision(id);
    if (decision !== 0 && this.trace.kind(id) !== EventKind.Pick) add(decision, 'decision', 'run');
    return edges;
  }

  private collect(id: number, mode: Mode, add: (to: number, kind: EdgeKind, mode?: Mode) => void): void {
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
        if (mode === 'value') add(b, 'move');
        add(a, 'access');
        break;
      case EventKind.NativeCall:
        this.collectNativeCall(id, mode, add);
        break;
      case EventKind.Create:
        add(a, 'operand');
        break;
      case EventKind.Throw:
        add(a, b ? 'operand' : 'move');
        add(b, 'operand');
        break;
      case EventKind.Entry:
        add(a, 'decision', 'run');
        break;
      case EventKind.ForeignParam:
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

  private collectRead(id: number, add: (to: number, kind: EdgeKind, mode?: Mode) => void): void {
    const { trace } = this;
    const stored = trace.b(id);
    add(stored, 'move');
    add(trace.a(id), 'access');
    if (trace.kind(id) === EventKind.ReadComputed) add(trace.list(trace.c(id), 2), 'access');
    // A length, or a property that nobody stored, depends on everything that shaped the object.
    if (stored === 0 && this.objectId(trace.a(id))) this.addStructure(trace.a(id), id, add);
  }

  private collectNativeCall(
    id: number,
    mode: Mode,
    add: (to: number, kind: EdgeKind, mode?: Mode) => void,
  ): void {
    const { trace } = this;
    add(trace.a(id), 'access');
    add(trace.b(id), 'move');
    const receiver = this.receiver(id);
    const moved = trace.b(id) !== 0;
    const operand = moved ? 'access' : 'operand';
    add(receiver, operand);
    const values = this.arguments(id);
    for (const argument of values) add(argument, operand);
    if (mode === 'run') return;
    for (const callback of this.callbacks(id)) add(callback, 'operand');
    if (!moved) for (const origin of [receiver, ...values]) this.addContents(origin, id, add);
  }

  /** The object that an origin stands for; 0 for a primitive value. */
  objectId(origin: number): number {
    const value = origin === 0 ? undefined : this.trace.value(origin);
    return value?.tag === Tag.Object ? value.payload : 0;
  }

  /** What shaped an object: its creation and the changes to it, without the stored values themselves. */
  private addStructure(
    origin: number,
    moment: number,
    add: (to: number, kind: EdgeKind, mode?: Mode) => void,
  ): void {
    const object = this.objectId(origin);
    if (!object) return;
    const changes = this.objects.changesOf(object).filter((change) => change <= moment);
    for (const change of changes.slice(-MOST_CONTENTS)) add(change, 'content', 'run');
    const { named, kind } = this.objects.stateAt(object, moment);
    if (kind === ObjectKind.Object)
      for (const slot of named.values()) if (slot.origin < 0) add(slot.origin, 'content');
  }

  /** Everything inside an object that unrecorded code could see at that moment. */
  private addContents(
    origin: number,
    moment: number,
    add: (to: number, kind: EdgeKind, mode?: Mode) => void,
  ): void {
    const root = this.objectId(origin);
    if (!root) return;
    const seen = new Set<number>([root]);
    let count = 0;
    for (const object of seen) {
      const state = this.objects.stateAt(object, moment);
      if (state.kind === ObjectKind.Function) continue;
      for (const change of this.objects.changesOf(object))
        if (change <= moment) add(change, 'content', 'run');
      for (const slot of [...state.elements, ...state.named.values()]) {
        if (!slot || ++count > MOST_CONTENTS) continue;
        add(slot.origin, 'content');
        if (slot.value.tag === Tag.Object) seen.add(slot.value.payload);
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
        if (!receiver || !HIDES_STATE.has(trace.heap.kinds[receiver] as ObjectKind)) continue;
        const known = this.handed.get(receiver);
        if (known) known.push(id);
        else this.handed.set(receiver, [id]);
      }
    }
    return this.handed.get(object) ?? [];
  }

  // Omissions: decisions that kept a variable or property from getting another value

  private branches: { byBinding: Map<Binding, BranchSite[]>; byProperty: Map<string, BranchSite[]> } | null =
    null;

  private branchIndex(): NonNullable<Graph['branches']> {
    if (this.branches) return this.branches;
    const byBinding = new Map<Binding, BranchSite[]>();
    const byProperty = new Map<string, BranchSite[]>();
    const put = <K>(map: Map<K, BranchSite[]>, key: K, site: BranchSite): void => {
      const known = map.get(key);
      if (known) known.push(site);
      else map.set(key, [site]);
    };
    for (const file of this.trace.header.files) {
      const source = this.source(file);
      file.sites.forEach(([kind], i) => {
        if (!DECIDES.has(kind)) return;
        const siteId = file.siteBase + i;
        const node = source.node(siteId);
        const arms = node && source.arms(this.decidingNode(source, node, kind));
        if (!arms) return;
        const bindings = new Set<Binding>();
        const properties = new Set<string>();
        for (const part of [...arms.yes, ...arms.no]) {
          const changes = source.changes(part);
          for (const binding of changes.bindings) bindings.add(binding);
          for (const property of changes.properties) properties.add(property);
        }
        const site = { siteId, arms };
        for (const binding of bindings) put(byBinding, binding, site);
        for (const property of properties) put(byProperty, property, site);
      });
    }
    return (this.branches = { byBinding, byProperty });
  }

  private decidingNode(source: SourceFile, node: Node, kind: SiteKind): Node {
    return kind === SiteKind.Case ? (source.parent(node) ?? node) : node;
  }

  /**
   * Decisions between `definition` and `use` whose other outcome could have stored another value. They explain
   * values that are wrong because something did not happen.
   */
  omissions(definition: number, use: number): number[] {
    const { trace } = this;
    if (definition <= 0 || !trace.has(definition) || !trace.has(use)) return [];
    const kind = trace.kind(definition);
    const siteId = trace.siteId(definition);
    const file = trace.fileOfSite(siteId);
    if (!file) return [];
    const source = this.source(file);
    let sites: BranchSite[] | undefined;
    let changesIt: (part: Node, of: SourceFile) => boolean;
    if (kind === EventKind.Write || kind === EventKind.Create) return [];
    const name = source.boundName(siteId);
    const binding = name && source.bindings.get(name);
    if (!binding) return [];
    sites = this.branchIndex().byBinding.get(binding);
    changesIt = (part, of) => of.changes(part).bindings.has(binding);
    return this.skipped(sites, definition, use, changesIt);
  }

  /** The same for a property that was read: decisions that kept it from being written. */
  propertyOmissions(key: string, since: number, use: number): number[] {
    const sites = this.branchIndex().byProperty.get(key);
    return this.skipped(sites, since, use, (part, of) => of.changes(part).properties.has(key));
  }

  private skipped(
    sites: BranchSite[] | undefined,
    from: number,
    to: number,
    changesIt: (part: Node, of: SourceFile) => boolean,
  ): number[] {
    const found: number[] = [];
    for (const { siteId, arms } of sites ?? []) {
      const source = this.source(this.trace.fileOfSite(siteId)!);
      const inYes = arms.yes.some((part) => changesIt(part, source));
      const inNo = arms.no.some((part) => changesIt(part, source));
      const events = this.eventsAt(siteId);
      let count = 0;
      for (let i = lastBefore(events, to); i >= 0 && events[i]! > from; i--) {
        const taken = this.isTrue(events[i]!);
        if ((taken && !inNo) || (!taken && !inYes)) continue;
        found.push(events[i]!);
        if (++count === MOST_OMISSIONS) break;
      }
    }
    return found;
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

const HIDES_STATE = new Set<ObjectKind>([
  ObjectKind.Date,
  ObjectKind.RegExp,
  ObjectKind.Object,
  ObjectKind.Other,
]);
const DECIDES = new Set<SiteKind>([
  SiteKind.If,
  SiteKind.Loop,
  SiteKind.ForOf,
  SiteKind.ForIn,
  SiteKind.Conditional,
  SiteKind.Logical,
  SiteKind.Case,
]);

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
