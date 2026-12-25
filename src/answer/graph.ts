import type { Binding, Node } from '../instrument/scope.js';
import { SiteKind } from '../instrument/sites.js';
import type { TraceFile } from '../trace/format.js';
import { CallFlag, EventKind, ObjectKind, Tag } from '../trace/kinds.js';
import type { EncodedValue, Trace } from '../trace/read.js';
import type { Focus } from './focus.js';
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
  mode: Mode;
  /** Only a part of the text matters, because the rest is as expected. */
  focus?: Focus;
  /** Next to an operand with a focus: this one gave another part of the text. */
  isElsewhere?: boolean;
}
/**
 * What matters about an event: its whole value, only which object it is and how that is arranged (`object`), or
 * only the fact that it happened (`run`).
 */
export type Mode = 'value' | 'object' | 'run';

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
    const add = (to: number, kind: EdgeKind, toMode?: Mode): void => {
      if (to === 0 || (to > 0 && !this.trace.has(to))) return;
      const inherited = kind === 'move' && mode !== 'run' ? mode : 'value';
      edges.push({
        to,
        kind,
        mode: toMode ?? (kind === 'access' && this.objectId(to) ? 'object' : inherited),
      });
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
        if (mode !== 'run') add(b, 'move');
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
        // Code that caught the error before may have changed its message.
        for (const change of this.objects.changesOf(this.objectId(id)))
          if (change < id && this.objects.keyOfWrite(change) === 'message') add(change, 'content');
        // `assert.throws` fails with an error of its own when the function threw a wrong one.
        if (b > 0 && trace.has(b)) add(this.lastThrowInside(b, id), 'operand');
        if (b > 0 && trace.has(b)) for (const to of this.avoidedThrows(id, b)) add(to, 'omission', 'run');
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
      case EventKind.Splice:
      case EventKind.Refill:
        add(trace.decision(id), 'operand', 'object');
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
    const object = this.objectId(trace.a(id));
    if (!object) return;
    if (stored === 0) this.addStructure(trace.a(id), id, add);
    else if (trace.kind(id) === EventKind.ReadComputed && trace.heap.kinds[object] === ObjectKind.Array) {
      // What stands at a position also depends on everything that moved elements.
      const moves = this.objects
        .changesOf(object)
        .filter((change) => change < id && this.movesElements(change));
      for (const change of moves.slice(-MOST_MOVES)) add(change, 'content', 'run');
    }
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
      const arms = source.arms(this.decidingNode(source, node, trace.siteKind(at)!));
      const skipped = arms && (this.isTrue(at) ? arms.no : arms.yes);
      if (skipped?.some((part) => source.changes(part).throws)) found.push(at);
    }
    return found.slice(-MOST_CONTENTS);
  }

  /** The last exception during an unrecorded call, before the call itself threw at `end`. */
  private lastThrowInside(call: number, end: number): number {
    const { trace } = this;
    if (trace.kind(call) !== EventKind.NativeCall) return 0;
    for (let at = end - 1; at > call; at--) if (trace.kind(at) === EventKind.Throw) return at;
    return 0;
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
    for (const decision of this.contentOmissions(object, moment)) add(decision, 'omission', 'run');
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
      for (const decision of this.contentOmissions(object, moment)) add(decision, 'omission', 'run');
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

  private branches: {
    byBinding: Map<Binding, BranchSite[]>;
    byProperty: Map<string, BranchSite[]>;
    byHolder: Map<Binding | string, BranchSite[]>;
  } | null = null;

  private branchIndex(): NonNullable<Graph['branches']> {
    if (this.branches) return this.branches;
    const byBinding = new Map<Binding, BranchSite[]>();
    const byProperty = new Map<string, BranchSite[]>();
    const byHolder = new Map<Binding | string, BranchSite[]>();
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
        const holders = new Set<Binding | string>();
        for (const part of [...arms.yes, ...arms.no]) {
          const changes = source.changes(part);
          for (const binding of changes.bindings) bindings.add(binding);
          for (const property of changes.properties) properties.add(property);
          for (const holder of changes.contents) holders.add(holder);
        }
        const site = { siteId, arms };
        for (const binding of bindings) put(byBinding, binding, site);
        for (const property of properties) put(byProperty, property, site);
        for (const holder of holders) if (holder) put(byHolder, holder, site);
      });
    }
    return (this.branches = { byBinding, byProperty, byHolder });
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
    if (definition === 0 || !trace.has(use)) return [];
    if (definition > 0 && !trace.has(definition)) return [];
    const kind = definition > 0 ? trace.kind(definition) : EventKind.Assign;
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
    const from = definition > 0 ? definition : this.startOfVariable(source, binding, use);
    return this.skipped(sites, from, use, changesIt);
  }

  /** A variable that starts with a literal has no event of its own: the call of its function is close enough. */
  private startOfVariable(source: SourceFile, binding: Binding, use: number): number {
    const { trace } = this;
    let at = use;
    while (at > 0 && trace.has(at) && !ENTERS.has(trace.kind(at))) at = trace.decision(at);
    const start = trace.has(at) ? this.node(use) : undefined;
    if (!start || trace.fileOfSite(trace.siteId(use)) !== source.file) return 0;
    const owner = binding.value ? source.enclosingFunction(binding.value) : null;
    return owner && owner === source.enclosingFunction(start) ? at : 0;
  }

  /** The same for a property that was read: decisions that kept it from being written. */
  propertyOmissions(key: string, since: number, use: number): number[] {
    const sites = this.branchIndex().byProperty.get(key);
    return this.skipped(sites, since, use, (part, of) => of.changes(part).properties.has(key));
  }

  private holdersOf: Map<number, Set<number>> | null = null;
  /** The variables and properties that an object was stored in during the run. */
  private holders(object: number): Set<Binding | string> {
    const { trace } = this;
    if (!this.holdersOf) {
      this.holdersOf = new Map();
      for (let id = trace.first; id < trace.end; id++) {
        if (!STORES.has(trace.kind(id))) continue;
        const value = trace.value(id);
        if (value?.tag !== Tag.Object) continue;
        const sites = this.holdersOf.get(value.payload);
        if (sites) sites.add(trace.siteId(id));
        else this.holdersOf.set(value.payload, new Set([trace.siteId(id)]));
      }
    }
    const holders = new Set<Binding | string>();
    for (const siteId of this.holdersOf.get(object) ?? []) {
      const file = trace.fileOfSite(siteId);
      const source = file && this.source(file);
      const node = source?.node(siteId);
      if (!source || !node) continue;
      const name = source.boundName(siteId);
      const holder =
        source.holderOfValue(node) ??
        (name ? source.holder(name) : node.type === 'AssignmentExpression' ? source.holder(node.left) : null);
      if (holder) holders.add(holder);
    }
    return holders;
  }

  /** Decisions that kept something from being added to or removed from an object. */
  contentOmissions(object: number, moment: number): number[] {
    const [creation] = this.objects.changesOf(object);
    if (!creation || this.trace.kind(creation) !== EventKind.Create) return [];
    const { byHolder } = this.branchIndex();
    const found = new Set<number>();
    for (const holder of this.holders(object)) {
      const changesIt = (part: Node, of: SourceFile): boolean => of.changes(part).contents.has(holder);
      for (const id of this.skipped(byHolder.get(holder), creation, moment, changesIt)) found.add(id);
    }
    return [...found];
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

const ENTERS = new Set<EventKind>([EventKind.Call, EventKind.Entry]);
const STORES = new Set<EventKind>([
  ...[
    EventKind.Assign,
    EventKind.Param,
    EventKind.Write,
    EventKind.Create,
    EventKind.Call,
    EventKind.NativeCall,
  ],
]);
const HIDES_STATE = new Set<ObjectKind>([
  ObjectKind.Date,
  ObjectKind.RegExp,
  ObjectKind.Object,
  ObjectKind.Other,
]);
/** Moves of array elements that are listed for one read. */
const MOST_MOVES = 20;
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
