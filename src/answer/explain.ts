import { SiteKind } from '../instrument/sites.js';
import type { TraceFile } from '../trace/format.js';
import { EventKind, ObjectKind, Tag } from '../trace/kinds.js';
import type { EncodedValue } from '../trace/read.js';
import { nearest } from './format.js';
import type { Edge, Graph } from './graph.js';
import type { Notes } from './notes.js';

/** One event in the answer, with the events that explain it. */
export interface Cause {
  id: number;
  edge: Edge | null;
  parent: Cause | null;
  /** How far the event is from the question; small numbers are more likely to matter. */
  cost: number;
  children: Cause[];
  file: TraceFile;
  line: number;
  column: number;
}

/** Prices of one step through the graph. Tuned with `bench/faults`. */
const PRICE: Record<Edge['kind'], number> = {
  move: 0.1,
  operand: 1,
  access: 1.4,
  content: 2,
  decision: 1.5,
  omission: 2,
};
/** An event at a place that the answer already shows, such as an earlier round of a loop, tells little new. */
const REPEATED = 3;
const FIXED_VALUES = new Set<SiteKind>([SiteKind.Literal, SiteKind.Constant, SiteKind.Declaration]);
const MOST_VISITED = 20_000;

/** Selects the causes of an event that belong in a short answer. */
export class Explainer {
  constructor(
    private readonly graph: Graph,
    private readonly notes: Notes,
  ) {}

  /** The place of an event in the source, as the programmer wrote it. */
  place(id: number): { file: TraceFile; line: number; column: number } | null {
    const { trace } = this.graph;
    const siteId = trace.siteId(id);
    const file = trace.fileOfSite(siteId);
    const site = trace.site(siteId);
    if (!file || !site) return null;
    const node = this.graph.node(id);
    let offset = site[1];
    // In a chain over several lines, the name of the method tells better where the call is.
    if (node?.type === 'CallExpression' && node.callee.type === 'MemberExpression')
      offset = node.callee.property.start;
    else if (node?.type === 'MemberExpression') offset = node.property.start;
    else if (node?.type === 'BinaryExpression' || node?.type === 'LogicalExpression')
      offset = node.right.start;
    return trace.placeAt(file, offset);
  }

  /**
   * Walks from the question to its causes, the most telling ones first, until `lines` different source lines are
   * found. The events that carry the problem (an undefined, a NaN) are followed before all others.
   */
  explain(roots: number[], lines: number): Cause[] {
    const queue: Cause[] = [];
    const result: Cause[] = [];
    const seen = new Set<string>();
    const places = new Map<string, number>();
    const sites = new Set<number>();
    const push = (id: number, edge: Edge | null, parent: Cause | null, cost: number): void => {
      // Names of functions, classes and globals tell nothing about where a value came from.
      if (id < 0 && !FIXED_VALUES.has(this.graph.trace.siteKind(id) ?? SiteKind.Module)) return;
      const place =
        this.place(id) ?? (parent && { file: parent.file, line: parent.line, column: parent.column });
      if (place) insert(queue, { id, edge, parent, cost, children: [], ...place });
    };
    roots.forEach((id, i) => push(id, null, null, i * 0.01));
    for (let visited = 0; queue.length && visited < MOST_VISITED; visited++) {
      const cause = queue.shift()!;
      const key = `${cause.id}${cause.edge?.mode === 'run' ? 'r' : ''}`;
      if (seen.has(key)) continue;
      const siteId = this.graph.trace.siteId(cause.id);
      if (sites.has(siteId) && cause.cost < 1e6 && !this.isPaid(cause)) {
        push(cause.id, { ...cause.edge!, paid: true } as Edge, cause.parent, cause.cost + REPEATED);
        continue;
      }
      seen.add(key);
      const line = `${cause.file.path}:${cause.line}`;
      if (!places.has(line)) {
        if (places.size >= lines) break;
        places.set(line, cause.id);
      }
      sites.add(siteId);
      if (cause.parent) cause.parent.children.push(cause);
      else result.push(cause);
      for (const [edge, price] of this.priced(cause)) push(edge.to, edge, cause, cause.cost + price);
    }
    return result;
  }

  private isPaid(cause: Cause): boolean {
    return !cause.edge || (cause.edge as Edge & { paid?: boolean }).paid === true;
  }

  /** The direct causes of an event with their prices. */
  private priced(cause: Cause): [Edge, number][] {
    const { graph } = this;
    const { id } = cause;
    const edges = this.edges(id, cause.edge?.mode ?? 'value');
    const carrier = this.carrier(id);
    return edges.map((edge) => {
      let price = PRICE[edge.kind];
      if (edge.to === carrier) price = 0.15;
      else if (carrier && edge.kind !== 'decision') price += 1.5;
      if (edge.to < 0) price *= 0.6;
      // For an error that the program throws itself, the interesting question is why it got there.
      if (edge.kind === 'decision' && this.isOwnThrow(id)) price = 0.5;
      // A decision that is itself one of the reasons for a decision is further away.
      if (edge.kind === 'decision' && cause.edge?.kind === 'decision') price += 0.8;
      if (edge.to > 0 && graph.trace.kind(edge.to) === EventKind.Item && edge.kind === 'decision')
        price += 0.8;
      return [edge, price];
    });
  }

  /** All causes, including decisions that kept a variable or a property from being changed. */
  edges(id: number, mode: Edge['mode']): Edge[] {
    const { graph } = this;
    const { trace } = graph;
    const edges = this.differences(id) ?? graph.edges(id, mode);
    if (id <= 0) return edges;
    const omitted = (from: number, use: number): void => {
      for (const to of graph.omissions(from, use)) edges.push({ to, kind: 'omission', mode: 'run' });
    };
    const kind = trace.kind(id);
    if (kind === EventKind.Read || kind === EventKind.ReadComputed) {
      const key = this.notes.keyOf(id);
      const since = Math.max(trace.b(id), 0);
      for (const to of graph.propertyOmissions(key, since, id))
        edges.push({ to, kind: 'omission', mode: 'run' });
    }
    for (const edge of [...edges]) if (edge.to > 0 && edge.kind !== 'decision') omitted(edge.to, id);
    return edges;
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

  /** For a missing property: the key when it is the odd one, otherwise the object. */
  private missingCarrier(id: number): number {
    const { trace, objects } = this.graph;
    if (trace.kind(id) === EventKind.Read) return trace.a(id);
    const keyOrigin = trace.list(trace.c(id), 2);
    const state = objects.stateAt(this.notes.objectOf(id), id);
    if (state.kind === ObjectKind.Array) return keyOrigin;
    return nearest(this.notes.keyOf(id), state.named.keys()) ? keyOrigin : 0;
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
    const pairs = [...keys].map((key) => [left.named.get(key), right.named.get(key)] as const);
    for (let i = 0; i < length; i++) pairs.push([left.elements[i], right.elements[i]]);
    if (left.elements.length !== right.elements.length) {
      for (const change of [...objects.changesOf(a), ...objects.changesOf(b)]) {
        if (change <= moment) found.push({ to: change, kind: 'content', mode: 'run' });
      }
    }
    for (const [one, other] of pairs) {
      if (one && other) {
        if (one.value.tag === Tag.Object && other.value.tag === Tag.Object) {
          this.compare(one.value.payload, other.value.payload, moment, found, depth + 1, seen);
          continue;
        }
        const same =
          one.value.tag === other.value.tag &&
          (trace.stringOf(one.value) !== null
            ? trace.stringOf(one.value) === trace.stringOf(other.value)
            : Object.is(one.value.payload, other.value.payload));
        if (same) continue;
      }
      for (const slot of [one, other]) {
        if (slot && (slot.origin < 0 || trace.has(slot.origin)) && slot.origin !== 0) {
          found.push({ to: slot.origin, kind: 'operand', mode: 'value' });
        }
      }
    }
    if (found.length === 0 && depth > 0) {
      for (const change of objects.changesOf(a))
        if (change <= moment) found.push({ to: change, kind: 'content', mode: 'run' });
    }
  }

  /** Every event that the given ones depend on, directly or not. */
  slice(roots: number[], most = 2_000_000): { events: Set<number>; complete: boolean } {
    const events = new Set<number>(roots);
    const visited = new Set<number>();
    const queue: [number, Edge['mode']][] = roots.map((id) => [id, 'value']);
    let complete = true;
    while (queue.length) {
      const [id, mode] = queue.pop()!;
      const key = mode === 'run' ? id * 2 + 1 : id * 2;
      if (visited.has(key)) continue;
      visited.add(key);
      events.add(id);
      if (visited.size > most) {
        complete = false;
        break;
      }
      for (const edge of this.edges(id, mode)) queue.push([edge.to, edge.mode]);
    }
    return { events, complete };
  }

  private isOwnThrow(id: number): boolean {
    return id > 0 && this.graph.trace.siteKind(id) === SiteKind.Throw;
  }
}

/** Keeps the queue ordered by cost; equal costs stay in the order of arrival. */
function insert(queue: Cause[], cause: Cause): void {
  let low = 0;
  let high = queue.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (queue[middle]!.cost <= cause.cost) low = middle + 1;
    else high = middle;
  }
  queue.splice(low, 0, cause);
}
