import { EventKind, ObjectKind, Tag } from '../trace/kinds.js';
import type { EncodedValue } from '../trace/read.js';
import { Absence, because, type Reasons } from './absence.js';
import { align, type Alignment, countsOf, type Single } from './alignment.js';
import type { Fact, OnlyIn } from './facts.js';
import { Fingerprints } from './fingerprints.js';
import { difference, type Focus } from './focus.js';
import type { Edge, Graph } from './graph.js';
import { Lineage, type Spot } from './lineage.js';
import { addAll } from './lists.js';
import type { Notes } from './notes.js';
import type { ObjectState, Slot } from './objects.js';

/** What differs between the two values that a function of a test library has compared. */
interface Difference {
  /** Null when no difference can be found. */
  edges: Edge[] | null;
  /** The first difference between two lists. */
  told: Told | null;
}

/** Elements that only one list has, or the first ones that come in another order. */
interface Told {
  /** Where the lists are inside of the compared values. */
  path: string;
  lists: [number, number];
  first: Only[];
  second: Only[];
  /** Position of the first element that differs, when both lists have the same elements in another order. */
  moved: number | null;
}

interface Only {
  position: number;
  isRepeated: boolean;
}

type Counts = Map<number, number>;

const MOST_DEPTH = 8;
const MOST_FOUND = 20;
/** Longer arrays consist of holes, or nobody reads their differences. They are compared by position. */
const MOST_ELEMENTS = 200_000;
/** The causes are searched for so many extra and missing elements. */
const MOST_SINGLES = 5;
const MOST_TOLD = 2;
const MOST_CHANGES = 400;
const MOST_STEPS = 50;
/** Two values with less in common probably do not stand for each other. */
const ALIKE = 0.5;

/** Explains why two values are not equal: only the parts that differ matter. */
export class Differences {
  private readonly lineage: Lineage;
  private readonly fingerprints: Fingerprints;
  private readonly absence: Absence;
  private readonly known = new Map<number, Difference>();

  constructor(
    private readonly graph: Graph,
    private readonly notes: Notes,
  ) {
    this.lineage = new Lineage(graph);
    this.fingerprints = new Fingerprints(graph, this.lineage);
    this.absence = new Absence(graph, this.lineage, this.fingerprints);
  }

  /**
   * The causes of a failed comparison of two objects by a test library. Null when the event is something else, or
   * when no difference can be found.
   */
  edges(id: number): Edge[] | null {
    const { edges } = this.of(id);
    return edges && edges.map((edge) => ({ ...edge }));
  }

  /** What the lists differ in that a comparison got; null when that is not certain. */
  fact(id: number): Fact | null {
    const { told } = this.of(id);
    if (!told) return null;
    const { path, lists, first, second, moved } = told;
    const { format } = this.notes;
    const show = (list: number, position: number): string => {
      const place = this.lineage.at({ object: list, position, moment: id });
      return place === null ? 'empty' : format.value(place?.value, id, 40);
    };
    const type = this.graph.objects.kindOf(lists[0]) === ObjectKind.Set ? 'Set' : 'list';
    if (moved !== null)
      return {
        kind: 'other order',
        path,
        position: moved,
        first: show(lists[0], moved),
        second: show(lists[1], moved),
      };
    const only = (list: number, all: Only[]): OnlyIn | null => {
      const isRepeated = all.every((one) => one.isRepeated);
      const own = all.filter((one) => one.isRepeated === isRepeated);
      const elements = own.slice(0, MOST_TOLD).map(({ position }) => ({
        value: show(list, position),
        position: type === 'Set' ? null : position,
      }));
      return own.length ? { elements, others: own.length - elements.length, isRepeated } : null;
    };
    return {
      kind: 'other elements',
      type,
      path,
      first: only(lists[0], first),
      second: only(lists[1], second),
    };
  }

  private of(id: number): Difference {
    let known = this.known.get(id);
    if (!known) this.known.set(id, (known = this.find(id)));
    return known;
  }

  private find(id: number): Difference {
    const { graph } = this;
    const { trace } = graph;
    const none: Difference = { edges: null, told: null };
    if (id < 0 || !trace.has(id) || trace.kind(id) !== EventKind.NativeCall) return none;
    if (!/deep|equal|same|like|eql|\.is$/i.test(trace.extra(id).t ?? '')) return none;
    const [first = 0, second = 0] = this.compared(id);
    const texts = [first, second].map((origin) => trace.stringOf(trace.value(origin)));
    if (texts[0] && texts[1]) {
      const focuses = difference(texts[0], texts[1]);
      return {
        edges: focuses && graph.edges(id).map((edge) => withFocus(edge, [first, second], focuses)),
        told: null,
      };
    }
    const a = graph.objectId(first);
    const b = graph.objectId(second);
    if (!a || !b) return none;
    const comparison = new Comparison(graph, this.lineage, this.fingerprints, this.absence, id);
    comparison.compare(a, b, '', 0);
    const { found, told } = comparison;
    if (found.length === 0) return none;
    const access = [first, second].map((to): Edge => ({ to, kind: 'access', mode: 'value' }));
    const decision = graph.edges(id).filter((edge) => edge.kind === 'decision');
    return { edges: [...found, ...access.filter(({ to }) => to !== 0), ...decision], told };
  }

  /** The two values: both arguments, or the one of `expect(…)` and that of the call at the end of the chain. */
  private compared(id: number): number[] {
    const { trace } = this.graph;
    const given = this.graph.arguments(id);
    if (given.length !== 1) return given;
    let at = this.graph.receiver(id);
    for (let steps = 0; steps < MOST_STEPS && at > 0 && trace.has(at); steps++) {
      const kind = trace.kind(at);
      if (kind === EventKind.NativeCall) {
        const [subject] = this.graph.arguments(at);
        return /(^|\.)expect$/.test(trace.extra(at).t ?? '') && subject ? [subject, ...given] : given;
      }
      if (kind !== EventKind.Read && kind !== EventKind.Assign) return given;
      at = trace.a(at);
    }
    return given;
  }
}

/** The reasons for all differences between two lists. */
class AllReasons implements Reasons {
  readonly certain: Edge[] = [];
  readonly likely: Edge[] = [];
  readonly possible: Edge[] = [];
  private isOpen = false;

  /** Whether every difference has a certain reason, so that all other causes are unlikely. */
  get areComplete(): boolean {
    return this.certain.length > 0 && !this.isOpen;
  }

  /** Adds what is known about one difference. */
  add(...reasons: Reasons[]): void {
    this.isOpen ||= reasons.every(({ certain }) => certain.length === 0);
    for (const { certain, likely, possible } of reasons) {
      addAll(this.certain, certain);
      addAll(this.likely, likely);
      addAll(this.possible, possible);
    }
  }
}

/** One comparison of two objects. */
class Comparison {
  readonly found: Edge[] = [];
  told: Told | null = null;
  private readonly seen = new Set<number>();

  constructor(
    private readonly graph: Graph,
    private readonly lineage: Lineage,
    private readonly fingerprints: Fingerprints,
    private readonly absence: Absence,
    private readonly moment: number,
  ) {}

  /** `path`: how to get from the compared values to these objects inside of them. */
  compare(a: number, b: number, path: string, depth: number): void {
    const { found, seen } = this;
    if (a === b || depth > MOST_DEPTH || seen.has(a) || found.length > MOST_FOUND) return;
    seen.add(a);
    const { objects } = this.graph;
    const left = objects.stateAt(a, this.moment);
    const right = objects.stateAt(b, this.moment);
    const keys = new Set([...left.named.keys(), ...right.named.keys()]);
    const isList = left.kind === ObjectKind.Array && right.kind === ObjectKind.Array;
    const isLong = !(Math.max(left.size, right.size) <= MOST_ELEMENTS);
    if (isList && !isLong) this.compareLists(a, b, path, depth);
    else this.compareByPosition(left, right, path, depth);
    this.compareEntries([a, b], [left, right], path, depth);
    for (const key of keys) {
      const [one, other] = [left.named.get(key), right.named.get(key)];
      if (one && other && this.isOther(one, other))
        for (const object of [a, b]) addAll(found, this.omittedSince(object, key));
      this.compareSlots(one, other, `${path}.${key}`, depth);
    }
    const missing = [...keys].filter((key) => !left.named.has(key) || !right.named.has(key));
    for (const [object, state] of [
      [a, left],
      [b, right],
    ] as const) {
      const [creation = 0] = objects.changesOf(object);
      for (const key of missing) {
        if (state.named.has(key)) continue;
        addAll(found, this.graph.omissions.ofProperty(key, object, creation, this.moment));
      }
      if (missing.length || (isList && isLong && left.size !== right.size))
        addAll(found, this.graph.omissions.ofContents(object, this.moment));
    }
    if (isList && isLong && left.size !== right.size) this.addChanges([a, b], false);
    if (found.length === 0 && depth > 0) this.addChanges([a], false);
  }

  /** Whether two values are different; what differs inside of two objects is another question. */
  private isOther(one: Slot, other: Slot): boolean {
    const areObjects = one.value?.tag === Tag.Object && other.value?.tag === Tag.Object;
    return !areObjects && !this.graph.objects.isSame(one.value, other.value);
  }

  /** Decisions that kept a property from getting another value after its last change. */
  private omittedSince(object: number, key: string): Edge[] {
    const { objects, omissions } = this.graph;
    const changes = objects.changesOf(object);
    const last = changes.findLast((id) => id <= this.moment && objects.keyOfWrite(id) === key);
    return omissions.ofProperty(key, object, last ?? changes[0] ?? 0, this.moment);
  }

  private compareByPosition(left: ObjectState, right: ObjectState, path: string, depth: number): void {
    const length = Math.max(left.elements.length, right.elements.length);
    for (let i = 0; i < length; i++) {
      // Where both have nothing, or nothing that is known, there is no difference to tell.
      const end = Math.min(left.elements.endOfGap(i), right.elements.endOfGap(i), length);
      if (end > i) i = end - 1;
      else
        this.compareSlots(
          left.elements.at(i) ?? undefined,
          right.elements.at(i) ?? undefined,
          `${path}[${i}]`,
          depth,
        );
    }
  }

  private compareSlots(one: Slot | undefined, other: Slot | undefined, path: string, depth: number): void {
    const { trace, objects } = this.graph;
    if (one && other) {
      if (one.value?.tag === Tag.Object && other.value?.tag === Tag.Object) {
        this.compare(one.value.payload, other.value.payload, path, depth + 1);
        return;
      }
      if (objects.isSame(one.value, other.value)) return;
    }
    const texts = [one, other].map((slot) => trace.stringOf(slot?.value));
    const focuses = texts[0] && texts[1] ? difference(texts[0], texts[1]) : null;
    [one, other].forEach((slot, i) => {
      if (!slot || slot.origin === 0 || (slot.origin > 0 && !trace.has(slot.origin))) return;
      const edge: Edge = { to: slot.origin, kind: 'operand', mode: 'value' };
      if (focuses) edge.focus = focuses[i]!;
      this.found.push(edge);
    });
  }

  /** What changed some lists, when it is not known what of it matters. */
  private addChanges(lists: number[], isElsewhere: boolean): void {
    for (const object of lists)
      for (const change of this.graph.objects.changesOf(object).slice(-MOST_CHANGES))
        if (change <= this.moment) this.found.push({ ...because(change, 'run'), isElsewhere });
  }

  // Lists

  private compareLists(a: number, b: number, path: string, depth: number): void {
    const { found, moment } = this;
    const { objects, omissions } = this.graph;
    const numbers = new Map<string, number>();
    let isCertain = true;
    const spot = (object: number, position: number): Spot => ({ object, position, moment });
    const slotAt = (object: number, position: number): Slot | undefined => {
      const place = this.lineage.at(spot(object, position)) ?? undefined;
      if (!place || place.origin !== 0) return place;
      return { ...place, origin: this.lineage.originAt(spot(object, position)) };
    };
    const print = (object: number): number[] =>
      Array.from({ length: objects.stateAt(object, moment).size }, (_, position) => {
        const place = this.lineage.at(spot(object, position));
        const known = place === null ? null : this.fingerprints.of(place?.value, moment);
        isCertain &&= known?.isCertain ?? true;
        const text = known?.text ?? 'empty';
        const number = numbers.get(text) ?? numbers.size;
        numbers.set(text, number);
        return number;
      });
    const [first, second] = [print(a), print(b)];
    const likeness = (i: number, j: number): number =>
      this.likeness(this.lineage.at(spot(a, i))?.value, this.lineage.at(spot(b, j))?.value);
    const { pairs, extra, missing, isReordered } = align(first, second, likeness);
    if (isCertain && !this.told)
      this.tell([a, b], [first, second], { pairs, extra, missing, isReordered }, path);
    const all = new AllReasons();
    const single = (own: number, other: number, { position, gap }: Single): void => {
      const reasons = this.presence(spot(own, position));
      const slot = slotAt(own, position);
      all.add(reasons, ...(slot ? [this.absent(other, gap - 1, gap, slot)] : []));
      if (reasons.certain.length === 0) this.compareSlots(slot, undefined, path, depth);
    };
    for (const one of extra.slice(0, MOST_SINGLES)) single(a, b, one);
    for (const one of missing.slice(0, MOST_SINGLES)) single(b, a, one);
    if (isReordered) {
      all.add(this.order(a, first, second), this.order(b, second, first));
    }
    for (const [i, j] of pairs) {
      if (found.length > MOST_FOUND) break;
      const [one, other] = [slotAt(a, i), slotAt(b, j)];
      this.compareSlots(one, other, `${path}[${i}]`, depth);
      if (likeness(i, j) >= ALIKE) continue;
      // It is as likely that one of them should be there and the other one should not.
      for (const [object, position, list, slot] of [
        [a, i, b, one],
        [b, j, a, other],
      ] as const) {
        const gap = object === a ? j : i;
        const reasons = [this.presence(spot(object, position))];
        if (slot) reasons.push(this.absent(list, gap - 1, gap + 1, slot));
        for (const { certain, likely, possible } of reasons)
          addAll(all.possible, [...certain, ...likely, ...possible]);
      }
    }
    const isElsewhere = all.areComplete;
    this.addReasons(all);
    if (first.length === second.length) return;
    this.addChanges([a, b], isElsewhere);
    for (const list of [a, b])
      for (const edge of omissions.ofContents(list, moment)) found.push({ ...edge, isElsewhere });
  }

  private addReasons({ certain, likely, possible, areComplete }: AllReasons): void {
    const { trace } = this.graph;
    const add = (edges: Edge[], more: Partial<Edge>): void => {
      for (const edge of edges) if (edge.to < 0 || trace.has(edge.to)) this.found.push({ ...edge, ...more });
    };
    add([...certain, ...likely], { isDecisive: true });
    add(possible, { isElsewhere: areComplete });
  }

  /** How much two different values have in common, from 0 to 1. */
  private likeness(a: EncodedValue | undefined, b: EncodedValue | undefined): number {
    const { trace, objects } = this.graph;
    const texts = [trace.stringOf(a), trace.stringOf(b)];
    if (texts[0] && texts[1]) {
      const [focus] = difference(texts[0], texts[1]) ?? [{ start: 0, end: 0 }];
      const longest = Math.max(texts[0].length, texts[1].length);
      return (texts[0].length - (focus.end - focus.start)) / longest;
    }
    if (a?.tag !== Tag.Object || b?.tag !== Tag.Object) return 0;
    const [left, right] = [a, b].map(({ payload }) => objects.stateAt(payload, this.moment));
    const slots = (state: ObjectState): Map<string, Slot> => {
      const all = new Map(state.named);
      for (let i = 0; i < Math.min(state.elements.length, MOST_FOUND); i++) {
        const place = state.elements.at(i);
        if (place) all.set(String(i), place);
      }
      return all;
    };
    const [own, other] = [slots(left!), slots(right!)];
    let equal = 0;
    for (const [name, { value }] of own) {
      const same = other.get(name)?.value;
      if (value && same && this.fingerprint(value) === this.fingerprint(same)) equal++;
    }
    return equal / Math.max(1, own.size, other.size);
  }

  private fingerprint(value: EncodedValue): string {
    return this.fingerprints.of(value, this.moment).text;
  }

  /** Why an element is in a list. */
  private presence(spot: Spot): Reasons {
    const { trace } = this.graph;
    const certain: Edge[] = [];
    const open = [spot];
    for (const at of open) {
      if (open.length > MOST_STEPS) break;
      const arrival = this.lineage.arrival(at);
      if (!arrival) continue;
      const { way, event, from } = arrival;
      if (way === 'kept') certain.push(because(event, 'value'));
      const isStored = (way === 'stored' || way === 'listed') && trace.has(event);
      if (isStored && trace.kind(event) !== EventKind.Create) certain.push(because(event, 'run'));
      addAll(open, from);
    }
    return { certain, likely: [], possible: [] };
  }

  private absent(list: number, after: number, before: number, slot: Slot): Reasons {
    const gap = { object: list, after, before, moment: this.moment, isConverted: false };
    return this.absence.reasons(gap, slot, this.moment);
  }

  /** Why two elements of a list come in this order and not in the one of the other list. */
  private order(list: number, own: number[], other: number[]): Reasons {
    const rank = new Map(other.map((one, i) => [one, i]));
    const common = own.map((one, i) => ({ i, rank: rank.get(one) })).filter((one) => one.rank !== undefined);
    const at = common.findIndex((one, i) => i > 0 && common[i - 1]!.rank! > one.rank!);
    const none: Reasons = { certain: [], likely: [], possible: [] };
    if (at < 0) return none;
    const { trace, objects } = this.graph;
    let pair = [common[at - 1]!, common[at]!].map(({ i }) => ({
      object: list,
      position: i,
      moment: this.moment,
    }));
    for (let steps = 0; steps < MOST_STEPS; steps++) {
      const arrivals = pair.map((spot) => this.lineage.arrival(spot));
      const [x, y] = arrivals;
      if (!x || !y) return none;
      const call = x.arrangedBy ?? 0;
      if (call !== 0 && call === y.arrangedBy) {
        const values = pair.map((spot) => this.lineage.at(spot)?.value);
        const comparison = this.graph.callbacks(call).find((one) => {
          const given = this.graph.arguments(one).map((origin) => trace.value(origin));
          return [values, values.toReversed()].some((two) =>
            two.every((value, i) => objects.isSame(value, given[i])),
          );
        });
        const whole = because(call, 'run');
        return comparison
          ? { ...none, certain: [because(comparison, 'value')], possible: [whole] }
          : { ...none, certain: [whole] };
      }
      if (x.way === 'stored' && y.way === 'stored') {
        const events = [x.event, y.event].filter(
          (event) => trace.has(event) && trace.kind(event) !== EventKind.Create,
        );
        return { ...none, possible: events.map((event) => because(event, 'run')) };
      }
      if (!x.from[0] || !y.from[0]) return none;
      pair = [x.from[0], y.from[0]];
    }
    return none;
  }

  // Maps and Sets

  private compareEntries(
    [a, b]: [number, number],
    [left, right]: [ObjectState, ObjectState],
    path: string,
    depth: number,
  ): void {
    if (left.entries.length + right.entries.length === 0) return;
    const isSet = left.kind === ObjectKind.Set;
    const all = new AllReasons();
    const [first, second]: [Only[], Only[]] = [[], []];
    const others = [left, right].map(({ entries }) => {
      const byText = new Map<string, (typeof entries)[number]>();
      for (const entry of entries) if (entry.key) byText.set(this.fingerprint(entry.key), entry);
      return byText;
    });
    for (const [object, state, other, goal, only, isFirst] of [
      [a, left, others[1]!, b, first, true],
      [b, right, others[0]!, a, second, false],
    ] as const) {
      for (const [position, entry] of state.entries.entries()) {
        const same = entry.key && other.get(this.fingerprint(entry.key));
        if (same) {
          if (isFirst && !isSet) this.compareSlots(entry, same, path, depth);
          continue;
        }
        only.push({ position, isRepeated: false });
        if (only.length > MOST_SINGLES) continue;
        const reasons = this.presence({ object, position, moment: this.moment });
        const wanted = { value: entry.key, origin: 0 };
        const missed = this.absent(goal, -1, isFirst ? right.entries.length : left.entries.length, wanted);
        all.add(reasons, missed);
        if (reasons.certain.length === 0) this.compareSlots(entry, undefined, path, depth);
      }
    }
    const isKnown = left.isKnown && right.isKnown && left.kind === right.kind;
    const isAll = [left, right].every(({ size, entries }) => size === entries.length);
    if (isSet && isKnown && isAll && first.length + second.length > 0)
      this.told ??= { path, lists: [a, b], first, second, moved: null };
    this.addReasons(all);
  }

  /** Notes what two lists differ in, for the sentence next to the comparison. */
  private tell(
    lists: [number, number],
    [first, second]: [number[], number[]],
    { pairs, extra, missing, isReordered }: Alignment,
    path: string,
  ): void {
    const counts = [countsOf(first), countsOf(second)] as const;
    const isPermutation =
      first.length === second.length && [...counts[0]].every(([one, count]) => counts[1].get(one) === count);
    if (isReordered && isPermutation) {
      const moved = first.findIndex((one, i) => one !== second[i]);
      this.told = { path, lists, first: [], second: [], moved };
      return;
    }
    // Two elements that differ are only told when that is not all.
    if (extra.length + missing.length === 0) return;
    const only = (singles: Single[], paired: number[], list: number[], own: Counts, other: Counts): Only[] =>
      [...paired, ...singles.map(({ position }) => position)]
        .sort((x, y) => x - y)
        .flatMap((position) => {
          const count = other.get(list[position]!) ?? 0;
          return count < own.get(list[position]!)! ? [{ position, isRepeated: count > 0 }] : [];
        });
    const onlyFirst = only(
      extra,
      pairs.map(([i]) => i),
      first,
      counts[0],
      counts[1],
    );
    const onlySecond = only(
      missing,
      pairs.map(([, j]) => j),
      second,
      counts[1],
      counts[0],
    );
    if (onlyFirst.length + onlySecond.length > 0)
      this.told = { path, lists, first: onlyFirst, second: onlySecond, moved: null };
  }
}

function withFocus(edge: Edge, operands: number[], focuses: Focus[]): Edge {
  const at = operands.indexOf(edge.to);
  return at < 0 || edge.kind === 'decision' ? edge : { ...edge, focus: focuses[at]! };
}
