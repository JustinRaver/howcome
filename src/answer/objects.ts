import { EventKind, ObjectKind, Tag } from '../trace/kinds.js';
import type { EncodedValue, Trace } from '../trace/read.js';
import { Timeline } from './timeline.js';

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

  private readonly timelines = new Map<number, Timeline>();
  private timelineOf(objectId: number): Timeline {
    let timeline = this.timelines.get(objectId);
    if (!timeline) {
      const descriptions = this.descriptions.get(objectId) ?? [];
      timeline = new Timeline(this.trace, this, descriptions, this.changesOf(objectId));
      this.timelines.set(objectId, timeline);
    }
    return timeline;
  }

  /** The object after the event `moment`. */
  stateAt(objectId: number, moment: number): ObjectState {
    return this.timelineOf(objectId).at(moment);
  }

  /** Origins of its properties that hold a fixed value of the source. */
  fixedAt(objectId: number, moment: number): number[] {
    return this.timelineOf(objectId).fixedAt(moment);
  }

  isSame(a: EncodedValue | undefined, b: EncodedValue | undefined): boolean {
    if (!a || !b || a.tag !== b.tag) return false;
    if (Object.is(a.payload, b.payload)) return true;
    // Texts of the source are not in the same table.
    const { strings } = this.trace;
    return HOLDS_TEXT.has(a.tag) && strings[a.payload] === strings[b.payload];
  }
}

const HOLDS_TEXT = new Set<Tag>([Tag.String, Tag.Symbol, Tag.BigInt]);
