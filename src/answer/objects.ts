import { SiteKind } from '../instrument/sites.js';
import { EventKind, ObjectKind, Tag } from '../trace/kinds.js';
import type { EncodedValue, Trace } from '../trace/read.js';

/** One property, element or entry of an object at some moment. */
export interface Slot {
  value: EncodedValue;
  /** The event that stored it, or the origin of the value; 0 when it was there from the start. */
  origin: number;
}

export interface ObjectState {
  kind: ObjectKind;
  className: string;
  /** Array elements by position; empty for other objects. */
  elements: (Slot | undefined)[];
  named: Map<string, Slot>;
  /** Length or number of properties when that is more than what is known. */
  size: number;
}

const UNDEFINED: EncodedValue = { tag: Tag.Undefined, payload: 0 };
const CHANGES = new Set<EventKind>([
  EventKind.Create,
  EventKind.Write,
  EventKind.Delete,
  EventKind.Splice,
  EventKind.Refill,
  EventKind.EntryWrite,
]);

/** Rebuilds objects as they were at any moment, from their first description and all recorded changes. */
export class Objects {
  /** Object id → events that changed it, in order. */
  private changes: Map<number, number[]> | null = null;

  constructor(private readonly trace: Trace) {}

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

  /** Text of a stored key: positive numbers are strings, negative ones array positions. */
  keyText(key: number): string {
    return key < 0 ? String(-key - 1) : (this.trace.strings[key] ?? '?');
  }

  /** The key that a `Write` event stored something under; null for other events. */
  keyOfWrite(id: number): string | null {
    const { trace } = this;
    return trace.kind(id) === EventKind.Write ? this.keyText(trace.list(trace.c(id), 1)) : null;
  }

  stateAt(objectId: number, moment: number): ObjectState {
    const { trace } = this;
    const { heap } = trace;
    const kind = (heap.kinds[objectId] ?? ObjectKind.Other) as ObjectKind;
    const state: ObjectState = {
      kind,
      className: trace.strings[heap.classNames[objectId] ?? 0] ?? '',
      elements: [],
      named: new Map(),
      size: heap.sizes[objectId] ?? 0,
    };
    const start = heap.starts[objectId] ?? 0;
    for (let i = start; i < start + (heap.counts[objectId] ?? 0); i++) {
      const value = { tag: heap.tags[i] as Tag, payload: heap.values[i]! };
      this.put(state, heap.keys[i]!, { value, origin: 0 });
    }
    for (const id of this.changesOf(objectId)) {
      if (id > moment) break;
      this.apply(state, id);
    }
    if (kind === ObjectKind.Array) state.size = Math.max(state.size, state.elements.length);
    return state;
  }

  private put(state: ObjectState, key: number, slot: Slot): void {
    if (key < 0 && state.kind === ObjectKind.Array) state.elements[-key - 1] = slot;
    else state.named.set(this.keyText(key), slot);
  }

  private slotOf(origin: number, known: Slot | undefined): Slot {
    return { value: this.trace.value(origin) ?? known?.value ?? UNDEFINED, origin };
  }

  private apply(state: ObjectState, id: number): void {
    const { trace } = this;
    const at = trace.c(id);
    const key = trace.list(at, 1);
    switch (trace.kind(id)) {
      case EventKind.Create:
        this.applyCreate(state, id, at);
        return;
      case EventKind.Write:
      case EventKind.EntryWrite: {
        const value = trace.value(id)!;
        if (state.kind === ObjectKind.Array && this.keyText(key) === 'length') {
          state.size = state.elements.length = value.payload;
        } else this.put(state, key, { value, origin: id });
        return;
      }
      case EventKind.Delete:
        if (key < 0 && state.kind === ObjectKind.Array) delete state.elements[-key - 1];
        else state.named.delete(this.keyText(key));
        return;
      case EventKind.Splice: {
        const slots: Slot[] = [];
        const count = trace.list(at, 3);
        for (let i = 0; i < count; i++) slots.push(this.slotOf(trace.list(at, 4 + i), undefined));
        const position = trace.list(at, 1);
        // `splice` does not extend an array, but a push can be recorded behind its known end.
        if (state.elements.length < position) state.elements.length = position;
        state.elements.splice(position, trace.list(at, 2), ...slots);
        state.size = state.elements.length;
        return;
      }
      case EventKind.Refill: {
        const count = trace.list(at, 1);
        state.elements = [];
        if (state.kind !== ObjectKind.Array) state.named.clear();
        for (let i = 0; i < count; i++) state.elements.push(this.slotOf(trace.list(at, 2 + i), undefined));
        state.size = count;
      }
    }
  }

  private applyCreate(state: ObjectState, id: number, at: number): void {
    const { trace } = this;
    const count = trace.list(at, 1);
    if (count >= 0) {
      for (let i = 0; i < count; i++) {
        const key = trace.list(at, 2 + 2 * i);
        const origin = trace.list(at, 3 + 2 * i);
        const known = key < 0 ? state.elements[-key - 1] : state.named.get(this.keyText(key));
        this.put(state, key, this.slotOf(origin, known));
      }
      return;
    }
    const site = trace.site(trace.siteId(id))!;
    if (site[0] === SiteKind.Array) {
      site[3]!.e!.forEach((origin, i) => {
        if (origin) state.elements[i] = this.slotOf(origin, state.elements[i]);
      });
    } else {
      for (const [key, origin] of site[3]!.p!) {
        if (key !== null && origin) state.named.set(key, this.slotOf(origin, state.named.get(key)));
      }
    }
  }
}
