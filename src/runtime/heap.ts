import { Module } from 'node:module';
import { types } from 'node:util';
import { FUNCTION_MARK } from '../instrument/sites.js';
import { ASYNC_GENERATOR, GENERATOR, ObjectKind, Tag } from '../trace/kinds.js';
import { Log } from './log.js';
import {
  eachEntry,
  isArray,
  isObject,
  List,
  listedKeys,
  listOf,
  partOfText,
  placeOfText,
  SafeMap,
  SafeWeakMap,
  sparsePositions,
  valueIn,
} from './safe.js';
import { Comparison } from './compare.js';
import { attach, NEVER_MOVED, Shadow, shadowOf } from './shadow.js';

export {
  type Cell,
  cellOf,
  CellState,
  close,
  type EntryOrigins,
  NEVER_MOVED,
  newCell,
  newSlots,
  Origins,
  promiseCellOf,
  type Shadow,
  shadowOf,
  type Slots,
  sourceOf,
  StepCell,
} from './shadow.js';

const { getPrototypeOf, getOwnPropertyDescriptor, getOwnPropertySymbols, hasOwn, keys: textKeys } = Object;
const { isView } = ArrayBuffer;
const { min } = Math;
const { apply } = Reflect;
const { set: copyInto } = getPrototypeOf(Int32Array.prototype) as Int32Array;

// Importing `node:process` would open the standard input of the program.
export const env = (globalThis.process as NodeJS.Process | undefined)?.env;

class Column<T extends Int32Array | Uint32Array | Uint8Array | Float64Array> {
  data: T;
  constructor(
    private readonly kind: new (length: number) => T,
    length: number,
  ) {
    this.data = new kind(length);
  }
  put(index: number, value: number): void {
    if (index >= this.data.length) {
      const larger = new this.kind(this.data.length * 2);
      apply(copyInto, larger, [this.data]);
      this.data = larger;
    }
    this.data[index] = value;
  }
}

export const DESCRIBED_PROPERTIES = 100;
const MOST_DESCRIBED_VALUES = 24_000_000;
/** Objects inside of an object are described together with it, because an answer shows them. */
const DESCRIBED_LEVELS = 2;
/** Objects inside of an object that are compared again with it. An answer has no room for more of them. */
const MOST_REFRESHED = 24;
/** Calls of unrecorded code whose objects are searched for one that has changed, and how many objects at most. */
const REMEMBERED_CALLS = 8;
const MOST_SEARCHED = 300;
const toStringOfFunction = Function.prototype.toString;

/**
 * What objects looked like at certain moments. The first description is made before the first change, and recorded
 * changes are events. An object that unrecorded code can reach is compared again whenever such code may have run.
 */
export class Heap {
  /** Per description: the object and the first event after it. */
  readonly objects = new Column(Int32Array, 1024);
  readonly moments = new Column(Int32Array, 1024);
  /** Per description: kind, string id of the class name, and where its properties start in the property columns. */
  readonly kinds = new Column(Uint8Array, 1024);
  readonly classNames = new Column(Int32Array, 1024);
  readonly starts = new Column(Int32Array, 1024);
  /** Number of described properties; -1 when the contents were left out. */
  readonly counts = new Column(Int32Array, 1024);
  /** The first event that changed the object after the description; 0 when there is none. */
  readonly changes = new Column(Int32Array, 1024);
  /** Number of elements or properties, which may be larger than the number of described ones. An array can have 2 ** 32 - 1. */
  readonly sizes = new Column(Uint32Array, 1024);
  readonly keys = new Column(Int32Array, 4096);
  readonly tags = new Column(Uint8Array, 4096);
  readonly values = new Column(Float64Array, 4096);
  /** Calls that gave an object, and the last events before they did. */
  readonly calls = new Column(Int32Array, 1024);
  readonly ends = new Column(Int32Array, 1024);
  results = 0;
  /** Set while the result of a call is looked at: what is seen then belongs to the events before. */
  isAfterCall = false;
  count = 0;
  descriptions = 0;
  properties = 0;
  /** Goes up whenever unrecorded code may have run. */
  epoch = 1;
  readonly log: Log;
  readonly compare: Comparison;
  /** Set by the recorder: notes that unrecorded code has changed a property or the entry with a key. */
  onChange: (object: object, shadow: Shadow, key: unknown) => void = () => {};
  /** Some code of the program itself is not recorded, so every object may change unseen. */
  isMistrusted = false;
  private readonly classNameOf = new SafeWeakMap<object, number>();

  constructor(maxChunks: number) {
    this.log = new Log(this, maxChunks);
    this.compare = new Comparison(this);
  }

  shadow(object: object): Shadow {
    const known = shadowOf(object);
    if (known) return known;
    const shadow = new Shadow(++this.count);
    attach(object, shadow);
    return shadow;
  }

  idOf(object: object): number {
    return shadowOf(object)?.id ?? 0;
  }

  /** The time of a description: twice the id of the event that follows, or one more than for the last event. */
  private now(): number {
    const { nextId } = this.log;
    return this.isAfterCall ? 2 * nextId - 1 : 2 * nextId;
  }

  /** Notes that a call gave an object only after other events. */
  finished(call: number): void {
    const last = this.log.nextId - 1;
    if (last === call) return;
    this.calls.put(this.results, call);
    this.ends.put(this.results++, last);
  }

  /** The id of an object that is the value of an event. Its present state is known from now on. */
  see(object: object): number {
    const shadow = this.shadow(object);
    if (shadow.description === 0 || shadow.isBrief || this.isOutdated(shadow)) {
      // Nobody noticed how it was made, so unrecorded code may have it as well.
      if (shadow.description === 0 && !shadow.isReleased && !isMadeByProgram(shadow))
        this.release(object, 0, true);
      this.describe(object, shadow, 0);
    } else {
      const isKnown = shadow.epoch === this.epoch;
      if (!isKnown || shadow.level > 0) this.refresh(object, shadow, 0);
      if (isKnown && !shadow.isDeep) this.deepen(object, shadow);
    }
    return shadow.id;
  }

  /** Notes that an event has changed the object. Every event that `Objects` applies to a description is noted. */
  changed(shadow: Shadow, event: number): number {
    const { data } = this.changes;
    if (data[shadow.description] === 0) data[shadow.description] = event;
    return event;
  }

  /** For a change that has no event of its own. */
  describeAgain(object: object, shadow: Shadow): void {
    if (shadow.description !== 0) this.describe(object, shadow, 0);
  }

  /** Whether the event of a change after the description was dropped, so that it has to be made again. */
  private isOutdated(shadow: Shadow): boolean {
    const event = this.changes.data[shadow.description]!;
    return event !== 0 && event < this.log.firstId;
  }

  /** Whether something else than recorded assignments and builtins could have changed the object. */
  private canHaveChanged(shadow: Shadow): boolean {
    return shadow.isReleased || this.isMistrusted || (shadow.memory !== null && shadow.memory.isShared);
  }

  /** Whether the object was looked at, at this level or a higher one, since unrecorded code has run. */
  private isFresh(shadow: Shadow, level: number): boolean {
    return shadow.epoch === this.epoch && shadow.level <= level;
  }

  /** An object that was only described as a part of another one is now looked at itself. */
  private deepen(object: object, shadow: Shadow): void {
    shadow.isDeep = true;
    forEachContent(object, DESCRIBED_PROPERTIES, (part) => {
      const known = this.shadow(part);
      if (known.description !== 0 && !known.isBrief) return;
      if (shadow.isReleased && !known.isReleased) this.release(part, shadow.handedTo, shadow.isKept);
      this.describe(part, known, 1);
    });
  }

  /** Looks for changes by unrecorded code, also in the objects inside that an answer shows. */
  private refresh(object: object, shadow: Shadow, level: number): void {
    if (this.isOutdated(shadow)) {
      this.describe(object, shadow, level);
      return;
    }
    const isKnown = shadow.epoch === this.epoch;
    shadow.epoch = this.epoch;
    shadow.level = level;
    const kind = this.kinds.data[shadow.description] as ObjectKind;
    if (shadow.isBrief) {
      if (kind === ObjectKind.Array && sizeOf(object, kind) !== shadow.size)
        this.describe(object, shadow, level);
      return;
    }
    const inside: object[] = new List();
    const isCompared = !isKnown && this.canHaveChanged(shadow);
    const changed = isCompared ? this.compare.changes(object, shadow, kind, inside) : null;
    if (changed !== null) {
      // A brief description would hide the next change until the program looks at the object itself.
      this.describe(object, shadow, min(level, DESCRIBED_LEVELS - 1));
      for (let i = 0; i < changed.length; i++) this.onChange(object, shadow, changed[i]);
    }
    if (level === DESCRIBED_LEVELS || (kind === ObjectKind.Object && isModule(object))) return;
    if (!isCompared || !isComparedCompletely(kind))
      forEachContent(object, DESCRIBED_PROPERTIES, (part) => (inside[inside.length] = part));
    for (let i = 0; i < inside.length && i < MOST_REFRESHED; i++) {
      const part = inside[i]!;
      const known = this.shadow(part);
      if (known.description === 0 || (known.isBrief && level + 1 < DESCRIBED_LEVELS)) {
        if (shadow.isReleased && !known.isReleased) this.release(part, shadow.handedTo, shadow.isKept);
        this.describe(part, known, level + 1);
      } else if (!this.isFresh(known, level + 1)) this.refresh(part, known, level + 1);
    }
  }

  kindOf(shadow: Shadow): ObjectKind | undefined {
    return shadow.description ? (this.kinds.data[shadow.description] as ObjectKind) : undefined;
  }

  /**
   * Unrecorded code got the object, and with it everything inside: from now on it can change unseen. `isKept`
   * tells that this code may hold on to it.
   */
  release(object: object, by: number, isKept: boolean): void {
    const list = new List<object>();
    list[0] = object;
    for (let count = 1; count > 0;) {
      const next = list[--count]!;
      const shadow = this.shadow(next);
      // What keeps an object can still change it when a builtin that also had it has long returned.
      if (by && (isKept || !shadow.isKept)) shadow.handedTo = by;
      if (shadow.isReleased && (shadow.isKept || !isKept)) continue;
      shadow.isReleased = true;
      shadow.isKept ||= isKept;
      forEachContent(next, Infinity, (value) => {
        const known = shadowOf(value);
        if (!known?.isReleased || (isKept && !known.isKept)) list[count++] = value;
        else if (by && (isKept || !known.isKept)) known.handedTo = by;
      });
    }
  }

  /** The last calls that gave objects to code which may keep them, in the order of `handovers % REMEMBERED_CALLS`. */
  private readonly given: { by: number; objects: object[] }[] = new List();
  private handovers = 0;

  /** `release` stops at objects that such code already has, so what is inside them is only looked for on demand. */
  handOver(objects: object[], by: number): void {
    for (let i = 0; i < objects.length; i++) this.release(objects[i]!, by, true);
    if (objects.length) this.given[this.handovers++ % REMEMBERED_CALLS] = { by, objects };
  }

  /** The last call known to have given an object, or one that holds it, to unrecorded code. */
  giverOf(object: object, shadow: Shadow): number {
    const known = shadow.searched;
    shadow.searched = this.handovers;
    for (let i = this.handovers; i > known && i > this.handovers - REMEMBERED_CALLS; i--) {
      const { by, objects } = this.given[(i - 1) % REMEMBERED_CALLS]!;
      if (by <= shadow.handedTo) break;
      if (holds(objects, object)) return (shadow.handedTo = by);
    }
    return shadow.handedTo;
  }

  // Descriptions

  private describe(object: object, shadow: Shadow, level: number): void {
    const kind = kindOf(object);
    const index = ++this.descriptions;
    const isSmall = kind === ObjectKind.Date || kind === ObjectKind.RegExp;
    const isBrief = (level >= DESCRIBED_LEVELS && !isSmall) || this.properties >= MOST_DESCRIBED_VALUES;
    this.objects.put(index, shadow.id);
    this.changes.put(index, 0);
    this.moments.put(index, this.now());
    this.kinds.put(index, kind);
    this.classNames.put(index, this.classNameFor(object, kind));
    const start = this.properties;
    this.starts.put(index, start);
    if (isView(object)) this.findMemory(object, shadow);
    const inside: object[] = new List();
    if (!isBrief) this.describeContents(object, kind, inside);
    this.counts.put(index, isBrief ? -1 : this.properties - start);
    shadow.size = sizeOf(object, kind);
    this.sizes.put(index, shadow.size);
    shadow.description = index;
    shadow.isBrief = isBrief;
    shadow.movedFrom = NEVER_MOVED;
    shadow.isDeep = level === 0;
    shadow.epoch = this.epoch;
    shadow.level = level;
    for (let i = 0; i < inside.length; i++) {
      const part = inside[i]!;
      const known = this.shadow(part);
      const isUsable = known.description !== 0 && !this.isOutdated(known);
      if (isUsable && !(known.isBrief && level + 1 < DESCRIBED_LEVELS)) {
        if (!this.isFresh(known, level + 1)) this.refresh(part, known, level + 1);
        continue;
      }
      if (shadow.isReleased && !known.isReleased) this.release(part, 0, shadow.isKept);
      this.describe(part, known, level + 1);
    }
  }

  /** Several arrays of bytes can look at the same memory, so that a change of one is a change of all. */
  private findMemory(view: ArrayBufferView, shadow: Shadow): void {
    const memory = this.shadow(view.buffer);
    shadow.memory = memory;
    if (memory.owner === 0) memory.owner = shadow.id;
    else if (memory.owner !== shadow.id) memory.isShared = true;
  }

  private describeContents(object: object, kind: ObjectKind, inside: object[]): void {
    switch (kind) {
      case ObjectKind.Map:
      case ObjectKind.Set:
        eachEntry(object, kind === ObjectKind.Map, DESCRIBED_PROPERTIES, (key, value) => {
          this.property(this.log.entryKey(key), key, inside);
          if (kind === ObjectKind.Map) this.property(0, value, inside);
        });
        return;
      case ObjectKind.Array:
        this.describeElements(object as unknown[], inside);
        return;
      case ObjectKind.Date:
        this.property(this.log.string('time'), apply(dateTime, object, []), inside);
        return;
      case ObjectKind.RegExp:
        this.property(this.log.string('source'), regExpText(object as RegExp), inside);
        this.property(this.log.string('lastIndex'), (object as RegExp).lastIndex, inside);
        return;
      case ObjectKind.Error: {
        const message = getOwnPropertyDescriptor(object, 'message');
        if (message && hasOwn(message, 'value'))
          this.property(this.log.string('message'), message.value, inside);
        break;
      }
      case ObjectKind.Object:
        break;
      default:
        // Functions are shown by name, and looking into a proxy would run the traps of the program.
        return;
    }
    const names = describedKeys(object);
    const shown = min(names.length, DESCRIBED_PROPERTIES);
    for (let i = 0; i < shown; i++) this.own(object, names[i]!, this.log.key(names[i]!), inside);
  }

  private describeElements(array: unknown[], inside: object[]): void {
    const shown = min(array.length, DESCRIBED_PROPERTIES);
    for (let i = 0; i < shown; i++) this.own(array, i, -(i + 1), inside);
  }

  private own(object: object, name: PropertyKey, key: number, inside: object[]): void {
    const descriptor = getOwnPropertyDescriptor(object, name);
    if (!descriptor) return;
    if (hasOwn(descriptor, 'value')) this.property(key, descriptor.value, inside);
    else {
      this.log.tag = Tag.Getter;
      this.log.payload = 0;
      this.store(key);
    }
  }

  private property(key: number, value: unknown, inside: object[]): void {
    this.encodeInside(value);
    if (isObject(value)) inside[inside.length] = value;
    this.store(key);
  }

  private store(key: number): void {
    const i = this.properties++;
    this.keys.put(i, key);
    this.tags.put(i, this.log.tag);
    this.values.put(i, this.log.payload);
  }

  /** Encodes a value without looking into it when it is an object. */
  encodeInside(value: unknown): void {
    const { log } = this;
    if (isObject(value)) {
      const { id } = this.shadow(value);
      log.payload = id;
      log.tag = Tag.Object;
    } else log.encode(value);
  }

  private classNameFor(object: object, kind: ObjectKind): number {
    // Looking at the prototype of a proxy would run a trap.
    if (kind === ObjectKind.Proxy) return this.log.string('Proxy');
    if (kind === ObjectKind.Function) {
      const name = valueIn(object, 'name');
      const prototype = getOwnPropertyDescriptor(object, 'prototype');
      // Only the prototype of a class cannot be replaced.
      const isClass = prototype !== undefined && hasOwn(prototype, 'writable') && !prototype.writable;
      const what = isClass ? 'class' : 'function';
      return this.log.string(typeof name === 'string' && name !== '' ? `${what} ${name}` : `a ${what}`);
    }
    const prototype = getPrototypeOf(object) as object | null;
    if (prototype === null) return this.log.string('');
    let name = this.classNameOf.get(prototype);
    if (name === undefined) {
      const constructor = types.isProxy(prototype) ? undefined : valueIn(prototype, 'constructor');
      const own =
        typeof constructor === 'function' && !types.isProxy(constructor)
          ? valueIn(constructor, 'name')
          : types.isProxy(prototype)
            ? ''
            : tagFrom(prototype);
      // An object can have the prototype of a generator without being one.
      if (own === GENERATOR || own === ASYNC_GENERATOR)
        return this.log.string(types.isGeneratorObject(object) ? own : 'Generator');
      name = this.log.string(typeof own === 'string' ? own : '');
      this.classNameOf.set(prototype, name);
    }
    return name;
  }
}

/** Iterators and generators of the language have no constructor of their own, but a tag such as "Array Iterator". */
function tagFrom(prototype: object): unknown {
  const tag = valueIn(prototype, Symbol.toStringTag);
  if (tag !== undefined) return tag;
  // Each generator function has a prototype of its own for its generators, and only the one above it has the tag.
  const above = getPrototypeOf(prototype) as object | null;
  if (above === null || types.isProxy(above)) return undefined;
  const shared = valueIn(above, Symbol.toStringTag);
  if (shared === 'Generator') return GENERATOR;
  return shared === 'AsyncGenerator' ? ASYNC_GENERATOR : undefined;
}

/** Node keeps the exports of every file, and no package looks for the objects in them. */
const isModule = (object: object): boolean => getPrototypeOf(object) === Module.prototype;

/** The comparison of such an object has come across everything inside. */
const isComparedCompletely = (kind: ObjectKind): boolean =>
  kind === ObjectKind.Object || kind === ObjectKind.Array || kind === ObjectKind.Error;

const isMadeByProgram = (shadow: Shadow): boolean =>
  shadow.isMade ||
  shadow.base !== 0 ||
  shadow.site > 0 ||
  shadow.elements !== null ||
  shadow.named !== null ||
  shadow.shared !== null ||
  shadow.entries !== null;

const { prototype: objectPrototype } = Object;
/** Prototype → whether its class belongs to other code than the program and the language. */
const otherClasses = new SafeWeakMap<object, boolean>();

function isOfOtherClass(object: object): boolean {
  const prototype = getPrototypeOf(object) as object | null;
  if (prototype === null || prototype === objectPrototype || types.isProxy(prototype)) return false;
  let isOther = otherClasses.get(prototype);
  if (isOther === undefined) {
    // A framework can put prototypes of its own between a request and the class of Node.
    let owner = prototype;
    while (!hasOwn(owner, 'constructor')) {
      const above = getPrototypeOf(owner) as object | null;
      if (above === null || types.isProxy(above)) break;
      owner = above;
    }
    const constructor = valueIn(owner, 'constructor');
    isOther = typeof constructor === 'function' && !types.isProxy(constructor);
    if (isOther) {
      const text = apply(toStringOfFunction, constructor, []) as string;
      isOther = placeOfText(text, FUNCTION_MARK) < 0 && placeOfText(text, '[native code]') < 0;
    }
    otherClasses.set(prototype, isOther);
  }
  return isOther;
}

/**
 * What `console.log` lists of an object. But the streams and requests of Node keep their whole state behind symbols,
 * and looking through it after every call would cost more than anything else. So of an object with a class of other
 * code, only the symbols count that the program has stored itself. The same goes for functions, which are shown by name.
 */
export function describedKeys(object: object): PropertyKey[] {
  if (typeof object !== 'function' && !isOfOtherClass(object)) return listedKeys(object);
  const names = textKeys(object);
  const named = shadowOf(object)?.named;
  if (!named) return names;
  const symbols = getOwnPropertySymbols(named);
  if (symbols.length === 0) return names;
  const all = listOf<PropertyKey>(names);
  for (let i = 0; i < symbols.length; i++)
    if (getOwnPropertyDescriptor(object, symbols[i]!)?.enumerable) all[all.length] = symbols[i]!;
  return all;
}

/** Calls `visit` with the objects in the first `most` places of another one, without running code of the program. */
function forEachContent(object: object, most: number, visit: (value: object) => void): void {
  if (types.isProxy(object)) return;
  if (typeof object !== 'function') {
    if (isArray(object)) {
      const positions = most > object.length ? sparsePositions(object) : null;
      const shown = min(positions ? positions.length : object.length, most);
      for (let i = 0; i < shown; i++) {
        const value = valueIn(object, positions ? positions[i]! : i);
        if (isObject(value)) visit(value);
      }
      return;
    }
    if (isView(object) || object === env || types.isModuleNamespaceObject(object) || isModule(object)) return;
    if (types.isMap(object) || types.isSet(object))
      eachEntry(object, types.isMap(object), most, (key, value) => {
        if (isObject(key)) visit(key);
        if (isObject(value) && value !== key) visit(value);
      });
  }
  const names = describedKeys(object);
  const shown = min(names.length, most);
  for (let i = 0; i < shown; i++) {
    const value = valueIn(object, names[i]!);
    if (isObject(value)) visit(value);
  }
}

/** Whether `wanted` is one of the objects or inside of one. */
function holds(objects: object[], wanted: object): boolean {
  const seen = new SafeMap<object, true>();
  const list: object[] = new List();
  const add = (object: object): void => {
    if (seen.size >= MOST_SEARCHED || seen.has(object)) return;
    seen.set(object, true);
    list[list.length] = object;
  };
  for (let i = 0; i < objects.length; i++) add(objects[i]!);
  // From the outside to the inside, because near objects are the likely ones.
  for (let i = 0; i < list.length && !seen.has(wanted); i++)
    forEachContent(list[i]!, DESCRIBED_PROPERTIES, add);
  return seen.has(wanted);
}

export function sizeOf(object: object, kind: ObjectKind): number {
  switch (kind) {
    case ObjectKind.Array:
      return (object as unknown[]).length;
    case ObjectKind.Map:
      return apply(mapSize, object as Map<unknown, unknown>, []);
    case ObjectKind.Set:
      return apply(setSize, object as Set<unknown>, []);
    case ObjectKind.Object:
    case ObjectKind.Error:
      return describedKeys(object).length;
    default:
      return 0;
  }
}

const mapSize = getOwnPropertyDescriptor(Map.prototype, 'size')!.get! as (
  this: Map<unknown, unknown>,
) => number;
const setSize = getOwnPropertyDescriptor(Set.prototype, 'size')!.get! as (this: Set<unknown>) => number;

export const dateTime = Date.prototype.getTime;
const regExpSource = getOwnPropertyDescriptor(RegExp.prototype, 'source')!.get!;
const regExpFlags = getOwnPropertyDescriptor(RegExp.prototype, 'flags')!.get!;
const regExpText = (value: RegExp): string =>
  `/${apply(regExpSource, value, [])}/${apply(regExpFlags, value, [])}`;

function kindOf(object: object): ObjectKind {
  if (types.isProxy(object)) return ObjectKind.Proxy;
  if (typeof object === 'function') return ObjectKind.Function;
  if (object === env) return ObjectKind.Environment;
  if (types.isModuleNamespaceObject(object)) return ObjectKind.Module;
  if (isArray(object) || types.isTypedArray(object)) return ObjectKind.Array;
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
  const text = apply(toStringOfFunction, fn, []) as string;
  const start = placeOfText(text, mark);
  return start < 0 ? -1 : parseInt(partOfText(text, start + mark.length, start + mark.length + 12), 10);
}
