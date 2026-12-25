import { types } from 'node:util';
import { EventKind } from '../../trace/kinds.js';
import { type Frame, isObject } from '../core.js';
import { SafeMap, SafeWeakMap } from '../safe.js';
import { type EntryOrigins, entryName, type Shadow, shadowOf } from '../heap.js';
import { StepCell } from '../iteration.js';
import type { Modules } from '../modules.js';
import { elementOrigins } from './array.js';

type Method = (...args: unknown[]) => unknown;
type CollectionModel = (
  r: Modules,
  frame: Frame,
  shadow: Shadow,
  run: (args?: unknown[]) => unknown,
) => unknown;

const entriesOf = (shadow: Shadow, weak = false): EntryOrigins =>
  (shadow.entries ??= weak ? (new SafeWeakMap() as unknown as EntryOrigins) : new SafeMap());

function wroteEntry(
  r: Modules,
  frame: Frame,
  key: unknown,
  keyOrigin: number,
  value: unknown,
  origin: number,
): number {
  const list = [r.heap.see(frame.self as object), r.log.key(entryName(key)), keyOrigin];
  return r.note(EventKind.EntryWrite, frame, list, [], value, origin);
}

const setModel =
  (weak: boolean): CollectionModel =>
  (r, frame, shadow, run) => {
    const result = run();
    const { 0: key, 1: value } = frame.args;
    const { 0: keyOrigin = 0, 1: valueOrigin = 0 } = frame.origins!;
    const event = wroteEntry(r, frame, key, keyOrigin, value, valueOrigin);
    entriesOf(shadow, weak).set(key, { key: keyOrigin, value: event });
    r.moved = frame.selfOrigin;
    return result;
  };

const getModel: CollectionModel = (r, frame, shadow, run) => {
  const result = run();
  const origin = shadow.entries?.get(frame.args[0])?.value ?? 0;
  r.moved = result === undefined && !origin ? 0 : origin && r.fits(origin, result) ? origin : shadow.base;
  return result;
};

const addModel =
  (weak: boolean): CollectionModel =>
  (r, frame, shadow, run) => {
    const result = run();
    const { 0: value } = frame.args;
    const entries = entriesOf(shadow, weak);
    if (!entries.get(value)) {
      const event = wroteEntry(r, frame, value, 0, value, frame.origins![0] ?? 0);
      entries.set(value, { key: event, value: event });
    }
    r.moved = frame.selfOrigin;
    return result;
  };

const deleteModel: CollectionModel = (r, frame, shadow, run) => {
  const result = run();
  shadow.entries?.delete(frame.args[0]);
  if (result) r.note(EventKind.Delete, frame, [shadow.id, r.log.key(entryName(frame.args[0])), 0], []);
  return result;
};

const clearModel: CollectionModel = (r, frame, shadow, run) => {
  const result = run();
  shadow.entries = null;
  r.note(EventKind.Refill, frame, [shadow.id, 0], []);
  return result;
};

const forEachModel: CollectionModel = (r, frame, shadow, run) => {
  const { 0: callback, 1: thisArg } = frame.args;
  if (typeof callback !== 'function') return run();
  return run([
    (value: unknown, key: unknown, collection: unknown) => {
      const known = shadow.entries?.get(key);
      const origins = [known?.value ?? shadow.base, known?.key ?? shadow.base, frame.selfOrigin];
      return r.invoke(frame, callback, frame.origins![0]!, thisArg, [value, key, collection], origins);
    },
  ]);
};

const iteratorModel =
  (what: 'keys' | 'values' | 'entries', isMap: boolean): CollectionModel =>
  (r, frame, shadow, run) => {
    const result = run() as object;
    const keys = [...(frame.self as Map<unknown, unknown>).keys()];
    const known = keys.map((key) => shadow.entries?.get(key));
    const cell =
      what === 'entries'
        ? pairCell(r, known, isMap)
        : new StepCell(known.map((one) => one?.[what === 'keys' ? 'key' : 'value'] ?? shadow.base));
    r.heap.shadow(result).cell = cell;
    return result;
  };

function pairCell(
  r: Modules,
  known: ({ key: number; value: number } | undefined)[],
  isMap: boolean,
): StepCell {
  let step = 0;
  return new StepCell([], (pair) => {
    if (!isObject(pair)) return;
    const one = known[step++];
    if (one) r.heap.shadow(pair as object).elements = [one.key, isMap ? one.value : one.key];
  });
}

const mapModels: Record<string, CollectionModel> = {
  set: setModel(false),
  get: getModel,
  delete: deleteModel,
  clear: clearModel,
  forEach: forEachModel,
  keys: iteratorModel('keys', true),
  values: iteratorModel('values', true),
  entries: iteratorModel('entries', true),
};
const setModels: Record<string, CollectionModel> = {
  add: addModel(false),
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
  const made = Reflect.construct(frame.fn as new () => object, frame.args) as Map<unknown, unknown>;
  const { 0: source } = frame.args;
  const shadow = r.heap.shadow(made);
  shadow.base = frame.id;
  const entries = entriesOf(shadow);
  if (r.isPlainArray(source)) {
    const origins = elementOrigins(r, frame, source);
    source.forEach((element, i) => {
      if (!isMap) {
        if (!entries.get(element)) entries.set(element, { key: origins[i]!, value: origins[i]! });
      } else if (r.isPlainArray(element)) {
        const [key = 0, value = 0] = elementOrigins(r, frame, element);
        entries.set(element[0], { key, value });
      }
    });
  } else if (typeof source === 'object' && source !== null) {
    const from = shadowOf(source)?.entries;
    if (from)
      for (const key of made.keys()) {
        const known = from.get(key);
        if (known) entries.set(key, known);
      }
  }
  return made;
}

/** `next` of generators and of the iterators of arrays, maps and sets. */
function next(r: Modules, frame: Frame): unknown {
  const cell = typeof frame.self === 'object' && frame.self !== null ? shadowOf(frame.self)?.cell : undefined;
  if (!cell) return Reflect.apply(frame.fn as Method, frame.self, frame.args);
  cell.sent = frame.origins![0] ?? 0;
  const announce = (result: { value?: unknown }): void => {
    const shadow = r.heap.shadow(result);
    cell.settle?.(result.value);
    const origin = r.cellOrigin(cell);
    shadow.named = Object.assign(Object.create(null) as object, {
      value: r.fits(origin, result.value) ? origin : 0,
    });
    shadow.base = frame.id;
  };
  const result = Reflect.apply(frame.fn as Method, frame.self, frame.args) as object;
  if (types.isPromise(result)) {
    const settle = (value: unknown): void => announce(value as object);
    r.heap.shadow(result).cell = { origin: 0, link: null, sent: 0, settle };
  } else announce(result);
  return result;
}

export function installCollectionModels(recorder: Modules): void {
  const install = (holder: object, models: Record<string, CollectionModel>): void => {
    for (const [name, model] of Object.entries(models)) {
      const builtin = (holder as Record<string, Method>)[name];
      if (!builtin) continue;
      recorder.models.set(builtin, (_r, frame) => {
        const run = (args = frame.args): unknown => Reflect.apply(builtin, frame.self, args);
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
  const generator = Object.getPrototypeOf(function* () {}) as { prototype: Record<string, Method> };
  const asyncGenerator = Object.getPrototypeOf(async function* () {}) as {
    prototype: Record<string, Method>;
  };
  const iterators = [[][Symbol.iterator](), new Map()[Symbol.iterator](), new Set()[Symbol.iterator]()];
  const holders = [
    generator.prototype,
    asyncGenerator.prototype,
    ...iterators.map((i) => Object.getPrototypeOf(i) as Record<string, Method>),
  ];
  for (const holder of holders) {
    for (const name of ['next', 'return', 'throw']) {
      if (Object.hasOwn(holder, name))
        recorder.models.set(holder[name], (_r, frame) => next(recorder, frame));
    }
  }
}
