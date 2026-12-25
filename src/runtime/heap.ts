import { isArray, SafeWeakMap } from './safe.js';
import { env } from 'node:process';
import { types } from 'node:util';
import { ObjectKind, Tag } from '../trace/kinds.js';
import { Log } from './log.js';

/** Origins of the named properties of an object. No prototype, so every key is safe. */
export type Slots = Record<PropertyKey, number>;
const SlotTable = function () {} as unknown as new () => Slots;
SlotTable.prototype = Object.create(null) as object;
export const newSlots = (): Slots => new SlotTable();

/** Where the result of a promise, or the values handed out by a generator, come from. */
export interface Cell {
  origin: number;
  /** The promise that this one takes its result from. */
  link: Cell | null;
  /** Fills in what can only be known when the result is there. */
  settle: ((value: unknown) => void) | null;
  /** Origin of the value that `next` sent into a generator. */
  sent: number;
}

export const newCell = (origin = 0): Cell => ({ origin, link: null, settle: null, sent: 0 });

export interface EntryOrigins {
  get(key: unknown): { key: number; value: number } | undefined;
  set(key: unknown, origins: { key: number; value: number }): unknown;
  delete(key: unknown): boolean;
}

/** What the recorder knows about one object. It is attached to the object invisibly. */
export class Shadow {
  /** Origins of array elements. */
  elements: (number | undefined)[] | null = null;
  named: Slots | null = null;
  /** Origins that all objects of one literal share, as long as they are not overwritten. */
  shared: Slots | null = null;
  /** Origins of the values in a Map, or of the members of a Set, by key. */
  entries: EntryOrigins | null = null;
  /** Origin of every property that has no origin of its own: the call that made the object. */
  base = 0;
  /** The last call of unrecorded code that got the object. */
  handedTo = 0;
  /** For arrays: some element is a getter, so reading it would run code. */
  hasAccessors = false;
  /** The throw event, for errors. */
  thrown = 0;
  cell: Cell | null = null;
  /** For functions made by `bind`: what they call. */
  bound: {
    fn: unknown;
    origin: number;
    self: unknown;
    selfOrigin: number;
    args: unknown[];
    origins: number[];
  } | null = null;
  /** For functions: site of a recorded function, -1 for other functions, 0 when not looked up yet. */
  site = 0;
  model: unknown = null;
  described = false;
  constructor(readonly id: number) {}
}

class Identity {
  constructor(target: object) {
    return target;
  }
}

/**
 * Attaches the shadow as a private field. That is invisible to the program, works for frozen objects and proxies,
 * and unlike a WeakMap costs nothing in the garbage collector.
 */
class Attached extends Identity {
  #shadow: Shadow;
  constructor(target: object, shadow: Shadow) {
    super(target);
    this.#shadow = shadow;
  }
  static of(target: object): Shadow | undefined {
    return #shadow in target ? target.#shadow : undefined;
  }
}

export const shadowOf = Attached.of;

class Column<T extends Int32Array | Uint8Array | Float64Array> {
  constructor(public data: T) {}
  put(index: number, value: number): void {
    if (index >= this.data.length) {
      const larger = new (this.data.constructor as new (length: number) => T)(this.data.length * 2);
      larger.set(this.data);
      this.data = larger;
    }
    this.data[index] = value;
  }
}

const DESCRIBED_PROPERTIES = 100;
const MOST_DESCRIPTIONS = 24_000_000;
const { getPrototypeOf, getOwnPropertyDescriptor, keys: ownKeys } = Object;
const toStringOfFunction = Function.prototype.toString;

/** Every object the program showed to the recorder, with a description of its first state. */
export class Heap {
  /** Per object: kind, string id of the class name, and where its properties start in the property columns. */
  readonly kinds = new Column(new Uint8Array(1024));
  readonly classNames = new Column(new Int32Array(1024));
  readonly starts = new Column(new Int32Array(1024));
  readonly counts = new Column(new Int32Array(1024));
  /** Number of elements or properties, which may be larger than the number of described ones. */
  readonly sizes = new Column(new Int32Array(1024));
  readonly keys = new Column(new Int32Array(4096));
  readonly tags = new Column(new Uint8Array(4096));
  readonly values = new Column(new Float64Array(4096));
  count = 0;
  properties = 0;
  readonly log: Log;
  private readonly classNameOf = new SafeWeakMap<object, number>();

  constructor(maxChunks: number) {
    this.log = new Log(this, maxChunks);
  }

  shadow(object: object): Shadow {
    const known = Attached.of(object);
    if (known) return known;
    const shadow = new Shadow(++this.count);
    new Attached(object, shadow);
    return shadow;
  }

  idOf(object: object): number {
    return Attached.of(object)?.id ?? 0;
  }

  /** The id of an object that is the value of an event. Its present state is described the first time. */
  see(object: object): number {
    const shadow = this.shadow(object);
    if (!shadow.described) {
      shadow.described = true;
      this.describe(object, shadow.id);
    }
    return shadow.id;
  }

  private describe(object: object, id: number): void {
    let kind: ObjectKind = ObjectKind.Object;
    let className = 0;
    let count = 0;
    let size = 0;
    const start = this.properties;
    if (types.isProxy(object)) {
      // Looking into a proxy would run the program's traps.
      kind = ObjectKind.Proxy;
      className = this.log.string('Proxy');
    } else if (typeof object === 'function') {
      kind = ObjectKind.Function;
      const name = getOwnPropertyDescriptor(object, 'name')?.value as unknown;
      className = this.log.string(typeof name === 'string' ? name : '');
    } else {
      kind = object === env ? ObjectKind.Environment : kindOf(object);
      className = this.classNameFor(object);
      if (kind !== ObjectKind.Environment && this.properties < MOST_DESCRIPTIONS) {
        if (kind === ObjectKind.Map) {
          size = (object as Map<unknown, unknown>).size;
          for (const [key, value] of mapEntries.call(object as Map<unknown, unknown>)) {
            if (count++ === DESCRIBED_PROPERTIES) break;
            this.property(this.log.key(entryName(key)), value);
          }
        } else if (kind === ObjectKind.Set) {
          size = (object as Set<unknown>).size;
          for (const value of setValues.call(object as Set<unknown>)) {
            if (count++ === DESCRIBED_PROPERTIES) break;
            this.property(-count, value);
          }
        } else if (kind === ObjectKind.Date)
          this.property(this.log.string('time'), dateTime.call(object as Date));
        else if (kind === ObjectKind.RegExp)
          this.property(this.log.string('source'), regExpText(object as RegExp));
        else size = this.describeProperties(object, kind);
      }
      count = this.properties - start;
    }
    this.kinds.put(id, kind);
    this.classNames.put(id, className);
    this.starts.put(id, start);
    this.counts.put(id, count);
    this.sizes.put(id, size);
  }

  private describeProperties(object: object, kind: ObjectKind): number {
    if (kind === ObjectKind.Array || ArrayBuffer.isView(object)) {
      const length = (object as { length?: number }).length ?? 0;
      const shown = Math.min(length, DESCRIBED_PROPERTIES);
      for (let i = 0; i < shown; i++) {
        const descriptor = getOwnPropertyDescriptor(object, i);
        if (descriptor && 'value' in descriptor) this.property(-(i + 1), descriptor.value);
      }
      return length;
    }
    if (kind === ObjectKind.Error) {
      const message = getOwnPropertyDescriptor(object, 'message');
      if (message && 'value' in message) this.property(this.log.string('message'), message.value);
    }
    const names = ownKeys(object);
    const shown = Math.min(names.length, DESCRIBED_PROPERTIES);
    for (let i = 0; i < shown; i++) {
      const descriptor = getOwnPropertyDescriptor(object, names[i]!);
      if (descriptor && 'value' in descriptor) this.property(this.log.key(names[i]!), descriptor.value);
    }
    return names.length;
  }

  private property(key: number, value: unknown): void {
    const { log } = this;
    // A nested object only gets an id here: it is described when the program itself looks at it.
    if ((typeof value === 'object' && value !== null) || typeof value === 'function') {
      log.payload = this.shadow(value).id;
      log.tag = Tag.Object;
    } else log.encode(value);
    const i = this.properties++;
    this.keys.put(i, key);
    this.tags.put(i, log.tag);
    this.values.put(i, log.payload);
  }

  private classNameFor(object: object): number {
    const prototype = getPrototypeOf(object) as object | null;
    if (prototype === null) return this.log.string('');
    let name = this.classNameOf.get(prototype);
    if (name === undefined) {
      const constructor = types.isProxy(prototype)
        ? undefined
        : (getOwnPropertyDescriptor(prototype, 'constructor')?.value as unknown);
      const own =
        typeof constructor === 'function' && !types.isProxy(constructor)
          ? (getOwnPropertyDescriptor(constructor, 'name')?.value as unknown)
          : '';
      name = this.log.string(typeof own === 'string' ? own : '');
      this.classNameOf.set(prototype, name);
    }
    return name;
  }
}

const mapEntries = Map.prototype.entries;
const setValues = Set.prototype.values;
const dateTime = Date.prototype.getTime;
const regExpSource = getOwnPropertyDescriptor(RegExp.prototype, 'source')!.get!;
const regExpFlags = getOwnPropertyDescriptor(RegExp.prototype, 'flags')!.get!;
const regExpText = (value: RegExp): string => `/${regExpSource.call(value)}/${regExpFlags.call(value)}`;

export function entryName(key: unknown): PropertyKey {
  if (typeof key === 'string' || typeof key === 'number') return key;
  if (typeof key === 'object' && key !== null) return `object`;
  return typeof key === 'function' ? 'function' : String(key);
}

function kindOf(object: object): ObjectKind {
  if (isArray(object)) return ObjectKind.Array;
  if (types.isMap(object)) return ObjectKind.Map;
  if (types.isSet(object)) return ObjectKind.Set;
  if (types.isDate(object)) return ObjectKind.Date;
  if (types.isRegExp(object)) return ObjectKind.RegExp;
  if (types.isNativeError(object)) return ObjectKind.Error;
  if (types.isPromise(object)) return ObjectKind.Promise;
  return ObjectKind.Object;
}

/** Site of a recorded function, read from the mark in its text; -1 for a function that is not recorded. */
export function siteOfFunction(fn: object, mark: string): number {
  const text = toStringOfFunction.call(fn);
  const start = text.indexOf(mark);
  return start < 0 ? -1 : parseInt(text.slice(start + mark.length, start + mark.length + 12), 10);
}
