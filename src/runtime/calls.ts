import { namesLostCall, notAFunction, typeError, thrownBy } from './messages.js';
import { types } from 'node:util';
import { CallFlag, EventKind, type ThrowWay } from '../trace/kinds.js';
import { restoreAssertMessage } from './assertions.js';
import { type EscapedError, type Frame, isObject, NO_TRIGGER } from './core.js';
import {
  type Cell,
  cellOf,
  CellState,
  close,
  newCell,
  Origins,
  promiseCellOf,
  type Shadow,
  shadowOf,
  StepCell,
} from './heap.js';
import { joined, List, listOf, SafeMap, valueIn } from './safe.js';
import { Literals, type SpreadValues } from './literals.js';
import { Parameters } from './parameters.js';
import { Trust, Trusted } from './trust.js';

const { isArray } = Array;
const { slice } = Array.prototype;
const { is: objectIs } = Object;

const { apply, construct } = Reflect;
const { getPrototypeOf, hasOwn } = Object;
const { max } = Math;

interface Running {
  native: number;
  pending: Frame | null;
  current: number;
}

/**
 * Does the work of a builtin function so that origins move along with the values. It returns what the builtin
 * would return, and may set `moved` to the origin of the result when the result existed before.
 */
export type Model = (recorder: Calls, frame: Frame) => unknown;

/** Calls: how origins travel with arguments and results, and what happens at the border to unrecorded code. */
export class Calls extends Literals {
  /** What the generated code applies right after `call` or `create`. */
  f: unknown = undefined;
  self: unknown = undefined;
  a: unknown[] = [];
  /** Origin of `this` for the function that starts. */
  receiver = 0;
  /** Unrecorded code has called the function that starts. */
  private isCalledOutside = false;
  /** Origin of a result that a model moved rather than made. */
  moved = 0;
  readonly apply = apply;
  readonly construct = construct;
  readonly models = new SafeMap<unknown, Model>();
  /** Models for `new`. */
  readonly constructors = new SafeMap<unknown, Model>();
  readonly trusted = new Trusted();

  /** The call whose function starts now; its parameters are read from here. */
  private frame: Frame | null = null;
  private entry = 0;
  /** The unrecorded call that starts now. */
  private outside: Frame | null = null;

  /** What the running unrecorded call may do. */
  private nativeTrust: Trust = Trust.Keeps;

  private readonly rejected: EscapedError[] = new List();

  // Preparing a call

  private flatten(flat: unknown[], args: unknown[], origins: number[]): void {
    for (let i = 0; i < flat.length; i += 2) {
      const value = flat[i];
      if (Spread.isSpread(value)) {
        const { values } = value;
        for (let j = 0; j < values.length; j++) {
          args[args.length] = values[j];
          origins[origins.length] = value.origins[j] ?? 0;
        }
      } else {
        args[args.length] = value;
        origins[origins.length] = flat[i + 1] as number;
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
    element = -1,
  ): Frame {
    const isConstruct = (flags & CallFlag.Construct) !== 0;
    if (typeof fn !== 'function' || (isConstruct && !this.canConstruct(fn)))
      this.notCallable(s, d, fo, isConstruct ? 'constructor' : 'function');
    const lost = namesLostCall ? this.lostCall(fn, self, args) : null;
    if (lost) {
      // The engine would name the code of the recorder.
      if ((flags & CallFlag.Callback) === 0) this.notCallable(s, d, fo, 'function');
      this.refuse(s, d, fo, typeError(notAFunction(lost.value)));
    }
    this.lookAt(self, args);
    const target = isConstruct ? this.constructorSite(fn as object) : this.siteOf(fn as object);
    if (target <= 0 && (flags & CallFlag.Callback) !== 0) {
      // Models read arguments that may be missing, and those of a callback are ordinary lists.
      args = listOf(args);
      origins = listOf(origins);
    }
    const kind = target > 0 ? EventKind.Call : EventKind.NativeCall;
    const isBuiltin = target <= 0 && this.trustIn(this.heap.shadow(fn), fn) !== Trust.Keeps;
    if (isBuiltin) flags |= CallFlag.Builtin;
    if (target > 0 && !isConstruct && this.extraOf(target).f?.isClass) flags |= CallFlag.Refused;
    const list = this.list([flags, so, origins.length], element < 0 ? origins : joined(origins, [element]));
    const id = this.log.write(kind, s, d, fo, 0, list, undefined);
    this.log.open(id, max(target, 0));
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
      waiting: this.pending,
      outer: null,
      level: 0,
      cell: null,
      trust: Trust.Reads,
    };
    if (isConstruct) this.begin(frame);
    if (target > 0) {
      this.pending = frame;
      this.native = 0;
      this.f = fn;
      this.self = self;
      this.a = args;
    } else {
      this.outside = frame;
      // The fields of a recorded class run also when it has no constructor.
      this.pending = isConstruct && this.isRecorded(fn) ? frame : null;
      const isAsking = this.asksForCaller(fn, self);
      if (isAsking) {
        this.native = id;
        // Nothing resets this after an exception, so it stays at the value that assumes the least.
        this.nativeTrust = Trust.Keeps;
        this.handOver(frame, Trust.Keeps);
      }
      if (isAsking || makesError(fn)) {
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

  /** The `new` or `super(…)` that is running and began last. */
  private construction: Frame | null = null;

  private begin(frame: Frame): void {
    const { construction } = this;
    // An error that unrecorded code catches leaves some behind.
    if (construction && construction.level < MOST_CONSTRUCTIONS) {
      frame.outer = construction;
      frame.level = construction.level + 1;
    }
    this.construction = frame;
  }

  /** Set by the hooks: whether a function looks at the frame that calls it. */
  asksForCaller: (fn: unknown, self: unknown) => boolean = () => false;

  /** Unrecorded code may have changed objects since they were last used. */
  private lookAt(self: unknown, args: unknown[]): void {
    if (isObject(self)) this.heap.see(self);
    for (let i = 0; i < args.length; i++) if (isObject(args[i])) this.heap.see(args[i] as object);
  }

  private canConstruct(fn: object): boolean {
    const shadow = this.heap.shadow(fn);
    if (shadow.canConstruct === null) {
      try {
        // Only a function that can be used with `new` runs this trap, and the function itself never runs.
        new new Proxy(fn as new () => object, { construct: () => ({}) })();
        shadow.canConstruct = true;
      } catch {
        shadow.canConstruct = false;
      }
    }
    return shadow.canConstruct;
  }

  private notCallable(s: number, d: number, fo: number, what: 'function' | 'constructor'): never {
    const text = this.extraOf(s).t ?? '(intermediate value)';
    this.refuse(s, d, fo, typeError(`${text} is not a ${what}`));
  }

  /** What a call reaches through a borrowed `call`, `apply` or `Reflect.apply`, if that is not a function. */
  private lostCall(fn: unknown, self: unknown, args: unknown[]): { value: unknown } | null {
    if (!isUnwrapped(fn)) return null;
    // Behind the end of an ordinary list a getter of the program could run.
    args = listOf(args);
    for (let depth = 0; depth < MOST_BORROWED; depth++) {
      let list: unknown;
      if (fn === functionCall) {
        if (typeof self !== 'function') return { value: self };
        fn = self;
        self = args[0];
        list = listOf(args, 1);
      } else if (fn === functionApply) {
        if (typeof self !== 'function') return isNullish(args[1]) ? { value: self } : null;
        fn = self;
        self = args[0];
        list = args[1];
      } else if (fn === apply) {
        fn = args[0];
        self = args[1];
        list = args[2];
        if (typeof fn !== 'function' || !isObject(list)) return null;
      } else {
        const bound = shadowOf(fn as object)!.bound!;
        fn = bound.fn;
        self = bound.self;
        list = joined(bound.args, args);
      }
      // Another function is called for certain, and its arguments do not matter.
      if (!isUnwrapped(fn) || !this.canUnpack(list)) return null;
      args = isNullish(list) ? new List() : listOf(list);
    }
    return null;
  }

  private refuse(s: number, d: number, fo: number, error: unknown): never {
    this.throws(s, d, error, fo, 0);
    throw error;
  }

  /** The site of the constructor that `new fn` runs first: classes without one pass the call on. */
  private constructorSite(fn: object): number {
    for (let at: object | null = fn; typeof at === 'function'; at = getPrototypeOf(at) as object | null) {
      const site = this.siteOf(at);
      if (site < 0) return at === fn ? -1 : site;
      const facts = this.extraOf(site).f;
      if (!facts?.isClass) return site;
      if (facts.constructorSite) return facts.constructorSite;
    }
    return this.siteOf(fn);
  }

  call(s: number, d: number, self: unknown, so: number, fn: unknown, fo: number, flat: unknown[]): Frame {
    let args: unknown[] = new List();
    let origins: number[] = new List();
    this.flatten(flat, args, origins);
    if (typeof fn !== 'function' && isApplied(flat)) this.refuse(s, d, fo, thrownBy(fn, args, false));
    let flags = 0;
    // `call`, `apply` and bound functions are looked through, so that recorded functions are entered directly.
    for (;;) {
      if (fn === functionCall && typeof self === 'function') {
        fn = self;
        fo = so;
        self = args[0];
        so = origins[0] ?? 0;
        args = listOf(args, 1);
        origins = listOf(origins, 1);
        flags = CallFlag.Unwrapped;
      } else if (fn === functionApply && typeof self === 'function' && this.canUnpack(args[1])) {
        fn = self;
        fo = so;
        self = args[0];
        so = origins[0] ?? 0;
        const list = args[1];
        origins = list ? this.originsOf(list, origins[1]!, s, d) : new List();
        args = list ? listOf(list) : new List();
        flags = CallFlag.Unwrapped;
      } else {
        const bound = typeof fn === 'function' ? shadowOf(fn)?.bound : null;
        if (!bound) break;
        ({ fn, origin: fo, self, selfOrigin: so } = bound);
        args = joined(bound.args, args);
        origins = joined(bound.origins, origins);
      }
    }
    return this.prepare(s, d, self, so, fn, fo, args, origins, flags);
  }

  private canUnpack(list: unknown): list is unknown[] | null | undefined {
    return list === null || list === undefined || (isArray(list) && !this.isProxy(list)) || isArguments(list);
  }

  /** Origins of all elements of an array or an `arguments` object. */
  private originsOf(list: unknown[], otherwise: number, s: number, d: number): number[] {
    const shadow = this.heap.shadow(list);
    const origins: number[] = new List();
    for (let i = 0; i < list.length; i++)
      origins[i] = hasOwn(list, i) ? this.partOf(list, shadow, i, list[i], otherwise, s, d) : 0;
    return origins;
  }

  create(s: number, d: number, fn: unknown, fo: number, flat: unknown[]): Frame {
    const args: unknown[] = new List();
    const origins: number[] = new List();
    this.flatten(flat, args, origins);
    if (isApplied(flat) && !(typeof fn === 'function' && this.canConstruct(fn)))
      this.refuse(s, d, fo, thrownBy(fn, args, true));
    return this.prepare(s, d, undefined, 0, fn, fo, args, origins, CallFlag.Construct);
  }

  /** Calls a function on behalf of a builtin, such as the callback of `then`. */
  invoke(caller: Frame, fn: unknown, fo: number, self: unknown, args: unknown[], origins: number[]): unknown {
    const frame = this.callback(caller, fn, fo, self, args, origins);
    return this.done(frame, apply(this.f as () => unknown, this.self, this.a));
  }

  /**
   * Prepares such a call, for example of the callback of `map` for the element at a position. The models of arrays
   * apply it themselves, because recursion through them must not need more stack than necessary.
   */
  callback(
    caller: Frame,
    fn: unknown,
    fo: number,
    self: unknown,
    args: unknown[],
    origins: number[],
    element = -1,
  ): Frame {
    const bound = typeof fn === 'function' ? shadowOf(fn)?.bound : null;
    if (bound) {
      const all = joined(bound.args, args);
      return this.callback(
        caller,
        bound.fn,
        bound.origin,
        bound.self,
        all,
        joined(bound.origins, origins),
        element,
      );
    }
    const flags = element < 0 ? CallFlag.Callback : CallFlag.Callback | CallFlag.Element;
    return this.prepare(caller.site, caller.id, self, 0, fn, fo, args, origins, flags, element);
  }

  done(frame: Frame, value: unknown): unknown {
    const { id } = frame;
    if (frame.target === 0) {
      const { moved } = this;
      this.moved = 0;
      this.settleObjects(frame, value, moved === 0);
      this.log.finish(id, moved, value);
      if (this.escaped.length) this.settleErrorsSince(id);
      const { rejected, escaped } = this;
      for (let i = 0; i < rejected.length; i++) escaped[escaped.length] = rejected[i]!;
      if (rejected.length) rejected.length = 0;
    } else {
      // The result of an async function or a generator comes later, through its cell.
      const from = frame.construct || frame.cell ? 0 : this.o;
      if (frame.cell && isObject(value)) this.heap.shadow(value).cell = frame.cell;
      if ((frame.construct || frame.cell) && isObject(value)) this.adopt(value, id);
      this.log.finish(id, from, value);
    }
    this.pending = frame.waiting;
    this.native = frame.native;
    this.current = frame.current;
    if (frame.construct) this.construction = frame.outer;
    this.o = id;
    return value;
  }

  /** Notes what a call of unrecorded code means for the objects that took part in it. */
  private settleObjects(frame: Frame, value: unknown, isNew: boolean): void {
    const { trust, id, self, args } = frame;
    notePassed(self);
    for (let i = 0; i < args.length; i++) notePassed(args[i]);
    if (trust >= Trust.Changes) this.heap.epoch++;
    // A builtin that keeps nothing has changed them now or never.
    if (trust === Trust.Changes) {
      const { isMistrusted } = this.heap;
      this.heap.isMistrusted = true;
      this.changedBy = id;
      this.heap.isAfterCall = true;
      this.lookAt(self, args);
      this.heap.isAfterCall = false;
      this.changedBy = 0;
      this.heap.isMistrusted = isMistrusted;
    }
    if (!isObject(value) || !isNew) return;
    if (trust === Trust.Keeps && this.heap.shadow(value).description === 0)
      this.heap.release(value, id, true);
    this.adopt(value, id);
  }

  /** An object that a call made: whatever is not known about it comes from that call. */
  private adopt(value: object, id: number): void {
    const shadow = this.heap.shadow(value);
    if (
      shadow.description === 0 &&
      shadow.base === 0 &&
      shadow.elements === null &&
      shadow.shared === null &&
      shadow.named === null &&
      shadow.entries === null
    )
      shadow.base = id;
  }

  // Unrecorded code

  /** The source text of a site; set by the loader. */
  codeAt: (site: number) => string = () => '';

  // These two are around every callback of a builtin, so they do all the work in one frame of the stack.
  private readonly runOutside = (): unknown => {
    const frame = this.outside!;
    const { native, nativeTrust } = this;
    const shadow = this.heap.shadow(frame.fn as object);
    if (shadow.model === null) shadow.model = this.models.get(frame.fn) ?? false;
    const model = shadow.model as Model | false;
    this.goOutside(frame, shadow, !model);
    try {
      const value = model ? model(this, frame) : apply(frame.fn as () => unknown, frame.self, frame.args);
      this.nativeTrust = nativeTrust;
      return value;
    } catch (error) {
      this.failedOutside(frame, error, native, nativeTrust, !!model);
      throw error;
    }
  };

  private readonly constructOutside = constructorThat((): object => {
    const frame = this.outside!;
    const { native, nativeTrust } = this;
    const model = this.constructors.get(frame.fn) ?? null;
    this.goOutside(frame, this.heap.shadow(frame.fn as object), !model);
    try {
      const value = model ? model(this, frame) : construct(frame.fn as new () => object, frame.args);
      this.nativeTrust = nativeTrust;
      return value as object;
    } catch (error) {
      this.failedOutside(frame, error, native, nativeTrust, !!model);
      throw error;
    }
  });

  private goOutside(frame: Frame, shadow: Shadow, isUnknown: boolean): void {
    this.native = frame.id;
    this.nativeTrust = this.trustIn(shadow, frame.fn as object);
    if (isUnknown) this.handOver(frame, shadow.trust);
    this.moved = 0;
  }

  private failedOutside(
    frame: Frame,
    error: unknown,
    native: number,
    nativeTrust: Trust,
    hasModel: boolean,
  ): void {
    this.nativeTrust = nativeTrust;
    // The builtin may have done a part of its work, which the model has not noted.
    if (hasModel) this.handOver(frame, Trust.Changes);
    this.settleObjects(frame, undefined, false);
    if (frame.construct) this.construction = frame.outer;
    this.native = native;
    this.moved = 0;
    restoreAssertMessage(error, () => this.codeAt(frame.site));
    if (this.thrownAt(error, true) <= frame.id) this.throws(frame.site, frame.decision, error, 0, frame.id);
  }

  private trustIn(shadow: Shadow, fn: object): Trust {
    if (shadow.trust === Trust.Unknown) shadow.trust = this.trustOf(fn);
    return shadow.trust;
  }

  /** What a function may do. A recorded class without a constructor runs the one that it inherits. */
  private trustOf(fn: object): Trust {
    let at: object | null = fn;
    while (at && !types.isProxy(at) && this.isRecorded(at)) at = getPrototypeOf(at) as object | null;
    return at && !types.isProxy(at) ? this.trusted.of(at) : Trust.Keeps;
  }

  /** Remembers which unrecorded call got an object, because it may change the object unseen. */
  handOver(frame: Frame, trust: Trust): void {
    frame.trust = trust;
    if (trust !== Trust.Keeps) return;
    const { args, self, id } = frame;
    const objects: object[] = new List();
    if (isObject(self)) objects[0] = self;
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (isObject(arg)) objects[objects.length] = arg;
    }
    this.heap.handOver(objects, id);
  }

  // `super(...)`

  /**
   * `so` is the origin of `this` for the constructor that calls `super`, which is 0 when unrecorded code asked for the
   * object, and `own` is the class of this constructor.
   */
  superCall(s: number, d: number, so: number, own: object, newTarget: object, flat: unknown[]): Frame {
    const args: unknown[] = new List();
    const origins: number[] = new List();
    this.flatten(flat, args, origins);
    const list = this.list([CallFlag.Construct, 0, origins.length], origins);
    const id = this.log.write(EventKind.Call, s, d, 0, 0, list, undefined);
    const parent = getPrototypeOf(own) as object | null;
    const isKnown = typeof parent === 'function' && !types.isProxy(parent);
    const target = isKnown ? max(this.constructorSite(parent), 0) : 0;
    this.log.open(id, target);
    const frame: Frame = {
      id,
      site: s,
      decision: d,
      fn: newTarget,
      self: undefined,
      selfOrigin: so || id,
      args,
      origins,
      target,
      construct: true,
      native: this.native,
      current: this.current,
      waiting: this.pending,
      outer: null,
      level: 0,
      cell: null,
      trust: Trust.Reads,
    };
    this.begin(frame);
    this.pending = frame;
    this.native = 0;
    this.a = args;
    return frame;
  }

  superDone(frame: Frame, value: object): object {
    if (this.pending === frame) this.madeOutside(frame, value);
    this.pending = frame.waiting;
    this.native = frame.native;
    this.current = frame.current;
    this.construction = frame.outer;
    this.log.finish(frame.id, 0, value);
    this.o = frame.selfOrigin;
    return value;
  }

  /** A class that is not recorded made `value` for a recorded one that extends it. */
  private madeOutside(frame: Frame, value: object): void {
    const prototype = types.isProxy(value) ? null : (getPrototypeOf(value) as object | null);
    const made = prototype && valueIn(prototype, 'constructor');
    const trust = isObject(made) ? this.trustOf(made) : Trust.Keeps;
    if (trust === Trust.Keeps) {
      this.heap.epoch++;
      this.heap.release(value, frame.id, true);
    } else this.heap.shadow(value).isMade = true;
  }

  private isRecorded(fn: unknown): boolean {
    return typeof fn === 'function' && this.siteOf(fn) > 0;
  }

  // Inside the called function

  enter(s: number): number {
    this.entered++;
    const frame = this.pending;
    // The fields of a class get their values before its constructor starts, and other functions may run for that.
    this.pending = null;
    if (frame?.target === s) {
      this.frame = frame;
      this.entry = frame.id;
      this.receiver = frame.selfOrigin;
      this.isCalledOutside = false;
      return (this.current = frame.id);
    }
    if (frame?.construct) this.pending = frame;
    this.frame = null;
    this.receiver = 0;
    // Getters and conversions are started by the language, not by unrecorded code, even if such code loads this module.
    const isTriggered = this.trigger !== NO_TRIGGER;
    this.isCalledOutside = !isTriggered;
    const by = isTriggered ? 0 : this.native;
    if (!isTriggered) {
      this.heap.epoch++;
      if (by === 0) this.isLoading = false;
    }
    this.entry = this.log.write(
      EventKind.Entry,
      s,
      isTriggered ? this.trigger : by,
      by,
      Number(isTriggered),
      0,
      undefined,
    );
    this.trigger = NO_TRIGGER;
    this.waiting[this.depth >> 1] = this.pending;
    this.interrupted[this.depth++] = this.entry;
    this.interrupted[this.depth++] = this.current;
    return (this.current = this.entry);
  }

  /** The origin of `this` for the function that has just started. */
  receiverOf(s: number, self: unknown): number {
    if (!this.isCalledOutside || !isObject(self) || self === globalThis) return this.receiver;
    const { entry, pending } = this;
    if (pending && this.isMaking(pending, self)) this.log.startedBy(entry, pending.id);
    if (!shadowOf(self)?.description) this.receive(self);
    return this.log.write(EventKind.ForeignParam, s, entry, entry, 0, 0, self);
  }

  /**
   * Whether an unrecorded parent class, called by `super(…)` or by `new` of a class without a constructor, is making
   * `object`. Nothing tells the recorder when this call fails and unrecorded code goes on, so the object has to be one
   * that nobody has seen before.
   */
  private isMaking(frame: Frame, object: object): boolean {
    if (frame.target !== 0 || !frame.construct || types.isProxy(object)) return false;
    if (frame.self !== object) {
      if (shadowOf(object)) return false;
      if (getPrototypeOf(object) !== valueIn(frame.fn as object, 'prototype')) return false;
    }
    frame.self = object;
    return true;
  }

  /** Entries without a call in recorded code, and what ran before: nobody else can go back to it. */
  private readonly interrupted: number[] = new List();
  /** How much of that list is in use. */
  private depth = 0;
  /** The `new` or `super(…)` whose constructor had not started yet when such an entry began. */
  private readonly waiting: (Frame | null)[] = new List();

  /** The function that began with `entry` ends, or an error left everything that began after `entry`. */
  private leave(entry: number, isEnd: boolean): void {
    const { interrupted } = this;
    while (this.depth > 0 && interrupted[this.depth - 2]! >= entry + (isEnd ? 0 : 1)) {
      this.current = interrupted[this.depth - 1]!;
      this.depth -= 2;
      this.waiting[this.depth >> 1] = null;
    }
  }

  /** The place in these lists of the entry that began last, if it is `entry`. */
  private placeOf(entry: number): number {
    const { depth } = this;
    return depth > 0 && this.interrupted[depth - 2] === entry ? (depth >> 1) - 1 : -1;
  }

  /** The decision under which the fields that `own` gives to a new object get their values. */
  maker(self: object, own: object): number {
    return this.constructionOf(self, own)?.id ?? this.pending?.id ?? (this.native || this.current);
  }

  /** The origin of `this` for the fields that `own` gives to a new object; 0 when unrecorded code asked for it. */
  made(self: object, own: object): number {
    return this.constructionOf(self, own)?.selfOrigin ?? 0;
  }

  /** The `new` or `super(…)` in recorded code that makes the object `self`, which gets the fields of `own`. */
  private constructionOf(self: object, own: object): Frame | null {
    const { pending, current } = this;
    let frame = pending;
    if (pending) {
      if (!pending.construct) return null;
      if (pending.target === 0 && !this.isMaking(pending, self)) return null;
    } else {
      if (this.native) return null;
      // A parent class has run its constructor, and the call that began it is the running one again.
      frame = this.construction;
      while (frame && frame.id > current) frame = frame.outer;
      if (frame?.id !== current) return null;
    }
    // A getter in unrecorded code, for example, can make an object without any sign of a call.
    if (!frame || !inherits(frame.fn as object, own) || (frame.self ?? self) !== self) return null;
    frame.self = self;
    return frame;
  }

  param(s: number, position: number, value: unknown): number {
    const { frame, entry } = this;
    if (frame)
      return this.log.write(
        EventKind.Param,
        s,
        entry,
        originAt(frame.origins!, position),
        entry,
        position,
        value,
      );
    if (this.setterOrigin !== 0 && objectIs(value, this.setterValue)) {
      return this.log.write(EventKind.Param, s, entry, this.setterOrigin, entry, position, value);
    }
    // An error that reaches a handler is dealt with.
    const thrown = isObject(value) ? this.thrownAt(value) : 0;
    if (thrown) this.settleError(value);
    if (isObject(value) && !shadowOf(value)?.description) this.receive(value);
    return this.log.write(EventKind.ForeignParam, s, entry, entry, thrown, position, value);
  }

  /** An object that unrecorded code has made and passed in. */
  private receive(value: object): void {
    const { native, nativeTrust } = this;
    this.heap.release(value, native, native === 0 || nativeTrust === Trust.Keeps);
  }

  restParam(s: number, position: number, value: unknown[]): number {
    const { frame, entry } = this;
    const shadow = this.heap.shadow(value);
    shadow.elements = new Origins(frame ? listOf(frame.origins!, position) : new List());
    if (!frame) shadow.base = this.log.write(EventKind.ForeignParam, s, entry, entry, 0, position, undefined);
    return this.log.write(EventKind.Param, s, entry, 0, entry, position, value);
  }

  argumentsObject(value: IArguments): number {
    const { frame, entry } = this;
    const shadow = this.heap.shadow(value);
    if (frame) shadow.elements = new Origins(listOf(frame.origins!));
    else shadow.base = entry;
    return entry;
  }

  parameters(list: IArguments, origins: number[]): Parameters {
    return new Parameters(this, list, origins);
  }

  /** Arguments behind the named parameters. */
  tail(list: ArrayLike<unknown>, start: number): unknown[] {
    return apply(slice, list, [start]) as unknown[];
  }

  /** For async functions and generators: the place where their results are announced. */
  cell(): Cell {
    const { entry } = this;
    const cell = newCell(entry);
    if (this.frame) this.frame.cell = cell;
    // It can go on when nothing waits any more.
    else if (this.placeOf(entry) >= 0) this.waiting[this.placeOf(entry)] = null;
    return cell;
  }

  returned(s: number, d: number, entry: number, value: unknown, origin: number, cell?: Cell): unknown {
    this.o = this.log.write(EventKind.Return, s, d, origin, entry, 0, value);
    this.leave(entry, true);
    if (cell) this.fulfil(cell, value);
    return value;
  }

  end(s: number, d: number, entry: number, cell?: Cell): void {
    this.o = this.log.write(EventKind.Return, s, d, 0, entry, 0, undefined);
    this.leave(entry, true);
    if (cell) this.fulfil(cell, undefined);
  }

  private fulfil(cell: Cell, value: unknown): void {
    close(cell, CellState.Resolved, value);
    cell.origin = this.o;
    cell.link = promiseCellOf(value);
  }

  thrown(s: number, d: number, value: unknown, origin: number): unknown {
    this.throws(s, d, value, origin, 0);
    return value;
  }

  /** What is running when a generator goes on, for its catch clauses. */
  running(): Running {
    const { native, pending, current } = this;
    return { native, pending, current };
  }

  /** `running` is given for generators, which do not go on in the call that started them. */
  caught(s: number, d: number, error: unknown, native: number, entry: number, running?: Running): number {
    this.noteOverflow(error);
    this.restoreMessage(error);
    this.native = running ? running.native : native;
    this.leave(entry, false);
    this.current = running ? running.current : entry;
    this.pending = running ? running.pending : (this.waiting[this.placeOf(entry)] ?? null);
    const { current } = this;
    while (this.construction && this.construction.id > current) this.construction = this.construction.outer;
    this.setterOrigin = 0;
    const thrown = this.thrownAt(error, true);
    this.settleError(error);
    return this.log.write(EventKind.Catch, s, d, thrown, 0, 0, error);
  }

  // For models

  /** Writes an event that belongs to the call `frame` of a builtin. */
  note(kind: EventKind, frame: Frame, list: number[], more: number[], value?: unknown, b = 0, a = 0): number {
    const position = list.length ? this.list(list, more) : 0;
    const from = kind === EventKind.Write || kind === EventKind.EntryWrite ? frame.selfOrigin : a;
    return this.log.write(kind, frame.site, frame.id, from, b, position, value);
  }

  /** The same for an event that changes an object; its id comes first in the list. */
  noteChange(
    shadow: Shadow,
    kind: EventKind,
    frame: Frame,
    list: number[],
    more: number[] = [],
    value?: unknown,
    b = 0,
  ): number {
    return this.heap.changed(shadow, this.note(kind, frame, joined([shadow.id], list), more, value, b));
  }

  /** A promise was rejected without a `throw` in recorded code. */
  noteRejection(frame: Frame, error: unknown, cause: number, way: ThrowWay): void {
    this.throws(frame.site, frame.decision, error, cause, frame.id, way);
  }

  /** The error of a promise executor is not settled when the constructor returns: it rejects the promise. */
  keepEscaped(error: unknown): void {
    this.rejected[this.rejected.length] = { id: this.thrownAt(error), error };
  }
}

/** Origin of an argument; 0 when there is none at that position. */
export const originAt = (origins: readonly number[], position: number): number =>
  position < origins.length ? origins[position]! : 0;

/** An iterator that a builtin got may have moved on. */
export function notePassed(value: unknown): void {
  const cell = cellOf(value);
  if (cell instanceof StepCell) cell.passed();
}

/** Whether `made` is the class `own` or extends it. */
function inherits(made: object, own: object): boolean {
  for (let at: object | null = made; at !== null; at = getPrototypeOf(at) as object | null) {
    if (at === own) return true;
    if (types.isProxy(at)) return false;
  }
  return false;
}

/** Deeper than constructors call each other. */
const MOST_CONSTRUCTIONS = 1000;

const functionCall = Function.prototype.call;
const functionApply = Function.prototype.apply;

/** Whether a call of the function only calls another one. */
const isUnwrapped = (fn: unknown): boolean =>
  fn === functionCall ||
  fn === functionApply ||
  fn === apply ||
  (typeof fn === 'function' && !!shadowOf(fn)?.bound);

/** Lists that contain themselves lead back to the same call; the engine runs out of stack then. */
const MOST_BORROWED = 100;
const isNullish = (value: unknown): value is null | undefined => value === null || value === undefined;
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

/** The engine calls with `Reflect` when other arguments follow a spread, and then its messages are different. */
function isApplied(flat: unknown[]): boolean {
  for (let i = 0; i < flat.length - 2; i += 2) if (Spread.isSpread(flat[i])) return true;
  return false;
}
