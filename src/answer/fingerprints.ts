import { ObjectKind, Tag } from '../trace/kinds.js';
import type { EncodedValue } from '../trace/read.js';
import type { Place } from './elements.js';
import type { Graph } from './graph.js';
import type { Lineage } from './lineage.js';

/** Two values that were as deep as this, or that had more parts, count as equal, but this is not certain. */
const MOST_DEPTH = 8;
const MOST_PARTS = 5000;
/** The recorder keeps only the beginning of longer texts. */
const KEPT_TEXT = 4000;

/** Equal for values that are deeply equal. */
export interface Fingerprint {
  text: string;
  /** Whether everything is known that the value consists of. */
  isCertain: boolean;
}

/** Makes texts of values, so that many of them can be compared at once. */
export class Fingerprints {
  /** A list can hold the same large object many times. */
  private readonly latest = new Map<number, { moment: number; found: Fingerprint }>();
  private parts = 0;
  private isCertain = true;

  constructor(
    private readonly graph: Graph,
    private readonly lineage: Lineage,
  ) {}

  /** Of a value as it was after the event `moment`. */
  of(value: EncodedValue | undefined, moment: number): Fingerprint {
    const object = value?.tag === Tag.Object ? value.payload : 0;
    const known = this.latest.get(object);
    if (known?.moment === moment) return known.found;
    this.parts = 0;
    this.isCertain = true;
    const text = this.textOf(value, moment, 0);
    const found = { text, isCertain: this.isCertain };
    if (object) this.latest.set(object, { moment, found });
    return found;
  }

  private unknown(text: string): string {
    this.isCertain = false;
    return text;
  }

  private textOf(value: EncodedValue | undefined, moment: number, depth: number): string {
    if (!value || value.tag === Tag.Getter) return this.unknown('?');
    const { strings } = this.graph.trace;
    switch (value.tag) {
      case Tag.String:
      case Tag.Symbol:
      case Tag.BigInt: {
        const text = strings[value.payload]!;
        // Different symbols can have the same description.
        if (value.payload === 0 || text.length > KEPT_TEXT || value.tag === Tag.Symbol)
          this.isCertain = false;
        return `${value.tag}${JSON.stringify(text)}`;
      }
      case Tag.Number:
        return Object.is(value.payload, -0) ? '-0' : String(value.payload);
      case Tag.Object:
        return this.objectText(value.payload, moment, depth);
      default:
        return `tag ${value.tag}`;
    }
  }

  private objectText(object: number, moment: number, depth: number): string {
    const { objects } = this.graph;
    const state = objects.stateAt(object, moment);
    const { kind } = state;
    if (kind === ObjectKind.Function) return `#${object}`;
    if (
      !state.isKnown ||
      kind === ObjectKind.Promise ||
      kind === ObjectKind.Proxy ||
      kind === ObjectKind.Module
    )
      return this.unknown(`#${object}`);
    if (depth > MOST_DEPTH || this.parts > MOST_PARTS) return this.unknown('…');
    const inside: string[] = [];
    const add = (name: string, place: Place): void => {
      if (++this.parts > MOST_PARTS) this.isCertain = false;
      else inside.push(name + (place === null ? 'empty' : this.textOf(place?.value, moment, depth + 1)));
    };
    if (state.size > state.elements.length + state.named.size + state.entries.length) this.isCertain = false;
    for (let position = 0; position < state.elements.length && this.parts <= MOST_PARTS; position++)
      add('', this.lineage.at({ object, position, moment }));
    const names = [...state.named.keys()].filter((name) => !name.startsWith('#')).sort();
    for (const name of names) add(`${JSON.stringify(name)}:`, state.named.get(name)!);
    const count = inside.length;
    for (const entry of state.entries) add(`${this.textOf(entry.key, moment, depth + 1)}→`, entry);
    // The order of the entries does not matter in a comparison.
    const entries = inside.splice(count).sort();
    return `${kind}{${[...inside, ...entries].join()}}`;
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
