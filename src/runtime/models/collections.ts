import { types } from 'node:util';
import { CallFlag, EventKind } from '../../trace/kinds.js';
import type { Frame } from '../core.js';
import { eachEntry, isArray, listOf, SafeMap, SafeWeakMap } from '../safe.js';
import { type EntryOrigins, newCell, newSlots, Origins, type Shadow, shadowOf, StepCell } from '../heap.js';
import type { Modules } from '../modules.js';
import { elementOrigins, otherType } from './array.js';

const { entries: objectEntries, getOwnPropertyDescriptor, getPrototypeOf, hasOwn } = Object;
const { apply, construct } = Reflect;

type Method = (...args: unknown[]) => unknown;
type CollectionModel = (
  r: Modules,
  frame: Frame,
  shadow: Shadow,
  run: (args?: unknown[]) => unknown,
) => unknown;

const entriesOf = (shadow: Shadow, weak = false): EntryOrigins =>
  (shadow.entries ??= weak ? (new SafeWeakMap() as unknown as EntryOrigins) : new SafeMap());

const { get: sizeOfMap } = getOwnPropertyDescriptor(Map.prototype, 'size')!;
const { get: sizeOfSet } = getOwnPropertyDescriptor(Set.prototype, 'size')!;
const { keys: keysOfMap, has: hasKey } = Map.prototype;
const { keys: keysOfSet, has: hasMember } = Set.prototype;
const { next: nextOfMap } = getPrototypeOf(new Map().keys()) as { next: Method };
const { next: nextOfSet } = getPrototypeOf(new Set().keys()) as { next: Method };

/** The collection has another number of entries now. */
function resized(shadow: Shadow, self: unknown): void {
  if (types.isMap(self)) shadow.size = apply(sizeOfMap!, self, []) as number;
  else if (types.isSet(self)) shadow.size = apply(sizeOfSet!, self, []) as number;
}

/** Notes a change of an entry. The key is told by an origin that gave exactly this key. */
function noteEntry(
  r: Modules,
  frame: Frame,
  shadow: Shadow,
  kind: typeof EventKind.EntryWrite | typeof EventKind.Delete,
  value: unknown,
  origin: number,
): { key: number; event: number } {
  resized(shadow, frame.self);
  const { 0: given } = frame.args;
  // Collections store -0 as 0.
  const key = r.carried(frame.origins![0] ?? 0, given === 0 ? 0 : given, frame.site, frame.id);
  const event = r.noteChange(shadow, kind, frame, [r.log.entryKey(given), key], [], value, origin);
  return { key, event };
}

const setModel =
  (weak: boolean): CollectionModel =>
  (r, frame, shadow, run) => {
    const result = run();
    const { 0: given, 1: value } = frame.args;
    const { key, event } = noteEntry(r, frame, shadow, EventKind.EntryWrite, value, frame.origins![1] ?? 0);
    entriesOf(shadow, weak).set(given, { key, value: event });
    r.shares(shadow, given);
    r.shares(shadow, value);
    r.moved = frame.selfOrigin;
    return result;
  };

/** Notes for a search without a result that the collection has the same key as a text or as a number. */
function otherKey(r: Modules, frame: Frame, has: (key: unknown) => boolean): void {
  const { self } = frame;
  const { 0: key } = frame.args;
  const other = otherType(key);
  if (other !== undefined && !apply(has, self, [key]) && apply(has, self, [other]))
    r.log.flag(frame.id, CallFlag.OtherType);
}

const hasModel =
  (has: (key: unknown) => boolean): CollectionModel =>
  (r, frame, _shadow, run) => {
    const result = run();
    if (result === false) otherKey(r, frame, has);
    return result;
  };

const getModel: CollectionModel = (r, frame, shadow, run) => {
  const result = run();
  if (result === undefined) {
    if (types.isMap(frame.self)) otherKey(r, frame, hasKey);
    return result;
  }
  const origin = shadow.entries?.get(frame.args[0])?.value ?? 0;
  r.moved = origin && r.fits(origin, result) ? origin : r.inherit(shadow.base, result);
  return result;
};

const addModel =
  (weak: boolean): CollectionModel =>
  (r, frame, shadow, run) => {
    const { self, args } = frame;
    const { 0: value } = args;
    const isNew = !apply(weak ? hasWeakly : hasMember, self, [value]);
    const result = run();
    if (isNew) {
      const { event } = noteEntry(
        r,
        frame,
        shadow,
        EventKind.EntryWrite,
        value === 0 ? 0 : value,
        frame.origins![0] ?? 0,
      );
      entriesOf(shadow, weak).set(value, { key: event, value: event });
      r.shares(shadow, value);
    }
    r.moved = frame.selfOrigin;
    return result;
  };
const hasWeakly = WeakSet.prototype.has;

const deleteModel: CollectionModel = (r, frame, shadow, run) => {
  const result = run();
  shadow.entries?.delete(frame.args[0]);
  if (result) noteEntry(r, frame, shadow, EventKind.Delete, undefined, 0);
  return result;
};

const clearModel: CollectionModel = (r, frame, shadow, run) => {
  const result = run();
  shadow.entries = new SafeMap();
  resized(shadow, frame.self);
  r.noteChange(shadow, EventKind.Refill, frame, [0]);
  return result;
};

const forEachModel: CollectionModel = (r, frame, shadow, run) => {
  const { 0: callback, 1: thisArg } = frame.args;
  if (typeof callback !== 'function') return run();
  return run([
    (value: unknown, key: unknown, collection: unknown) => {
      const known = shadow.entries?.get(key);
      const from = (origin: number | undefined, of: unknown): number =>
        r.carried(origin ?? 0, of, frame.site, frame.id, r.inherit(shadow.base, of));
      const origins = [from(known?.value, value), from(known?.key, key), frame.selfOrigin];
      return r.invoke(frame, callback, frame.origins![0]!, thisArg, [value, key, collection], origins);
    },
  ]);
};

const iteratorModel =
  (what: 'keys' | 'values' | 'entries', isMap: boolean): CollectionModel =>
  (r, frame, shadow, run) => {
    const result = run() as object;
    // Runs beside the iterator of the program, so it also meets entries that are added or deleted on the way.
    const keys = apply(isMap ? keysOfMap : keysOfSet, frame.self, []) as Iterator<unknown>;
    r.heap.shadow(result).cell = new StepCell((value) => {
      const { value: key } = apply(isMap ? nextOfMap : nextOfSet, keys, []) as { value: unknown };
      const known = shadow.entries?.get(key);
      if (what !== 'entries') {
        const origin = known?.[what === 'keys' ? 'key' : 'value'] ?? 0;
        return origin && r.fits(origin, value) ? origin : r.inherit(shadow.base, value);
      }
      if (isArray(value)) {
        const of = r.heap.shadow(value);
        of.base = shadow.base || frame.id;
        if (known) of.elements = new Origins(listOf([known.key, isMap ? known.value : known.key]));
      }
      return 0;
    });
    return result;
  };

const mapModels: Record<string, CollectionModel> = {
  set: setModel(false),
  get: getModel,
  has: hasModel(hasKey),
  delete: deleteModel,
  clear: clearModel,
  forEach: forEachModel,
  keys: iteratorModel('keys', true),
  values: iteratorModel('values', true),
  entries: iteratorModel('entries', true),
};
const setModels: Record<string, CollectionModel> = {
  add: addModel(false),
  has: hasModel(hasMember),
  delete: deleteModel,
  clear: clearModel,
  forEach: forEachModel,
  values: iteratorModel('keys', false),
  entries: iteratorModel('entries', false),
};
const weakMapModels = { set: setModel(true), get: getModel, delete: deleteModel };
const weakSetModels = { add: addModel(true), delete: deleteModel };

/** `new Map(pairs)` and `new Set(values)`. */
function construction(r: Modules, frame: Frame, isMap: boolean): unknown {
  const made = construct(frame.fn as new () => object, frame.args) as Map<unknown, unknown>;
  const { 0: source } = frame.args;
  const shadow = r.heap.shadow(made);
  shadow.base = frame.id;
  const entries = entriesOf(shadow);
  if (r.isPlainArray(source)) {
    const origins = elementOrigins(r, source);
    for (let i = 0; i < source.length; i++) {
      if (!(i in source)) continue;
      const element = source[i];
      if (!isMap) {
        if (!entries.get(element)) entries.set(element, { key: origins[i]!, value: origins[i]! });
      } else if (r.isPlainArray(element)) {
        const known = elementOrigins(r, element);
        entries.set(element[0], { key: known[0] ?? 0, value: known[1] ?? 0 });
      }
    }
  } else if (typeof source === 'object' && source !== null) {
    const from = shadowOf(source)?.entries;
    if (from && (types.isMap(source) || types.isSet(source)))
      eachEntry(made, isMap, Infinity, (key, value) => {
        const known = from.get(isMap || types.isSet(source) ? key : (key as unknown[])[0]);
        if (known && r.recalls(known.key, key) && r.recalls(known.value, value)) entries.set(key, known);
      });
  }
  return made;
}

/** `next` of generators and of the iterators of arrays, maps and sets. */
function next(r: Modules, frame: Frame): unknown {
  const cell = typeof frame.self === 'object' && frame.self !== null ? shadowOf(frame.self)?.cell : undefined;
  if (!cell) return apply(frame.fn as Method, frame.self, frame.args);
  cell.sent = frame.origins![0] ?? 0;
  const announce = (result: { value?: unknown; done?: boolean }): void => {
    const shadow = r.heap.shadow(result);
    if (cell instanceof StepCell) cell.isStepping = true;
    if (!result.done) cell.settle?.(result.value);
    const origin = result.done && cell.settle ? 0 : r.cellOrigin(cell);
    shadow.named = newSlots();
    shadow.named.value = r.recalls(origin, result.value) ? origin : 0;
    shadow.base = frame.id;
  };
  const result = apply(frame.fn as Method, frame.self, frame.args) as object;
  if (types.isPromise(result)) {
    const settle = (value: unknown): void => announce(value as object);
    r.heap.shadow(result).cell = { ...newCell(), settle };
  } else announce(result);
  return result;
}

export function installCollectionModels(recorder: Modules): void {
  const install = (holder: object, models: Record<string, CollectionModel>): void => {
    for (const [name, model] of objectEntries(models)) {
      const builtin = (holder as Record<string, Method>)[name];
      if (!builtin) continue;
      recorder.models.set(builtin, (_r, frame) => {
        const run = (args = frame.args): unknown => apply(builtin, frame.self, args);
        const { self } = frame;
        if (typeof self !== 'object' || self === null) return run();
        return model(recorder, frame, recorder.heap.shadow(self), run);
      });
    }
  };
  install(Map.prototype, mapModels);
  install(Set.prototype, setModels);
  install(WeakMap.prototype, weakMapModels);
  install(WeakSet.prototype, weakSetModels);
  recorder.constructors.set(Map, (_r, frame) => construction(recorder, frame, true));
  recorder.constructors.set(Set, (_r, frame) => construction(recorder, frame, false));
  const generator = getPrototypeOf(function* () {}) as { prototype: Record<string, Method> };
  const asyncGenerator = getPrototypeOf(async function* () {}) as {
    prototype: Record<string, Method>;
  };
  const iterators = [[][Symbol.iterator](), new Map()[Symbol.iterator](), new Set()[Symbol.iterator]()];
  const holders = [
    generator.prototype,
    asyncGenerator.prototype,
    ...iterators.map((i) => getPrototypeOf(i) as Record<string, Method>),
  ];
  for (const holder of holders) {
    for (const name of ['next', 'return', 'throw']) {
      if (hasOwn(holder, name)) recorder.models.set(holder[name], (_r, frame) => next(recorder, frame));
    }
  }
}
