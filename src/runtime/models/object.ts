import { types } from 'node:util';
import { EventKind } from '../../trace/kinds.js';
import { type Frame, isObject } from '../core.js';
import { newSlots, shadowOf } from '../heap.js';
import type { Model } from '../calls.js';
import type { Modules } from '../modules.js';
import { isArray, SafeMap } from '../safe.js';
import { elementOrigins, setElements } from './array.js';

type ObjectModel = (r: Modules, frame: Frame, run: (args?: unknown[]) => unknown) => unknown;

/** Origin of a property for a builtin that reads it. */
export function propertyOrigin(r: Modules, object: object, key: PropertyKey, value: unknown): number {
  const shadow = shadowOf(object);
  if (!shadow) return 0;
  const position = shadow.elements && typeof key === 'string' && /^\d+$/.test(key) ? Number(key) : key;
  const origin = r.slot(shadow, position);
  if (origin === 0) return shadow.base && r.inherit(shadow.base, value);
  return r.fits(origin, value) ? origin : shadow.handedTo;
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
  const list = [r.heap.see(object), r.log.key(key), 0];
  const event = r.note(EventKind.Write, frame, list, [], value, origin);
  r.setSlot(object, r.heap.shadow(object), key, event);
}

const same: ObjectModel = (r, frame, run) => {
  const result = run();
  r.moved = frame.origins![0] ?? 0;
  return result;
};

const { keys: keysOf } = Object;
const canLookInto = (r: Modules, value: unknown): value is object => isObject(value) && !r.isProxy(value);

const objectModels: Record<string, ObjectModel> = {
  assign(r, frame, run) {
    const result = run() as object;
    const target = frame.args[0];
    const sources = frame.args.slice(1);
    if (canLookInto(r, target)) {
      sources.forEach((source, i) => {
        if (!canLookInto(r, source)) return;
        for (const key of keysOf(source)) {
          const descriptor = Reflect.getOwnPropertyDescriptor(target, key);
          if (!descriptor || !('value' in descriptor)) continue;
          const from = propertyOrigin(r, source, key, descriptor.value) || frame.origins![i + 1]!;
          wrote(r, frame, target, key, from, descriptor.value);
        }
      });
      r.moved = frame.origins![0]!;
    }
    return result;
  },
  entries(r, frame, run) {
    const { 0: object } = frame.args;
    const pairs = run() as [string, unknown][];
    if (canLookInto(r, object)) {
      for (const pair of pairs) {
        r.heap.shadow(pair).elements = [frame.id, propertyOrigin(r, object, pair[0], pair[1]) || frame.id];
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
        setElements(
          r,
          values,
          keys.map((key, i) => propertyOrigin(r, object, key, values[i]) || frame.id),
        );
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
      for (const pair of source) {
        if (r.isPlainArray(pair)) named[pair[0] as string] = elementOrigins(r, frame, pair)[1] ?? 0;
      }
    } else if (types.isMap(source) && canLookInto(r, source)) {
      const { entries } = r.heap.shadow(source);
      for (const key of source.keys()) named[key as string] = entries?.get(key)?.value ?? 0;
    }
    shadow.named = named;
    shadow.base = frame.id;
    return result;
  },
  defineProperty(r, frame, run) {
    const { 0: object, 1: key, 2: descriptor } = frame.args;
    const result = run();
    if (isArray(object) && isObject(descriptor) && !Object.hasOwn(descriptor, 'value'))
      r.heap.shadow(object).hasAccessors = true;
    if (canLookInto(r, object) && canLookInto(r, descriptor) && Object.hasOwn(descriptor, 'value')) {
      const { value } = descriptor as { value: unknown };
      wrote(r, frame, object, r.key(key), propertyOrigin(r, descriptor, 'value', value), value);
    }
    r.moved = frame.origins![0] ?? 0;
    return result;
  },
  getOwnPropertyDescriptor(r, frame, run) {
    const { 0: object, 1: key } = frame.args;
    const result = run();
    if (isObject(result) && canLookInto(r, object) && 'value' in result) {
      const named = newSlots();
      named.value = propertyOrigin(r, object, r.key(key), (result as { value: unknown }).value);
      Object.assign(r.heap.shadow(result), { named, base: frame.id });
    }
    return result;
  },
  defineProperties(r, frame, run) {
    const { 0: object } = frame.args;
    if (isArray(object)) r.heap.shadow(object).hasAccessors = true;
    r.moved = frame.origins![0] ?? 0;
    return run();
  },
  groupBy(r, frame, run) {
    const { args, origins } = frame;
    if (typeof args[1] !== 'function' || !r.isPlainArray(args[0])) return run();
    const groups = new SafeMap<PropertyKey, number[]>();
    const known = elementOrigins(r, frame, args[0]);
    const callback = (value: unknown, index: number): unknown => {
      const key = r.key(
        r.invoke(frame, args[1], origins![1]!, undefined, [value, index], [known[index]!, 0]),
      );
      const group = groups.get(typeof key === 'number' ? String(key) : key);
      if (group) group.push(known[index]!);
      else groups.set(typeof key === 'number' ? String(key) : key, [known[index]!]);
      return key;
    };
    const result = run([args[0], callback]) as Record<PropertyKey, unknown>;
    for (const [key, group] of groups) setElements(r, result[key], group);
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
    else if (canLookInto(r, object)) r.moved = propertyOrigin(r, object, r.key(key), result);
    return result;
  },
  set(r, frame, run) {
    const { entered } = r;
    const result = run();
    const { 0: object, 1: key, 2: value } = frame.args;
    if (result && r.entered === entered && frame.args.length === 3 && canLookInto(r, object)) {
      wrote(r, frame, object, r.key(key), frame.origins![2]!, value);
    }
    return result;
  },
  defineProperty: objectModels.defineProperty!,
  getOwnPropertyDescriptor: objectModels.getOwnPropertyDescriptor!,
};

const bind: Model = (r, frame) => {
  const { self, args, origins } = frame;
  const bound = Reflect.apply(frame.fn as typeof Function.prototype.bind, self as () => void, args) as object;
  r.heap.shadow(bound).bound = {
    fn: self,
    origin: frame.selfOrigin,
    self: args[0],
    selfOrigin: origins![0] ?? 0,
    args: args.slice(1),
    origins: origins!.slice(1),
  };
  return bound;
};

/** Copies the origins from an object graph to its clone. */
function cloneOrigins(r: Modules, from: unknown, to: unknown, seen: Set<unknown>): void {
  if (!canLookInto(r, from) || !isObject(to) || seen.has(from)) return;
  seen.add(from);
  const source = r.heap.shadow(from);
  const target = r.heap.shadow(to);
  target.elements = source.elements && source.elements.slice();
  target.named = source.named && Object.assign(newSlots(), source.named);
  target.shared = source.shared;
  for (const key of keysOf(to)) {
    const descriptor = Reflect.getOwnPropertyDescriptor(from, key);
    if (descriptor && 'value' in descriptor)
      cloneOrigins(r, descriptor.value, (to as Record<string, unknown>)[key], seen);
  }
}

export function installObjectModels(recorder: Modules): void {
  const install = (holder: object, models: Record<string, ObjectModel>): void => {
    for (const [name, model] of Object.entries(models)) {
      const builtin = (holder as Record<string, (...args: unknown[]) => unknown>)[name];
      if (!builtin) continue;
      recorder.models.set(builtin, (_r, frame) =>
        model(recorder, frame, (args = frame.args) => Reflect.apply(builtin, frame.self, args)),
      );
    }
  };
  install(Object, objectModels);
  install(Reflect, reflectModels);
  recorder.models.set(Function.prototype.bind, bind);
  if (typeof structuredClone === 'function') {
    recorder.models.set(structuredClone, (_r, frame) => {
      const result = Reflect.apply(
        frame.fn as typeof structuredClone,
        frame.self,
        frame.args as [unknown],
      ) as unknown;
      cloneOrigins(recorder, frame.args[0], result, new Set());
      return result;
    });
  }
}
