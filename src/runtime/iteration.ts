import { EventKind, ObjectKind } from '../trace/kinds.js';
import { Calls, Spread } from './calls.js';
import { isObject } from './core.js';
import { type Cell, type Shadow, shadowOf } from './heap.js';
import { types } from 'node:util';
import { isArray, SafeMap } from './safe.js';

/** One element on its way from an iterator to a variable. `c` is the item itself, for patterns that need it. */
export interface Item {
  v: unknown;
  o: number;
  c: Item;
}

/** Origins for an iterator that a builtin made from a known collection, one per step. */
export class StepCell implements Cell {
  link = null;
  sent = 0;
  private step = 0;
  constructor(
    private readonly origins: number[],
    readonly settle: ((value: unknown) => void) | null = null,
  ) {}
  get origin(): number {
    return this.origins[this.step++] ?? 0;
  }
  set origin(_ignored: number) {}
}

const item = (value: unknown, origin: number): Item => {
  const made = { v: value, o: origin } as Item;
  made.c = made;
  return made;
};

const arrayIterator = Array.prototype[Symbol.iterator];
const ArrayIteratorPrototype = Object.getPrototypeOf([][Symbol.iterator]()) as { next: () => unknown };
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
      value[Symbol.iterator] === arrayIterator &&
      ArrayIteratorPrototype.next === arrayIteratorNext &&
      !shadowOf(value)?.hasAccessors &&
      !this.isProxy(value)
    );
  }

  elementOrigin(shadow: Shadow, index: number, value: unknown, s: number, d: number): number {
    const known = shadow.elements?.[index] ?? 0;
    if (known === 0) return shadow.base && this.inherit(shadow.base, value);
    const origin = this.verified(known, value, shadow, s, d);
    if (origin !== known) shadow.elements![index] = origin;
    return origin;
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
    if (this.isPlainArray(value)) {
      const shadow = this.heap.shadow(value);
      next = () => {
        if (count >= value.length) return null;
        const element = value[count];
        const from = recorder.elementOrigin(shadow, count, element, s, d);
        return item(element, recorder.log.write(EventKind.Item, s, d, origin, from, count++, element));
      };
    } else {
      const iterator = this.open(s, d, value, origin, text);
      const { next: step } = iterator;
      const cell = shadowOf(iterator)?.cell ?? null;
      next = () => {
        const { native, current } = recorder;
        recorder.trigger = d;
        recorder.native = 0;
        const result = Reflect.apply(step, iterator, []) as { done?: boolean; value: unknown };
        if (!isObject(result)) throw new TypeError(`Iterator result ${String(result)} is not an object`);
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
        const result = method === undefined || method === null ? {} : Reflect.apply(method, iterator, []);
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
    if (isObject(source)) {
      const shadow = shadowOf(source);
      if (shadow?.entries) return this.entryOrigin(shadow, source, value, count);
      if (shadow?.elements) return shadow.elements[count] ?? shadow.base;
      return shadow?.base ?? 0;
    }
    return 0;
  }

  /** Origin of a member of a Set, or of the pair that a Map hands out. */
  private entryOrigin(shadow: Shadow, source: object, value: unknown, _count: number): number {
    if (this.heap.kinds.data[shadow.id] === ObjectKind.Set) return shadow.entries!.get(value)?.key ?? 0;
    if (!this.isPlainArray(value) || !types.isMap(source)) return 0;
    const known = shadow.entries!.get(value[0]);
    if (known) this.heap.shadow(value).elements = [known.key, known.value];
    return 0;
  }

  private open(s: number, d: number, value: unknown, origin: number, text: string): AnyIterator {
    const method =
      value === null || value === undefined
        ? undefined
        : ((value as { [Symbol.iterator]?: unknown })[Symbol.iterator] as () => AnyIterator);
    if (typeof method !== 'function') {
      const error = new TypeError(`${text || (isObject(value) ? 'object' : String(value))} is not iterable`);
      this.throws(s, d, error, origin, 0);
      throw error;
    }
    const { native, current } = this;
    this.trigger = d;
    this.native = 0;
    // A generator method announces its cell on the frame of the call, so it needs one.
    const iterator = this.enterDirectly(s, d, method, value) as AnyIterator;
    this.native = native;
    this.current = current;
    if (!isObject(iterator)) throw new TypeError('Result of the Symbol.iterator method is not an object');
    return iterator;
  }

  /** Calls a method without arguments. Only recorded functions leave a call event. */
  enterDirectly(s: number, d: number, method: unknown, self: unknown): unknown {
    if (this.siteOf(method as object) < 0) return Reflect.apply(method as () => unknown, self, []);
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
    const text = this.sites[s]![3]?.t ?? '';
    return this.items(s, d, value, origin, text);
  }

  restOf(items: Item[]): unknown[] {
    const values = items.map((one) => one.v);
    const shadow = this.heap.shadow(values);
    shadow.elements = items.map((one) => one.o);
    const pairs = items.flatMap((one, i) => [-(i + 1), one.o]);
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

  spread(s: number, d: number, value: unknown, origin: number): Spread {
    if (this.isPlainArray(value)) {
      const shadow = this.heap.shadow(value);
      const values = value.slice();
      if (!shadow.elements)
        return new Spread(
          values,
          values.map(() => shadow.base || origin),
          origin,
        );
      return new Spread(
        // Holes become undefined, as with every iteration.
        Array.from(values),
        Array.from(values, (one, i) => this.elementOrigin(shadow, i, one, s, d) || origin),
        origin,
      );
    }
    const values: unknown[] = [];
    const origins: number[] = [];
    for (const one of this.items(s, d, value, origin, this.sites[s]![3]?.t ?? '')) {
      values.push(one.v);
      origins.push(one.o);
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
    if (value === null || value === undefined) {
      const error = new TypeError(`${text} is not async iterable`);
      this.throws(s, d, error, origin, 0);
      throw error;
    }
    return value;
  }
  asyncItem(s: number, d: number, source: unknown, origin: number, value: unknown): number {
    const shadow = isObject(source) ? shadowOf(source) : undefined;
    let from = 0;
    if (shadow?.cell) from = this.cellOrigin(shadow.cell);
    else if (shadow?.elements) {
      const index = shadow.elements.findIndex((o) => o !== undefined && this.fits(o, value));
      if (index >= 0) from = shadow.elements[index]!;
    }
    return this.log.write(EventKind.Item, s, d, origin, from, -1, value);
  }

  // Generators and promises

  cellOrigin(cell: Cell): number {
    let at = cell;
    for (let steps = 0; at.link && steps < 1000; steps++) at = at.link;
    return at.origin;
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
    const inner = isObject(value) ? shadowOf(value)?.cell : undefined;
    cell.link = inner ?? null;
    if (!inner) cell.origin = this.log.write(EventKind.Yield, s, d, origin, 0, 0, value);
    this.o = cell.origin;
    return value;
  }

  private readonly awaits = new SafeMap<number, unknown>();

  awaiting(s: number, d: number, value: unknown, origin: number): number {
    const id = this.log.write(EventKind.Await, s, d, origin, 0, 0, undefined);
    this.log.open(id);
    this.awaits.set(id, value);
    if (types.isPromise(value) && value.constructor === Promise && !shadowOf(value)?.cell) {
      // Runs before the await itself sees the rejection, so that the error is known when it is caught.
      promiseThen.call(value, undefined, (error: unknown) => {
        if (this.thrownAt(error) === 0) this.throws(s, d, error, origin, id);
      });
    }
    return id;
  }

  awaited(id: number, value: unknown): unknown {
    const promise = this.awaits.get(id);
    this.awaits.delete(id);
    this.native = 0;
    this.pending = null;
    const cell = isObject(promise) ? shadowOf(promise)?.cell : null;
    cell?.settle?.(value);
    this.log.finish(id, cell ? this.cellOrigin(cell) : 0, value);
    if (isObject(value) && !cell) {
      const shadow = this.heap.shadow(value);
      if (shadow.base === 0 && !shadow.elements && !shadow.named && !shadow.shared) shadow.base = id;
    }
    this.o = id;
    return value;
  }
}

const promiseThen = Promise.prototype.then;
