import { types } from 'node:util';
import { CallFlag, EventKind, ObjectKind } from '../trace/kinds.js';
import { restoreAssertMessage } from './assertions.js';
import { type EscapedError, type Frame, isObject } from './core.js';
import { type Cell, newCell, shadowOf } from './heap.js';
import { SafeMap } from './safe.js';
import { Properties, type SpreadValues } from './properties.js';

const { apply, construct } = Reflect;
const { getPrototypeOf } = Object;

/**
 * Does the work of a builtin function so that origins move along with the values. It returns what the builtin
 * would return, and may set `moved` to the origin of the result when the result existed before.
 */
export type Model = (recorder: Calls, frame: Frame) => unknown;

/** Calls: how origins travel with arguments and results, and what happens at the border to unrecorded code. */
export class Calls extends Properties {
  /** What the generated code applies right after `call` or `create`. */
  f: unknown = undefined;
  self: unknown = undefined;
  a: unknown[] = [];
  /** Origin of `this` for the function that starts. */
  receiver = 0;
  /** Origin of a result that a model moved rather than made. */
  moved = 0;
  readonly apply = apply;
  readonly construct = construct;
  readonly models = new SafeMap<unknown, Model>();
  /** Models for `new`. */
  readonly constructors = new SafeMap<unknown, Model>();

  /** The call whose function starts now; its parameters are read from here. */
  private frame: Frame | null = null;
  private entry = 0;
  /** The unrecorded call that starts now. */
  private outside: Frame | null = null;

  private readonly rejected: EscapedError[] = [];

  // Preparing a call

  private flatten(flat: unknown[], args: unknown[], origins: number[]): void {
    for (let i = 0; i < flat.length; i += 2) {
      const value = flat[i];
      if (Spread.isSpread(value)) {
        const { values } = value;
        for (let j = 0; j < values.length; j++) {
          args.push(values[j]);
          origins.push(value.origins[j] ?? 0);
        }
      } else {
        args.push(value);
        origins.push(flat[i + 1] as number);
      }
    }
  }

  private prepare(
    s: number,
    d: number,
    self: unknown,
    so: number,
    fn: unknown,
    fo: number,
    args: unknown[],
    origins: number[],
    flags: number,
  ): Frame {
    const isConstruct = (flags & CallFlag.Construct) !== 0;
    if (typeof fn !== 'function') this.notCallable(s, d, fo, isConstruct ? 'constructor' : 'function');
    const target = isConstruct ? this.constructorSite(fn as object) : this.siteOf(fn as object);
    const kind = target > 0 ? EventKind.Call : EventKind.NativeCall;
    const list = this.list([flags, so, origins.length], origins);
    const id = this.log.write(kind, s, d, fo, 0, list, undefined);
    this.log.open(id);
    const frame: Frame = {
      id,
      site: s,
      decision: d,
      fn,
      self,
      selfOrigin: isConstruct ? id : so,
      args,
      origins,
      target: target > 0 ? target : 0,
      construct: isConstruct,
      native: this.native,
      current: this.current,
      cell: null,
    };
    if (target > 0) {
      this.pending = frame;
      this.native = 0;
      this.f = fn;
      this.self = self;
      this.a = args;
    } else {
      this.outside = frame;
      this.pending = null;
      if (makesError(fn)) {
        // Called in place: further frames of the recorder would shorten the stack trace of the new error.
        this.f = fn;
        this.self = self;
        this.a = args;
        return frame;
      }
      this.f = isConstruct ? this.constructOutside : this.runOutside;
      this.self = undefined;
      this.a = args;
    }
    return frame;
  }

  private notCallable(s: number, d: number, fo: number, what: 'function' | 'constructor'): never {
    const text = this.sites[s]![3]?.t ?? '(intermediate value)';
    const error = new TypeError(`${text} is not a ${what}`);
    this.throws(s, d, error, fo, 0);
    throw error;
  }

  /** The site of the constructor that `new fn` runs first: classes without one pass the call on. */
  private constructorSite(fn: object): number {
    for (let at: object | null = fn; typeof at === 'function'; at = getPrototypeOf(at) as object | null) {
      const site = this.siteOf(at);
      if (site < 0) return at === fn ? -1 : site;
      const facts = this.sites[site]?.[3]?.f;
      if (!facts?.isClass) return site;
      if (facts.constructorSite) return facts.constructorSite;
    }
    return this.siteOf(fn);
  }

  call(s: number, d: number, self: unknown, so: number, fn: unknown, fo: number, flat: unknown[]): Frame {
    let args: unknown[] = [];
    let origins: number[] = [];
    this.flatten(flat, args, origins);
    // `call`, `apply` and bound functions are looked through, so that recorded functions are entered directly.
    for (;;) {
      if (fn === functionCall && typeof self === 'function') {
        fn = self;
        fo = so;
        self = args.shift();
        so = origins.shift() ?? 0;
      } else if (fn === functionApply && typeof self === 'function' && this.canUnpack(args[1])) {
        fn = self;
        fo = so;
        self = args[0];
        so = origins[0] ?? 0;
        const list = args[1];
        origins = list ? this.originsOf(list, origins[1]!) : [];
        args = list ? Array.from(list) : [];
      } else {
        const bound = typeof fn === 'function' ? shadowOf(fn)?.bound : null;
        if (!bound) break;
        ({ fn, origin: fo, self, selfOrigin: so } = bound);
        args = [...bound.args, ...args];
        origins = [...bound.origins, ...origins];
      }
    }
    return this.prepare(s, d, self, so, fn, fo, args, origins, 0);
  }

  private canUnpack(list: unknown): list is unknown[] | null | undefined {
    return (
      list === null || list === undefined || (Array.isArray(list) && !this.isProxy(list)) || isArguments(list)
    );
  }

  /** Origins of all elements of an array or an `arguments` object. */
  originsOf(list: unknown[], otherwise = 0): number[] {
    const { elements, base } = this.heap.shadow(list);
    const origins: number[] = [];
    for (let i = 0; i < list.length; i++) origins.push(elements?.[i] || base || otherwise);
    return origins;
  }

  create(s: number, d: number, fn: unknown, fo: number, flat: unknown[]): Frame {
    const args: unknown[] = [];
    const origins: number[] = [];
    this.flatten(flat, args, origins);
    return this.prepare(s, d, undefined, 0, fn, fo, args, origins, CallFlag.Construct);
  }

  /** Calls a function on behalf of a builtin, for example the callback of `map`. */
  invoke(caller: Frame, fn: unknown, fo: number, self: unknown, args: unknown[], origins: number[]): unknown {
    const bound = typeof fn === 'function' ? shadowOf(fn)?.bound : null;
    if (bound) {
      const all = [...bound.args, ...args];
      return this.invoke(caller, bound.fn, bound.origin, bound.self, all, [...bound.origins, ...origins]);
    }
    const frame = this.prepare(caller.site, caller.id, self, 0, fn, fo, args, origins, CallFlag.Callback);
    return this.done(frame, apply(this.f as () => unknown, this.self, this.a));
  }

  done(frame: Frame, value: unknown): unknown {
    const { id } = frame;
    if (frame.target === 0) {
      this.log.finish(id, this.moved, value);
      if (isObject(value) && this.moved === 0) this.adopt(value, id);
      this.moved = 0;
      if (this.escaped.length) this.settleErrorsSince(id);
      if (this.rejected.length) this.escaped.push(...this.rejected.splice(0));
    } else {
      // The result of an async function or a generator comes later, through its cell.
      this.log.finish(id, frame.construct || frame.cell ? 0 : this.o, value);
      if (frame.cell && isObject(value)) this.heap.shadow(value).cell = frame.cell;
      if (frame.construct && isObject(value)) this.adopt(value, id);
    }
    this.pending = null;
    this.native = frame.native;
    this.current = frame.current;
    this.o = id;
    return value;
  }

  /** An object that a call made: whatever is not known about it comes from that call. */
  private adopt(value: object, id: number): void {
    const shadow = this.heap.shadow(value);
    if (shadow.base === 0 && shadow.elements === null && shadow.shared === null && shadow.named === null)
      shadow.base = id;
  }

  // Unrecorded code

  /** The source text of a site; set by the loader. */
  codeAt: (site: number) => string = () => '';

  private readonly runOutside = (): unknown => {
    const frame = this.outside!;
    const { fn, self, args } = frame;
    const shadow = this.heap.shadow(fn as object);
    if (shadow.model === null) shadow.model = this.models.get(fn) ?? false;
    const model = shadow.model as Model | false;
    return this.guard(frame, model, () =>
      model ? model(this, frame) : apply(fn as () => unknown, self, args),
    );
  };

  private readonly constructOutside = constructorThat((): object => {
    const frame = this.outside!;
    const { fn, args } = frame;
    const model = this.constructors.get(fn) ?? null;
    return this.guard(frame, model, () =>
      model ? model(this, frame) : construct(fn as new () => object, args),
    ) as object;
  });

  private guard(frame: Frame, model: Model | false | null, run: () => unknown): unknown {
    const { native } = this;
    this.native = frame.id;
    if (!model) this.handOver(frame);
    this.moved = 0;
    try {
      return run();
    } catch (error) {
      this.native = native;
      this.moved = 0;
      restoreAssertMessage(error, () => this.codeAt(frame.site));
      if (this.thrownAt(error) <= frame.id) this.throws(frame.site, frame.decision, error, 0, frame.id);
      throw error;
    }
  }

  /** Remembers which unrecorded call got an object, because it may change the object unseen. */
  private handOver(frame: Frame): void {
    if (isObject(frame.self)) this.heap.shadow(frame.self).handedTo = frame.id;
    const { args } = frame;
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (isObject(arg)) this.heap.shadow(arg).handedTo = frame.id;
    }
  }

  // `super(...)`

  superCall(s: number, d: number, flat: unknown[]): Frame {
    const args: unknown[] = [];
    const origins: number[] = [];
    this.flatten(flat, args, origins);
    const list = this.list([CallFlag.Construct, 0, origins.length], origins);
    const id = this.log.write(EventKind.Call, s, d, 0, 0, list, undefined);
    const frame: Frame = {
      id,
      site: s,
      decision: d,
      fn: undefined,
      self: undefined,
      selfOrigin: this.current,
      args,
      origins,
      target: -1,
      construct: true,
      native: this.native,
      current: this.current,
      cell: null,
    };
    this.pending = frame;
    this.native = 0;
    this.a = args;
    return frame;
  }

  superDone(frame: Frame, value: object): object {
    this.pending = null;
    this.native = frame.native;
    this.current = frame.current;
    this.log.finish(frame.id, 0, value);
    this.o = frame.current;
    return value;
  }

  // Inside the called function

  enter(s: number): number {
    this.entered++;
    const frame = this.pending;
    this.pending = null;
    if (frame && (frame.target === s || (frame.target === -1 && !this.sites[s]![3]?.f?.arrow))) {
      this.frame = frame;
      this.entry = frame.id;
      this.receiver = frame.selfOrigin;
      return (this.current = frame.id);
    }
    this.frame = null;
    this.receiver = 0;
    const by = this.native;
    this.entry = this.log.write(EventKind.Entry, s, by || this.trigger, by, 0, 0, undefined);
    this.trigger = 0;
    return (this.current = this.entry);
  }

  param(s: number, position: number, value: unknown): number {
    const { frame, entry } = this;
    if (frame)
      return this.log.write(EventKind.Param, s, entry, frame.origins![position] ?? 0, entry, position, value);
    if (this.setterOrigin !== 0 && Object.is(value, this.setterValue)) {
      return this.log.write(EventKind.Param, s, entry, this.setterOrigin, entry, position, value);
    }
    // An error that reaches a handler is dealt with.
    const thrown = isObject(value) ? (shadowOf(value)?.thrown ?? 0) : 0;
    if (thrown) this.settleError(value);
    return this.log.write(EventKind.ForeignParam, s, entry, entry, thrown, position, value);
  }

  restParam(s: number, position: number, value: unknown[]): number {
    const { frame, entry } = this;
    const shadow = this.heap.shadow(value);
    shadow.elements = frame ? frame.origins!.slice(position) : [];
    if (!frame) shadow.base = this.log.write(EventKind.ForeignParam, s, entry, entry, 0, position, undefined);
    return this.log.write(EventKind.Param, s, entry, 0, entry, position, value);
  }

  argumentsObject(value: IArguments): number {
    const { frame, entry } = this;
    const shadow = this.heap.shadow(value);
    if (frame) shadow.elements = frame.origins!.slice();
    else shadow.base = entry;
    return entry;
  }

  /** Arguments behind the named parameters. */
  tail(list: ArrayLike<unknown>, start: number): unknown[] {
    const rest: unknown[] = [];
    for (let i = start; i < list.length; i++) rest.push(list[i]);
    return rest;
  }

  /** For async functions and generators: the place where their results are announced. */
  cell(): Cell {
    const cell = newCell(this.entry);
    if (this.frame) this.frame.cell = cell;
    return cell;
  }

  returned(s: number, d: number, value: unknown, origin: number, cell?: Cell): unknown {
    this.o = this.log.write(EventKind.Return, s, d, origin, this.current, 0, value);
    if (cell) this.fulfil(cell, value);
    return value;
  }

  end(s: number, d: number, cell?: Cell): void {
    this.o = this.log.write(EventKind.Return, s, d, 0, this.current, 0, undefined);
    if (cell) this.fulfil(cell, undefined);
  }

  private fulfil(cell: Cell, value: unknown): void {
    cell.origin = this.o;
    cell.link = isObject(value) ? (shadowOf(value)?.cell ?? null) : null;
  }

  thrown(s: number, d: number, value: unknown, origin: number): unknown {
    this.throws(s, d, value, origin, 0);
    return value;
  }

  caught(s: number, d: number, error: unknown, native: number, entry: number): number {
    this.noteOverflow(error);
    this.native = native;
    this.current = entry;
    this.pending = null;
    this.settleError(error);
    return this.log.write(EventKind.Catch, s, d, this.thrownAt(error), 0, 0, error);
  }

  // For models

  /** Writes an event that belongs to the call `frame` of a builtin. */
  note(kind: EventKind, frame: Frame, list: number[], more: number[], value?: unknown, b = 0, a = 0): number {
    const position = list.length ? this.list(list, more) : 0;
    const from = kind === EventKind.Write || kind === EventKind.EntryWrite ? frame.selfOrigin : a;
    return this.log.write(kind, frame.site, frame.id, from, b, position, value);
  }

  /** A promise was rejected without a `throw` in recorded code. */
  noteRejection(frame: Frame, error: unknown, cause: number): void {
    this.throws(frame.site, frame.decision, error, cause, frame.id);
  }

  /** The error of a promise executor is not settled when the constructor returns: it rejects the promise. */
  keepEscaped(error: unknown): void {
    this.rejected.push({ id: this.thrownAt(error), error });
  }

  isProxy(object: object): boolean {
    return this.heap.kinds.data[this.heap.see(object)] === ObjectKind.Proxy;
  }
}

const functionCall = Function.prototype.call;
const functionApply = Function.prototype.apply;
const isArguments = (value: unknown): value is unknown[] => types.isArgumentsObject(value);
const makesError = (fn: unknown): boolean =>
  fn === Error || getPrototypeOf(fn as object) === Error || fn === Error.captureStackTrace;

/** A function that can be used with `new` and gives the object that `make` returns. */
function constructorThat(make: () => object): new () => object {
  return function () {
    return make();
  } as unknown as new () => object;
}

/** Marks the values of a spread argument inside a flat argument list. */
export class Spread implements SpreadValues {
  // `instanceof` would run the traps of a proxy among the arguments.
  readonly #isSpread = true;
  static isSpread(value: unknown): value is Spread {
    return isObject(value) && #isSpread in value;
  }
  constructor(
    readonly values: unknown[],
    readonly origins: (number | undefined)[],
    /** What decided how many values there are. */
    readonly end: number,
  ) {}
}
