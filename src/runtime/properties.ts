import { types } from 'node:util';
import { NO_TEXT } from '../instrument/sites.js';
import { AssignmentEffect, ChangeReason, EventKind, ObjectKind } from '../trace/kinds.js';
import { isObject, NO_TRIGGER } from './core.js';
import { nameKey, RECORDER_CODE, withRoom } from './messages.js';
import { env, NEVER_MOVED, newSlots, type Shadow, shadowOf } from './heap.js';
import { positionIn } from './log.js';
import { Operations } from './operations.js';
import { hasText, isAtStart, List } from './safe.js';
import { Origins } from './shadow.js';

const { floor } = Math;
const { is: objectIs } = Object;
const { ownKeys } = Reflect;

const { getPrototypeOf, getOwnPropertyDescriptor, hasOwn, isExtensible } = Object;
const { isArray } = Array;

export type Loose = Record<PropertyKey, unknown>;

/** What an assignment has done to the property. */
function effectOf(object: object, key: PropertyKey, value: unknown): AssignmentEffect {
  const descriptor = getOwnPropertyDescriptor(object, key);
  if (descriptor && hasOwn(descriptor, 'value')) {
    if (objectIs(descriptor.value, value)) return AssignmentEffect.Stored;
    // `process.env`, typed arrays and the length of arrays convert what they get; other properties keep their value or take it.
    const converts =
      key === 'length'
        ? isArray(object)
        : object === env || (types.isTypedArray(object) && isIndex(normal(key)));
    return converts && descriptor.writable ? AssignmentEffect.Converted : AssignmentEffect.Ignored;
  }
  for (let at: object | null = object; at !== null; at = getPrototypeOf(at) as object | null) {
    if (types.isProxy(at)) return AssignmentEffect.Proxy;
    const found = getOwnPropertyDescriptor(at, key);
    if (found)
      return !hasOwn(found, 'value') && found.set ? AssignmentEffect.Setter : AssignmentEffect.Ignored;
  }
  return AssignmentEffect.Ignored;
}

/** Whether an object can get a field. That of a private name does not depend on this. */
function canDefine(object: object, key: PropertyKey): boolean {
  if (types.isProxy(object) || (typeof key === 'string' && isAtStart(key, '#') && hasText(key, NO_TEXT)))
    return true;
  const descriptor = getOwnPropertyDescriptor(object, key);
  return descriptor ? descriptor.configurable === true : isExtensible(object);
}

/** Assignments of code without "use strict" fail silently, so they have to run in such code. */
const assignSloppily = new Function('o', 'k', 'v', `o[k]=v${RECORDER_CODE}`) as (
  o: unknown,
  k: PropertyKey,
  v: unknown,
) => void;
const deleteSloppily = new Function('o', 'k', `return delete o[k]${RECORDER_CODE}`) as (
  o: unknown,
  k: PropertyKey,
) => boolean;

const isIndex = (key: PropertyKey): key is number =>
  typeof key === 'number' && key >= 0 && key < 0xffffffff && floor(key) === key;

/** Array positions as numbers, also when they are written as strings. */
function normal(key: PropertyKey): PropertyKey {
  if (typeof key !== 'string') return key;
  const position = positionIn(key);
  return position >= 0 ? position : key;
}

/** Property access. The origin of every property value is kept beside the object, in its shadow. */
export class Properties extends Operations {
  constructor(maxChunks: number) {
    super(maxChunks);
    this.heap.compare.originOf = (shadow, key) => this.slot(shadow, key);
    this.heap.onChange = (object, shadow, key) => this.changedOutside(object, shadow, key);
  }

  /** Origin of an own property as far as it is known. It always gave exactly the value of the property. */
  slot(shadow: Shadow, key: PropertyKey): number {
    if (shadow.elements !== null && isIndex(key)) return shadow.elements.get(key);
    return shadow.named?.[key] ?? shadow.shared?.[key] ?? 0;
  }

  /** Notes a change of a property. */
  setSlot(object: object, shadow: Shadow, key: PropertyKey, origin: number): void {
    if (isArray(object)) {
      const position = normal(key);
      if (isIndex(position)) {
        this.elementsOf(object, shadow).set(position, origin);
        this.resized(object, shadow);
        return;
      }
      if (key === 'length') {
        this.elementsOf(object, shadow).resize(object.length);
        this.resized(object, shadow);
      }
    }
    this.replaceSlot(shadow, shadow.elements === null ? key : normal(key), origin);
  }

  /** Another origin for a property that stays the same. */
  private replaceSlot(shadow: Shadow, key: PropertyKey, origin: number): void {
    if (shadow.elements !== null && isIndex(key)) shadow.elements.set(key, origin);
    else (shadow.named ??= newSlots())[key] = origin;
  }

  /** Origins of the first elements of an `arguments` object. */
  elementOrigins(list: IArguments, count: number): number[] {
    const shadow = this.heap.shadow(list);
    const origins = new List<number>();
    for (let i = 0; i < count; i++) origins[i] = this.slot(shadow, i);
    return origins;
  }

  /** Whether a parameter still is the same variable as its element of `arguments`. */
  private isShared(list: IArguments, position: number): boolean {
    const descriptor = getOwnPropertyDescriptor(list, position);
    return !!descriptor && descriptor.writable === true;
  }

  /** The origin of a parameter that got its value through `arguments`, or 0 when it did not. */
  sharedOrigin(list: IArguments, position: number, own: number, known: number): number {
    const shadow = this.heap.shadow(list);
    const origin = this.slot(shadow, position);
    if (origin === known && this.fits(own, list[position])) return 0;
    if (!this.isShared(list, position)) return 0;
    if (origin === known || !this.fits(origin, list[position])) this.changedOutside(list, shadow, position);
    return this.slot(shadow, position);
  }

  /** Notes that a parameter was assigned. Returns whether `arguments` has the new value, too. */
  setShared(list: IArguments, position: number, origin: number): boolean {
    if (!this.isShared(list, position)) return false;
    const shadow = this.heap.shadow(list);
    this.setSlot(list, shadow, position, origin);
    this.heap.describeAgain(list, shadow);
    return true;
  }

  /** Origins of array elements, for a change. Elements without one come from `base`. */
  elementsOf(array: unknown[], shadow: Shadow): Origins {
    if (shadow.elements === null) {
      shadow.elements = new Origins();
      shadow.elements.resize(array.length);
    }
    return shadow.elements;
  }

  /** Call this after every change of an array that can change its length. */
  resized(array: unknown[], shadow: Shadow): void {
    if (shadow.size !== array.length && shadow.named !== null) shadow.named.length = 0;
    shadow.size = array.length;
  }

  /** An object that recorded code stores in one that unrecorded code has can be reached by that code too. */
  shares(shadow: Shadow, value: unknown): void {
    if (shadow.isReleased && isObject(value)) this.heap.release(value, shadow.handedTo, shadow.isKept);
  }

  /** The builtin that has just returned, while its effects are looked for. */
  protected changedBy = 0;

  /** Writes down that unrecorded code gave a property another value. It is noticed later than it happened. */
  private changedOutside(object: object, shadow: Shadow, key: unknown): void {
    const isShared = shadow.memory !== null && shadow.memory.isShared;
    const reason =
      this.changedBy !== 0 ? ChangeReason.Builtin : isShared ? ChangeReason.Memory : ChangeReason.Unknown;
    const by = this.changedBy || this.heap.giverOf(object, shadow);
    const site = by > 0 ? this.log.siteOf(by) : 0;
    const { entries } = shadow;
    if (entries !== null && (types.isMap(object) || types.isSet(object))) {
      const value = types.isMap(object) ? object.get(key) : key;
      const keyOrigin = this.carried(entries.get(key)?.key ?? 0, key, site, by, by);
      const before = entries.get(key)?.value ?? 0;
      const list = this.list([shadow.id, 0, keyOrigin, reason]);
      entries.set(key, {
        key: keyOrigin,
        value: this.heap.changed(
          shadow,
          this.log.write(EventKind.Foreign, site, by, by, before, list, value),
        ),
      });
      shadow.size = object.size;
      return;
    }
    const name = key as PropertyKey;
    const descriptor = getOwnPropertyDescriptor(object, name);
    if (!descriptor || !hasOwn(descriptor, 'value')) {
      // A getter that somebody has defined: what it gives is told when it runs.
      this.replaceSlot(shadow, normal(name), 0);
      return;
    }
    const value = descriptor.value as unknown;
    const list = this.list([shadow.id, this.log.key(name), 0, reason]);
    const event = this.log.write(EventKind.Foreign, site, by, by, this.slot(shadow, name), list, value);
    this.setSlot(object, shadow, name, this.heap.changed(shadow, event));
  }

  /** Origin of a property value that was just read from `object`, also when a prototype provides it. */
  private find(object: object, key: PropertyKey, value: unknown, s: number, d: number): number {
    const shadow = shadowOf(object);
    if (!shadow || this.heap.kindOf(shadow) === ObjectKind.Proxy) return 0;
    const position = shadow.elements === null ? key : normal(key);
    const own = this.slot(shadow, position);
    if (own !== 0 && this.fits(own, value)) return own;
    if (hasOwn(object, key)) {
      if (own !== 0) return this.partOf(object, shadow, key, value, 0, s, d);
      if (value === undefined) return this.found(shadow, key, value, s, d);
      if (key === 'length' && this.isResized(shadow, value)) return 0;
      return this.inherit(shadow.base, value);
    }
    for (
      let at = getPrototypeOf(object) as object | null;
      at !== null && !types.isProxy(at);
      at = getPrototypeOf(at) as object | null
    ) {
      const above = shadowOf(at);
      if (!hasOwn(at, key)) continue;
      const inherited = above ? this.slot(above, key) : 0;
      if (inherited !== 0 && this.fits(inherited, value)) return inherited;
      return value === undefined ? this.found(shadow, key, value, s, d) : 0;
    }
    return 0;
  }

  /** A property that exists and is undefined. A read without any origin means that there is no such property. */
  private found(shadow: Shadow, key: PropertyKey, value: undefined, s: number, d: number): number {
    const list = this.list([shadow.id, this.log.key(key), 0, 0]);
    return this.log.write(EventKind.Part, s, d, shadow.base, 0, list, value);
  }

  /** Whether an array has changed its length since it was last described. */
  private isResized(shadow: Shadow, length: unknown): boolean {
    return shadow.movedFrom !== NEVER_MOVED || this.heap.sizes.data[shadow.description] !== length;
  }

  /**
   * An origin that gave exactly `value`, which is what a property holds. Where the property has none, for example in
   * an object that a builtin made, an event of its own says that the value was taken out of `container`.
   */
  partOf(
    object: object,
    shadow: Shadow,
    key: PropertyKey,
    value: unknown,
    container: number,
    s: number,
    d: number,
  ): number {
    const position = shadow.elements === null ? key : normal(key);
    const own = this.slot(shadow, position);
    if (own !== 0 && this.recalls(own, value)) return own;
    const descriptor = getOwnPropertyDescriptor(object, key);
    // What a getter gives is not kept in the property.
    if (!descriptor || !hasOwn(descriptor, 'value')) return this.carried(0, value, s, d, container);
    const from = own > 0 && this.fits(own, value) ? own : shadow.base || container;
    if (from > 0) this.inherit(from, value);
    const list = this.list([shadow.id, this.log.key(key), 0, 0]);
    const isChanged = own !== 0 && shadow.isReleased && !this.fits(own, value);
    const part = isChanged
      ? this.heap.changed(
          shadow,
          this.log.write(EventKind.Foreign, s, d, this.heap.giverOf(object, shadow), own, list, value),
        )
      : this.log.write(EventKind.Part, s, d, from, 0, list, value);
    if (!isArray(object) || shadow.elements !== null || !isIndex(position)) {
      this.replaceSlot(shadow, position, part);
    } else this.elementsOf(object, shadow).set(position, part);
    return part;
  }

  /** The parts of an object that unrecorded code made come from the same call as the object. */
  inherit(base: number, value: unknown): number {
    if (base !== 0 && isObject(value)) {
      const part = this.heap.shadow(value);
      if (!part.base && !part.elements && !part.named && !part.shared && !part.entries) part.base = base;
    }
    return base;
  }

  private notReadable(s: number, d: number, object: unknown, origin: number, key: PropertyKey): never {
    try {
      return withRoom(() => (object as Loose)[key]) as never;
    } catch (error) {
      nameKey(error, object, key);
      this.throws(s, d, error, origin, 0);
      throw error;
    }
  }

  get(s: number, d: number, object: unknown, oo: number, key: string): unknown {
    if (object === null || object === undefined) return this.notReadable(s, d, object, oo, key);
    const id = isObject(object) ? this.heap.see(object) : 0;
    const { entered } = this;
    this.trigger = d;
    const value = (object as Loose)[key];
    this.trigger = NO_TRIGGER;
    const from =
      this.entered !== entered ? this.o : isObject(object) ? this.find(object, key, value, s, d) : 0;
    this.o = this.log.write(EventKind.Read, s, d, oo, from, id, value);
    return value;
  }

  /** Reads a method that is about to be called. A method from a class needs no event of its own. */
  method(s: number, d: number, object: unknown, oo: number, key: string): unknown {
    if (object === null || object === undefined) return this.notReadable(s, d, object, oo, key);
    const { entered } = this;
    this.trigger = d;
    const value = (object as Loose)[key];
    this.trigger = NO_TRIGGER;
    if (typeof value === 'function' && this.entered === entered) {
      const shadow = isObject(object) ? shadowOf(object) : undefined;
      if (!shadow || (this.slot(shadow, key) === 0 && this.siteOf(value) < 0)) {
        this.o = -s;
        return value;
      }
    }
    const id = isObject(object) ? this.heap.see(object) : 0;
    const from =
      this.entered !== entered ? this.o : isObject(object) ? this.find(object, key, value, s, d) : 0;
    this.o = this.log.write(EventKind.Read, s, d, oo, from, id, value);
    return value;
  }

  at(s: number, d: number, object: unknown, oo: number, key: unknown, ko: number): unknown {
    if (object === null || object === undefined) {
      return this.notReadable(s, d, object, oo, key as PropertyKey);
    }
    const name = isObject(key) ? this.key(key) : (key as PropertyKey);
    const id = isObject(object) ? this.heap.see(object) : 0;
    const { entered } = this;
    this.trigger = d;
    const value = (object as Loose)[name];
    this.trigger = NO_TRIGGER;
    const from =
      this.entered !== entered ? this.o : isObject(object) ? this.find(object, name, value, s, d) : 0;
    const list = this.list([id, this.log.key(typeof name === 'object' ? String(name) : name), ko]);
    this.o = this.log.write(EventKind.ReadComputed, s, d, oo, from, list, value);
    return value;
  }

  /** The conversion of a computed key to a property key, which must happen only once. */
  key(key: unknown): PropertyKey {
    if (typeof key === 'number' || typeof key === 'string' || typeof key === 'symbol') return key;
    return ownKeys({ [key as string]: 0 })[0]!;
  }

  keyOf(object: unknown, key: unknown): unknown {
    return object === null || object === undefined ? key : this.key(key);
  }

  /** Notes an assignment that has run, by what the property holds now. */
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
    const id = isObject(object) ? this.heap.idOf(object) : 0;
    const shadow = isObject(object) ? this.heap.shadow(object) : null;
    const effect =
      shadow === null
        ? AssignmentEffect.Ignored
        : this.heap.kindOf(shadow) === ObjectKind.Proxy
          ? AssignmentEffect.Proxy
          : ranSetter
            ? AssignmentEffect.Setter
            : effectOf(object as object, key, value);
    if (effect === AssignmentEffect.Stored || effect === AssignmentEffect.Converted) {
      const held = effect === AssignmentEffect.Stored ? value : (object as Loose)[key];
      const event = this.log.write(
        EventKind.Write,
        s,
        d,
        oo,
        vo,
        this.list([id, this.log.key(key), ko]),
        held,
      );
      this.setSlot(object as object, shadow!, key, this.heap.changed(shadow!, event));
      if (shadow!.memory?.isShared) this.heap.epoch++;
      this.shares(shadow!, value);
      this.o = effect === AssignmentEffect.Stored ? event : vo;
      return value;
    }
    if (effect !== AssignmentEffect.Ignored) this.heap.epoch++;
    const list = this.list([id, this.log.key(key), ko, effect]);
    this.log.write(EventKind.Attempt, s, d, oo, vo, list, value);
    this.o = vo;
    return value;
  }

  /** Describes an object before it changes. */
  protected look(object: object, origin: number): void {
    // `this` in a constructor that is running: its call has no result yet that would tell who made it.
    if (origin !== 0 && origin === this.current) this.heap.shadow(object).isMade = true;
    this.heap.see(object);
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
    if (isObject(object)) this.look(object, oo);
    // A setter takes the origin of its argument from here.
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
      this.trigger = NO_TRIGGER;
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
    if (isObject(object)) this.heap.see(object);
    // Exports cannot be deleted, and asking for one that has no value yet is an error.
    const canDelete = isObject(object) && !this.isProxy(object) && !types.isModuleNamespaceObject(object);
    const existed = canDelete && hasOwn(object, name);
    const done = sloppy ? deleteSloppily(object, name) : delete (object as Loose)[name];
    if (isObject(object) && done && existed) {
      const shadow = this.heap.shadow(object);
      const list = this.list([shadow.id, this.log.key(name), ko]);
      // The value of the event is what a later read of the property finds.
      const event = this.log.write(EventKind.Delete, s, d, oo, 0, list, undefined);
      this.setSlot(object, shadow, name, this.heap.changed(shadow, event));
    } else if (isObject(object) && this.isProxy(object)) {
      this.heap.epoch++;
      const shadow = this.heap.shadow(object);
      const list = this.list([shadow.id, this.log.key(name), ko]);
      this.heap.changed(shadow, this.log.write(EventKind.Delete, s, d, oo, 0, list, undefined));
    }
    this.o = -s;
    return done;
  }

  isProxy(object: object): boolean {
    const shadow = shadowOf(object);
    return shadow?.description ? this.heap.kindOf(shadow) === ObjectKind.Proxy : types.isProxy(object);
  }
  remove(s: number, d: number, object: unknown, oo: number, key: unknown, ko: number): boolean {
    return this.deleted(s, d, object, oo, key, ko, false);
  }
  removeSloppy(s: number, d: number, object: unknown, oo: number, key: unknown, ko: number): boolean {
    return this.deleted(s, d, object, oo, key, ko, true);
  }

  privateRead(s: number, d: number, object: object, oo: number, key: string, value: unknown): unknown {
    const shadow = this.heap.shadow(object);
    const id = this.heap.see(object);
    const from = this.slot(shadow, key) || (value === undefined ? this.found(shadow, key, value, s, d) : 0);
    this.o = this.log.write(EventKind.Read, s, d, oo, from, id, value);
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
    this.look(object, oo);
    const shadow = this.heap.shadow(object);
    const list = this.list([shadow.id, this.log.key(key), 0]);
    this.o = this.heap.changed(shadow, this.log.write(EventKind.Write, s, d, oo, vo, list, value));
    (shadow.named ??= newSlots())[key] = this.o;
    return value;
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
    const shadow = this.heap.shadow(self);
    // The object itself can have a property of that name, so nothing is said about a missing one.
    const absent = value === undefined ? this.found(shadow, key, value, s, d) : 0;
    const from = this.entered === entered ? absent : this.o;
    const list = this.list([shadow.id, this.log.key(key), 0]);
    this.o = this.log.write(EventKind.ReadComputed, s, d, so, from, list, value);
    return value;
  }
  /** Before `super[key] = value`: the origin for a setter of the class above. */
  superValue(d: number, value: unknown, vo: number): unknown {
    this.superEntered = this.entered;
    this.trigger = d;
    this.setterOrigin = vo;
    this.setterValue = value;
    return value;
  }
  private superEntered = 0;

  superWrite(
    s: number,
    d: number,
    self: object,
    so: number,
    key: PropertyKey,
    value: unknown,
    vo: number,
  ): unknown {
    this.trigger = NO_TRIGGER;
    this.setterValue = undefined;
    this.setterOrigin = 0;
    return this.stored(s, d, self, so, key, 0, value, vo, this.entered !== this.superEntered);
  }

  /** The initial value of a class field. */
  field(s: number, d: number, self: object, key: PropertyKey, value: unknown, vo: number): unknown {
    // The engine throws right after this.
    if (!canDefine(self, key)) return value;
    this.heap.see(self);
    const shadow = this.heap.shadow(self);
    const list = this.list([shadow.id, this.log.key(key), 0]);
    const event = this.log.write(EventKind.Write, s, d, 0, vo, list, value);
    this.setSlot(self, shadow, key, this.heap.changed(shadow, event));
    this.shares(shadow, value);
    return value;
  }
}
