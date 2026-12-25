import { types } from 'node:util';
import { SafeMap } from './safe.js';
import { EventKind } from '../trace/kinds.js';
import { isObject } from './core.js';
import { newSlots, type Shadow, shadowOf, type Slots } from './heap.js';
import { Operations } from './operations.js';

const { getPrototypeOf, hasOwn } = Object;
const { isArray } = Array;

type Loose = Record<PropertyKey, unknown>;

/** Assignments of code without "use strict" fail silently, so they have to run in such code. */
const assignSloppily = new Function('o', 'k', 'v', 'o[k]=v') as (
  o: unknown,
  k: PropertyKey,
  v: unknown,
) => void;
const deleteSloppily = new Function('o', 'k', 'return delete o[k]') as (
  o: unknown,
  k: PropertyKey,
) => boolean;

const isIndex = (key: PropertyKey): key is number =>
  typeof key === 'number' && key >= 0 && key < 0xffffffff && Math.floor(key) === key;

/** Array positions as numbers, also when they are written as strings. */
function normal(key: PropertyKey): PropertyKey {
  if (typeof key !== 'string') return key;
  const code = key.charCodeAt(0);
  if (code < 48 || code > 57 || key.length > 10) return key;
  const number = Number(key);
  return String(number) === key ? number : key;
}

/** Property access. The origin of every property value is kept beside the object, in its shadow. */
export class Properties extends Operations {
  /** Origin of an own property as far as it is known. */
  slot(shadow: Shadow, key: PropertyKey): number {
    if (shadow.elements !== null && isIndex(key)) return shadow.elements[key] ?? 0;
    return shadow.named?.[key] ?? shadow.shared?.[key] ?? 0;
  }

  setSlot(object: object, shadow: Shadow, key: PropertyKey, origin: number): void {
    if (isArray(object)) {
      const elements = (shadow.elements ??= []);
      const position = normal(key);
      if (isIndex(position)) {
        elements[position] = origin;
        return;
      }
      if (key === 'length') elements.length = object.length;
    }
    (shadow.named ??= newSlots())[key] = origin;
  }

  /** Origin of a property value that was just read from `object`, also when a prototype provides it. */
  private find(object: object, key: PropertyKey, value: unknown, s: number, d: number): number {
    const shadow = shadowOf(object);
    if (!shadow) return 0;
    const position = shadow.elements === null ? key : normal(key);
    const own = this.slot(shadow, position);
    if (own !== 0) {
      const origin = this.verified(own, value, shadow, s, d);
      if (origin !== own) this.setSlot(object, shadow, position, origin);
      return origin;
    }
    if (value === undefined) return 0;
    if (shadow.base !== 0) return this.inherit(shadow.base, value);
    if (this.heap.kinds.data[shadow.id] === 9) return 0;
    if (hasOwn(object, key)) {
      if (key === 'length' && shadow.elements !== null) return 0;
      return shadow.handedTo === 0
        ? 0
        : this.log.write(EventKind.Foreign, s, d, shadow.handedTo, 0, 0, value);
    }
    for (
      let at = getPrototypeOf(object) as object | null;
      at !== null && !types.isProxy(at);
      at = getPrototypeOf(at) as object | null
    ) {
      const above = shadowOf(at);
      if (!above) continue;
      if (this.heap.kinds.data[above.id] === 9) return 0;
      const inherited = this.slot(above, key);
      if (inherited !== 0) return inherited;
    }
    return 0;
  }

  /** The parts of an object that unrecorded code made come from the same call as the object. */
  inherit(base: number, value: unknown): number {
    if (isObject(value)) {
      const part = this.heap.shadow(value);
      if (!part.base && !part.elements && !part.named && !part.shared) part.base = base;
    }
    return base;
  }

  private notReadable(s: number, d: number, object: unknown, origin: number, key: PropertyKey): never {
    try {
      return (object as Loose)[key] as never;
    } catch (error) {
      this.throws(s, d, error, origin, 0);
      throw error;
    }
  }

  get(s: number, d: number, object: unknown, oo: number, key: string): unknown {
    if (object === null || object === undefined) return this.notReadable(s, d, object, oo, key);
    const { entered } = this;
    this.trigger = d;
    const value = (object as Loose)[key];
    const from =
      this.entered !== entered ? this.o : isObject(object) ? this.find(object, key, value, s, d) : 0;
    const id = isObject(object) ? this.heap.see(object) : 0;
    this.o = this.log.write(EventKind.Read, s, d, oo, from, id, value);
    return value;
  }

  /** Reads a method that is about to be called. A method from a class needs no event of its own. */
  method(s: number, d: number, object: unknown, oo: number, key: string): unknown {
    if (object === null || object === undefined) return this.notReadable(s, d, object, oo, key);
    const { entered } = this;
    this.trigger = d;
    const value = (object as Loose)[key];
    if (typeof value === 'function' && this.entered === entered) {
      const shadow = isObject(object) ? shadowOf(object) : undefined;
      if (!shadow || (this.slot(shadow, key) === 0 && !hasOwn(object as object, key))) {
        this.o = -s;
        return value;
      }
    }
    const from =
      this.entered !== entered ? this.o : isObject(object) ? this.find(object, key, value, s, d) : 0;
    this.o = this.log.write(
      EventKind.Read,
      s,
      d,
      oo,
      from,
      isObject(object) ? this.heap.see(object) : 0,
      value,
    );
    return value;
  }

  at(s: number, d: number, object: unknown, oo: number, key: unknown, ko: number): unknown {
    if (object === null || object === undefined) {
      return this.notReadable(s, d, object, oo, key as PropertyKey);
    }
    const name = isObject(key) ? this.key(key) : (key as PropertyKey);
    const { entered } = this;
    this.trigger = d;
    const value = (object as Loose)[name];
    const from =
      this.entered !== entered ? this.o : isObject(object) ? this.find(object, name, value, s, d) : 0;
    const id = isObject(object) ? this.heap.see(object) : 0;
    const list = this.list([id, this.log.key(typeof name === 'object' ? String(name) : name), ko]);
    this.o = this.log.write(EventKind.ReadComputed, s, d, oo, from, list, value);
    return value;
  }

  /** The conversion of a computed key to a property key, which must happen only once. */
  key(key: unknown): PropertyKey {
    if (typeof key === 'number' || typeof key === 'string' || typeof key === 'symbol') return key;
    return Reflect.ownKeys({ [key as string]: 0 })[0]!;
  }

  keyOf(object: unknown, key: unknown): unknown {
    return object === null || object === undefined ? key : this.key(key);
  }

  private stored(
    s: number,
    d: number,
    object: unknown,
    oo: number,
    key: PropertyKey,
    ko: number,
    value: unknown,
    vo: number,
    ranSetter: boolean,
  ): unknown {
    let id = 0;
    let shadow: Shadow | null = null;
    if (isObject(object)) {
      id = this.heap.see(object);
      shadow = this.heap.shadow(object);
    }
    const event = this.log.write(
      EventKind.Write,
      s,
      d,
      oo,
      vo,
      this.list([id, this.log.key(key), ko]),
      value,
    );
    if (shadow && !ranSetter) this.setSlot(object as object, shadow, key, event);
    this.o = event;
    return value;
  }

  private write(
    s: number,
    d: number,
    object: unknown,
    oo: number,
    key: PropertyKey,
    ko: number,
    value: unknown,
    vo: number,
    sloppy: boolean,
  ): unknown {
    const { entered } = this;
    this.trigger = d;
    // Describe the object before it changes.
    if (isObject(object)) this.heap.see(object);
    // A setter takes the origin of its argument from here.
    this.pending = null;
    this.setterOrigin = vo;
    this.setterValue = value;
    try {
      if (sloppy) assignSloppily(object, key, value);
      else (object as Loose)[key] = value;
    } catch (error) {
      if (this.thrownAt(error) === 0)
        this.throws(s, d, error, object === null || object === undefined ? oo : 0, 0);
      throw error;
    } finally {
      this.setterValue = undefined;
      this.setterOrigin = 0;
    }
    return this.stored(s, d, object, oo, key, ko, value, vo, this.entered !== entered);
  }

  /** The value that a running assignment stores, for setters. */
  protected setterValue: unknown = undefined;
  protected setterOrigin = 0;

  set(s: number, d: number, object: unknown, oo: number, key: string, value: unknown, vo: number): unknown {
    return this.write(s, d, object, oo, key, 0, value, vo, false);
  }
  setSloppy(
    s: number,
    d: number,
    object: unknown,
    oo: number,
    key: string,
    value: unknown,
    vo: number,
  ): unknown {
    return this.write(s, d, object, oo, key, 0, value, vo, true);
  }
  put(
    s: number,
    d: number,
    object: unknown,
    oo: number,
    key: unknown,
    ko: number,
    value: unknown,
    vo: number,
  ): unknown {
    return this.write(s, d, object, oo, this.keyOf(object, key) as PropertyKey, ko, value, vo, false);
  }
  putSloppy(
    s: number,
    d: number,
    object: unknown,
    oo: number,
    key: unknown,
    ko: number,
    value: unknown,
    vo: number,
  ): unknown {
    return this.write(s, d, object, oo, this.keyOf(object, key) as PropertyKey, ko, value, vo, true);
  }

  private deleted(
    s: number,
    d: number,
    object: unknown,
    oo: number,
    key: unknown,
    ko: number,
    sloppy: boolean,
  ): boolean {
    if (object === null || object === undefined) {
      try {
        return deleteSloppily(object, key as PropertyKey);
      } catch (error) {
        this.throws(s, d, error, oo, 0);
        throw error;
      }
    }
    const name = this.key(key);
    const done = sloppy ? deleteSloppily(object, name) : delete (object as Loose)[name];
    const id = isObject(object) ? this.heap.see(object) : 0;
    const list = this.list([id, this.log.key(name), ko]);
    // The value of the event is what a later read of the property finds.
    const event = this.log.write(EventKind.Delete, s, d, oo, 0, list, undefined);
    const shadow = isObject(object) ? shadowOf(object) : undefined;
    if (shadow && done) this.setSlot(object as object, shadow, name, event);
    this.o = -s;
    return done;
  }
  remove(s: number, d: number, object: unknown, oo: number, key: unknown, ko: number): boolean {
    return this.deleted(s, d, object, oo, key, ko, false);
  }
  removeSloppy(s: number, d: number, object: unknown, oo: number, key: unknown, ko: number): boolean {
    return this.deleted(s, d, object, oo, key, ko, true);
  }

  privateRead(s: number, d: number, object: object, oo: number, key: string, value: unknown): unknown {
    const shadow = this.heap.shadow(object);
    this.o = this.log.write(EventKind.Read, s, d, oo, this.slot(shadow, key), this.heap.see(object), value);
    return value;
  }
  privateWrite(
    s: number,
    d: number,
    object: object,
    oo: number,
    key: string,
    value: unknown,
    vo: number,
  ): unknown {
    return this.stored(s, d, object, oo, key, 0, value, vo, false);
  }
  /** `entered` is the count from before the read: when it grew, a getter gave the value. */
  superRead(
    s: number,
    d: number,
    self: object,
    so: number,
    entered: number,
    value: unknown,
    key: PropertyKey,
  ): unknown {
    const from = this.entered === entered ? 0 : this.o;
    const list = this.list([this.heap.idOf(self), this.log.key(key), 0]);
    this.o = this.log.write(EventKind.ReadComputed, s, d, so, from, list, value);
    return value;
  }
  superWrite(
    s: number,
    d: number,
    self: object,
    so: number,
    key: PropertyKey,
    value: unknown,
    vo: number,
  ): unknown {
    return this.stored(s, d, self, so, key, 0, value, vo, false);
  }

  /** The initial value of a class field. */
  field(s: number, d: number, self: object, key: string, value: unknown, vo: number): unknown {
    const id = this.heap.shadow(self).id;
    const event = this.log.write(EventKind.Write, s, d, 0, vo, this.list([id, this.log.key(key), 0]), value);
    this.setSlot(self, this.heap.shadow(self), key, event);
    return value;
  }

  // Literals

  private readonly layouts = new SafeMap<number, Slots>();

  object(s: number, d: number, object: object, dynamic: unknown[]): object {
    const layout = this.sites[s]![3]!.p!;
    const shadow = this.heap.shadow(object);
    if (dynamic.length === 0) {
      let shared = this.layouts.get(s);
      if (!shared) {
        shared = newSlots();
        for (const [key, origin] of layout) if (key !== null && origin !== undefined) shared[key] = origin;
        this.layouts.set(s, shared);
      }
      shadow.shared = shared;
      this.o = this.log.write(EventKind.Create, s, d, 0, 0, this.list([shadow.id, -1]), object);
      return object;
    }
    const named = (shadow.named = newSlots());
    let next = 0;
    for (const [key, origin] of layout) {
      if (key !== null) named[key] = origin ?? (dynamic[next++] as number);
      else {
        const first = dynamic[next++];
        const second = dynamic[next++] as number;
        if (origin === 0) this.copyOrigins(first, second, named);
        else named[first as PropertyKey] = second;
      }
    }
    const pairs: number[] = [];
    for (const key of Reflect.ownKeys(named)) pairs.push(this.log.key(key), named[key]!);
    this.o = this.log.write(
      EventKind.Create,
      s,
      d,
      0,
      0,
      this.list([shadow.id, pairs.length / 2], pairs),
      object,
    );
    return object;
  }

  /** Origins for the properties that a spread copied. */
  copyOrigins(from: unknown, fromOrigin: number, named: Slots, except?: ReadonlySet<PropertyKey>): void {
    if (!isObject(from)) return;
    const shadow = shadowOf(from);
    if (shadow && this.heap.kinds.data[shadow.id] === 9) return;
    for (const key of Object.keys(from)) {
      if (except?.has(key)) continue;
      const origin = shadow ? this.slot(shadow, normal(key)) || shadow.base : 0;
      named[key] = origin || fromOrigin;
    }
  }

  array(s: number, d: number, array: unknown[], dynamic: unknown[]): unknown[] {
    const layout = this.sites[s]![3]!.e!;
    const shadow = this.heap.shadow(array);
    if (dynamic.length === 0) {
      shadow.elements = layout.slice() as (number | undefined)[];
      this.o = this.log.write(EventKind.Create, s, d, 0, 0, this.list([shadow.id, -1]), array);
      return array;
    }
    const elements: (number | undefined)[] = [];
    const ends: number[] = [];
    let next = 0;
    for (const origin of layout) {
      if (origin !== 0) elements.push(origin ?? undefined);
      else {
        const item = dynamic[next++];
        if (typeof item === 'number') elements.push(item);
        else {
          const { origins, end } = item as SpreadValues;
          for (const one of origins) elements.push(one);
          ends.push(end);
        }
      }
    }
    return this.created(s, d, array, elements, ends);
  }

  /** A new array whose elements have known origins. `ends` decided how many there are. */
  private created(
    s: number,
    d: number,
    array: unknown[],
    elements: (number | undefined)[],
    ends: number[],
  ): unknown[] {
    const shadow = this.heap.shadow(array);
    shadow.elements = elements;
    const pairs: number[] = [];
    elements.forEach((origin, i) => pairs.push(-(i + 1), origin ?? 0));
    for (let i = 0; i < ends.length; i++) pairs.push(ends[i]!);
    this.o = this.log.write(
      EventKind.Create,
      s,
      d,
      0,
      ends.length,
      this.list([shadow.id, elements.length], pairs),
      array,
    );
    return array;
  }

  // Destructuring

  coercible(s: number, d: number, value: unknown, origin: number): void {
    if (value !== null && value !== undefined) return;
    const { t: text, v: key } = this.sites[s]![3]!;
    const shown = text || (value === null ? 'object null' : 'undefined');
    const what = key === undefined ? `'${shown}'` : `property '${String(key)}' of '${shown}'`;
    const error = new TypeError(`Cannot destructure ${what} as it is ${String(value)}.`);
    this.throws(s, d, error, origin, 0);
    throw error;
  }

  restProperties(s: number, d: number, object: object, oo: number, taken: PropertyKey[]): object {
    const excluded = new Set(taken.map((key) => (typeof key === 'number' ? String(key) : key)));
    const source = Object(object) as Loose;
    const rest: Loose = {};
    for (const key of Reflect.ownKeys(source)) {
      if (excluded.has(key)) continue;
      const descriptor = Reflect.getOwnPropertyDescriptor(source, key);
      if (!descriptor?.enumerable) continue;
      Object.defineProperty(rest, key, {
        value: source[key],
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }
    const named = newSlots();
    this.copyOrigins(source, oo, named, excluded);
    return this.madeObject(s, d, rest, named, oo);
  }

  /** A new object whose properties have known origins. `from` is what it was made from. */
  madeObject(s: number, d: number, object: object, named: Slots, from: number): object {
    const shadow = this.heap.shadow(object);
    shadow.named = named;
    const pairs: number[] = [];
    for (const key of Reflect.ownKeys(named)) pairs.push(this.log.key(key), named[key]!);
    this.o = this.log.write(
      EventKind.Create,
      s,
      d,
      from,
      0,
      this.list([shadow.id, pairs.length / 2], pairs),
      object,
    );
    return object;
  }
}

/** The values of a spread, collected before they are used. */
export interface SpreadValues {
  values: unknown[];
  origins: (number | undefined)[];
  end: number;
}
