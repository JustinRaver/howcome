import { EventKind } from '../trace/kinds.js';
import { Calls, notePassed, Spread } from './calls.js';
import { isObject, NO_TRIGGER } from './core.js';
import { notAFunction, notAsyncIterable, notIterable, typeError } from './messages.js';
import {
  type Cell,
  cellOf,
  CellState,
  close,
  Origins,
  promiseCellOf,
  type Shadow,
  shadowOf,
  sourceOf,
  StepCell,
} from './heap.js';
import { types } from 'node:util';
import { define, isArray, List, listOf, SafeMap } from './safe.js';

const { getPrototypeOf } = Object;
const { apply } = Reflect;

/** One element on its way from an iterator to a variable. `c` is the item itself, for patterns that need it. */
export interface Item {
  v: unknown;
  o: number;
  c: Item;
}

/** Hands out an array to `for await` one by one, and knows which element was the last one. */
class Turns {
  position = -1;
  // `instanceof` would run the traps of a proxy.
  readonly #isTurns = true;
  static is(value: unknown): value is Turns {
    return isObject(value) && #isTurns in value;
  }
  constructor(readonly list: unknown[]) {}
  [Symbol.iterator](): { next(): { done: boolean; value: unknown } } {
    return {
      next: () => {
        const done = ++this.position >= this.list.length;
        return { done, value: done ? undefined : this.list[this.position] };
      },
    };
  }
}

type Method = () => object;

/** Something that can be iterated, whose method for that was already looked up. */
class Opened {
  readonly #isOpened = true;
  static is(value: unknown): value is Opened {
    return isObject(value) && #isOpened in value;
  }
  constructor(
    readonly source: unknown,
    method: Method,
    isAsync: boolean,
  ) {
    const open = (): object => apply(method, source, []) as object;
    define(this, isAsync ? Symbol.asyncIterator : Symbol.iterator, open, false);
  }
}

const isNullish = (value: unknown): value is null | undefined => value === null || value === undefined;

const item = (value: unknown, origin: number): Item => {
  const made = { v: value, o: origin } as Item;
  made.c = made;
  return made;
};

const { hasOwn } = Object;
const { map: mapArray } = Array.prototype;
const arrayIterator = Array.prototype[Symbol.iterator];
const ArrayIteratorPrototype = getPrototypeOf([][Symbol.iterator]()) as { next: () => unknown };
const arrayIteratorNext = ArrayIteratorPrototype.next;

interface AnyIterator {
  next(value?: unknown): { done?: boolean; value: unknown };
  return?(value?: unknown): unknown;
}

/** Everything that hands out elements one by one: loops, patterns, spread and generators. */
export class Iteration extends Calls {
  /** An ordinary array whose iteration nobody changed, so that reading it by index cannot be noticed. */
  isPlainArray(value: unknown): value is unknown[] {
    return (
      isArray(value) &&
      !this.isProxy(value) &&
      value[Symbol.iterator] === arrayIterator &&
      ArrayIteratorPrototype.next === arrayIteratorNext &&
      !shadowOf(value)?.hasAccessors
    );
  }

  /** Origin of an element, for an event that keeps the value itself. */
  elementOrigin(
    list: unknown[],
    shadow: Shadow,
    index: number,
    value: unknown,
    s: number,
    d: number,
  ): number {
    const known = shadow.elements?.get(index) ?? 0;
    if (known !== 0)
      return this.fits(known, value) ? known : this.partOf(list, shadow, index, value, 0, s, d);
    return hasOwn(list, index) ? this.inherit(shadow.base, value) : 0;
  }

  /** An iterator that yields items. `advance` is called for each step and returns null at the end. */
  private items(
    s: number,
    d: number,
    value: unknown,
    origin: number,
    text: string,
  ): Iterable<Item> & Iterator<Item> {
    const recorder = this;
    let next: () => Item | null;
    let close: () => unknown = () => ({});
    let count = 0;
    this.meet(value);
    if (this.isPlainArray(value)) {
      const shadow = this.heap.shadow(value);
      next = () => {
        if (count >= value.length) return null;
        const element = value[count];
        const from = recorder.elementOrigin(value, shadow, count, element, s, d);
        return item(element, recorder.log.write(EventKind.Item, s, d, origin, from, count++, element));
      };
    } else {
      const iterator = this.open(s, d, value, origin, text);
      const { next: step } = iterator;
      const isCallable = typeof step === 'function';
      const cell = shadowOf(iterator)?.cell ?? null;
      next = () => {
        if (!isCallable) throw typeError(notAFunction(step));
        const { native, current } = recorder;
        recorder.trigger = d;
        recorder.native = 0;
        const result = apply(step, iterator, []) as { done?: boolean; value: unknown };
        recorder.trigger = NO_TRIGGER;
        if (!isObject(result)) throw typeError(`Iterator result ${String(result)} is not an object`);
        if (result.done) {
          recorder.native = native;
          recorder.current = current;
          return null;
        }
        const element = result.value;
        const from = recorder.resultOrigin(result, value, cell, count, element);
        recorder.native = native;
        recorder.current = current;
        return item(element, recorder.log.write(EventKind.Item, s, d, origin, from, count++, element));
      };
      close = () => {
        const { o } = recorder;
        const method = iterator.return;
        const result = method === undefined || method === null ? {} : apply(method, iterator, []);
        recorder.o = o;
        return result;
      };
    }
    let done = false;
    return {
      [Symbol.iterator]() {
        return this;
      },
      next() {
        const found = done ? null : next();
        if (found) return { done: false, value: found };
        if (!done)
          recorder.lastEnd = recorder.log.write(EventKind.ItemsEnd, s, d, origin, 0, count, undefined);
        done = true;
        return { done: true, value: undefined };
      },
      return() {
        return close() as IteratorResult<Item>;
      },
    };
  }

  /** Origin of the value in an iterator result. */
  private resultOrigin(
    result: object,
    source: unknown,
    cell: Cell | null,
    count: number,
    value: unknown,
  ): number {
    if (cell) {
      cell.settle?.(value);
      const origin = this.cellOrigin(cell);
      return this.fits(origin, value) ? origin : 0;
    }
    const made = shadowOf(result);
    if (made) return this.slot(made, 'value') || made.base;
    if (!isObject(source)) return 0;
    const shadow = shadowOf(source);
    if (!shadow) return 0;
    if (shadow.entries) return this.entryOrigin(shadow, source, value);
    const known = shadow.elements?.get(count) ?? 0;
    return known !== 0 && this.fits(known, value) ? known : shadow.base;
  }

  /** Origin of a member of a Set, or of the pair that a Map hands out. */
  private entryOrigin(shadow: Shadow, source: object, value: unknown): number {
    if (types.isSet(source)) return shadow.entries!.get(value)?.key || this.inherit(shadow.base, value);
    if (types.isMap(source) && isArray(value)) this.pairFrom(shadow, value);
    return 0;
  }

  /** `pair` is a new array with a key of a Map and its value. */
  pairFrom(shadow: Shadow, pair: unknown[]): void {
    const known = shadow.entries?.get(pair[0]);
    const of = this.heap.shadow(pair);
    if (known) of.elements = new Origins(listOf([known.key, known.value]));
    else of.base = shadow.base;
  }

  private open(s: number, d: number, value: unknown, origin: number, text: string): AnyIterator {
    const method =
      value === null || value === undefined
        ? undefined
        : ((value as { [Symbol.iterator]?: unknown })[Symbol.iterator] as () => AnyIterator);
    if (typeof method !== 'function') {
      return this.fails(s, d, origin, notIterable(text, value));
    }
    const { native, current } = this;
    this.trigger = d;
    this.native = 0;
    // A generator method announces its cell on the frame of the call, so it needs one.
    const iterator = this.enterDirectly(s, d, method, value) as AnyIterator;
    this.trigger = NO_TRIGGER;
    this.native = native;
    this.current = current;
    if (!isObject(iterator)) throw typeError('Result of the Symbol.iterator method is not an object');
    return iterator;
  }

  /** Calls a method without arguments. Only recorded functions leave a call event. */
  enterDirectly(s: number, d: number, method: unknown, self: unknown): unknown {
    if (this.siteOf(method as object) < 0) return apply(method as () => unknown, self, []);
    const frame = this.call(s, d, self, 0, method, 0, []);
    return this.done(frame, this.apply(this.f as () => unknown, this.self, this.a));
  }

  each(s: number, d: number, value: unknown, origin: number, text: string): Iterable<Item> {
    return this.items(s, d, value, origin, text);
  }

  // Array patterns

  /** Target of an array pattern that hands what it gets to `store`. */
  place(store: (cell: unknown) => void): object {
    const recorder = this;
    return {
      set item(cell: Item | undefined) {
        store(cell ?? recorder.absent());
      },
      set rest(cells: Item[]) {
        store(cells);
      },
    };
  }

  private lastEnd = 0;

  /** The cell for a pattern element behind the last item. */
  absent(): Item {
    return item(undefined, this.lastEnd);
  }

  cells(s: number, d: number, value: unknown, origin: number): Iterable<Item> {
    const text = this.extraOf(s).t ?? '';
    return this.items(s, d, value, origin, text);
  }

  restOf(items: Item[]): unknown[] {
    const values = apply(mapArray, items, [(one: Item) => one.v]) as unknown[];
    const shadow = this.heap.shadow(values);
    const origins: number[] = new List();
    const pairs: number[] = new List();
    for (let i = 0; i < items.length; i++) {
      origins[i] = items[i]!.o;
      pairs[2 * i] = -(i + 1);
      pairs[2 * i + 1] = origins[i]!;
    }
    shadow.elements = new Origins(origins);
    this.o = this.log.write(
      EventKind.Create,
      0,
      0,
      0,
      0,
      this.list([shadow.id, items.length], pairs),
      values,
    );
    return values;
  }

  /** Unrecorded code may have changed what is inside since the last look, and the events only have the elements. */
  private meet(value: unknown): void {
    if (isObject(value)) this.heap.see(value);
  }

  spread(s: number, d: number, value: unknown, origin: number): Spread {
    if (this.isPlainArray(value)) {
      this.meet(value);
      const shadow = this.heap.shadow(value);
      const values: unknown[] = new List();
      const origins: number[] = new List();
      for (let i = 0; i < value.length; i++) {
        // Holes become undefined, as with every iteration.
        values[i] = value[i];
        origins[i] = hasOwn(value, i) ? this.partOf(value, shadow, i, value[i], origin, s, d) : 0;
      }
      return new Spread(values, origins, origin);
    }
    const values: unknown[] = new List();
    const origins: number[] = new List();
    for (const one of this.items(s, d, value, origin, this.extraOf(s).t ?? '')) {
      values[values.length] = one.v;
      origins[origins.length] = one.o;
    }
    return new Spread(values, origins, this.lastEnd);
  }

  /** A round of a loop that the round before could have ended by the decision `before`. */
  roundAfter(round: number, before: number): number {
    this.log.setDecision(round, before);
    return round;
  }

  // for…in and for await

  keysOf(_s: number, _d: number, object: unknown, _origin: number): unknown {
    return object;
  }
  eachKey(s: number, d: number, key: string, origin: number): number {
    return this.log.write(EventKind.Item, s, d, origin, 0, -1, key);
  }
  eachAsync(s: number, d: number, value: unknown, origin: number, text: string): unknown {
    return this.openAsync(s, d, value, origin, text);
  }

  private fails(s: number, d: number, origin: number, message: string): never {
    const error = typeError(message);
    this.throws(s, d, error, origin, 0);
    throw error;
  }

  /** What the engine gets instead of `value`, so that errors do not name the recorder. */
  private openAsync(s: number, d: number, value: unknown, origin: number, text: string): unknown {
    if (value === null || value === undefined) return this.fails(s, d, origin, notAsyncIterable(text, value));
    this.meet(value);
    const source = value as { [Symbol.asyncIterator]?: unknown; [Symbol.iterator]?: unknown };
    const method = source[Symbol.asyncIterator];
    if (method === undefined || method === null) {
      if (this.isPlainArray(value)) return new Turns(value);
      const sync = source[Symbol.iterator];
      if (typeof sync === 'function') return new Opened(value, sync as Method, false);
      const isWrong = sync !== undefined && sync !== null && text === '';
      return this.fails(s, d, origin, isWrong ? notAFunction(sync) : notAsyncIterable(text, value));
    }
    if (typeof method !== 'function') return this.fails(s, d, origin, notAFunction(method));
    return new Opened(value, method as Method, true);
  }
  asyncItem(s: number, d: number, source: unknown, origin: number, value: unknown): number {
    this.heap.epoch++;
    let from = 0;
    if (Turns.is(source)) {
      const { list, position } = source;
      const element = list[position];
      const cell = promiseCellOf(element);
      from = cell
        ? this.promiseOrigin(cell, value)
        : this.elementOrigin(list, this.heap.shadow(list), position, element, s, d);
    } else {
      const opened = Opened.is(source) ? source.source : source;
      notePassed(opened);
      const cell = cellOf(opened);
      if (cell) from = this.cellOrigin(cell);
    }
    if (!this.fits(from, value)) from = 0;
    return this.log.write(EventKind.Item, s, d, origin, from, -1, value);
  }

  // Generators and promises

  cellOrigin(cell: Cell): number {
    return sourceOf(cell).origin;
  }

  /** Origin of the result of a promise, which is there now. The program can change that object after the first look. */
  promiseOrigin(cell: Cell, value: unknown): number {
    const source = sourceOf(cell);
    const { settle } = source;
    source.settle = null;
    settle?.(value);
    return source.origin;
  }

  yielding(s: number, d: number, value: unknown, origin: number, cell: Cell): unknown {
    cell.link = null;
    cell.origin = this.log.write(EventKind.Yield, s, d, origin, 0, 0, value);
    return value;
  }

  resumed(s: number, d: number, value: unknown, cell: Cell): unknown {
    this.o = this.log.write(EventKind.Yield, s, d, 0, cell.sent, 0, value);
    cell.sent = 0;
    return value;
  }

  delegate(s: number, d: number, value: unknown, origin: number, cell: Cell): unknown {
    if (!this.follow(s, d, value, origin, cell) && !this.isPlainArray(value)) {
      const method = isNullish(value) ? undefined : (value as Iterable<unknown>)[Symbol.iterator];
      if (typeof method !== 'function')
        return this.fails(s, d, origin, notIterable(this.extraOf(s).t ?? '', value));
      return new Opened(value, method, false);
    }
    return value;
  }

  delegateAsync(s: number, d: number, value: unknown, origin: number, cell: Cell): unknown {
    if (this.follow(s, d, value, origin, cell)) return value;
    return this.openAsync(s, d, value, origin, this.extraOf(s).t ?? '');
  }

  /** From now on the values of a generator are those of another one. False when that is not recorded. */
  private follow(s: number, d: number, value: unknown, origin: number, cell: Cell): boolean {
    const inner = cellOf(value);
    // The engine itself takes the steps of an iterator that is no generator.
    notePassed(value);
    cell.link = inner instanceof StepCell ? null : inner;
    if (!cell.link) cell.origin = this.log.write(EventKind.Yield, s, d, origin, 0, 0, value);
    this.o = cell.origin;
    return inner !== null;
  }

  private readonly awaits = new SafeMap<number, unknown>();

  awaiting(s: number, d: number, value: unknown, origin: number): number {
    const id = this.log.write(EventKind.Await, s, d, origin, 0, 0, undefined);
    this.log.open(id);
    this.awaits.set(id, value);
    if (types.isPromise(value) && value.constructor === Promise && !shadowOf(value)?.cell) {
      // Runs before the await itself sees the rejection, so that the error is known when it is caught.
      const onError = (error: unknown): void => {
        if (this.thrownAt(error) === 0) this.throws(s, d, error, origin, id);
      };
      apply(promiseThen, value, [undefined, onError]);
    }
    return id;
  }

  awaited(id: number, value: unknown): unknown {
    const promise = this.awaits.get(id);
    this.awaits.delete(id);
    this.native = 0;
    this.pending = null;
    const cell = promiseCellOf(promise);
    const origin = cell ? this.promiseOrigin(cell, value) : 0;
    if (cell) close(cell, CellState.Resolved, value);
    this.heap.epoch++;
    if (isObject(value) && !cell && !shadowOf(value)?.description) {
      this.heap.release(value, 0, true);
      this.inherit(id, value);
    }
    this.log.finish(id, origin, value);
    this.o = id;
    return value;
  }
}

const promiseThen = Promise.prototype.then;
