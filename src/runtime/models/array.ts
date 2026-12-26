import { CallFlag, EventKind } from '../../trace/kinds.js';
import { type Frame, isObject } from '../core.js';
import type { Model } from '../calls.js';
import { Origins, shadowOf, StepCell } from '../heap.js';
import type { Modules } from '../modules.js';
import { eachPosition, isArray, joined, List, listOf, SafeMap, sparsePositions } from '../safe.js';
import { Trust } from '../trust.js';

const { max, min, trunc } = Math;
const { entries: objectEntries } = Object;
const { apply, construct } = Reflect;

type Method = (...args: unknown[]) => unknown;
type ArrayModel = (r: Modules, frame: Frame, self: unknown[], run: (args?: unknown[]) => unknown) => unknown;

const { hasOwn } = Object;
const NONE: number[] = [];

/** The origins from `start` to `end`. */
function cut(origins: number[], start: number, end = origins.length): number[] {
  const positions = sparsePositions(origins);
  if (!positions) return listOf(origins, start, end);
  const part: number[] = new List();
  for (let i = 0; i < positions.length; i++) {
    const position = positions[i]!;
    if (position >= start && position < end) part[position - start] = origins[position]!;
  }
  part.length = max(end - start, 0);
  return part;
}

function reversed(list: number[]): number[] {
  const { length } = list;
  const result: number[] = new List();
  for (let i = 0; i < length; i++) result[i] = list[length - 1 - i]!;
  return result;
}

function append(list: number[], more: number[]): void {
  const { length } = list;
  eachPosition(more, (position) => (list[length + position] = more[position]!));
  list.length = length + more.length;
}

/** Origins that gave exactly the elements of an array. Holes have none. */
function exactOrigins(r: Modules, frame: Frame, list: unknown[]): number[] {
  const origins = new List<number>(list.length);
  for (let i = 0; i < origins.length; i++) origins[i] = exactOrigin(r, frame, list, i);
  return origins;
}

function exactOrigin(r: Modules, frame: Frame, list: unknown[], index: number): number {
  if (!hasOwn(list, index)) return 0;
  return r.partOf(list, r.heap.shadow(list), index, list[index], 0, frame.site, frame.id);
}

/** Origins of all elements of an array as far as they are known. */
export function elementOrigins(r: Modules, list: unknown[]): number[] {
  const { elements } = r.heap.shadow(list);
  const origins = new List<number>(list.length);
  eachPosition(list, (position) => {
    const origin = elements?.get(position) ?? 0;
    origins[position] = r.recalls(origin, list[position]) ? origin : 0;
  });
  return origins;
}

/** Gives a new array the origins of its elements. Those that are not known come from the call. */
export function setElements(r: Modules, value: unknown, origins: number[], call: number): void {
  if (!isArray(value) || value.length !== origins.length) return;
  const shadow = r.heap.shadow(value);
  shadow.elements = new Origins(origins);
  shadow.base = call;
}

/** Runs a builtin for which the model does not fit. */
function unmodelled(r: Modules, frame: Frame, run: () => unknown): unknown {
  r.handOver(frame, Trust.Changes);
  return run();
}

/**
 * Runs a builtin that puts all elements in another order. When nearly all of them are holes, the new order is not
 * recorded: what stands where is looked up afterwards.
 */
function rearrangesFew(r: Modules, frame: Frame, list: unknown[], run: () => unknown): boolean {
  if (sparsePositions(list) === null) return false;
  unmodelled(r, frame, run);
  moved(r, list, new List<number>(list.length));
  r.moved = frame.selfOrigin;
  return true;
}

const isPrimitive = (value: unknown): boolean => !isObject(value);

function arePrimitive(values: unknown[], from = 0, to = values.length): boolean {
  for (let i = from; i < to && i < values.length; i++) if (isObject(values[i])) return false;
  return true;
}

function moved(r: Modules, list: unknown[], origins: number[]): void {
  const shadow = r.heap.shadow(list);
  shadow.elements = new Origins(origins);
  shadow.movedFrom = 0;
  r.resized(list, shadow);
}

/** Notes a change of a part of an array. The elements of `origins` are at `start` now. */
function inserted(
  r: Modules,
  frame: Frame,
  list: unknown[],
  start: number,
  removed: number,
  origins: number[],
): void {
  const shadow = r.heap.shadow(list);
  r.resized(list, shadow);
  shadow.movedFrom = min(shadow.movedFrom, start);
  r.noteChange(shadow, EventKind.Splice, frame, [start, removed, origins.length], origins);
  for (let i = 0; i < origins.length; i++) r.shares(shadow, list[start + i]);
}

function refilled(r: Modules, frame: Frame, list: unknown[], origins: number[]): void {
  moved(r, list, origins);
  r.noteChange(r.heap.shadow(list), EventKind.Refill, frame, [origins.length], origins);
}

/** Origins of the arguments from `start` on, for storing them. */
function argumentOrigins(r: Modules, frame: Frame, start = 0): number[] {
  const { args, origins } = frame;
  const found: number[] = new List();
  for (let i = start; i < args.length; i++)
    found[i - start] = r.carried(origins![i] ?? 0, args[i], frame.site, frame.id);
  return found;
}

/** Finds the origins of reordered values. Equal values keep their order, because sorting is stable. */
class Reordering {
  private readonly byValue = new SafeMap<unknown, { origins: number[]; taken: number }>();
  constructor(values: unknown[], origins: number[]) {
    for (let i = 0; i < values.length; i++) {
      if (!(i in values)) continue;
      const known = this.byValue.get(values[i]);
      if (known) known.origins[known.origins.length] = origins[i]!;
      else this.byValue.set(values[i], { origins: listOf([origins[i]!]), taken: 0 });
    }
  }
  /** Origin of a value when only one element has it, otherwise 0. */
  only(value: unknown): number {
    const known = this.byValue.get(value);
    return known?.origins.length === 1 ? known.origins[0]! : 0;
  }
  /** Forgets origins of values that occur more than once. */
  forgetEqual(): void {
    this.byValue.forEach(({ origins }, value) => {
      if (origins.length > 1 && isPrimitive(value)) for (let i = 0; i < origins.length; i++) origins[i] = 0;
    });
  }
  take(values: unknown[]): number[] {
    const taken: number[] = new List();
    for (let i = 0; i < values.length; i++) {
      const known = this.byValue.get(values[i]);
      taken[i] = known?.origins[known.taken++] ?? 0;
    }
    return taken;
  }
}

type Visit = (origin: number, result: unknown, index: number, value: unknown) => void;

/** A recorded callback shows the position as its parameter; for others, such as `parseInt`, it needs an event. */
const positionOrigin = (r: Modules, frame: Frame, callback: object, index: number): number =>
  r.siteOf(callback) > 0 ? 0 : r.carried(0, index, frame.site, frame.id);

/**
 * The arguments for a builtin with a callback of the form (value, index, array), whose calls are recorded. `visit`
 * sees the result of each call.
 */
function watched(r: Modules, frame: Frame, self: unknown[], visit?: Visit): unknown[] {
  const { 0: callback, 1: thisArg } = frame.args;
  if (typeof callback !== 'function') return frame.args;
  const shadow = r.heap.shadow(self);
  const wrapped = (value: unknown, index: number, list: unknown): unknown => {
    const origin = r.partOf(self, shadow, index, value, 0, frame.site, frame.id);
    const args = [value, index, list];
    const origins = [origin, positionOrigin(r, frame, callback, index), frame.selfOrigin];
    const call = r.callback(frame, callback, frame.origins![0]!, thisArg, args, origins, index);
    const result = r.done(call, apply(r.f as Method, r.self, r.a));
    visit?.(origin, result, index, value);
    return result;
  };
  return joined([wrapped as unknown], listOf(frame.args, 1));
}

const reduce =
  (fromRight: boolean): ArrayModel =>
  (r, frame, self, run) => {
    const { 0: callback } = frame.args;
    if (typeof callback !== 'function') return run();
    const shadow = r.heap.shadow(self);
    const at = (i: number, value: unknown) => r.partOf(self, shadow, i, value, 0, frame.site, frame.id);
    let origin = frame.args.length > 1 ? frame.origins![1]! : -1;
    const wrapped = (total: unknown, value: unknown, index: number, list: unknown): unknown => {
      if (origin === -1) {
        let first = fromRight ? self.length - 1 : 0;
        while (first !== index && !(first in self)) first += fromRight ? -1 : 1;
        origin = at(first, total);
      }
      const position = positionOrigin(r, frame, callback, index);
      const origins = [origin, at(index, value), position, frame.selfOrigin];
      const call = r.callback(
        frame,
        callback,
        frame.origins![0]!,
        undefined,
        [total, value, index, list],
        origins,
      );
      const result = r.done(call, apply(r.f as Method, r.self, r.a));
      origin = r.o;
      return result;
    };
    const args = joined([wrapped as unknown], listOf(frame.args, 1));
    const result = apply(frame.fn as Method, self, args);
    if (origin === -1) {
      // The only element is the result.
      let only = 0;
      while (only < self.length && !hasOwn(self, only)) only++;
      if (only < self.length) origin = at(only, result);
    }
    r.moved = origin === -1 ? 0 : origin;
    return result;
  };

const search: ArrayModel = (r, frame, self) => {
  let found = 0;
  const args = watched(r, frame, self, (origin, matched) => {
    if (matched) found = origin;
  });
  const result = apply(frame.fn as Method, self, args);
  r.moved = found;
  return result;
};

const test: ArrayModel = (r, frame, self) => apply(frame.fn as Method, self, watched(r, frame, self));

/** A number as a text, or a text that is exactly how a number is written as that number. */
export function otherType(value: unknown): string | number | undefined {
  if (typeof value === 'number') return String(value);
  if (typeof value !== 'string') return undefined;
  const number = Number(value);
  return String(number) === value ? number : undefined;
}

const hasElement = Array.prototype.includes;

/** Notes for a search without a result that the array has the same element as a text or as a number. */
const lookup: ArrayModel = (r, frame, self, run) => {
  if (!arePrimitive(frame.args, 1)) return unmodelled(r, frame, run);
  const result = run();
  if ((result !== false && result !== -1) || frame.args.length !== 1) return result;
  const other = otherType(frame.args[0]);
  if (other !== undefined && apply(hasElement, self, [other])) r.log.flag(frame.id, CallFlag.OtherType);
  return result;
};

/** The position that an argument of a builtin means; negative ones count from the end. */
function positionOf(argument: unknown, length: number, otherwise: number): number {
  if (argument === undefined) return otherwise;
  const wanted = trunc(Number(argument)) || 0;
  return wanted < 0 ? max(length + wanted, 0) : min(wanted, length);
}

const sort =
  (inPlace: boolean): ArrayModel =>
  (r, frame, self, run) => {
    const { 0: compare } = frame.args;
    if (inPlace && rearrangesFew(r, frame, self, run)) return self;
    const order = new Reordering(self, exactOrigins(r, frame, self));
    /** Equal values have changed places, so nobody can tell them apart any more. */
    let isUnstable = false;
    const from = (value: unknown): number =>
      order.only(value) || r.carried(0, value, frame.site, frame.id, frame.selfOrigin);
    const wrapped = (a: unknown, b: unknown): unknown => {
      const result = r.invoke(frame, compare, frame.origins![0]!, undefined, [a, b], [from(a), from(b)]);
      if (a === b && result !== 0) isUnstable = true;
      return result;
    };
    const result = run(typeof compare === 'function' ? [wrapped] : undefined);
    if (isUnstable) order.forgetEqual();
    if (inPlace) {
      const origins = order.take(self);
      for (let i = 0; i < origins.length; i++)
        if (hasOwn(self, i))
          origins[i] = r.carried(origins[i]!, self[i], frame.site, frame.id, frame.selfOrigin);
      refilled(r, frame, self, origins);
      r.moved = frame.selfOrigin;
    } else if (isArray(result)) setElements(r, result, order.take(result), frame.id);
    return result;
  };

function flatOrigins(r: Modules, list: unknown[], depth: number, into: number[]): void {
  const origins = elementOrigins(r, list);
  eachPosition(list, (position) => {
    if (!(position in list)) return;
    const value = list[position];
    if (depth >= 1 && r.isPlainArray(value)) flatOrigins(r, value, depth - 1, into);
    else into[into.length] = origins[position]!;
  });
}

const iterator =
  (kind: 'keys' | 'values' | 'entries'): ArrayModel =>
  (r, frame, self, run) => {
    const result = run() as object;
    let step = 0;
    const at = (value: unknown): number =>
      step < self.length && hasOwn(self, step)
        ? r.partOf(self, r.heap.shadow(self), step, value, 0, frame.site, frame.id)
        : 0;
    r.heap.shadow(result).cell = new StepCell((value) => {
      let origin = 0;
      if (kind === 'values') origin = at(value);
      else if (kind === 'entries' && isArray(value)) {
        setElements(r, value, listOf([0, at(value[1])]), frame.id);
      }
      step++;
      return origin;
    });
    return result;
  };

const models: Record<string, ArrayModel> = {
  push(r, frame, self, run) {
    const start = self.length;
    const origins = argumentOrigins(r, frame);
    const elements = r.elementsOf(self, r.heap.shadow(self));
    const result = run();
    elements.replace(start, 0, origins);
    if (origins.length) inserted(r, frame, self, start, 0, origins);
    return result;
  },
  pop(r, frame, self, run) {
    const last = self.length - 1;
    if (last < 0) return run();
    const origin = exactOrigin(r, frame, self, last);
    const elements = r.elementsOf(self, r.heap.shadow(self));
    const result = run();
    elements.resize(last);
    inserted(r, frame, self, last, 1, []);
    r.moved = origin;
    return result;
  },
  shift(r, frame, self, run) {
    if (self.length === 0) return run();
    const origin = exactOrigin(r, frame, self, 0);
    const elements = r.elementsOf(self, r.heap.shadow(self));
    const result = run();
    elements.replace(0, 1, NONE);
    inserted(r, frame, self, 0, 1, []);
    r.moved = origin;
    return result;
  },
  unshift(r, frame, self, run) {
    const origins = argumentOrigins(r, frame);
    const elements = r.elementsOf(self, r.heap.shadow(self));
    const result = run();
    elements.replace(0, 0, origins);
    if (origins.length) inserted(r, frame, self, 0, 0, origins);
    return result;
  },
  splice(r, frame, self, run) {
    if (!arePrimitive(frame.args, 0, 2)) return unmodelled(r, frame, run);
    const added = argumentOrigins(r, frame, 2);
    const elements = r.elementsOf(self, r.heap.shadow(self));
    const { length } = self;
    const result = run() as unknown[];
    const removed = result.length;
    const start = positionOf(frame.args[0], length, 0);
    // A program can remove the elements of a long array one by one, so the others are not looked at.
    const known = new List<number>(removed);
    eachPosition(result, (position) => {
      const origin = elements.get(start + position);
      known[position] = r.recalls(origin, result[position]) ? origin : 0;
    });
    setElements(r, result, known, frame.id);
    elements.replace(start, removed, added);
    if (removed || added.length) inserted(r, frame, self, start, removed, added);
    return result;
  },
  at(r, frame, self, run) {
    const result = run();
    if (!isPrimitive(frame.args[0])) return result;
    const wanted = trunc(Number(frame.args[0])) || 0;
    const index = wanted < 0 ? self.length + wanted : wanted;
    if (index >= 0 && index < self.length)
      r.moved = r.elementOrigin(self, r.heap.shadow(self), index, result, frame.site, frame.id);
    return result;
  },
  map(r, frame, self) {
    const origins: number[] = new List();
    if (sparsePositions(self)) origins.length = self.length;
    else for (let i = 0; i < self.length; i++) origins[i] = 0;
    const args = watched(r, frame, self, (_o, _result, index) => (origins[index] = r.o));
    const result = apply(frame.fn as Method, self, args);
    setElements(r, result, origins, frame.id);
    return result;
  },
  filter(r, frame, self) {
    const origins: number[] = new List();
    const args = watched(r, frame, self, (origin, kept) => {
      if (kept) origins[origins.length] = origin;
    });
    const result = apply(frame.fn as Method, self, args);
    setElements(r, result, origins, frame.id);
    return result;
  },
  flatMap(r, frame, self) {
    const origins: number[] = new List();
    const args = watched(r, frame, self, (_o, part) => {
      if (r.isPlainArray(part)) append(origins, elementOrigins(r, part));
      else origins[origins.length] = r.o;
    });
    const result = apply(frame.fn as Method, self, args);
    setElements(r, result, origins, frame.id);
    return result;
  },
  flat(r, frame, self, run) {
    const result = run();
    if (!isPrimitive(frame.args[0])) return result;
    const origins: number[] = new List();
    flatOrigins(r, self, frame.args[0] === undefined ? 1 : Number(frame.args[0]), origins);
    setElements(r, result, origins, frame.id);
    return result;
  },
  concat(r, frame, self, run) {
    const origins = elementOrigins(r, self);
    for (let i = 0; i < frame.args.length; i++) {
      const arg = frame.args[i];
      if (r.isPlainArray(arg)) append(origins, elementOrigins(r, arg));
      else origins[origins.length] = r.recalls(frame.origins![i]!, arg) ? frame.origins![i]! : 0;
    }
    const result = run();
    setElements(r, result, origins, frame.id);
    return result;
  },
  fill(r, frame, self, run) {
    if (!arePrimitive(frame.args, 1)) return unmodelled(r, frame, run);
    if (rearrangesFew(r, frame, self, run)) return self;
    const origins = exactOrigins(r, frame, self);
    const value = r.carried(frame.origins![0] ?? 0, frame.args[0], frame.site, frame.id);
    const result = run();
    const end = positionOf(frame.args[2], origins.length, origins.length);
    for (let i = positionOf(frame.args[1], origins.length, 0); i < end; i++) origins[i] = value;
    refilled(r, frame, self, origins);
    r.moved = frame.selfOrigin;
    return result;
  },
  copyWithin(r, frame, self, run) {
    if (!arePrimitive(frame.args)) return unmodelled(r, frame, run);
    if (rearrangesFew(r, frame, self, run)) return self;
    const origins = exactOrigins(r, frame, self);
    const result = run();
    refilled(r, frame, self, apply(frame.fn as Method, origins, frame.args) as number[]);
    r.moved = frame.selfOrigin;
    return result;
  },
  reverse(r, frame, self, run) {
    if (rearrangesFew(r, frame, self, run)) return self;
    const origins = exactOrigins(r, frame, self);
    const result = run();
    refilled(r, frame, self, reversed(origins));
    r.moved = frame.selfOrigin;
    return result;
  },
  with(r, frame, self, run) {
    const origins = elementOrigins(r, self);
    const result = run();
    if (isPrimitive(frame.args[0])) setElements(r, result, origins, frame.id);
    if (isPrimitive(frame.args[0]) && isArray(result)) {
      const index = trunc(Number(frame.args[0])) || 0;
      const value = r.carried(frame.origins![1] ?? 0, frame.args[1], frame.site, frame.id);
      r.heap.shadow(result).elements!.set(index < 0 ? self.length + index : index, value);
    }
    return result;
  },
  toSpliced(r, frame, self, run) {
    if (!arePrimitive(frame.args, 0, 2)) return run();
    const known = elementOrigins(r, self);
    const added = argumentOrigins(r, frame, 2);
    const result = run() as unknown[];
    const start = positionOf(frame.args[0], known.length, 0);
    const removed = known.length + added.length - result.length;
    const origins = cut(known, 0, start);
    append(origins, added);
    append(origins, cut(known, start + removed));
    setElements(r, result, origins, frame.id);
    return result;
  },
  slice(r, frame, self, run) {
    if (!arePrimitive(frame.args)) return run();
    const origins = elementOrigins(r, self);
    const result = run();
    const start = positionOf(frame.args[0], origins.length, 0);
    const end = positionOf(frame.args[1], origins.length, origins.length);
    setElements(r, result, cut(origins, start, end), frame.id);
    return result;
  },
  toReversed(r, frame, self, run) {
    const origins = elementOrigins(r, self);
    const result = run();
    setElements(r, result, reversed(origins), frame.id);
    return result;
  },
  sort: sort(true),
  toSorted: sort(false),
  reduce: reduce(false),
  reduceRight: reduce(true),
  find: search,
  findLast: search,
  includes: lookup,
  indexOf: lookup,
  lastIndexOf: lookup,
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
  for (const [name, model] of objectEntries(models)) {
    const builtin = prototype[name];
    if (!builtin) continue;
    recorder.models.set(builtin, (_r, frame) => {
      const { self } = frame;
      const run = (args = frame.args): unknown => apply(builtin, self, args);
      // Array-likes and proxies keep the plain builtin.
      if (!isArray(self) || recorder.isProxy(self) || shadowOf(self)?.hasAccessors)
        return unmodelled(recorder, frame, run);
      return model(recorder, frame, self, run);
    });
  }
  recorder.models.set(Array.from, (_r, frame) => arrayFrom(recorder, frame));
  recorder.models.set(Array.of, (_r, frame) => {
    const result = apply(frame.fn as Method, frame.self, frame.args) as unknown[];
    setElements(recorder, result, argumentOrigins(recorder, frame), frame.id);
    return result;
  });
  const construction: Model = (_r, frame) => {
    const result = construct(frame.fn as ArrayConstructor, frame.args) as unknown[];
    if (frame.args.length !== 1 || typeof frame.args[0] !== 'number')
      setElements(recorder, result, argumentOrigins(recorder, frame), frame.id);
    else recorder.elementsOf(result, recorder.heap.shadow(result));
    return result;
  };
  recorder.models.set(Array, construction);
  recorder.constructors.set(Array, construction);
}

function arrayFrom(r: Modules, frame: Frame): unknown {
  const { 0: source, 1: callback, 2: thisArg } = frame.args;
  const run = (args: unknown[]): unknown => apply(frame.fn as Method, frame.self, args);
  if (callback !== undefined && typeof callback !== 'function') return run(frame.args);
  const origins: number[] = new List();
  const convert = (value: unknown, origin: number, index: number): unknown => {
    if (!callback) {
      origins[origins.length] = origin;
      return value;
    }
    const result = r.invoke(frame, callback, frame.origins![1]!, thisArg, [value, index], [origin, 0]);
    origins[origins.length] = r.o;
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
      (value: unknown, i: number) =>
        convert(
          value,
          hasOwn(source, i)
            ? r.partOf(source, shadow, i, value, frame.origins![0]!, frame.site, frame.id)
            : 0,
          i,
        ),
    ]);
  } else return run(frame.args);
  setElements(r, result, origins, frame.id);
  return result;
}
