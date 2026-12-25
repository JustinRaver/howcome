import { SiteKind } from '../instrument/sites.js';
import type { TraceFile } from '../trace/format.js';
import { EventKind, ObjectKind, Tag } from '../trace/kinds.js';
import type { EncodedValue } from '../trace/read.js';
import { engineOffset, type EngineReasons } from './engine.js';
import { difference, type Focus, partsOf } from './focus.js';
import { hasNear } from './format.js';
import type { Edge, Graph } from './graph.js';
import { addAll } from './lists.js';
import type { Notes } from './notes.js';
import type { Slot } from './objects.js';
import { Queue } from './queue.js';

/** One event in the answer, with the events that explain it. */
export interface Cause {
  id: number;
  edge: Edge | null;
  parent: Cause | null;
  /** How far the event is from the question; small numbers are more likely to matter. */
  cost: number;
  children: Cause[];
  /** The place was already shown for another event, and the price for that is paid. */
  isRepeated: boolean;
  /** Only hands a value on: worth telling when the line is shown anyway, but not a line of its own. */
  isPassedOn: boolean;
  /** Is in code that a tool such as tsx has added: only the way through it matters. */
  isAdded: boolean;
  file: TraceFile;
  line: number;
  column: number;
}

/** What two objects have in the same place, and the name when it is a property. */
type Pair = [one: Slot | undefined, other: Slot | undefined, key?: string];

const DEPTHS: Edge['mode'][] = ['run', 'object', 'value'];
const FIXED_VALUES = new Set<SiteKind>([SiteKind.Literal, SiteKind.Constant, SiteKind.Declaration]);
const MOST_VISITED = 20_000;
/** Source lines that are looked at before the important ones are chosen. */
const LINES_EXPLORED = 80;
/** Objects inside of others are printed as far as this. */
const DEPTH_SHOWN = 2;
const MOST_INSIDE = 200;
const MOST_CHANGES = 100;
/** At this price a cause counts 1/e of one that costs nothing. */
const REACH = 5;

export const lineOf = (cause: Cause): string => `${cause.file.path}:${cause.line}`;

/** Prices of one step through the graph. Tuned with `bench/faults`. */
export const PRICE = {
  move: 0.1,
  operand: 0.8,
  access: 2,
  content: 2.5,
  /** A change of the object in question after the root had it, and the same for each newer change. */
  changed: 0.5,
  older: 0.1,
  decision: 1,
  omission: 2,
  /** The operand that already had the problem. */
  carrier: 0.15,
  /** Other operands next to a carrier, in addition. */
  notCarrier: 1.5,
  /** Pieces of a text outside of the part that differs, in addition. */
  elsewhere: 5,
  /** Which function was called is seldom the question. */
  callee: 10,
  /** A function that was started by unrecorded code, such as a test by its runner. */
  entry: 8,
  /** Loops always end, so this says less than a condition that was false. */
  loopEnd: 2,
  /** A decision about a decision, and the elements of a loop as a reason; in addition. */
  indirect: 0.8,
  /** When code gives a fixed value or throws an error, the interesting question is why it got there. */
  onlyReason: 0.3,
  /** The other keys of an object that lacks one. */
  otherKey: 4,
  /** A fixed value in the source ends the search; relative. */
  fixed: 0.6,
  /** Another event at a place that the answer already shows, such as an earlier round of a loop; in addition. */
  repeated: 3,
};

/** All causes, each one in front of its own causes. A chain of them can be longer than the stack. */
export function* inOrder(causes: Cause[]): Generator<Cause> {
  const open = causes.toReversed();
  for (let cause = open.pop(); cause; cause = open.pop()) {
    yield cause;
    for (let i = cause.children.length - 1; i >= 0; i--) open.push(cause.children[i]!);
  }
}

/** Selects the causes of an event that belong in a short answer. */
export class Explainer {
  /** Whether there is more to say about an event than the value that it hands on. */
  isRemarkable: (id: number, file: TraceFile) => boolean = () => false;

  constructor(
    private readonly graph: Graph,
    private readonly notes: Notes,
    private readonly engineReasons: EngineReasons,
  ) {}

  /** The place of an event in the source, as the programmer wrote it; null for code that is not in the source. */
  place(id: number): { file: TraceFile; line: number; column: number } | null {
    const { trace } = this.graph;
    const siteId = trace.siteId(id);
    const file = trace.fileOfSite(siteId);
    const site = trace.site(siteId);
    if (!file || !site) return null;
    const thrownAt = engineOffset(trace, id);
    if (thrownAt !== null) return this.placeAt(file, thrownAt);
    const node = this.graph.node(id);
    let offset = site[1];
    // In a chain over several lines, the name of the method tells better where the call is.
    if (node?.type === 'CallExpression' && node.callee.type === 'MemberExpression')
      offset = node.callee.property.start;
    else if (node?.type === 'MemberExpression') offset = node.property.start;
    else if (node?.type === 'LogicalExpression' && id > 0 && trace.kind(id) === EventKind.Branch)
      offset = node.left.type === 'LogicalExpression' ? node.left.right.start : node.left.start;
    else if (node?.type === 'BinaryExpression' || node?.type === 'LogicalExpression')
      offset = node.right.start;
    return this.placeAt(file, offset);
  }

  private placeAt(file: TraceFile, offset: number): ReturnType<Explainer['place']> {
    const place = this.graph.trace.placeAt(file, offset);
    return place.line === 0 ? null : place;
  }

  /**
   * The source lines that belong in an answer, the most important one first. A line counts more when it is close to
   * the question, and when it is on many ways to it.
   */
  importantLines(causes: Cause[], most: number): string[] {
    const weights = new Map<string, number>();
    for (const cause of inOrder(causes)) {
      const weight = cause.edge ? Math.exp(-cause.cost / REACH) : Infinity;
      if (!cause.isPassedOn) weights.set(lineOf(cause), (weights.get(lineOf(cause)) ?? 0) + weight);
    }
    return [...weights]
      .toSorted(([, x], [, y]) => (x === y ? 0 : y - x))
      .slice(0, most)
      .map(([line]) => line);
  }

  /**
   * Walks from the question to its causes, the most telling ones first, until `lines` different source lines are
   * found. The events that carry the problem (an undefined, a NaN) are followed before all others. The question is
   * about the values of the roots at `moment`, which can be later than the roots themselves.
   */
  explain(roots: number[], lines = LINES_EXPLORED, moment = 0): Cause[] {
    const queue = new Queue<Cause>();
    const result: Cause[] = [];
    const seen = new Set<string>();
    const places = new Set<string>();
    const sites = new Set<number>();
    const push = (
      id: number,
      edge: Edge | null,
      parent: Cause | null,
      cost: number,
      isRepeated = false,
    ): void => {
      // Names of functions, classes and globals tell nothing about where a value came from.
      const declaration = parent && this.declarationFor(parent, id);
      if (id < 0 && !declaration && !FIXED_VALUES.has(this.graph.trace.siteKind(id) ?? SiteKind.Module))
        return;
      const own = declaration ? this.placeAt(declaration.file, declaration.offset) : this.place(id);
      const place = own ?? (parent && { file: parent.file, line: parent.line, column: parent.column });
      const isAdded = own === null;
      const isPassedOn =
        isAdded ||
        (edge !== null &&
          edge.mode !== 'run' &&
          this.isPassedOn(id) &&
          !(own && this.isRemarkable(id, own.file)));
      const state = { children: [], isRepeated, isPassedOn, isAdded };
      if (place) queue.add({ id, edge, parent, cost, ...state, ...place });
    };
    roots.forEach((id, i) => push(id, null, null, i * 0.01));
    for (let visited = 0; queue.length && visited < MOST_VISITED; visited++) {
      const cause = queue.take()!;
      const key = `${cause.id}${cause.edge?.mode ?? 'value'}`;
      if (seen.has(key)) continue;
      const outcome = this.outcome(cause.id);
      if (sites.has(outcome) && cause.edge && !cause.isRepeated) {
        push(cause.id, cause.edge, cause.parent, cause.cost + PRICE.repeated, true);
        continue;
      }
      seen.add(key);
      const line = lineOf(cause);
      if (!places.has(line) && !cause.isPassedOn) {
        if (places.size >= lines) break;
        places.add(line);
      }
      sites.add(outcome);
      if (cause.parent) cause.parent.children.push(cause);
      else result.push(cause);
      const since = cause.edge ? [] : this.changedSince(cause.id, moment);
      for (const [edge, price] of [...since, ...this.priced(cause)])
        push(edge.to, edge, cause, cause.cost + price);
    }
    return result;
  }

  /** What changed the object of a root, or an object inside it, before the moment of the question; the newest first. */
  private changedSince(root: number, moment: number): [Edge, number][] {
    const { objects, trace } = this.graph;
    const object = this.graph.objectId(root);
    const from = root > 0 ? trace.momentOf(root) : 0;
    if (!object || moment <= from) return [];
    const changes = new Set<number>();
    const inside = new Map([[object, 0]]);
    for (const [id, depth] of inside) {
      const kind = objects.kindOf(id);
      if (kind === ObjectKind.Function || kind === ObjectKind.Error) continue;
      for (const change of objects.changesOf(id)) if (change > from && change <= moment) changes.add(change);
      if (depth === DEPTH_SHOWN || inside.size > MOST_INSIDE) continue;
      const { elements, named, entries } = objects.stateAt(id, moment);
      for (const slot of [...elements.known(), ...named.values(), ...entries])
        if (slot?.value?.tag === Tag.Object && !inside.has(slot.value.payload))
          inside.set(slot.value.payload, depth + 1);
    }
    return [...changes]
      .sort((x, y) => y - x)
      .slice(0, MOST_CHANGES)
      .map((to, i) => [{ to, kind: 'content', mode: 'value' }, PRICE.changed + i * PRICE.older]);
  }

  /** The declaration that an error of the engine is about, when that is what a cause stands for. */
  private declarationFor(parent: Cause, id: number): { file: TraceFile; offset: number } | null {
    const { declaration } = this.engineReasons.of(parent.id);
    return declaration?.site === id ? { file: parent.file, offset: declaration.offset } : null;
  }

  /** Stands for a place in the source; a condition that went both ways counts as two. */
  private outcome(id: number): number {
    const { trace } = this.graph;
    const isTaken = trace.kind(id) === EventKind.Branch && this.graph.isTrue(id);
    return trace.siteId(id) * 2 + Number(isTaken);
  }

  /** The direct causes of an event with their prices. */
  private priced(cause: Cause): [Edge, number][] {
    const { graph } = this;
    const { id } = cause;
    const edges = this.edges(id, cause.edge?.mode ?? 'value', cause.edge?.focus);
    if (!cause.edge) addAll(edges, graph.changesFor(id));
    const carrier = this.carrier(id);
    const isFixed = !edges.some(({ to, kind }) => to > 0 && kind !== 'decision' && kind !== 'omission');
    return edges.map((edge) => {
      const { to, kind, focus } = edge;
      let price = PRICE[kind];
      if (edge.isElsewhere) price += PRICE.elsewhere;
      else if (focus && kind !== 'move') price = PRICE.carrier;
      if (to === carrier) price = PRICE.carrier;
      else if (carrier && kind !== 'decision') price += PRICE.notCarrier;
      if (kind === 'access' && this.isFunction(to)) price = PRICE.callee;
      if (to < 0) return [edge, kind === 'content' ? PRICE.otherKey : price * PRICE.fixed];
      const reason = graph.trace.kind(to);
      if (kind === 'decision') {
        if (isFixed || this.isOwnThrow(id) || this.isCallForEffect(cause)) price = PRICE.onlyReason;
        if (cause.edge?.kind === 'decision') price += PRICE.indirect;
        if (reason === EventKind.Item) price += PRICE.indirect;
        if (reason === EventKind.Entry) price = PRICE.entry;
      }
      if (kind === 'omission' && this.isLoop(to)) price = PRICE.loopEnd;
      return [edge, price];
    });
  }

  /** All causes, including decisions that kept a variable or a property from being changed. */
  edges(id: number, mode: Edge['mode'], focus?: Focus): Edge[] {
    const { graph } = this;
    const { trace } = graph;
    const edges = this.differences(id) ?? graph.edges(id, mode);
    if (id <= 0) return edges;
    if (focus) this.narrow(id, edges, focus);
    const { declaration } = this.engineReasons.of(id);
    if (declaration) edges.push({ to: declaration.site, kind: 'operand', mode: 'value' });
    const omitted = (from: number, use: number): void => {
      addAll(edges, this.graph.omissions.ofVariable(from, use));
    };
    const kind = trace.kind(id);
    if (kind === EventKind.Read || kind === EventKind.ReadComputed) {
      const key = this.notes.keyOf(id);
      const since = Math.max(trace.b(id), 0);
      addAll(edges, this.graph.omissions.ofProperty(key, this.notes.objectOf(id), since, id));
      for (const to of graph.objects.attemptsOn(this.notes.objectOf(id), key))
        if (to > since && to < id) edges.push({ to, kind: 'content', mode: 'value' });
    }
    for (const edge of [...edges]) if (edge.to > 0 && edge.kind !== 'decision') omitted(edge.to, id);
    return edges;
  }

  /** Hands the part of a text that matters on to the values that it came from. */
  private narrow(id: number, edges: Edge[], focus: Focus): void {
    const parts = partsOf(this.graph, id, focus);
    for (const edge of edges) {
      if (edge.kind === 'move') edge.focus = focus;
      const part = parts?.find(({ origin }) => origin === edge.to);
      if (part) edge.focus = part.focus;
      else if (parts && edge.kind !== 'decision') edge.isElsewhere = true;
    }
  }

  /** The operand that carries the problem of a value: the one that already was undefined, NaN or malformed. */
  private carrier(id: number): number {
    if (id < 0) return 0;
    const { trace } = this.graph;
    const value = trace.value(id);
    const kind = trace.kind(id);
    if (kind === EventKind.Operation && value?.tag === Tag.Number && Number.isNaN(value.payload)) {
      return this.find(id, (operand) => this.isNotNumeric(operand));
    }
    const text = trace.stringOf(value);
    const broken = text && /undefined|NaN|\[object \w+\]/.exec(text)?.[0];
    if (
      broken &&
      (kind === EventKind.Operation || kind === EventKind.Text || kind === EventKind.NativeCall)
    ) {
      return this.find(id, (operand) => {
        if (operand.tag === Tag.Undefined) return broken === 'undefined';
        if (operand.tag === Tag.Number) return broken === 'NaN' && Number.isNaN(operand.payload);
        if (operand.tag === Tag.Object) return broken.startsWith('[object');
        return trace.stringOf(operand)?.includes(broken) ?? false;
      });
    }
    if (this.notes.isMissing(id)) return this.missingCarrier(id);
    return 0;
  }

  /** Decisions that kept a property from getting another value after its last change. */
  private omittedSince(object: number, key: string, moment: number): Edge[] {
    const { objects, omissions } = this.graph;
    const changes = objects.changesOf(object);
    const last = changes.findLast((id) => id <= moment && objects.keyOfWrite(id) === key);
    return omissions.ofProperty(key, object, last ?? changes[0] ?? 0, moment);
  }

  /** For a missing property: the key when it is the odd one, otherwise the object. */
  private missingCarrier(id: number): number {
    const { trace, objects } = this.graph;
    if (trace.kind(id) === EventKind.Read) return trace.a(id);
    const keyOrigin = trace.list(trace.c(id), 2);
    const object = this.notes.objectOf(id);
    if (objects.kindOf(object) === ObjectKind.Array) return keyOrigin;
    return hasNear(this.notes.keyOf(id), objects.namesAt(object, id)) ? keyOrigin : 0;
  }

  private find(id: number, matches: (value: EncodedValue) => boolean): number {
    for (const { to, kind } of this.graph.edges(id)) {
      if (kind === 'decision') continue;
      const value = this.graph.trace.value(to);
      if (value && matches(value)) return to;
    }
    return 0;
  }

  private isNotNumeric(value: EncodedValue): boolean {
    if (value.tag === Tag.Undefined) return true;
    if (value.tag === Tag.Number) return Number.isNaN(value.payload);
    const text = this.graph.trace.stringOf(value);
    if (text !== null) return Number.isNaN(Number(text));
    return value.tag === Tag.Object;
  }

  /**
   * For a comparison of two objects by a test library: only the parts that differ matter. Null when the event is
   * something else, or when no difference can be found.
   */
  private differences(id: number): Edge[] | null {
    const { graph } = this;
    const { trace } = graph;
    if (id < 0 || trace.kind(id) !== EventKind.NativeCall) return null;
    if (!/deep|equal|same|like|eql|\.is$/i.test(trace.extra(id).t ?? '')) return null;
    const [first = 0, second = 0] = graph.arguments(id);
    const texts = [first, second].map((origin) => trace.stringOf(trace.value(origin)));
    if (texts[0] && texts[1]) {
      const focuses = difference(texts[0], texts[1]);
      return focuses && graph.edges(id).map((edge) => withFocus(edge, [first, second], focuses));
    }
    const a = graph.objectId(first);
    const b = graph.objectId(second);
    if (!a || !b) return null;
    const found: Edge[] = [];
    this.compare(a, b, id, found, 0, new Set());
    if (found.length === 0) return null;
    const access = [first, second].map((to): Edge => ({ to, kind: 'access', mode: 'value' }));
    const decision = graph.edges(id).filter((edge) => edge.kind === 'decision');
    return [...found, ...access.filter(({ to }) => to !== 0), ...decision];
  }

  private compare(
    a: number,
    b: number,
    moment: number,
    found: Edge[],
    depth: number,
    seen: Set<number>,
  ): void {
    if (a === b || depth > 8 || seen.has(a) || found.length > 20) return;
    seen.add(a);
    const { objects, trace } = this.graph;
    const left = objects.stateAt(a, moment);
    const right = objects.stateAt(b, moment);
    const keys = new Set([...left.named.keys(), ...right.named.keys()]);
    const length = Math.max(left.elements.length, right.elements.length);
    const pairs: Pair[] = [...keys].map((key) => [left.named.get(key), right.named.get(key), key]);
    for (let i = 0; i < length; i++) {
      // Where both have nothing, or nothing that is known, there is no difference to tell.
      const end = Math.min(left.elements.endOfGap(i), right.elements.endOfGap(i), length);
      if (end > i) i = end - 1;
      else pairs.push([left.elements.at(i) ?? undefined, right.elements.at(i) ?? undefined]);
    }
    for (const entry of left.entries)
      pairs.push([entry, right.entries.find(({ key }) => objects.isSame(key, entry.key))]);
    for (const entry of right.entries)
      if (!left.entries.some(({ key }) => objects.isSame(key, entry.key))) pairs.push([undefined, entry]);
    if (left.elements.length !== right.elements.length) {
      for (const change of [...objects.changesOf(a), ...objects.changesOf(b)]) {
        if (change <= moment) found.push({ to: change, kind: 'content', mode: 'run' });
      }
    }
    const missing = [...keys].filter((key) => !left.named.has(key) || !right.named.has(key));
    for (const [object, state] of [
      [a, left],
      [b, right],
    ] as const) {
      const [creation = 0] = objects.changesOf(object);
      for (const key of missing) {
        if (state.named.has(key)) continue;
        addAll(found, this.graph.omissions.ofProperty(key, object, creation, moment));
      }
      if (missing.length || left.elements.length !== right.elements.length)
        addAll(found, this.graph.omissions.ofContents(object, moment));
    }
    for (const [one, other, key] of pairs) {
      if (one && other) {
        if (one.value?.tag === Tag.Object && other.value?.tag === Tag.Object) {
          this.compare(one.value.payload, other.value.payload, moment, found, depth + 1, seen);
          continue;
        }
        if (objects.isSame(one.value, other.value)) continue;
      }
      if (one && other && key !== undefined)
        for (const object of [a, b]) addAll(found, this.omittedSince(object, key, moment));
      const texts = [one, other].map((slot) => trace.stringOf(slot?.value));
      const focuses = texts[0] && texts[1] ? difference(texts[0], texts[1]) : null;
      [one, other].forEach((slot, i) => {
        if (!slot || slot.origin === 0 || (slot.origin > 0 && !trace.has(slot.origin))) return;
        const edge: Edge = { to: slot.origin, kind: 'operand', mode: 'value' };
        if (focuses) edge.focus = focuses[i]!;
        found.push(edge);
      });
    }
    if (found.length === 0 && depth > 0) {
      for (const change of objects.changesOf(a))
        if (change <= moment) found.push({ to: change, kind: 'content', mode: 'run' });
    }
  }

  /** Every event that the given ones depend on, directly or not. */
  slice(roots: number[], most = 2_000_000): { events: Set<number>; complete: boolean } {
    const events = new Set<number>(roots);
    const visited = [new Set<number>(), new Set<number>(), new Set<number>()];
    // An event that was followed for more already includes everything that matters for less.
    const isVisited = (id: number, depth: number): boolean =>
      visited.some((set, i) => i >= depth && set.has(id));
    // Two lists of numbers, because millions of pairs would keep the garbage collector busy.
    const ids: number[] = [];
    const depths: number[] = [];
    const add = (id: number, mode: Edge['mode']): void => {
      const depth = DEPTHS.indexOf(mode);
      if (isVisited(id, depth)) return;
      ids.push(id);
      depths.push(depth);
    };
    for (const id of roots) add(id, 'value');
    let count = 0;
    let complete = true;
    while (ids.length) {
      const id = ids.pop()!;
      const depth = depths.pop()!;
      if (isVisited(id, depth)) continue;
      visited[depth]!.add(id);
      events.add(id);
      if (++count > most) {
        complete = false;
        break;
      }
      for (const edge of this.edges(id, DEPTHS[depth]!)) add(edge.to, edge.mode);
      if (roots.includes(id)) for (const edge of this.graph.changesFor(id)) add(edge.to, edge.mode);
    }
    return { events, complete };
  }

  private isFunction(id: number): boolean {
    const object = this.graph.objectId(id);
    return object !== 0 && this.graph.objects.kindOf(object) === ObjectKind.Function;
  }

  private isLoop(id: number): boolean {
    const kind = this.graph.trace.siteKind(id);
    return kind === SiteKind.Loop || kind === SiteKind.ForOf || kind === SiteKind.ForIn;
  }

  /** Whether an event only hands a value on that another line of the answer shows. */
  private isPassedOn(id: number): boolean {
    const { trace } = this.graph;
    if (id < 0) return false;
    const kind = trace.kind(id);
    if (kind === EventKind.Call) return trace.has(trace.b(id));
    if (kind === EventKind.Part) return trace.has(trace.a(id));
    if (kind !== EventKind.Param && kind !== EventKind.Return && kind !== EventKind.Assign) return false;
    return trace.has(trace.a(id));
  }

  private isCallForEffect({ id, edge }: Cause): boolean {
    return edge?.mode === 'run' && this.graph.trace.kind(id) === EventKind.Call;
  }

  private isOwnThrow(id: number): boolean {
    return id > 0 && this.graph.trace.siteKind(id) === SiteKind.Throw;
  }
}

function withFocus(edge: Edge, operands: number[], focuses: Focus[]): Edge {
  const at = operands.indexOf(edge.to);
  return at < 0 || edge.kind === 'decision' ? edge : { ...edge, focus: focuses[at]! };
}
