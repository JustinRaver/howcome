import { isPrivateKey, isSymbolKey } from '../instrument/sites.js';
import { ObjectKind, Tag } from '../trace/kinds.js';
import type { EncodedValue } from '../trace/read.js';
import type { Place } from './elements.js';
import type { Graph } from './graph.js';
import type { Lineage } from './lineage.js';
import type { ObjectState, Slot } from './objects.js';

/** What the function that compared two values takes for equal. */
export type Equality =
  | 'strict'
  /** `==` for primitive values, as in `assert.deepEqual` of Node. */
  | 'loose'
  /** Properties that are undefined count as missing, and holes as undefined, as in `toEqual` of Jest. */
  | 'lenient';

/** Two values that were as deep as this, or that had more parts, are only compared up to there. */
const MOST_DEPTH = 8;
const MOST_PARTS = 5000;
/** The recorder keeps only the beginning of longer texts. */
const KEPT_TEXT = 4000;

/** Equal for values that are deeply equal. */
export interface Fingerprint {
  /** A hash with 53 bits, because whole texts of large values would need too much memory. */
  hash: number;
  /** Whether nothing was unknown on the way. Otherwise values with different hashes can be equal. */
  isKnown: boolean;
  /** Whether everything was looked at. Otherwise values with equal hashes can be different. */
  isWhole: boolean;
}

const OF_NAMES = 'names'.length;
const UNKNOWN = -1;
const CUT = -2;
const HOLE = -3;

/** Makes hashes of values, so that many of them can be compared at once. */
export class Fingerprints {
  /** A list can hold the same large object many times. */
  private readonly latest = new Map<number, { moment: number; most: number; found: Fingerprint }>();
  /** Numbers of the texts so far. */
  private readonly texts = new Map<string, number>();
  /** For loose comparisons: the first text that stood for a number. */
  private readonly numerals = new Map<number, string>();
  private left = 0;
  private isKnown = true;
  private isWhole = true;

  constructor(
    private readonly graph: Graph,
    private readonly lineage: Lineage,
    private readonly equality: Equality,
  ) {}

  /** Of a place in an array where nothing is. */
  get hole(): Fingerprint {
    return { hash: this.hashOfPlace(null, 0, 0), isKnown: true, isWhole: true };
  }

  /** Of a value as it was after the event `moment`. At most `most` of its parts are looked at. */
  of(value: EncodedValue | undefined, moment: number, most = MOST_PARTS): Fingerprint {
    const object = value?.tag === Tag.Object ? value.payload : 0;
    const known = this.latest.get(object);
    if (known?.moment === moment && known.most === most) return known.found;
    this.left = most;
    this.isKnown = true;
    this.isWhole = true;
    const hash = this.hashOf(value, moment, 0);
    const found = { hash, isKnown: this.isKnown, isWhole: this.isWhole };
    if (object) this.latest.set(object, { moment, most, found });
    return found;
  }

  /** Whether two values that are not both objects are equal. */
  isSame(a: EncodedValue | undefined, b: EncodedValue | undefined): boolean {
    if (this.graph.objects.isSame(a, b)) return true;
    if (!a || !b || a.tag === Tag.Object || b.tag === Tag.Object) return false;
    return a.tag !== Tag.Getter && this.of(a, 0).hash === this.of(b, 0).hash;
  }

  /** Whether two objects are certainly equal. */
  areEqual(a: number, b: number, moment: number): boolean {
    const [one, other] = [a, b].map((payload) => this.of({ tag: Tag.Object, payload }, moment));
    return one!.hash === other!.hash && [one!, other!].every(({ isKnown, isWhole }) => isKnown && isWhole);
  }

  private unknown(): number {
    this.isKnown = false;
    return UNKNOWN;
  }

  private cut(): number {
    this.isWhole = false;
    return CUT;
  }

  private hashOf(value: EncodedValue | undefined, moment: number, depth: number): number {
    if (!value) return this.unknown();
    const { tag, payload } = value;
    switch (tag) {
      case Tag.Getter:
      case Tag.Open:
        return this.unknown();
      case Tag.Object:
        return this.hashOfObject(payload, moment, depth);
      case Tag.Number:
        return this.equality === 'loose'
          ? pair(Tag.Number, payload + 0)
          : pair(tag, Object.is(payload, -0) ? HOLE : payload, Number(Object.is(payload, -0)));
      case Tag.String:
      case Tag.BigInt:
      case Tag.Symbol:
        return this.hashOfText(tag, payload);
      case Tag.True:
      case Tag.False:
        if (this.equality === 'loose') return pair(Tag.Number, Number(tag === Tag.True));
        break;
      case Tag.Undefined:
        if (this.equality === 'loose') return pair(Tag.Null, 0);
    }
    return pair(tag, 0);
  }

  private hashOfText(tag: Tag, index: number): number {
    const text = this.graph.trace.strings[index]!;
    // Different symbols can have the same description.
    if (index === 0 || tag === Tag.Symbol) this.isKnown = false;
    if (text.length > KEPT_TEXT) this.isWhole = false;
    if (this.equality === 'loose' && tag !== Tag.Symbol) {
      const number = Number(text);
      if (!Number.isNaN(number)) return pair(Tag.Number, this.numeral(tag, text, number));
    }
    let known = this.texts.get(text);
    if (known === undefined) this.texts.set(text, (known = this.texts.size));
    return pair(tag, known);
  }

  /** `'1' == 1` and `1 == '1.0'`, but `'1' != '1.0'`: which of them are equal is not known when there are both. */
  private numeral(tag: Tag, text: string, number: number): number {
    if (tag === Tag.String) {
      const known = this.numerals.get(number);
      if (known === undefined) this.numerals.set(number, text);
      else if (known !== text) {
        this.isKnown = false;
      }
    }
    return number + 0;
  }

  private hashOfObject(object: number, moment: number, depth: number): number {
    const { objects } = this.graph;
    const state = objects.stateAt(object, moment);
    const { kind } = state;
    if (kind === ObjectKind.Function) return pair(Tag.Object, object);
    if (
      !state.isKnown ||
      kind === ObjectKind.Promise ||
      kind === ObjectKind.Proxy ||
      kind === ObjectKind.Module
    ) {
      this.isKnown = false;
      return pair(Tag.Object, object);
    }
    if (depth > MOST_DEPTH || this.left <= 0) return this.cut();
    let hash = pair(Tag.Object, kind, 1);
    const { elements } = state;
    if (elements.length > 0) hash = pair(hash, elements.length);
    for (let position = 0; position < elements.length; position++) {
      if (--this.left < 0) return pair(hash, this.cut());
      const place = elements.at(position);
      const known = place === undefined ? this.lineage.at({ object, position, moment }) : place;
      hash = pair(hash, this.hashOfPlace(known, moment, depth));
    }
    const named = this.namedOf(object, state, moment);
    if (state.size > elements.length + state.named.size + state.entries.length) this.isWhole = false;
    if (named.size > 0) {
      hash = pair(hash, OF_NAMES, named.size);
      for (const name of [...named.keys()].sort()) {
        if (--this.left < 0) return pair(hash, this.cut());
        let index = this.texts.get(name);
        if (index === undefined) this.texts.set(name, (index = this.texts.size));
        hash = pair(hash, index, this.hashOfPlace(named.get(name), moment, depth));
      }
    }
    return state.entries.length > 0 ? pair(hash, this.hashOfEntries(state, moment, depth)) : hash;
  }

  private hashOfPlace(place: Place, moment: number, depth: number): number {
    if (place === null) return this.equality === 'lenient' ? pair(Tag.Undefined, 0) : HOLE;
    return this.hashOf(place?.value, moment, depth + 1);
  }

  /** The order of the entries does not matter in a comparison. */
  private hashOfEntries({ entries }: ObjectState, moment: number, depth: number): number {
    // Which ones are looked at would depend on their order.
    if (entries.length > this.left) {
      this.isKnown = false;
      return this.cut();
    }
    this.left -= entries.length;
    const hashes = entries.map(({ key, value }) =>
      pair(this.hashOf(key, moment, depth + 1), this.hashOf(value, moment, depth + 1)),
    );
    return hashes.sort((x, y) => x - y).reduce((x, y) => pair(x, y), entries.length);
  }

  /** The properties that count in a comparison. */
  namedOf(object: number, { named }: ObjectState, moment: number): Map<string, Slot> {
    const visible = this.graph.objects.visible(object, named, moment);
    const counts = ([name, { value }]: [string, Slot]): boolean =>
      !isPrivateKey(name) &&
      !(this.equality === 'loose' && isSymbolKey(name)) &&
      !(this.equality === 'lenient' && value?.tag === Tag.Undefined);
    const all = [...visible];
    return all.every(counts) ? visible : new Map(all.filter(counts));
  }

  /** Whether an object has a primitive value as one of its properties, elements or entries. */
  holds(object: number, wanted: EncodedValue, moment: number): boolean {
    const { objects } = this.graph;
    const { elements, named, entries } = objects.stateAt(object, moment);
    for (const slot of elements.known()) if (objects.isSame(slot.value, wanted)) return true;
    for (const slot of named.values()) if (objects.isSame(slot.value, wanted)) return true;
    return entries.some(({ key, value }) => objects.isSame(key, wanted) || objects.isSame(value, wanted));
  }
}

const numbers = new Float64Array(1);
const words = new Uint32Array(numbers.buffer);

/** A hash with 53 bits of up to three numbers, in their order. The mixing is that of "cyrb53". */
function pair(first: number, second: number, third = 0): number {
  let low = 0xdeadbeef;
  let high = 0x41c6ce57;
  for (const number of [first, second, third]) {
    numbers[0] = number;
    for (const word of words) {
      low = Math.imul(low ^ word, 2654435761);
      high = Math.imul(high ^ word, 1597334677);
      low ^= low >>> 15;
      high ^= high >>> 13;
    }
  }
  low = Math.imul(low ^ (low >>> 16), 2246822507) ^ Math.imul(high ^ (high >>> 13), 3266489909);
  high = Math.imul(high ^ (high >>> 16), 2246822507) ^ Math.imul(low ^ (low >>> 13), 3266489909);
  return 4294967296 * (2097151 & high) + (low >>> 0);
}
