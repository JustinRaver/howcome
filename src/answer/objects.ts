import { SiteKind } from '../instrument/sites.js';
import { EventKind, ObjectKind, Tag } from '../trace/kinds.js';
import type { EncodedValue, Trace } from '../trace/read.js';

/** One property, element or entry of an object at some moment. */
export interface Slot {
  /** Undefined when the trace does not hold it. */
  value: EncodedValue | undefined;
  /** The event that stored it, or the origin of the value; 0 when it was there from the start. */
  origin: number;
}

/** An entry of a Map, or a member of a Set, whose key is its value. */
export interface Entry extends Slot {
  key: EncodedValue | undefined;
}

export interface ObjectState {
  kind: ObjectKind;
  className: string;
  /** Array elements by position: null is a hole, undefined an element that was not kept. */
  elements: (Slot | null | undefined)[];
  named: Map<string, Slot>;
  entries: Entry[];
  /** Length or number of properties when that is more than what is known; NaN when it is not known. */
  size: number;
  /** Whether the contents are known. */
  isKnown: boolean;
}

const CHANGES = new Set<EventKind>([
  EventKind.Create,
  EventKind.Write,
  EventKind.Delete,
  EventKind.Splice,
  EventKind.Refill,
  EventKind.EntryWrite,
  EventKind.Foreign,
]);

/** Rebuilds objects as they were at any moment, from their descriptions and all recorded changes. */
export class Objects {
  /** Object id → events that changed it, in order. */
  private changes: Map<number, number[]> | null = null;
  /** Object id → its descriptions, in order. */
  private readonly descriptions = new Map<number, number[]>();

  constructor(private readonly trace: Trace) {
    const { objects } = trace.heap;
    for (let i = 1; i < objects.length; i++) {
      const known = this.descriptions.get(objects[i]!);
      if (known) known.push(i);
      else this.descriptions.set(objects[i]!, [i]);
    }
  }

  kindOf(objectId: number): ObjectKind {
    const [first] = this.descriptions.get(objectId) ?? [];
    return first === undefined ? ObjectKind.Other : (this.trace.heap.kinds[first] as ObjectKind);
  }

  changesOf(objectId: number): number[] {
    if (!this.changes) {
      this.changes = new Map();
      const { trace } = this;
      for (let id = trace.first; id < trace.end; id++) {
        if (!CHANGES.has(trace.kind(id))) continue;
        const object = trace.list(trace.c(id), 0);
        const known = this.changes.get(object);
        if (known) known.push(id);
        else this.changes.set(object, [id]);
      }
    }
    return this.changes.get(objectId) ?? [];
  }

  private attempts: Map<string, number[]> | null = null;
  /** Assignments to a property that did not simply store their value, for example because the object is frozen. */
  attemptsOn(objectId: number, key: string): number[] {
    if (!this.attempts) {
      this.attempts = new Map();
      const { trace } = this;
      for (let id = trace.first; id < trace.end; id++) {
        if (trace.kind(id) !== EventKind.Attempt) continue;
        const at = trace.c(id);
        const name = `${trace.list(at, 0)} ${this.keyText(trace.list(at, 1))}`;
        this.attempts.set(name, [...(this.attempts.get(name) ?? []), id]);
      }
    }
    return this.attempts.get(`${objectId} ${key}`) ?? [];
  }

  /** Text of a stored key: positive numbers are strings, negative ones array positions. */
  keyText(key: number): string {
    return key < 0 ? String(-key - 1) : (this.trace.strings[key] ?? '?');
  }

  /** The key that a `Write` event stored something under; null for other events. */
  keyOfWrite(id: number): string | null {
    const { trace } = this;
    return trace.kind(id) === EventKind.Write ? this.keyText(trace.list(trace.c(id), 1)) : null;
  }

  /** The object after the event `moment`. */
  stateAt(objectId: number, moment: number): ObjectState {
    const { moments } = this.trace.heap;
    const descriptions = this.descriptions.get(objectId) ?? [];
    const changes = this.changesOf(objectId);
    let state: ObjectState | null = null;
    let next = 0;
    let used = 0;
    // Even times are just before an event, odd ones just after.
    for (const index of descriptions) {
      const time = moments[index]!;
      if (time > 2 * moment + 1) break;
      if (state)
        for (; next < changes.length && 2 * changes[next]! < time; next++) this.apply(state, changes[next]!);
      while (next < changes.length && 2 * changes[next]! < time) next++;
      state = this.described(index, state);
      used = index;
    }
    if (!state) return this.unknown(descriptions[0]);
    if (this.missesChange(used)) return { ...this.unknown(used), size: NaN };
    for (; next < changes.length && changes[next]! <= moment; next++) this.apply(state, changes[next]!);
    if (state.kind === ObjectKind.Array) state.size = state.elements.length;
    else inOrder(state.named);
    return state;
  }

  /** Whether a change that came after a description was dropped with the oldest events. */
  private missesChange(description: number): boolean {
    const first = this.trace.heap.changes[description]!;
    return first !== 0 && first < this.trace.first;
  }

  private header(index: number | undefined): ObjectState {
    const { heap, strings } = this.trace;
    return {
      kind: index === undefined ? ObjectKind.Other : (heap.kinds[index] as ObjectKind),
      className: index === undefined ? '' : (strings[heap.classNames[index]!] ?? ''),
      elements: [],
      named: new Map(),
      entries: [],
      size: index === undefined ? 0 : heap.sizes[index]!,
      isKnown: false,
    };
  }

  private unknown(index: number | undefined): ObjectState {
    return this.header(index);
  }

  private described(index: number, before: ObjectState | null): ObjectState {
    const { heap } = this.trace;
    const state = this.header(index);
    const count = heap.counts[index]!;
    if (state.kind === ObjectKind.Array) state.elements.length = state.size;
    if (count < 0) return state;
    state.isKnown = true;
    const start = heap.starts[index]!;
    const valueAt = (row: number): EncodedValue => ({
      tag: heap.tags[row] as Tag,
      payload: heap.values[row]!,
    });
    if (state.kind === ObjectKind.Map || state.kind === ObjectKind.Set) {
      const width = state.kind === ObjectKind.Map ? 2 : 1;
      for (let row = start; row < start + count; row += width) {
        const key = valueAt(row);
        const value = valueAt(row + width - 1);
        const known = before?.entries.find((entry) => this.isSame(entry.key, key));
        state.entries.push({
          key,
          value,
          origin: known && this.isSame(known.value, value) ? known.origin : 0,
        });
      }
      return state;
    }
    if (state.kind === ObjectKind.Array)
      state.elements.fill(null, 0, Math.min(state.size, DESCRIBED_PROPERTIES));
    for (let row = start; row < start + count; row++) {
      const key = heap.keys[row]!;
      const known = before && this.get(before, key);
      const value = valueAt(row);
      const origin = known && this.isSame(known.value, value) ? known.origin : 0;
      if (key < 0 && state.kind === ObjectKind.Array) state.elements[-key - 1] = { value, origin };
      else state.named.set(this.keyText(key), { value, origin });
    }
    // Private names are not part of a description.
    before?.named.forEach((slot, name) => {
      if (name.startsWith('#')) state.named.set(name, slot);
    });
    return state;
  }

  isSame(a: EncodedValue | undefined, b: EncodedValue | undefined): boolean {
    if (!a || !b || a.tag !== b.tag) return false;
    if (Object.is(a.payload, b.payload)) return true;
    // Texts of the source are not in the same table.
    const { strings } = this.trace;
    return HOLDS_TEXT.has(a.tag) && strings[a.payload] === strings[b.payload];
  }

  private put(state: ObjectState, key: number, slot: Slot): void {
    if (key < 0 && state.kind === ObjectKind.Array) {
      const position = -key - 1;
      const { length } = state.elements;
      state.elements[position] = slot;
      if (position > length) state.elements.fill(null, length, position);
      return;
    }
    const name = this.keyText(key);
    if (!state.named.has(name) && !name.startsWith('#')) state.size++;
    state.named.set(name, slot);
  }

  private get(state: ObjectState, key: number): Slot | null | undefined {
    return key < 0 && state.kind === ObjectKind.Array
      ? state.elements[-key - 1]
      : state.named.get(this.keyText(key));
  }

  /** The recorder only stores origins that gave exactly the value. */
  private slotOf(origin: number): Slot | null {
    return origin === 0 ? null : { value: this.trace.value(origin), origin };
  }

  private apply(state: ObjectState, id: number): void {
    const { trace } = this;
    const at = trace.c(id);
    const key = trace.list(at, 1);
    const kind = trace.kind(id);
    if (state.kind === ObjectKind.Map || state.kind === ObjectKind.Set) {
      if (kind !== EventKind.Write) this.applyToEntries(state, id, trace.list(at, 2));
      return;
    }
    switch (kind) {
      case EventKind.Create:
        this.applyCreate(state, id, at);
        return;
      case EventKind.Write:
      case EventKind.Foreign: {
        const value = trace.value(id)!;
        if (state.kind === ObjectKind.Array && this.keyText(key) === 'length') {
          const { length } = state.elements;
          state.elements.length = value.payload;
          if (value.payload > length) state.elements.fill(null, length);
        } else this.put(state, key, { value, origin: id });
        return;
      }
      case EventKind.Delete:
        if (key < 0 && state.kind === ObjectKind.Array) state.elements[-key - 1] = null;
        else if (state.named.delete(this.keyText(key))) state.size--;
        return;
      case EventKind.Splice: {
        const slots: (Slot | null)[] = [];
        const count = trace.list(at, 3);
        for (let i = 0; i < count; i++) slots.push(this.slotOf(trace.list(at, 4 + i)));
        state.elements.splice(key, trace.list(at, 2), ...slots);
        return;
      }
      case EventKind.Refill:
        state.elements = [];
        for (let i = 0; i < key; i++) state.elements.push(this.slotOf(trace.list(at, 2 + i)));
    }
  }

  private applyToEntries(state: ObjectState, id: number, keyOrigin: number): void {
    const { trace } = this;
    const { entries } = state;
    if (trace.kind(id) === EventKind.Refill) {
      state.entries = [];
      state.size = 0;
      return;
    }
    const key = trace.value(keyOrigin);
    const index = entries.findIndex((entry) => this.isSame(entry.key, key));
    if (trace.kind(id) === EventKind.Delete) {
      if (index >= 0) entries.splice(index, 1);
      state.size--;
      return;
    }
    const entry: Entry = { key, value: trace.value(id), origin: id };
    if (index >= 0) entries[index] = entry;
    else {
      entries.push(entry);
      state.size++;
    }
  }

  /** The description that was made for this event holds the values already; the event tells where they came from. */
  private applyCreate(state: ObjectState, id: number, at: number): void {
    const { trace } = this;
    const count = trace.list(at, 1);
    const attach = (key: number, origin: number): void => {
      const slot = this.get(state, key);
      if (slot) slot.origin = origin;
      else if (slot === undefined && key < 0 && origin !== 0) this.put(state, key, this.slotOf(origin)!);
    };
    if (count >= 0) {
      for (let i = 0; i < count; i++) attach(trace.list(at, 2 + 2 * i), trace.list(at, 3 + 2 * i));
      return;
    }
    const site = trace.site(trace.siteId(id))!;
    if (site[0] === SiteKind.Array) site[3]!.e!.forEach((origin, i) => attach(-i - 1, origin ?? 0));
    else
      for (const [key, origin] of site[3]!.p!) {
        const slot = key === null ? undefined : state.named.get(key);
        if (slot && origin) slot.origin = origin;
      }
  }
}

/** The language lists the properties of an object with whole numbers as names first, in ascending order. */
function inOrder(named: Map<string, Slot>): void {
  const isWhole = (name: string): boolean => /^(0|[1-9]\d*)$/.test(name);
  const names = [...named.keys()];
  if (!names.some(isWhole)) return;
  const slots = [...named];
  named.clear();
  const whole = slots.filter(([name]) => isWhole(name)).sort(([x], [y]) => Number(x) - Number(y));
  for (const [name, slot] of [...whole, ...slots]) named.set(name, slot);
}

/** The recorder describes so many elements, properties or entries of an object. */
const DESCRIBED_PROPERTIES = 100;
const HOLDS_TEXT = new Set<Tag>([Tag.String, Tag.Symbol, Tag.BigInt]);
