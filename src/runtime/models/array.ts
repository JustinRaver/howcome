import { EventKind } from '../../trace/kinds.js';
import { type Frame, isObject } from '../core.js';
import { StepCell } from '../iteration.js';
import type { Model } from '../calls.js';
import { shadowOf } from '../heap.js';
import type { Modules } from '../modules.js';
import { isArray, SafeMap } from '../safe.js';

type Method = (...args: unknown[]) => unknown;
type ArrayModel = (r: Modules, frame: Frame, self: unknown[], run: (args?: unknown[]) => unknown) => unknown;

/** Origins of all elements of a plain array, checked against the values. */
export function elementOrigins(r: Modules, frame: Frame, list: unknown[]): number[] {
  const shadow = r.heap.shadow(list);
  const origins = new Array<number>(list.length);
  for (let i = 0; i < origins.length; i++) {
    origins[i] = i in list ? r.elementOrigin(shadow, i, list[i], frame.site, frame.decision) : 0;
  }
  return origins;
}

export function setElements(r: Modules, value: unknown, origins: number[]): void {
  if (Array.isArray(value) && value.length === origins.length) r.heap.shadow(value).elements = origins;
}

const isPrimitive = (value: unknown): boolean => !isObject(value);
const inserted = (
  r: Modules,
  frame: Frame,
  list: unknown[],
  start: number,
  removed: number,
  origins: number[],
): void => {
  r.note(EventKind.Splice, frame, [r.heap.see(list), start, removed, origins.length], origins);
};
const refilled = (r: Modules, frame: Frame, list: unknown[], origins: number[]): void => {
  r.heap.shadow(list).elements = origins;
  r.note(EventKind.Refill, frame, [r.heap.see(list), origins.length], origins);
};

/** Finds the origins of reordered values. Equal values keep their order, because sorting is stable. */
class Reordering {
  private readonly byValue = new SafeMap<unknown, number[]>();
  constructor(values: unknown[], origins: number[]) {
    values.forEach((value, i) => {
      const known = this.byValue.get(value);
      if (known) known.push(origins[i]!);
      else this.byValue.set(value, [origins[i]!]);
    });
  }
  first(value: unknown): number {
    return this.byValue.get(value)?.[0] ?? 0;
  }
  take(values: unknown[]): number[] {
    return Array.from(values, (value) => this.byValue.get(value)?.shift() ?? 0);
  }
}

type Visit = (origin: number, result: unknown, index: number, value: unknown) => void;

/** Runs a builtin with a callback of the form (value, index, array). `visit` sees the result of each call. */
function eachElement(
  r: Modules,
  frame: Frame,
  self: unknown[],
  run: (args?: unknown[]) => unknown,
  visit?: Visit,
): unknown {
  const { 0: callback, 1: thisArg } = frame.args;
  if (typeof callback !== 'function') return run();
  const shadow = r.heap.shadow(self);
  const wrapped = (value: unknown, index: number, list: unknown): unknown => {
    const origin = r.elementOrigin(shadow, index, value, frame.site, frame.decision);
    const result = r.invoke(
      frame,
      callback,
      frame.origins![0]!,
      thisArg,
      [value, index, list],
      [origin, 0, frame.selfOrigin],
    );
    visit?.(origin, result, index, value);
    return result;
  };
  return run([wrapped as unknown].concat(frame.args.slice(1)));
}

const reduce =
  (fromRight: boolean): ArrayModel =>
  (r, frame, self, run) => {
    const { 0: callback } = frame.args;
    if (typeof callback !== 'function') return run();
    const shadow = r.heap.shadow(self);
    const at = (i: number, value: unknown) => r.elementOrigin(shadow, i, value, frame.site, frame.decision);
    let origin = frame.args.length > 1 ? frame.origins![1]! : -1;
    const wrapped = (total: unknown, value: unknown, index: number, list: unknown): unknown => {
      if (origin === -1) {
        let first = fromRight ? self.length - 1 : 0;
        while (first !== index && !(first in self)) first += fromRight ? -1 : 1;
        origin = at(first, total);
      }
      const origins = [origin, at(index, value), 0, frame.selfOrigin];
      const result = r.invoke(
        frame,
        callback,
        frame.origins![0]!,
        undefined,
        [total, value, index, list],
        origins,
      );
      origin = r.o;
      return result;
    };
    const result = run([wrapped as unknown].concat(frame.args.slice(1)));
    if (origin === -1 && self.length === 1) origin = at(0, result);
    r.moved = origin === -1 ? 0 : origin;
    return result;
  };

const search: ArrayModel = (r, frame, self, run) => {
  let found = 0;
  const result = eachElement(r, frame, self, run, (origin, matched) => {
    if (matched) found = origin;
  });
  r.moved = found;
  return result;
};

const test: ArrayModel = (r, frame, self, run) => eachElement(r, frame, self, run);

/** Builtins that make a new array by an operation that works on the origins in the same way. */
const parallel: ArrayModel = (r, frame, self, run) => {
  if (!frame.args.every(isPrimitive)) return run();
  const origins = elementOrigins(r, frame, self);
  const result = run();
  setElements(r, result, Reflect.apply(frame.fn as Method, origins, frame.args) as number[]);
  return result;
};

const sort =
  (inPlace: boolean): ArrayModel =>
  (r, frame, self, run) => {
    const { 0: compare } = frame.args;
    const order = new Reordering(self, elementOrigins(r, frame, self));
    const wrapped = (a: unknown, b: unknown): unknown =>
      r.invoke(frame, compare, frame.origins![0]!, undefined, [a, b], [order.first(a), order.first(b)]);
    const result = run(typeof compare === 'function' ? [wrapped] : undefined);
    if (inPlace) {
      refilled(r, frame, self, order.take(self));
      r.moved = frame.selfOrigin;
    } else if (Array.isArray(result)) setElements(r, result, order.take(result));
    return result;
  };

function flatOrigins(r: Modules, frame: Frame, list: unknown[], depth: number, into: number[]): void {
  const origins = elementOrigins(r, frame, list);
  list.forEach((value, i) => {
    if (depth >= 1 && r.isPlainArray(value)) flatOrigins(r, frame, value, depth - 1, into);
    else into.push(origins[i]!);
  });
}

const iterator =
  (kind: 'keys' | 'values' | 'entries'): ArrayModel =>
  (r, frame, self, run) => {
    const origins = elementOrigins(r, frame, self);
    const result = run() as object;
    let step = 0;
    r.heap.shadow(result).cell =
      kind === 'values'
        ? new StepCell(origins)
        : new StepCell([], (pair) => {
            if (kind === 'entries' && isObject(pair)) r.heap.shadow(pair).elements = [0, origins[step++]!];
          });
    return result;
  };

const models: Record<string, ArrayModel> = {
  push(r, frame, self, run) {
    const start = self.length;
    const elements = (r.heap.shadow(self).elements ??= []);
    const result = run();
    frame.origins!.forEach((origin, i) => (elements[start + i] = origin));
    inserted(r, frame, self, start, 0, frame.origins!);
    return result;
  },
  pop(r, frame, self, run) {
    const last = self.length - 1;
    const shadow = r.heap.shadow(self);
    const result = run();
    if (last >= 0) {
      r.moved = r.elementOrigin(shadow, last, result, frame.site, frame.decision);
      if (shadow.elements && shadow.elements.length > last) shadow.elements.length = last;
      inserted(r, frame, self, last, 1, []);
    }
    return result;
  },
  shift(r, frame, self, run) {
    const had = self.length > 0;
    const shadow = r.heap.shadow(self);
    const result = run();
    if (had) {
      const origin = r.elementOrigin(shadow, 0, result, frame.site, frame.decision);
      shadow.elements?.shift();
      inserted(r, frame, self, 0, 1, []);
      r.moved = origin;
    }
    return result;
  },
  unshift(r, frame, self, run) {
    const result = run();
    (r.heap.shadow(self).elements ??= []).unshift(...frame.origins!);
    inserted(r, frame, self, 0, 0, frame.origins!);
    return result;
  },
  splice(r, frame, self, run) {
    if (!frame.args.slice(0, 2).every(isPrimitive)) return run();
    const origins = elementOrigins(r, frame, self);
    const length = self.length;
    const result = run() as unknown[];
    const removed = origins.splice(
      ...(frame.args.slice(0, 2) as [number, number]),
      ...frame.origins!.slice(2),
    );
    setElements(r, result, removed);
    r.heap.shadow(self).elements = origins;
    const wanted = Math.trunc(Number(frame.args[0])) || 0;
    const start = wanted < 0 ? Math.max(length + wanted, 0) : Math.min(wanted, length);
    inserted(r, frame, self, start, removed.length, frame.origins!.slice(2));
    return result;
  },
  at(r, frame, self, run) {
    const result = run();
    if (!isPrimitive(frame.args[0])) return result;
    const wanted = Math.trunc(Number(frame.args[0])) || 0;
    const index = wanted < 0 ? self.length + wanted : wanted;
    if (index >= 0 && index < self.length) {
      r.moved = r.elementOrigin(r.heap.shadow(self), index, result, frame.site, frame.decision);
    }
    return result;
  },
  map(r, frame, self, run) {
    const origins = new Array<number>(self.length).fill(0);
    const result = eachElement(r, frame, self, run, (_o, _result, index) => (origins[index] = r.o));
    setElements(r, result, origins);
    return result;
  },
  filter(r, frame, self, run) {
    const origins: number[] = [];
    const result = eachElement(r, frame, self, run, (origin, kept) => {
      if (kept) origins.push(origin);
    });
    setElements(r, result, origins);
    return result;
  },
  flatMap(r, frame, self, run) {
    const origins: number[] = [];
    const result = eachElement(r, frame, self, run, (_o, part) => {
      if (r.isPlainArray(part)) origins.push(...elementOrigins(r, frame, part));
      else origins.push(r.o);
    });
    setElements(r, result, origins);
    return result;
  },
  flat(r, frame, self, run) {
    const result = run();
    if (!isPrimitive(frame.args[0])) return result;
    const origins: number[] = [];
    flatOrigins(r, frame, self, frame.args[0] === undefined ? 1 : Number(frame.args[0]), origins);
    setElements(r, result, origins);
    return result;
  },
  concat(r, frame, self, run) {
    const origins = elementOrigins(r, frame, self);
    frame.args.forEach((arg, i) => {
      if (r.isPlainArray(arg)) for (const origin of elementOrigins(r, frame, arg)) origins.push(origin);
      else origins.push(frame.origins![i]!);
    });
    const result = run();
    setElements(r, result, origins);
    return result;
  },
  fill(r, frame, self, run) {
    if (!frame.args.slice(1).every(isPrimitive)) return run();
    const origins = elementOrigins(r, frame, self);
    const result = run();
    refilled(
      r,
      frame,
      self,
      origins.fill(frame.origins![0]!, frame.args[1] as number, frame.args[2] as number),
    );
    r.moved = frame.selfOrigin;
    return result;
  },
  copyWithin(r, frame, self, run) {
    if (!frame.args.every(isPrimitive)) return run();
    const origins = elementOrigins(r, frame, self);
    const result = run();
    refilled(r, frame, self, Reflect.apply(frame.fn as Method, origins, frame.args) as number[]);
    r.moved = frame.selfOrigin;
    return result;
  },
  reverse(r, frame, self, run) {
    const origins = elementOrigins(r, frame, self);
    const result = run();
    refilled(r, frame, self, origins.reverse());
    r.moved = frame.selfOrigin;
    return result;
  },
  with(r, frame, self, run) {
    const origins = elementOrigins(r, frame, self);
    const result = run();
    if (isPrimitive(frame.args[0]))
      setElements(r, result, origins.with(Number(frame.args[0]), frame.origins![1] ?? 0));
    return result;
  },
  toSpliced(r, frame, self, run) {
    if (!frame.args.slice(0, 2).every(isPrimitive)) return run();
    const origins = elementOrigins(r, frame, self);
    const result = run();
    origins.splice(...(frame.args.slice(0, 2) as [number, number]), ...frame.origins!.slice(2));
    setElements(r, result, origins);
    return result;
  },
  slice: parallel,
  toReversed: parallel,
  sort: sort(true),
  toSorted: sort(false),
  reduce: reduce(false),
  reduceRight: reduce(true),
  find: search,
  findLast: search,
  findIndex: test,
  findLastIndex: test,
  some: test,
  every: test,
  forEach: test,
  keys: iterator('keys'),
  values: iterator('values'),
  entries: iterator('entries'),
};

export function installArrayModels(recorder: Modules): void {
  const prototype = Array.prototype as unknown as Record<string, Method>;
  for (const [name, model] of Object.entries(models)) {
    const builtin = prototype[name];
    if (!builtin) continue;
    recorder.models.set(builtin, (_r, frame) => {
      const { self } = frame;
      const run = (args = frame.args): unknown => Reflect.apply(builtin, self, args);
      // Array-likes, proxies and calls from unrecorded code keep the plain builtin.
      if (!isArray(self) || recorder.isProxy(self) || shadowOf(self)?.hasAccessors) return run();
      return model(recorder, frame, self, run);
    });
  }
  recorder.models.set(Array.from, (_r, frame) => arrayFrom(recorder, frame));
  recorder.models.set(Array.of, (_r, frame) => {
    const result = Reflect.apply(frame.fn as Method, frame.self, frame.args) as unknown[];
    setElements(recorder, result, frame.origins!.slice());
    return result;
  });
  const construction: Model = (_r, frame) => {
    const result = Reflect.construct(frame.fn as ArrayConstructor, frame.args) as unknown[];
    if (frame.args.length !== 1 || typeof frame.args[0] !== 'number')
      setElements(recorder, result, frame.origins!.slice());
    else recorder.heap.shadow(result).elements = [];
    return result;
  };
  recorder.models.set(Array, construction);
  recorder.constructors.set(Array, construction);
}

function arrayFrom(r: Modules, frame: Frame): unknown {
  const { 0: source, 1: callback, 2: thisArg } = frame.args;
  const run = (args: unknown[]): unknown => Reflect.apply(frame.fn as Method, frame.self, args);
  if (callback !== undefined && typeof callback !== 'function') return run(frame.args);
  const origins: number[] = [];
  const convert = (value: unknown, origin: number, index: number): unknown => {
    if (!callback) {
      origins.push(origin);
      return value;
    }
    const result = r.invoke(frame, callback, frame.origins![1]!, thisArg, [value, index], [origin, 0]);
    origins.push(r.o);
    return result;
  };
  let result: unknown;
  if (isObject(source) && typeof (source as Iterable<unknown>)[Symbol.iterator] === 'function') {
    const items = r.each(frame.site, frame.decision, source, frame.origins![0]!, '');
    result = run([items, (one: { v: unknown; o: number }, i: number) => convert(one.v, one.o, i)]);
  } else if (isObject(source)) {
    const shadow = r.heap.shadow(source);
    result = run([
      source,
      (value: unknown, i: number) => convert(value, r.slot(shadow, i) || shadow.base, i),
    ]);
  } else return run(frame.args);
  setElements(r, result, origins);
  return result;
}
