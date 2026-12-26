import { NO_TEXT } from '../instrument/sites.js';
import { EventKind, ObjectKind, Tag } from '../trace/kinds.js';
import { DESCRIBED_PROPERTIES, dateTime, describedKeys, type Heap, sizeOf } from './heap.js';
import { eachEntry, hasText, isObject, List, SafeMap } from './safe.js';
import type { Shadow } from './shadow.js';

const { ceil, min } = Math;
const { apply } = Reflect;
const { includes } = Array.prototype;

const { getOwnPropertyDescriptor, getOwnPropertySymbols, hasOwn, is } = Object;

/** Finds out whether an object still is what its last description and the recorded changes after it say. */
export class Comparison {
  /** Set by the recorder, which knows where origins are stored: the origin of a property, 0 when it has none. */
  originOf: (shadow: Shadow, key: PropertyKey) => number = () => 0;
  /** Set by the recorder: whether an origin is certain to have given a value. */
  recalls: (origin: number, value: unknown) => boolean = () => false;

  /** Collects the objects in the object that is compared, so that they need not be looked up again. */
  private inside: object[] = new List();

  constructor(private readonly heap: Heap) {}

  /**
   * Null when nothing has changed, otherwise the keys of what is new or different. The objects in its elements or
   * named properties are added to `inside`.
   */
  changes(object: object, shadow: Shadow, kind: ObjectKind, inside: object[]): unknown[] | null {
    this.inside = inside;
    const start = this.heap.starts.data[shadow.description]!;
    const end = start + this.heap.counts.data[shadow.description]!;
    const changed: unknown[] = new List();
    let isDifferent = false;
    switch (kind) {
      case ObjectKind.Array:
        isDifferent = this.compareElements(object, shadow, start, end, changed);
        break;
      case ObjectKind.Map:
      case ObjectKind.Set:
        isDifferent = this.compareEntries(object, shadow, kind === ObjectKind.Map, start, end, changed);
        break;
      case ObjectKind.Date:
        return this.isRow(start, apply(dateTime, object, [])) ? null : [];
      case ObjectKind.RegExp:
        if (!this.isKnown(shadow, 'lastIndex', getOwnPropertyDescriptor(object, 'lastIndex')!, start + 1))
          changed[0] = 'lastIndex';
        break;
      case ObjectKind.Object:
      case ObjectKind.Error:
        isDifferent = this.compareNamed(object, shadow, kind, start, end, changed);
        break;
    }
    return isDifferent || changed.length ? changed : null;
  }

  private compareElements(
    object: object,
    shadow: Shadow,
    start: number,
    end: number,
    changed: unknown[],
  ): boolean {
    const { keys } = this.heap;
    const { length } = object as unknown[];
    const isDifferent = length !== shadow.size;
    const shown = min(length, DESCRIBED_PROPERTIES);
    let isAnyOther = false;
    for (let i = 0, row = start; i < shown; i++) {
      const isMoved = i >= shadow.movedFrom;
      const own = !isMoved && row < end && keys.data[row] === -(i + 1) ? row++ : -1;
      const descriptor = getOwnPropertyDescriptor(object, i);
      if (!descriptor) isAnyOther ||= this.wasThere(shadow, i, own);
      else if (!this.isKnown(shadow, i, descriptor, own, isMoved)) {
        isAnyOther = true;
        // An element without an origin can have moved here, and then it is not a change.
        if (!isMoved || this.originOf(shadow, i) !== 0) changed[changed.length] = i;
      }
    }
    return isDifferent || isAnyOther;
  }

  private compareNamed(
    object: object,
    shadow: Shadow,
    kind: ObjectKind,
    start: number,
    end: number,
    changed: unknown[],
  ): boolean {
    const { keys, log } = this.heap;
    const names = describedKeys(object);
    // The message of an error is described although it usually is hidden.
    const isHidden = kind === ObjectKind.Error && start < end && !apply(includes, names, ['message']);
    const shown = min(names.length, DESCRIBED_PROPERTIES);
    let row = start + Number(isHidden);
    let i = 0;
    // Nearly always the names are the same as before, and then nothing has to be looked up.
    for (; i < shown && row < end && log.strings[keys.data[row]!] === names[i]; i++, row++) {
      const name = names[i]!;
      if (!this.isKnown(shadow, name, getOwnPropertyDescriptor(object, name)!, row))
        changed[changed.length] = name;
    }
    let isAnyGone = false;
    if (row < end || i < shown) {
      const rows = new SafeMap<number, number>();
      for (; row < end; row++) rows.set(keys.data[row]!, row);
      for (; i < shown; i++) {
        const name = names[i]!;
        const key = log.key(name);
        if (!this.isKnown(shadow, name, getOwnPropertyDescriptor(object, name)!, rows.get(key) ?? -1))
          changed[changed.length] = name;
        rows.delete(key);
      }
      rows.forEach((row, key) => {
        if (this.wasThere(shadow, key < 0 ? -key - 1 : log.textOf(key), row)) isAnyGone = true;
      });
    }
    if (names.length > DESCRIBED_PROPERTIES) return false;
    // Properties that were stored after the description and are gone.
    const { named } = shadow;
    if (named === null) return isAnyGone;
    const isGone = (name: PropertyKey): boolean =>
      named[name]! >= this.momentOf(shadow) && !hasOwn(object, name) && this.wasThere(shadow, name, -1);
    for (const name in named) if (isGone(name)) isAnyGone ||= !(name[0] === '#' && hasText(name, NO_TEXT));
    const symbols = getOwnPropertySymbols(named);
    for (let i = 0; i < symbols.length; i++) isAnyGone ||= isGone(symbols[i]!);
    return isAnyGone;
  }

  private compareEntries(
    object: object,
    shadow: Shadow,
    isMap: boolean,
    start: number,
    end: number,
    changed: unknown[],
  ): boolean {
    const width = isMap ? 2 : 1;
    let row = start;
    eachEntry(object, isMap, DESCRIBED_PROPERTIES, (key, value) => {
      const known = shadow.entries?.get(key);
      if (known && known.value >= this.momentOf(shadow)) {
        if (!this.recalls(known.value, value)) changed[changed.length] = key;
        return;
      }
      // Entries keep their order, and those that were deleted since are skipped.
      let at = row;
      while (at < end && !this.isRow(at, key)) at += width;
      if (at < end) row = at + width;
      if (at >= end || !this.isRow(at + width - 1, value)) changed[changed.length] = key;
    });
    return sizeOf(object, isMap ? ObjectKind.Map : ObjectKind.Set) !== shadow.size;
  }

  /** The first event after the last description. */
  private momentOf(shadow: Shadow): number {
    return ceil(this.heap.moments.data[shadow.description]! / 2);
  }

  /** Whether a property that does not exist now should exist. */
  private wasThere(shadow: Shadow, name: PropertyKey, row: number): boolean {
    const origin = this.originOf(shadow, name);
    if (origin >= this.momentOf(shadow)) return !this.isDeletion(origin);
    return row >= 0;
  }

  /** The value of a deletion is `undefined`, but a property with that value is another thing. */
  private isDeletion(origin: number): boolean {
    return origin > 0 && this.heap.log.kindOf(origin) === EventKind.Delete;
  }

  private isKnown(
    shadow: Shadow,
    name: PropertyKey,
    now: PropertyDescriptor,
    row: number,
    isMoved = false,
  ): boolean {
    const origin = this.originOf(shadow, name);
    const isStored = origin >= this.momentOf(shadow);
    if (!hasOwn(now, 'value')) return !isStored && row >= 0 && this.heap.tags.data[row] === Tag.Getter;
    if (isObject(now.value)) this.inside[this.inside.length] = now.value;
    // What was stored after the description, or came from somewhere else in an array, must fit its origin.
    if (isStored || isMoved) return this.recalls(origin, now.value) && !this.isDeletion(origin);
    return row >= 0 && this.isRow(row, now.value);
  }

  private isRow(row: number, value: unknown): boolean {
    const { log, tags, values } = this.heap;
    if (
      typeof value === 'string' &&
      tags.data[row] === Tag.String &&
      log.strings[values.data[row]!] === value
    )
      return true;
    this.heap.encodeInside(value);
    return tags.data[row] === log.tag && is(values.data[row], log.payload);
  }
}
