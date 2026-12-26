import { types } from 'node:util';
import { EventKind } from '../../trace/kinds.js';
import { type Frame, isObject } from '../core.js';
import { newSlots, Origins, shadowOf } from '../heap.js';
import type { Model } from '../calls.js';
import type { Modules } from '../modules.js';
import { eachEntry, eachPosition, isArray, List, listedKeys, listOf, SafeMap } from '../safe.js';
import { Trust } from '../trust.js';
import { elementOrigins, setElements } from './array.js';

const { entries: objectEntries, hasOwn, is: objectIs } = Object;
const { apply, getOwnPropertyDescriptor: reflectGetOwnPropertyDescriptor } = Reflect;

type ObjectModel = (r: Modules, frame: Frame, run: (args?: unknown[]) => unknown) => unknown;

/** Origin of a property that a builtin has read, when it is known to have given exactly this value. */
function knownOrigin(r: Modules, object: object, key: PropertyKey, value: unknown): number {
  const shadow = shadowOf(object);
  if (!shadow) return 0;
  const origin = r.slot(shadow, isArray(object) && typeof key === 'string' ? Number(key) : key);
  return r.recalls(origin, value) ? origin : 0;
}

/** Notes that a builtin wrote a property. */
export function wrote(
  r: Modules,
  frame: Frame,
  object: object,
  key: PropertyKey,
  origin: number,
  value: unknown,
): void {
  const shadow = r.heap.shadow(object);
  const event = r.noteChange(shadow, EventKind.Write, frame, [r.log.key(key), 0], [], value, origin);
  r.setSlot(object, shadow, key, event);
  r.shares(shadow, value);
}

const same: ObjectModel = (r, frame, run) => {
  const result = run();
  r.moved = frame.origins![0] ?? 0;
  return result;
};

const { keys: keysOf } = Object;
const NO_KEYS: PropertyKey[] = [];
const canLookInto = (r: Modules, value: unknown): value is object => isObject(value) && !r.isProxy(value);

const objectModels: Record<string, ObjectModel> = {
  assign(r, frame, run) {
    const result = run() as object;
    const target = frame.args[0];
    const sources = listOf(frame.args, 1);
    let hasProxy = false;
    for (let i = 0; i < sources.length; i++)
      hasProxy ||= isObject(sources[i]) && r.isProxy(sources[i] as object);
    if (hasProxy) r.handOver(frame, Trust.Changes);
    else if (canLookInto(r, target)) {
      /** The last source with a key gives its value. */
      const last = new SafeMap<PropertyKey, number>();
      for (let i = 0; i < sources.length; i++) {
        const source = sources[i];
        const keys = canLookInto(r, source) ? listedKeys(source) : NO_KEYS;
        for (let j = 0; j < keys.length; j++) last.set(keys[j]!, i);
      }
      // A source can contain the target, which must not be compared before its changes are noted below.
      r.heap.shadow(target).epoch = r.heap.epoch;
      last.forEach((i, key) => {
        const descriptor = reflectGetOwnPropertyDescriptor(target, key);
        if (!descriptor || !hasOwn(descriptor, 'value')) return;
        const { value } = descriptor as { value: unknown };
        const from = r.copied(sources[i] as object, key, value, frame.origins![i + 1]!, frame.site, frame.id);
        wrote(r, frame, target, key, from, value);
      });
      r.moved = frame.origins![0]!;
    }
    return result;
  },
  entries(r, frame, run) {
    const { 0: object } = frame.args;
    const pairs = run() as [string, unknown][];
    if (canLookInto(r, object)) {
      for (let i = 0; i < pairs.length; i++) {
        const pair = pairs[i]!;
        setElements(r, pair, listOf([0, knownOrigin(r, object, pair[0], pair[1])]), frame.id);
      }
    }
    return pairs;
  },
  values(r, frame, run) {
    const { 0: object } = frame.args;
    const values = run() as unknown[];
    if (canLookInto(r, object)) {
      const keys = keysOf(object);
      if (keys.length === values.length) {
        const origins: number[] = new List();
        for (let i = 0; i < keys.length; i++) origins[i] = knownOrigin(r, object, keys[i]!, values[i]);
        setElements(r, values, origins, frame.id);
      }
    }
    return values;
  },
  fromEntries(r, frame, run) {
    const { 0: source } = frame.args;
    const result = run() as Record<string, unknown>;
    const shadow = r.heap.shadow(result);
    const named = newSlots();
    if (r.isPlainArray(source)) {
      for (let i = 0; i < source.length; i++) {
        const pair = source[i];
        if (r.isPlainArray(pair)) named[pair[0] as string] = elementOrigins(r, pair)[1] ?? 0;
      }
    } else if (types.isMap(source) && canLookInto(r, source)) {
      const { entries } = r.heap.shadow(source);
      eachEntry(source, true, Infinity, (key) => (named[key as string] = entries?.get(key)?.value ?? 0));
    }
    shadow.named = named;
    shadow.base = frame.id;
    return result;
  },
  defineProperty(r, frame, run) {
    const { 0: object, 1: key, 2: descriptor } = frame.args;
    const isAccessor = isObject(descriptor) && ('get' in descriptor || 'set' in descriptor);
    if (isArray(object) && isAccessor) r.heap.shadow(object).hasAccessors = true;
    if (isAccessor) r.handOver(frame, Trust.Changes);
    const result = run();
    if (canLookInto(r, object) && canLookInto(r, descriptor) && hasOwn(descriptor, 'value')) {
      const { value } = descriptor as { value: unknown };
      const from = r.copied(descriptor, 'value', value, frame.origins![2] ?? 0, frame.site, frame.id);
      wrote(r, frame, object, r.key(key), from, value);
    }
    r.moved = frame.origins![0] ?? 0;
    return result;
  },
  getOwnPropertyDescriptor(r, frame, run) {
    const { 0: object, 1: key } = frame.args;
    const result = run();
    if (isObject(result) && canLookInto(r, object) && hasOwn(result, 'value')) {
      const named = newSlots();
      named.value = knownOrigin(r, object, r.key(key), (result as { value: unknown }).value);
      const shadow = r.heap.shadow(result);
      shadow.named = named;
      shadow.base = frame.id;
    }
    return result;
  },
  defineProperties(r, frame, run) {
    const { 0: object } = frame.args;
    if (isArray(object)) r.heap.shadow(object).hasAccessors = true;
    r.handOver(frame, Trust.Changes);
    r.moved = frame.origins![0] ?? 0;
    return run();
  },
  groupBy(r, frame, run) {
    const { args, origins } = frame;
    if (typeof args[1] !== 'function' || !r.isPlainArray(args[0])) return run();
    const groups = new SafeMap<PropertyKey, number[]>();
    const list = args[0];
    const known = elementOrigins(r, list);
    const callback = (value: unknown, index: number): unknown => {
      const key = r.key(
        r.invoke(
          frame,
          args[1],
          origins![1]!,
          undefined,
          [value, index],
          [r.partOf(list, r.heap.shadow(list), index, value, 0, frame.site, frame.id), 0],
        ),
      );
      const name = typeof key === 'number' ? `${key}` : key;
      const group = groups.get(name);
      if (group) group[group.length] = known[index]!;
      else groups.set(name, listOf([known[index]!]));
      return key;
    };
    const result = run([args[0], callback]) as Record<PropertyKey, unknown>;
    groups.forEach((group, key) => setElements(r, result[key], group, frame.id));
    return result;
  },
  freeze: same,
  seal: same,
  preventExtensions: same,
  setPrototypeOf: same,
};

const reflectModels: Record<string, ObjectModel> = {
  get(r, frame, run) {
    const { entered } = r;
    const result = run();
    const { 0: object, 1: key } = frame.args;
    if (r.entered !== entered) r.moved = r.o;
    else if (canLookInto(r, object)) r.moved = knownOrigin(r, object, r.key(key), result);
    return result;
  },
  set(r, frame, run) {
    const { entered } = r;
    const result = run();
    const { 0: object, 1: key, 2: value } = frame.args;
    if (!result || r.entered !== entered) return result;
    const name = r.key(key);
    const now = canLookInto(r, object) ? reflectGetOwnPropertyDescriptor(object, name) : undefined;
    // With a receiver, or for a proxy, another object may have changed.
    if (frame.args.length === 3 && now && hasOwn(now, 'value') && objectIs(now.value, value))
      wrote(r, frame, object as object, name, frame.origins![2] ?? 0, value);
    else r.handOver(frame, Trust.Changes);
    return result;
  },
  deleteProperty(r, frame, run) {
    const { 0: object, 1: key } = frame.args;
    const name = r.key(key);
    // Exports cannot be deleted, and asking for one that has no value yet is an error.
    if (!canLookInto(r, object) || types.isModuleNamespaceObject(object) || !hasOwn(object, name))
      return run();
    const result = run();
    if (result) {
      const shadow = r.heap.shadow(object);
      const list = [r.log.key(name), frame.origins![1] ?? 0];
      r.setSlot(object, shadow, name, r.noteChange(shadow, EventKind.Delete, frame, list));
    }
    return result;
  },
  defineProperty: objectModels.defineProperty!,
  getOwnPropertyDescriptor: objectModels.getOwnPropertyDescriptor!,
};

const bind: Model = (r, frame) => {
  const { self, args, origins } = frame;
  const bound = apply(frame.fn as typeof Function.prototype.bind, self as () => void, args) as object;
  r.heap.shadow(bound).bound = {
    fn: self,
    origin: frame.selfOrigin,
    self: args[0],
    selfOrigin: origins![0] ?? 0,
    args: listOf(args, 1),
    origins: listOf(origins!, 1),
  };
  return bound;
};

/** Copies the origins from an object graph to its clone, for values that are the same in both. */
function cloneOrigins(r: Modules, from: unknown, to: unknown, call: number, seen: Map<unknown, true>): void {
  if (!canLookInto(r, from) || !isObject(to) || seen.has(from)) return;
  seen.set(from, true);
  const target = r.heap.shadow(to);
  target.base = call;
  const named = newSlots();
  const keys = keysOf(to);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    const value = (to as Record<string, unknown>)[key];
    const descriptor = reflectGetOwnPropertyDescriptor(from, key);
    if (!descriptor || !hasOwn(descriptor, 'value')) continue;
    if (isObject(value)) cloneOrigins(r, descriptor.value, value, call, seen);
    else named[key] = knownOrigin(r, from, key, value);
  }
  if (!isArray(to)) {
    target.named = named;
    return;
  }
  const origins: number[] = new List();
  eachPosition(to, (position) => (origins[position] = named[position] ?? 0));
  origins.length = to.length;
  target.elements = new Origins(origins);
}

export function installObjectModels(recorder: Modules): void {
  const install = (holder: object, models: Record<string, ObjectModel>): void => {
    for (const [name, model] of objectEntries(models)) {
      const builtin = (holder as Record<string, (...args: unknown[]) => unknown>)[name];
      if (!builtin) continue;
      recorder.models.set(builtin, (_r, frame) =>
        model(recorder, frame, (args = frame.args) => apply(builtin, frame.self, args)),
      );
    }
  };
  install(Object, objectModels);
  install(Reflect, reflectModels);
  recorder.models.set(Function.prototype.bind, bind);
  if (typeof structuredClone === 'function') {
    recorder.models.set(structuredClone, (_r, frame) => {
      const result = apply(
        frame.fn as typeof structuredClone,
        frame.self,
        frame.args as [unknown],
      ) as unknown;
      cloneOrigins(recorder, frame.args[0], result, frame.id, new SafeMap());
      return result;
    });
  }
}
