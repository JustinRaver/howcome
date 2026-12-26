import { types } from 'node:util';
import { EventKind, ThrowWay } from '../../trace/kinds.js';
import { type Frame, isObject } from '../core.js';
import { type Cell, CellState, close, newCell, newSlots, promiseCellOf } from '../heap.js';
import type { Modules } from '../modules.js';
import { joined, List, listOf, valueIn } from '../safe.js';
import { elementOrigins, setElements } from './array.js';

const { hasOwn } = Object;
const { any } = Promise;
const { apply, construct } = Reflect;

type Callback = (value: unknown) => unknown;
const promiseThen = Promise.prototype.then;

/** Announces that a promise got its result from `origin`, or from another promise. */
function resolveCell(cell: Cell, value: unknown, origin: number): void {
  close(cell, CellState.Resolved, value);
  cell.origin = origin;
  cell.link = promiseCellOf(value);
}

/** Runs a callback of a promise. No recorded code is running at that moment. */
function runLater(r: Modules, frame: Frame, position: number, value: unknown, origin: number): unknown {
  r.heap.epoch++;
  r.native = 0;
  r.pending = null;
  return r.invoke(frame, frame.args[position], frame.origins![position]!, undefined, [value], [origin]);
}

function attach(r: Modules, frame: Frame, onValue: number, onError: number): unknown {
  const source = frame.self;
  const run = (args: unknown[]): unknown => apply(promiseThen, source, args);
  if (!types.isPromise(source)) return apply(frame.fn as Callback, source, frame.args as [unknown]);
  const result = newCell(frame.id);
  const from = promiseCellOf(source);
  const goOn = (position: number, value: unknown, origin: number): unknown => {
    try {
      const next = runLater(r, frame, position, value, origin);
      resolveCell(result, next, r.o);
      return next;
    } catch (error) {
      close(result, CellState.Rejected, error);
      throw error;
    }
  };
  const fulfilled = (value: unknown): unknown => {
    const origin = from ? r.promiseOrigin(from, value) : frame.selfOrigin;
    if (from) close(from, CellState.Resolved, value);
    if (typeof frame.args[onValue] === 'function') return goOn(onValue, value, origin);
    close(result, CellState.Resolved, value);
    result.origin = origin;
    return value;
  };
  const rejected = (error: unknown): unknown => {
    if (r.thrownAt(error) === 0) r.noteRejection(frame, error, frame.selfOrigin, ThrowWay.Rejected);
    if (from) close(from, CellState.Rejected, error);
    if (typeof frame.args[onError] !== 'function') {
      close(result, CellState.Rejected, error);
      throw error;
    }
    r.settleError(error);
    return goOn(onError, error, r.thrownAt(error));
  };
  const made = run([fulfilled, rejected]);
  if (isObject(made)) r.heap.shadow(made).cell = result;
  return made;
}

function attachFinally(r: Modules, frame: Frame): unknown {
  const { 0: callback } = frame.args;
  const native = frame.fn as Callback;
  if (typeof callback !== 'function') return apply(native, frame.self, frame.args as [unknown]);
  const run = (): unknown => {
    r.heap.epoch++;
    r.native = 0;
    r.pending = null;
    return r.invoke(frame, callback, frame.origins![0]!, undefined, [], []);
  };
  const made = apply(native, frame.self, [run]) as object;
  r.heap.shadow(made).cell = promiseCellOf(frame.self);
  return made;
}

/** Makes calls of a `resolve` function tell the cell of the promise where the value came from. */
function watchResolve(r: Modules, resolve: Callback, cell: Cell): void {
  let settled = false;
  r.heap.shadow(resolve).model = (_r: unknown, frame: Frame): unknown => {
    const { 0: value } = frame.args;
    if (!settled) {
      settled = true;
      const event = r.note(EventKind.Return, frame, [], [], value, 0, frame.origins![0] ?? 0);
      resolveCell(cell, value, event);
    }
    return apply(resolve, frame.self, frame.args as [unknown]);
  };
}

function watchReject(r: Modules, reject: Callback, cell: Cell): void {
  r.heap.shadow(reject).model = (_r: unknown, frame: Frame): unknown => {
    const { 0: error } = frame.args;
    close(cell, CellState.Rejected, error);
    if (r.thrownAt(error) === 0) r.noteRejection(frame, error, frame.origins![0] ?? 0, ThrowWay.Rejects);
    return apply(reject, frame.self, frame.args as [unknown]);
  };
}

function construction(r: Modules, frame: Frame): unknown {
  const { 0: executor } = frame.args;
  if (typeof executor !== 'function')
    return construct(frame.fn as PromiseConstructor, frame.args as [() => void]);
  const cell = newCell(frame.id);
  const made = new (frame.fn as PromiseConstructor)((resolve, reject) => {
    watchResolve(r, resolve, cell);
    watchReject(r, reject, cell);
    try {
      r.invoke(frame, executor, frame.origins![0]!, undefined, [resolve, reject], [0, 0]);
    } catch (error) {
      close(cell, CellState.Rejected, error);
      r.keepEscaped(error);
      throw error;
    }
  });
  r.heap.shadow(made).cell = cell;
  return made;
}

type Combine = (r: Modules, value: unknown, inputs: unknown[], origins: number[], call: number) => void;

const originOfInput = (r: Modules, input: unknown, origin: number): number => {
  const cell = promiseCellOf(input);
  return cell ? r.cellOrigin(cell) : origin;
};

const combineAll: Combine = (r, value, inputs, origins, call) => {
  if (!r.isPlainArray(value)) return;
  const known: number[] = new List();
  for (let i = 0; i < inputs.length; i++) {
    const origin = originOfInput(r, inputs[i], origins[i]!);
    known[i] = r.recalls(origin, value[i]) ? origin : 0;
  }
  setElements(r, value, known, call);
};

const combineSettled: Combine = (r, value, inputs, origins, call) => {
  if (!r.isPlainArray(value)) return;
  r.heap.shadow(value).base = call;
  for (let i = 0; i < value.length; i++) {
    const outcome = value[i];
    // Code that is not recorded can have changed the list before.
    if (!isObject(outcome) || r.isProxy(outcome)) continue;
    r.heap.shadow(outcome).base = call;
    if (hasOwn(outcome, 'value')) {
      const named = newSlots();
      const origin = originOfInput(r, inputs[i], origins[i]!);
      named.value = r.recalls(origin, valueIn(outcome, 'value')) ? origin : 0;
      r.heap.shadow(outcome).named = named;
    } else r.settleError(valueIn(outcome, 'reason'));
  }
};

/** Which input of `race` or `any` came first; -1 as long as that is not known. */
function firstSettled(r: Modules, inputs: unknown[], isAny: boolean): { position: number } {
  const first = { position: -1 };
  // Asking an object with a `then` of its own would run that a second time.
  const isThenable = (one: unknown): boolean =>
    isObject(one) && !types.isPromise(one) && (types.isProxy(one) || 'then' in one);
  for (let i = 0; i < inputs.length; i++) if (isThenable(inputs[i])) return first;
  for (let i = 0; i < inputs.length; i++) {
    const one = inputs[i];
    const won = (): void => {
      if (first.position < 0) first.position = i;
    };
    const lost = (error: unknown): void => {
      if (isAny || first.position >= 0) r.settleError(error);
      else won();
    };
    apply(promiseThen, types.isPromise(one) ? one : resolvePromise(one), [won, lost]);
  }
  return first;
}
const resolvePromise = Promise.resolve.bind(Promise);

/** `all`, `allSettled`, `race` and `any`. */
function combination(r: Modules, frame: Frame, combine: Combine | null): unknown {
  const made = apply(frame.fn as Callback, frame.self, frame.args as [unknown]) as object;
  const { 0: inputs } = frame.args;
  if (!r.isPlainArray(inputs)) return made;
  const list = listOf(inputs);
  const origins = elementOrigins(r, inputs);
  const cell = newCell(frame.id);
  const first = combine ? null : firstSettled(r, list, frame.fn === any);
  cell.settle = (value) => {
    if (combine) return combine(r, value, list, origins, frame.id);
    const position = first!.position;
    const origin = position < 0 ? 0 : originOfInput(r, list[position], origins[position]!);
    cell.origin = origin && r.fits(origin, value) ? origin : frame.id;
  };
  r.heap.shadow(made).cell = cell;
  return made;
}

/** Functions that call back later: the callback depends on the call that registered it. */
function scheduled(r: Modules, frame: Frame, firstArgument: number): unknown {
  const { args, origins } = frame;
  const { 0: callback } = args;
  if (typeof callback !== 'function') return apply(frame.fn as Callback, frame.self, args as [unknown]);
  const later = function (this: unknown, ...values: unknown[]): unknown {
    r.heap.epoch++;
    r.isLoading = false;
    r.native = 0;
    r.pending = null;
    return r.invoke(frame, callback, origins![0]!, this, listOf(values), listOf(origins!, firstArgument));
  };
  return apply(frame.fn as Callback, frame.self, joined([later as unknown], listOf(args, 1)) as [unknown]);
}

export function installPromiseModels(recorder: Modules): void {
  const { models } = recorder;
  const model = (builtin: unknown, run: (r: Modules, frame: Frame) => unknown): void => {
    if (builtin) models.set(builtin, (_r, frame) => run(recorder, frame));
  };
  recorder.constructors.set(Promise, (_r, frame) => construction(recorder, frame));
  model(promiseThen, (r, frame) => attach(r, frame, 0, 1));
  model(Promise.prototype.catch, (r, frame) =>
    // `catch` calls the `then` of the promise, which the program may have replaced.
    (frame.self as Promise<unknown> | undefined)?.then === promiseThen
      ? attach(r, frame, -1, 0)
      : (apply(frame.fn as Callback, frame.self, frame.args as [unknown]) as unknown),
  );
  model(Promise.prototype.finally, attachFinally);
  model(Promise.all, (r, frame) => combination(r, frame, combineAll));
  model(Promise.allSettled, (r, frame) => combination(r, frame, combineSettled));
  model(Promise.race, (r, frame) => combination(r, frame, null));
  model(Promise.any, (r, frame) => combination(r, frame, null));
  model(Promise.resolve, (r, frame) => {
    const made = apply(frame.fn as Callback, frame.self, frame.args as [unknown]) as object;
    if (made === frame.args[0]) r.moved = frame.origins![0]!;
    else resolveCell((r.heap.shadow(made).cell = newCell()), frame.args[0], frame.origins![0] ?? 0);
    return made;
  });
  model(Promise.reject, (r, frame) => {
    if (r.thrownAt(frame.args[0]) === 0)
      r.noteRejection(frame, frame.args[0], frame.origins![0] ?? 0, ThrowWay.Rejects);
    const made = apply(frame.fn as Callback, frame.self, frame.args as [unknown]) as object;
    close((r.heap.shadow(made).cell = newCell(frame.id)), CellState.Rejected, frame.args[0]);
    return made;
  });
  model(Promise.withResolvers, (r, frame) => {
    const made = apply(frame.fn as () => unknown, frame.self, []) as PromiseWithResolvers<unknown>;
    const cell = (r.heap.shadow(made.promise).cell = newCell(frame.id));
    watchResolve(r, made.resolve, cell);
    watchReject(r, made.reject, cell);
    return made;
  });
  model(globalThis.setTimeout, (r, frame) => scheduled(r, frame, 2));
  model(globalThis.setInterval, (r, frame) => scheduled(r, frame, 2));
  model(globalThis.setImmediate, (r, frame) => scheduled(r, frame, 1));
  model(globalThis.queueMicrotask, (r, frame) => scheduled(r, frame, 1));
  if (typeof process !== 'undefined') model(process.nextTick, (r, frame) => scheduled(r, frame, 1));
}
