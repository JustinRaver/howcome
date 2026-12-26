import { isPrivateKey, isSymbolKey, SiteKind } from '../instrument/sites.js';
import { EventKind, ObjectKind, Tag } from '../trace/kinds.js';
import type { EncodedValue, Trace } from '../trace/read.js';
import { Elements, type Place } from './elements.js';
import type { Entry, Objects, ObjectState, Slot } from './objects.js';

/** A slot with its place in the order in which properties or entries came. */
interface Placed {
  slot: Slot;
  order: number;
}
type PlacedEntry = Placed & { slot: Entry };

/** The recorder describes so many elements, properties or entries of an object. */
const DESCRIBED_PROPERTIES = 100;
const HOLDS_TEXT = new Set<Tag>([Tag.String, Tag.Symbol, Tag.BigInt]);
/**
 * One object during the run. It is kept as it was at one moment, and moved forwards and backwards from there by its
 * recorded changes: questions about neighbouring moments cost next to nothing, however long the history is.
 */
export class Timeline {
  /** The description that the present state starts from, as a position in `descriptions`; -1 for none. */
  private segment = -1;
  /** Position of the first change that is not applied. */
  private next = 0;
  /** What takes back each change since the description, the latest last. */
  private readonly undo: (() => void)[] = [];

  private kind: ObjectKind = ObjectKind.Other;
  private elements = new Elements();
  private named!: Map<string, Placed>;
  /** Names whose value is a fixed one of the source. */
  private readonly fixed = new Set<string>();
  private entries = NO_ENTRIES;
  private size = 0;
  private placed = 0;
  /** Going back has put something again that was deleted, so the maps are not in the order of `Placed`. */
  private isShuffled = false;
  /** `named` and `entries` in the order of the language; null after a change. */
  private listed: Map<string, Slot> | null = null;
  private listedEntries: Entry[] | null = null;
  /** The entries in their order as long as changes only add some; null when they have to be collected again. */
  private line: Entry[] | null = null;

  /** Origins that the values of a description have from the time before it, by its position. */
  private readonly origins: DescribedOrigins[] = [NO_ORIGINS];

  constructor(
    private readonly trace: Trace,
    private readonly objects: Objects,
    private readonly descriptions: number[],
    private readonly changes: number[],
  ) {}

  /** The object after the event `moment`; it stays what it is when other moments are asked for. */
  at(moment: number): ObjectState {
    const segment = this.segmentAt(moment);
    if (segment < 0) return this.unknown(this.descriptions[0]);
    const used = this.descriptions[segment]!;
    if (this.missesChange(used)) return { ...this.unknown(used), size: NaN };
    return new Moment(this, moment, this.header(used), this.trace.heap.counts[used]! >= 0);
  }

  /** Origins of the properties with a fixed value of the source, in the order of the properties. */
  fixedAt(moment: number): number[] {
    const segment = this.segmentAt(moment);
    if (segment < 0 || this.missesChange(this.descriptions[segment]!)) return [];
    this.moveTo(moment);
    const found = [...this.fixed].map((name): [string, Placed] => [name, this.named.get(name)!]);
    found.sort(([, x], [, y]) => byOrder(x, y));
    return this.inOrder(found).map(([, { slot }]) => slot.origin);
  }

  /** The names of its properties in any order, which needs no list of them. */
  namesAt(moment: number): Iterable<string> {
    const segment = this.segmentAt(moment);
    if (segment < 0 || this.missesChange(this.descriptions[segment]!)) return [];
    this.moveTo(moment);
    return this.named.keys();
  }

  /** One of its named properties. */
  propertyAt(name: string, moment: number): Slot | undefined {
    const segment = this.segmentAt(moment);
    if (segment < 0 || this.missesChange(this.descriptions[segment]!)) return undefined;
    this.moveTo(moment);
    return this.named.get(name)?.slot;
  }

  /** Its entry for a key. */
  /** `exact`: see `entryKey`. */
  entryAt(key: EncodedValue | undefined, exact: number, moment: number): Slot | undefined {
    const segment = this.segmentAt(moment);
    const text = this.entryKey(key, exact);
    if (text === null || segment < 0 || this.missesChange(this.descriptions[segment]!)) return undefined;
    this.moveTo(moment);
    return this.entries.get(text)?.slot;
  }

  elementsAt(moment: number): Elements {
    this.moveTo(moment);
    return this.elements;
  }
  sizeAt(moment: number): number {
    this.moveTo(moment);
    return this.kind === ObjectKind.Array ? this.elements.length : this.size;
  }
  namedAt(moment: number): Map<string, Slot> {
    this.moveTo(moment);
    if (!this.listed) {
      const named = [...this.named];
      if (this.isShuffled) named.sort(([, x], [, y]) => byOrder(x, y));
      this.listed = new Map();
      for (const [name, { slot }] of this.inOrder(named)) this.listed.set(name, slot);
    }
    return this.listed;
  }
  entriesAt(moment: number): Entry[] {
    this.moveTo(moment);
    if (!this.line) {
      const entries = [...this.entries.values()];
      if (this.isShuffled) entries.sort(byOrder);
      this.line = entries.map(({ slot }) => slot);
    }
    return (this.listedEntries ??= this.line.slice());
  }

  /** The language lists whole numbers first, in ascending order, and symbols last. */
  private inOrder(named: [string, Placed][]): [string, Placed][] {
    if (this.kind === ObjectKind.Array || !named.some(([name]) => isWhole(name) || isSymbolKey(name)))
      return named;
    const whole = named.filter(([name]) => isWhole(name)).sort(([x], [y]) => Number(x) - Number(y));
    const texts = named.filter(([name]) => !isWhole(name) && !isSymbolKey(name));
    return [...whole, ...texts, ...named.filter(([name]) => isSymbolKey(name))];
  }

  // Moving

  /** The last description that was made before the event `moment` had passed. */
  private segmentAt(moment: number): number {
    const { moments } = this.trace.heap;
    let low = 0;
    let high = this.descriptions.length;
    // Even times are just before an event, odd ones just after.
    while (low < high) {
      const middle = (low + high) >> 1;
      if (moments[this.descriptions[middle]!]! <= 2 * moment + 1) low = middle + 1;
      else high = middle;
    }
    return low - 1;
  }

  /** Position of the first change that came after a description. */
  private startOf(segment: number): number {
    const index = this.descriptions[segment];
    return index === undefined ? this.changes.length : this.positionOf(this.trace.heap.moments[index]! / 2);
  }

  /** Position of the first change that is not before a moment. */
  private positionOf(moment: number): number {
    let low = 0;
    let high = this.changes.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.changes[middle]! < moment) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  private moveTo(moment: number): void {
    const segment = this.segmentAt(moment);
    // The origins of the values in a description come from the state before it.
    for (let known = this.origins.length; known <= segment; known++) {
      this.open(known - 1);
      this.goTo(this.startOf(known));
      this.origins[known] = this.originsFor(this.descriptions[known]!);
    }
    this.open(segment);
    this.goTo(Math.max(this.positionOf(Math.floor(moment) + 1), this.startOf(segment)));
  }

  private open(segment: number): void {
    if (this.segment === segment) return;
    this.segment = segment;
    this.next = this.startOf(segment);
    this.describe(this.descriptions[segment]!, this.origins[segment]!);
  }

  private goTo(position: number): void {
    if (position === this.next) return;
    this.listed = null;
    this.listedEntries = null;
    while (this.next < position) this.undo.push(this.apply(this.changes[this.next++]!));
    for (; this.next > position; this.next--) this.undo.pop()!();
  }

  // Descriptions

  /** Whether a change that came after a description was dropped with the oldest events. */
  private missesChange(description: number): boolean {
    const first = this.trace.heap.changes[description]!;
    return first !== 0 && first < this.trace.first;
  }

  private header(index: number | undefined): Header {
    const { heap, strings } = this.trace;
    return {
      kind: index === undefined ? ObjectKind.Other : (heap.kinds[index] as ObjectKind),
      className: index === undefined ? '' : (strings[heap.classNames[index]!] ?? ''),
    };
  }

  private unknown(index: number | undefined): ObjectState {
    return {
      ...this.header(index),
      elements: new Elements(),
      named: new Map(),
      entries: [],
      size: index === undefined ? 0 : this.trace.heap.sizes[index]!,
      isKnown: false,
    };
  }

  private valueAt(row: number): EncodedValue {
    const { heap } = this.trace;
    return { tag: heap.tags[row] as Tag, payload: heap.values[row]! };
  }

  /** What is known about the values of a description from the present state, which came just before. */
  private originsFor(index: number): DescribedOrigins {
    const { heap } = this.trace;
    const kind = heap.kinds[index] as ObjectKind;
    const count = heap.counts[index]!;
    if (count < 0) return NO_ORIGINS;
    const start = heap.starts[index]!;
    const rows = new Int32Array(count);
    if (kind === ObjectKind.Map || kind === ObjectKind.Set) {
      const width = kind === ObjectKind.Map ? 2 : 1;
      for (let i = 0; i < count; i += width) {
        const text = this.entryKey(this.valueAt(start + i), heap.keys[start + i]!);
        const known = this.entries.get(text ?? '')?.slot;
        const isSame = known && this.objects.isSame(known.value, this.valueAt(start + i + width - 1));
        if (isSame) rows[i] = known.origin;
      }
      return { rows, hidden: [] };
    }
    for (let i = 0; i < count; i++) {
      const known = this.get(heap.keys[start + i]!);
      if (known && this.objects.isSame(known.value, this.valueAt(start + i))) rows[i] = known.origin;
    }
    // Private names are not part of a description.
    const hidden = [...this.named].filter(([name]) => isPrivateKey(name));
    return {
      rows,
      hidden: hidden.sort(([, x], [, y]) => byOrder(x, y)).map(([name, { slot }]) => [name, slot]),
    };
  }

  /** Makes the state that a description tells. */
  private describe(index: number, { rows, hidden }: DescribedOrigins): void {
    const { heap } = this.trace;
    this.undo.length = 0;
    this.listed = null;
    this.listedEntries = null;
    this.kind = heap.kinds[index] as ObjectKind;
    this.size = heap.sizes[index]!;
    this.elements = new Elements();
    this.named = new Map();
    this.fixed.clear();
    const isCollection = this.kind === ObjectKind.Map || this.kind === ObjectKind.Set;
    this.entries = isCollection ? new Map() : NO_ENTRIES;
    this.placed = 0;
    this.isShuffled = false;
    this.line = null;
    const count = heap.counts[index]!;
    if (this.kind === ObjectKind.Array) {
      if (count >= 0) this.elements.extend(Math.min(this.size, DESCRIBED_PROPERTIES), null);
      this.elements.extend(this.size, undefined);
    }
    if (count < 0) return;
    const start = heap.starts[index]!;
    if (isCollection) {
      const width = this.kind === ObjectKind.Map ? 2 : 1;
      for (let i = 0; i < count; i += width) {
        const key = this.valueAt(start + i);
        const slot = { key, value: this.valueAt(start + i + width - 1), origin: rows?.[i] ?? 0 };
        const order = this.placed++;
        this.entries.set(this.entryKey(key, heap.keys[start + i]!) ?? `${order}`, { slot, order });
      }
      return;
    }
    for (let i = 0; i < count; i++) {
      const key = heap.keys[start + i]!;
      const slot = { value: this.valueAt(start + i), origin: rows?.[i] ?? 0 };
      const position = this.elementOf(key);
      if (position >= 0) this.elements.set(position, slot);
      else this.name(this.objects.keyText(key), slot);
    }
    for (const [name, slot] of hidden) this.name(name, slot);
  }

  // Changes. Each one gives back what undoes it.

  /** The recorder only stores origins that gave exactly the value. */
  private slotOf(origin: number): Slot | null {
    return origin === 0 ? null : { value: this.trace.value(origin), origin };
  }

  private get(key: number): Slot | null | undefined {
    const position = this.elementOf(key);
    return position >= 0 ? this.elements.at(position) : this.named.get(this.objects.keyText(key))?.slot;
  }

  /** The position in an array that a key stands for; -1 for other keys. */
  private elementOf(key: number): number {
    if (this.kind !== ObjectKind.Array) return -1;
    if (key < 0) return -key - 1;
    // The largest positions have no room in 31 bits, so they are kept as texts.
    const text = this.objects.keyText(key);
    return isWhole(text) && Number(text) < 0xffffffff ? Number(text) : -1;
  }

  private name(name: string, slot: Slot): void {
    this.setName(name, { slot, order: this.named.get(name)?.order ?? this.placed++ });
  }
  private setName(name: string, placed: Placed | undefined): void {
    if (placed && placed.order < this.placed - 1 && !this.named.has(name)) this.isShuffled = true;
    if (placed) this.named.set(name, placed);
    else this.named.delete(name);
    if (placed && placed.slot.origin < 0) this.fixed.add(name);
    else this.fixed.delete(name);
  }

  private put(key: number, slot: Slot): () => void {
    const position = this.elementOf(key);
    if (position >= 0) return this.putElement(position, slot);
    const name = this.objects.keyText(key);
    const before = this.named.get(name);
    const { size } = this;
    if (!before && !isPrivateKey(name)) this.size++;
    this.name(name, slot);
    return () => {
      this.setName(name, before);
      this.size = size;
    };
  }

  private putElement(position: number, slot: Slot): () => void {
    const { elements } = this;
    const { length } = elements;
    const before = elements.at(position);
    elements.set(position, slot);
    return () => {
      if (position < length) elements.set(position, before);
      else elements.shorten(length);
    };
  }

  private setLength(to: number): () => void {
    const { elements } = this;
    const { length } = elements;
    if (to >= length) {
      elements.extend(to, null);
      return () => elements.shorten(length);
    }
    const cut = elements.replace(to, length - to, []);
    return () => void elements.replace(to, 0, cut);
  }

  private readonly dropLast = (): void => this.elements.shorten(this.elements.length - 1);

  private splice(start: number, removed: number, slots: Place[]): () => void {
    const { elements } = this;
    if (start >= elements.length && slots.length === 1) {
      elements.set(elements.length, slots[0]);
      return this.dropLast;
    }
    const from = Math.min(start, elements.length);
    const { length } = slots;
    const gone = elements.replace(from, removed, slots);
    return () => void elements.replace(from, length, gone);
  }

  private apply(id: number): () => void {
    const { trace } = this;
    const at = trace.c(id);
    const key = trace.list(at, 1);
    const kind = trace.kind(id);
    if (this.kind === ObjectKind.Map || this.kind === ObjectKind.Set)
      return kind === EventKind.Write ? nothing : this.applyToEntries(id, trace.list(at, 2));
    switch (kind) {
      case EventKind.Create:
        return this.applyCreate(id, at);
      case EventKind.Write:
      case EventKind.Foreign: {
        const value = trace.value(id)!;
        if (this.kind === ObjectKind.Array && this.objects.keyText(key) === 'length')
          return this.setLength(value.payload);
        return this.put(key, { value, origin: id });
      }
      case EventKind.Delete: {
        const position = this.elementOf(key);
        if (position >= 0) {
          const { elements } = this;
          if (position >= elements.length) return nothing;
          const before = elements.at(position);
          elements.set(position, null);
          return () => elements.set(position, before);
        }
        const name = this.objects.keyText(key);
        const before = this.named.get(name);
        if (!before) return nothing;
        this.setName(name, undefined);
        this.size--;
        return () => {
          this.setName(name, before);
          this.size++;
        };
      }
      case EventKind.Splice: {
        const slots: Place[] = [];
        const count = trace.list(at, 3);
        for (let i = 0; i < count; i++) slots.push(this.slotOf(trace.list(at, 4 + i)));
        // Positions in the longest arrays have no room in 31 bits.
        return this.splice(key >>> 0, trace.list(at, 2) >>> 0, slots);
      }
      case EventKind.Refill: {
        const before = this.elements;
        const slots: Place[] = [];
        for (let i = 0; i < key; i++) slots.push(this.slotOf(trace.list(at, 2 + i)));
        this.elements = Elements.of(slots);
        return () => (this.elements = before);
      }
      default:
        return nothing;
    }
  }

  private applyToEntries(id: number, keyOrigin: number): () => void {
    const { trace, entries, size } = this;
    if (trace.kind(id) === EventKind.Refill) {
      this.entries = new Map();
      this.size = 0;
      this.line = null;
      return () => {
        this.line = null;
        this.entries = entries;
        this.size = size;
      };
    }
    const key = trace.value(keyOrigin);
    // An entry whose key was not kept is never found again.
    const text = this.entryKey(key, trace.list(trace.c(id), 1)) ?? `${this.placed}`;
    const before = entries.get(text);
    const isAdded = !before && trace.kind(id) !== EventKind.Delete;
    if (!isAdded) this.line = null;
    if (trace.kind(id) === EventKind.Delete) {
      entries.delete(text);
      this.size--;
    } else {
      const slot: Entry = { key, value: trace.value(id), origin: id };
      entries.set(text, { slot, order: before?.order ?? this.placed++ });
      if (isAdded) {
        this.size++;
        this.line?.push(slot);
      }
    }
    return () => {
      if (isAdded) this.line?.pop();
      else this.line = null;
      if (before && !entries.has(text)) this.isShuffled = true;
      if (before) entries.set(text, before);
      else entries.delete(text);
      this.size = size;
    };
  }

  /**
   * Equal for keys that are the same; see `Objects.isSame`. `exact` is the text of a key that is too long to be stored,
   * otherwise 0. Null for a key that is not known.
   */
  private entryKey(key: EncodedValue | undefined, exact: number): string | null {
    if (!key) return null;
    const { tag, payload } = key;
    if (HOLDS_TEXT.has(tag)) return payload === 0 ? null : `${tag}:${this.trace.strings[exact || payload]}`;
    return `${tag}:${Object.is(payload, -0) ? '-0' : payload}`;
  }

  /** The description that was made for this event holds the values already; the event tells where they came from. */
  private applyCreate(id: number, at: number): () => void {
    const { trace } = this;
    const undo: (() => void)[] = [];
    const attach = (key: number, origin: number): void => {
      const slot = this.get(key);
      if (slot) undo.push(this.put(key, { value: slot.value, origin }));
      else if (slot === undefined && key < 0 && origin !== 0) undo.push(this.put(key, this.slotOf(origin)!));
    };
    const count = trace.list(at, 1);
    if (count >= 0)
      for (let i = 0; i < count; i++) attach(trace.list(at, 2 + 2 * i), trace.list(at, 3 + 2 * i));
    else {
      const site = trace.site(trace.siteId(id))!;
      if (site[0] === SiteKind.Array) site[3]!.e!.forEach((origin, i) => attach(-i - 1, origin ?? 0));
      else
        for (const [name, origin] of site[3]!.p!) {
          const before = name === null ? undefined : this.named.get(name);
          if (!before || !origin) continue;
          this.name(name!, { value: before.slot.value, origin });
          undo.push(() => this.setName(name!, before));
        }
    }
    return () => {
      while (undo.length > 0) undo.pop()!();
    };
  }
}

interface DescribedOrigins {
  /** By row of the description. */
  rows: Int32Array | null;
  /** Private fields, which only their changes tell. */
  hidden: [name: string, slot: Slot][];
}

const NO_ORIGINS: DescribedOrigins = { rows: null, hidden: [] };
const NO_ENTRIES = new Map<string, PlacedEntry>();

interface Header {
  kind: ObjectKind;
  className: string;
}

/** An object at one moment. What it holds is looked up when it is needed. */
class Moment implements ObjectState {
  readonly kind: ObjectKind;
  readonly className: string;

  constructor(
    private readonly timeline: Timeline,
    private readonly moment: number,
    { kind, className }: Header,
    readonly isKnown: boolean,
  ) {
    this.kind = kind;
    this.className = className;
  }

  get elements(): Elements {
    return this.timeline.elementsAt(this.moment);
  }
  get named(): Map<string, Slot> {
    return this.timeline.namedAt(this.moment);
  }
  get entries(): Entry[] {
    return this.timeline.entriesAt(this.moment);
  }
  get size(): number {
    return this.timeline.sizeAt(this.moment);
  }
}

const nothing = (): void => {};
const byOrder = (x: Placed, y: Placed): number => x.order - y.order;
const isWhole = (name: string): boolean => /^(0|[1-9]\d*)$/.test(name);
