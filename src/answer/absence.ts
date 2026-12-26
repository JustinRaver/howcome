import { EventKind, momentBeforeChange, ObjectKind, Tag } from '../trace/kinds.js';
import type { EncodedValue } from '../trace/read.js';
import type { Fingerprints } from './fingerprints.js';
import { type Edge, type Graph, lastBefore } from './graph.js';
import { type Layout, type Lineage, type Piece } from './lineage.js';
import { addAll } from './lists.js';
import type { Slot } from './objects.js';

/** The part of a list between two neighbours, where an element is missing. */
export interface Gap {
  object: number;
  /** Positions of the neighbours: -1 and the length of the list when there is none. */
  after: number;
  before: number;
  moment: number;
  /** A function has made other values of the elements, so the missing one can look different here. */
  isConverted: boolean;
}

/** The causes that decide the question, those that probably do, and others that could. */
export interface Reasons {
  certain: Edge[];
  likely: Edge[];
  possible: Edge[];
}

const MOST_GAPS = 50;
/** So many elements are looked at to find the one that is missing. */
const MOST_CANDIDATES = 2000;
const MOST_NAMED = 5;
/** So few conditions that skipped a change at the place of the gap probably have to do with it. */
const FEW = 3;
/** From a condition to the round of the loop around it. */
const MOST_STEPS = 30;

export const because = (to: number, mode: Edge['mode'], kind: Edge['kind'] = 'content'): Edge => ({
  to,
  kind,
  mode,
});

/** Finds out why an element is not in a list: where it was left out, taken away or skipped. */
export class Absence {
  constructor(
    private readonly graph: Graph,
    private readonly lineage: Lineage,
    private readonly fingerprints: Fingerprints,
  ) {}

  /** `moment`: when the missing element is looked at. */
  reasons(gap: Gap, wanted: Slot, moment: number): Reasons {
    const search = new Search(this.graph, this.lineage, this.fingerprints, wanted.value, moment);
    const open = [gap];
    for (const one of open) {
      search.look(one, open);
      if (search.certain.length > 0 || open.length > MOST_GAPS) break;
    }
    const { certain, likely, possible } = search;
    return { certain, likely, possible };
  }
}

/** The search for one element. */
class Search {
  readonly certain: Edge[] = [];
  readonly likely: Edge[] = [];
  readonly possible: Edge[] = [];
  private readonly hash: number;

  constructor(
    private readonly graph: Graph,
    private readonly lineage: Lineage,
    private readonly fingerprints: Fingerprints,
    private readonly wanted: EncodedValue | undefined,
    moment: number,
  ) {
    this.hash = fingerprints.of(wanted, moment).hash;
  }

  /** Looks at one list, and adds those that it was made of to `open`. */
  look(gap: Gap, open: Gap[]): void {
    const isArray = this.graph.objects.kindOf(gap.object) === ObjectKind.Array;
    if (!isArray && this.isMerged(gap)) return;
    const base = isArray ? this.beforeChanges(gap) : this.beforeDeletion(gap);
    if (!base) return;
    this.addSkipped(gap);
    if (this.certain.length > 0) return;
    const layout = this.lineage.layout(gap.object);
    if (layout) this.lookAtLayout(layout, base, open);
  }

  private isWanted(value: EncodedValue | undefined, moment: number, isConverted: boolean): boolean {
    if (!value || !this.wanted) return false;
    const isObject = value.tag === Tag.Object;
    if (this.graph.objects.isSame(value, this.wanted)) return true;
    const { hash, isKnown } = this.fingerprints.of(value, moment);
    if (isKnown && hash === this.hash) return true;
    const canHold = isConverted && isObject && this.wanted.tag !== Tag.Object;
    return canHold && this.fingerprints.holds(value.payload, this.wanted, moment);
  }

  /** A Set keeps equal elements once. */
  private isMerged({ object, moment, isConverted }: Gap): boolean {
    const { objects } = this.graph;
    if (isConverted || objects.kindOf(object) !== ObjectKind.Set) return false;
    const isIn = objects.stateAt(object, moment).entries.some(({ key }) => objects.isSame(key, this.wanted));
    const maker = this.lineage.makerOf(object);
    if (isIn && maker) this.certain.push(because(maker, 'run'));
    return isIn;
  }

  // Changes of a list after it was made

  /** The gap in the list before its changes; null when one of them took the element away. */
  private beforeChanges(gap: Gap): Gap | null {
    const { trace, objects } = this.graph;
    const { object, isConverted } = gap;
    const changes = objects.changesOf(object);
    let { after, before } = gap;
    let looked = 0;
    const isTaken = (change: number, start: number, end: number): boolean => {
      if (++looked > MOST_CANDIDATES) return false;
      const moment = momentBeforeChange(change);
      const { elements } = objects.stateAt(object, moment);
      const gone = elements.slice(start, Math.min(end, start + MOST_CANDIDATES));
      if (!gone.some((place) => this.isWanted(place?.value, moment, isConverted))) return false;
      this.certain.push(because(change, 'run'));
      return true;
    };
    for (let i = lastBefore(changes, gap.moment + 1); i >= 0; i--) {
      const change = changes[i]!;
      const kind = trace.kind(change);
      if (kind === EventKind.Refill) {
        after = -1;
        before = objects.stateAt(object, momentBeforeChange(change)).elements.length;
      } else if (kind === EventKind.Splice) {
        const { start, removed, added } = this.lineage.spliceAt(change);
        if (
          removed > 0 &&
          after < start + added &&
          before >= start &&
          isTaken(change, start, start + removed)
        )
          return null;
        if (after >= start) after = after < start + added ? start - 1 : after - added + removed;
        if (before >= start) before = before < start + added ? start + removed : before - added + removed;
      } else if (kind === EventKind.Write && objects.keyOfWrite(change) === 'length') {
        const { length } = objects.stateAt(object, momentBeforeChange(change)).elements;
        const end = trace.value(change)!.payload;
        if (before < end || length <= end) continue;
        if (isTaken(change, end, length)) return null;
        before = length;
      }
    }
    return { ...gap, after, before };
  }

  private beforeDeletion(gap: Gap): Gap | null {
    const { trace, objects } = this.graph;
    const { object, moment, isConverted } = gap;
    const changes = objects.changesOf(object);
    for (let i = lastBefore(changes, moment + 1); i >= 0; i--) {
      const change = changes[i]!;
      if (trace.kind(change) !== EventKind.Delete) continue;
      if (!this.isWanted(trace.value(trace.list(trace.c(change), 2)), change, isConverted)) continue;
      this.certain.push(because(change, 'run'));
      return null;
    }
    return gap;
  }

  /** The event that put a neighbour there; 0 when there is none, or when it is not known. */
  private placer({ object, moment }: Gap, position: number): number {
    const { trace, objects } = this.graph;
    const state = objects.stateAt(object, moment);
    const size = state.kind === ObjectKind.Array ? state.size : state.entries.length;
    if (position < 0 || position >= size) return 0;
    const arrival = this.lineage.arrival({ object, position, moment });
    const isOwn = arrival && (arrival.way === 'stored' || arrival.way === 'converted');
    return isOwn && trace.has(arrival.event) ? arrival.event : this.lineage.makerOf(object);
  }

  /** Conditions that kept something from being added between the two neighbours. */
  private addSkipped(gap: Gap): void {
    const { objects, omissions } = this.graph;
    const { object, moment } = gap;
    const { kind, size, entries } = objects.stateAt(object, moment);
    const count = kind === ObjectKind.Array ? size : entries.length;
    // `unshift` puts the newest element first.
    const isAscending = this.placer(gap, 0) <= this.placer(gap, count - 1);
    const sides = [this.placer(gap, gap.after), this.placer(gap, gap.before)];
    const [since = 0, until = 0] = isAscending ? sides : sides.reverse();
    if (since !== 0 && since === until) return;
    const skipped = omissions.ofContents(object, moment, since, until || moment);
    if (until === 0 && since !== 0) addAll(skipped, omissions.endsOfLoops(since, moment));
    const own = skipped.filter(({ to }) => this.isAboutWanted(to, gap));
    if (own.length > 0) addAll(this.certain, own);
    else addAll(skipped.length <= FEW ? this.likely : this.possible, skipped);
  }

  /** Whether a condition ran in a round of a loop, or a call, for the missing element. */
  private isAboutWanted(decision: number, gap: Gap): boolean {
    const { trace } = this.graph;
    for (let at = decision, steps = 0; at > 0 && trace.has(at) && steps < MOST_STEPS; steps++) {
      const kind = trace.kind(at);
      // Only the sources of the values are known here, and any function can have converted them.
      if (kind === EventKind.Item && this.isWanted(trace.value(at), at, true)) return true;
      if (kind === EventKind.Call && this.graph.isCallback(at)) {
        const [element = 0] = this.graph.arguments(at);
        return this.isWanted(trace.value(element), gap.moment, true);
      }
      at = trace.decision(at);
    }
    return false;
  }

  // What the list was made of

  private lookAtLayout(layout: Layout, gap: Gap, open: Gap[]): void {
    const { objects } = this.graph;
    const { after, before, isConverted } = gap;
    const sizeOf = ({ object, moment }: { object: number; moment: number }): number => {
      const { kind, size, entries } = objects.stateAt(object, moment);
      return kind === ObjectKind.Array ? size : entries.length;
    };
    switch (layout.how) {
      case 'selection': {
        const { source, kept, rejected } = layout;
        const elementOf = (call: number | undefined): number | null =>
          call === undefined ? null : this.graph.element(call);
        const from = elementOf(kept[after]) ?? -1;
        const to = elementOf(kept[before]) ?? sizeOf(source);
        const start = rejected.findIndex((call) => (elementOf(call) ?? -1) > from);
        const between = start < 0 ? [] : rejected.slice(start, start + MOST_CANDIDATES);
        const others = between.filter((call) => (elementOf(call) ?? to) < to);
        const own = others.filter((call) => {
          const [element = 0] = this.graph.arguments(call);
          return this.isWanted(this.graph.trace.value(element), call, isConverted);
        });
        for (const call of own.slice(0, MOST_NAMED)) this.certain.push(because(call, 'value'));
        if (own.length > 0) return;
        for (const call of others.slice(0, MOST_NAMED)) this.possible.push(because(call, 'value'));
        open.push({ ...gap, ...source, after: from, before: to });
        return;
      }
      case 'conversion':
        if (layout.source) this.lookAtPiece(layout.source, { ...gap, isConverted: true }, 0, open);
        return;
      case 'parts': {
        const { source, calls, pieces } = layout;
        const isBetween = ({ start, length }: Piece): boolean => start + length > after && start <= before;
        pieces.forEach((piece, i) => {
          if (!isBetween(piece)) return;
          if (piece.length === 0 && this.possible.length < MOST_NAMED)
            this.possible.push(because(calls[i]!, 'value'));
          this.lookAtPiece(piece, gap, 0, open);
        });
        open.push({ ...source, after: -1, before: sizeOf(source), isConverted: true });
        return;
      }
      case 'pieces': {
        const maker = this.lineage.makerOf(gap.object);
        for (const piece of layout.pieces) {
          if (piece.start > before) break;
          if (piece.start + piece.length > after) this.lookAtPiece(piece, gap, maker, open);
          if (this.certain.length > 0) return;
        }
        return;
      }
      case 'reversal': {
        const size = sizeOf(layout.source);
        open.push({ ...gap, ...layout.source, after: size - 1 - before, before: size - 1 - after });
        return;
      }
      case 'sorting':
        open.push({ ...gap, ...layout.source, after: -1, before: sizeOf(layout.source) });
        return;
      case 'members': {
        const { source } = layout;
        const isMap = objects.kindOf(gap.object) === ObjectKind.Map;
        open.push({ ...source, after: -1, before: sizeOf(source), isConverted: isConverted || isMap });
        return;
      }
      case 'properties':
        this.lookAtProperties(layout.object, layout.names, this.lineage.makerOf(gap.object));
    }
  }

  /** `cutBy`: the call that took only this part of a list. */
  private lookAtPiece({ source, start, length }: Piece, gap: Gap, cutBy: number, open: Gap[]): void {
    if (!source) return;
    const { trace, objects } = this.graph;
    const { kind, size, entries } = objects.stateAt(source.object, source.moment);
    const count = kind === ObjectKind.Array ? size : entries.length;
    const from = gap.after < start ? -1 : source.position + gap.after - start;
    const to = gap.before >= start + length ? count : source.position + gap.before - start;
    const isCall = cutBy > 0 && trace.kind(cutBy) === EventKind.NativeCall;
    const isCut = (position: number): boolean =>
      this.isWanted(
        this.lineage.at({ ...source, position })?.value,
        source.moment,
        gap.isConverted || kind === ObjectKind.Map,
      );
    const behind = source.position + length;
    const nearBefore = Math.max(from + 1, source.position - MOST_CANDIDATES);
    const nearBehind = Math.min(to, behind + MOST_CANDIDATES);
    let isFound = false;
    for (let position = nearBefore; isCall && !isFound && position < source.position; position++)
      isFound = isCut(position);
    for (let position = behind; isCall && !isFound && position < nearBehind; position++)
      isFound = isCut(position);
    if (isFound) {
      this.certain.push(because(cutBy, 'run'));
      for (const argument of this.graph.arguments(cutBy).slice(0, 2))
        this.certain.push(because(argument, 'value', 'operand'));
    } else open.push({ ...gap, ...source, after: from, before: to });
  }

  private lookAtProperties(object: number, names: string[], call: number): void {
    const { trace, objects, omissions } = this.graph;
    const name = trace.stringOf(this.wanted);
    const deletion = objects
      .changesOf(object)
      .findLast((change) => change < call && trace.kind(change) === EventKind.Delete && this.deletes(change));
    if (deletion !== undefined) this.certain.push(because(deletion, 'run'));
    if (name !== null && !names.includes(name))
      addAll(this.certain, omissions.ofProperty(name, object, this.lineage.makerOf(object), call));
    if (this.certain.length === 0) addAll(this.possible, omissions.ofContents(object, call));
  }

  private deletes(change: number): boolean {
    const { trace, objects } = this.graph;
    return objects.keyText(trace.list(trace.c(change), 1)) === trace.stringOf(this.wanted);
  }
}
