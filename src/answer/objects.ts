import { EventKind, ObjectKind, Tag } from '../trace/kinds.js';
import type { EncodedValue, Trace } from '../trace/read.js';
import type { Elements } from './elements.js';
import { Groups } from './groups.js';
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
  elements: Elements;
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
  /** The events that changed each object, in order. */
  private changes: Groups | null = null;
  /** The descriptions of each object, in order. */
  private readonly descriptions: Groups;

  constructor(private readonly trace: Trace) {
    const { objects } = trace.heap;
    this.descriptions = new Groups((add) => {
      for (let i = 1; i < objects.length; i++) add(objects[i]!, i);
    });
  }

  kindOf(objectId: number): ObjectKind {
    const first = this.descriptions.first(objectId);
    return first === undefined ? ObjectKind.Other : (this.trace.heap.kinds[first] as ObjectKind);
  }

  changesOf(objectId: number): number[] {
    this.changes ??= new Groups((add) => {
      const { trace } = this;
      for (let id = trace.first; id < trace.end; id++)
        if (CHANGES.has(trace.kind(id))) add(trace.list(trace.c(id), 0), id);
    });
    return this.changes.of(objectId);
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
        const known = this.attempts.get(name);
        if (known) known.push(id);
        else this.attempts.set(name, [id]);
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

  /** Of objects with a long history. */
  private readonly timelines = new Map<number, Timeline>();
  /** Of the others that were asked for last. They are made again at no cost, and there can be very many. */
  private readonly shortTimelines = new Map<number, Timeline>();

  private timelineOf(objectId: number): Timeline {
    let timeline = this.timelines.get(objectId) ?? this.shortTimelines.get(objectId);
    if (!timeline) {
      const { shortTimelines } = this;
      const descriptions = this.descriptions.of(objectId);
      const changes = this.changesOf(objectId);
      timeline = new Timeline(this.trace, this, descriptions, changes);
      const isShort = descriptions.length + changes.length < LONG_HISTORY;
      if (isShort && shortTimelines.size >= MOST_SHORT_TIMELINES) shortTimelines.clear();
      (isShort ? shortTimelines : this.timelines).set(objectId, timeline);
    }
    return timeline;
  }

  /** The object after the event `moment`. */
  stateAt(objectId: number, moment: number): ObjectState {
    return this.timelineOf(objectId).at(moment);
  }

  /** A named property after the event `moment`. */
  propertyAt(objectId: number, name: string, moment: number): Slot | undefined {
    return this.timelineOf(objectId).propertyAt(name, moment);
  }

  /** Names of its properties in any order. */
  namesAt(objectId: number, moment: number): Iterable<string> {
    return this.timelineOf(objectId).namesAt(moment);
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

const LONG_HISTORY = 50;
const MOST_SHORT_TIMELINES = 1000;

const HOLDS_TEXT = new Set<Tag>([Tag.String, Tag.Symbol, Tag.BigInt]);
