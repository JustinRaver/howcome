import { types } from 'node:util';
import {
  FUNCTION_MARK,
  type LiteralValue,
  type Site,
  type SiteExtra,
  SiteKind,
} from '../instrument/sites.js';
import { EventKind, ThrowWay } from '../trace/kinds.js';
import { Heap, shadowOf, siteOfFunction } from './heap.js';
import type { Log } from './log.js';
import { OVERFLOW_MESSAGE } from './messages.js';
import { define, hasText, List, valueIn, withPart } from './safe.js';
import type { Trust } from './trust.js';

const { create, hasOwn, is: objectIs, setPrototypeOf } = Object;

/** One call that is being prepared or running. */
export interface Frame {
  id: number;
  site: number;
  decision: number;
  fn: unknown;
  self: unknown;
  selfOrigin: number;
  args: unknown[];
  /** Null when the arguments come from code that is not recorded. */
  origins: number[] | null;
  /** Site of the function that may take the arguments; 0 for unrecorded code, -1 for any constructor. */
  target: number;
  construct: boolean;
  /** State of the recorder to return to after the call. */
  native: number;
  current: number;
  /** The construction whose fields were getting their values when this call began. */
  waiting: Frame | null;
  cell: import('./heap.js').Cell | null;
  /** What the called code may do to the objects that it got. */
  trust: Trust;
}

export interface EscapedError {
  /** The throw event. */
  id: number;
  error: unknown;
}

const NO_EXTRA = create(null) as SiteExtra;

/** Nothing is running that starts functions by itself. */
export const NO_TRIGGER = -1;

const ROUNDS = 1 << 16;

/** Nested calls that prove a recursion without end. */
const FEWEST_CALLS = 200;

const isObject = (value: unknown): value is object =>
  (typeof value === 'object' && value !== null) || typeof value === 'function';

/**
 * State that all parts of the recorder share. Generated code calls the methods of the subclasses. Two registers
 * connect the calls: `o` is the origin of the value that was computed last, `t` the result of the last test.
 */
export class Core {
  o = 0;
  t = false;
  v: unknown = undefined;
  readonly heap: Heap;
  readonly log: Log;
  /** Site id → site. Files add their sites when they are loaded. */
  readonly sites: Site[] = new List();

  /** The innermost running call of unrecorded code, 0 when recorded code runs. */
  native = 0;
  /** The call that entered the recorded function that runs now. */
  current = 0;
  /** A recorded call whose function has not started yet. */
  pending: Frame | null = null;
  /** Counts how often recorded functions were entered. Shows whether a getter or a trap ran. */
  entered = 0;
  /** Decision of the running property access or operator, for getters and conversions that it starts. */
  trigger = NO_TRIGGER;
  /** Errors that left the recorded code and were not caught by it. */
  readonly escaped: EscapedError[] = new List();
  /** The latest errors that unrecorded code caught: a test runner may have reported them. */
  readonly swallowed: EscapedError[] = new List();
  private readonly thrownPrimitives: EscapedError[] = new List();

  constructor(maxChunks: number) {
    this.heap = new Heap(maxChunks);
    this.log = this.heap.log;
    this.heap.compare.recalls = (origin, value) => this.recalls(origin, value);
    this.sites[0] = [SiteKind.Module, 0, 0];
  }

  /** Adds the sites of a file. What is not told about them must not be found on `Object.prototype` instead. */
  addSites(sites: readonly Site[]): void {
    for (let i = 0; i < sites.length; i++) {
      const site = sites[i]!;
      this.sites[this.sites.length] = site;
      const extra = site.length > 3 ? site[3]! : NO_EXTRA;
      if (extra === NO_EXTRA) continue;
      setPrototypeOf(extra, null);
      if (hasOwn(extra, 'f')) setPrototypeOf(extra.f, null);
      if (isObject(extra.v)) setPrototypeOf(extra.v, null);
    }
  }

  /** What the source tells at a site. */
  protected extraOf(siteId: number): SiteExtra {
    const site = this.sites[siteId];
    return site !== undefined && site.length > 3 ? site[3]! : NO_EXTRA;
  }

  /** A statement that is not recorded has run. */
  unseen(): void {
    this.heap.epoch++;
  }

  private rounds = 0;
  /** Called by loops without a condition. They can run forever without any event. */
  alive(): void {
    if (++this.rounds % ROUNDS === 0) this.log.onProgress();
  }

  /** Reserves a list in the pool and writes its first values. */
  protected list(head: readonly number[], tail?: readonly (number | undefined)[]): number {
    const { pool } = this.log;
    const start = pool.reserve(head.length + (tail?.length ?? 0));
    let i = start;
    // Not `for…of`: a program can replace or delete the iterator of arrays.
    for (let j = 0; j < head.length; j++) pool.set(i++, head[j]!);
    if (tail) for (let j = 0; j < tail.length; j++) pool.set(i++, tail[j] ?? 0);
    return start;
  }

  /** The value that a static origin stands for, or `undefined` when the source does not tell it. */
  private literal(origin: number): LiteralValue | undefined {
    return this.extraOf(-origin).v;
  }

  /** Whether the origin can belong to the value. Only a value that was changed behind our back fails this. */
  fits(origin: number, value: unknown): boolean {
    if (origin >= 0) return origin === 0 || this.log.holds(origin, value);
    const literal = this.literal(origin);
    if (literal === undefined || (typeof literal === 'object' && literal !== null)) return true;
    return literal === value;
  }

  /** Whether the origin is certain to have given exactly this value. */
  recalls(origin: number, value: unknown): boolean {
    if (origin > 0) return this.log.recalls(origin, value);
    const kind = this.sites[-origin]?.[0];
    if (kind === SiteKind.Function || kind === SiteKind.Class)
      return typeof value === 'function' && this.siteOf(value) === -origin;
    const literal = this.literal(origin);
    if (literal === undefined || origin === 0) return false;
    if (typeof literal !== 'object' || literal === null) return objectIs(literal, value);
    if ('u' in literal) return value === undefined;
    if ('n' in literal) return objectIs(Number(literal.n), value);
    return value === BigInt(literal.big);
  }

  /**
   * The origin of a value that is handed on. It always stands for exactly this value: when `origin` does not, for
   * example because it made the object around the value, an event of its own is written.
   */
  carried(origin: number, value: unknown, s: number, d: number, container = 0): number {
    if (origin !== 0 && this.recalls(origin, value)) return origin;
    return this.log.write(EventKind.Part, s, d, origin || container, 0, 0, value);
  }

  siteOf(fn: object): number {
    // Hot path: every call asks for the site of its function.
    const shadow = shadowOf(fn) ?? this.heap.shadow(fn);
    if (shadow.site === 0) shadow.site = siteOfFunction(fn, FUNCTION_MARK);
    return shadow.site;
  }

  // Exceptions

  /** Notes that recorded code, or an operation in it, threw `error`. */
  /** Set by the hooks: gives a message that quotes generated code the code of the program instead. */
  originalText: (message: string) => string = (message) => message;

  /** Set by the hooks while the engine makes the text of a stack. */
  isMakingStack = false;

  /** The engine puts the text of functions into some messages, and that text is not what the program contains. */
  restoreMessage(error: unknown): void {
    if (!types.isNativeError(error) && !isDOMException(error)) return;
    const message = isDOMException(error) ? error.message : valueIn(error, 'message');
    if (typeof message !== 'string' || !hasText(message, FUNCTION_MARK)) return;
    const original = this.originalText(message);
    const replace = (name: string, value: string): void => define(error, name, value, false);
    replace('message', original);
    // The text gets the new message by itself, and the engine would keep an unfinished one that is read now.
    if (this.isMakingStack) return;
    const { stack } = error;
    if (typeof stack === 'string') replace('stack', withPart(stack, message, original));
  }

  throws(
    site: number,
    decision: number,
    error: unknown,
    cause: number,
    call: number,
    way: ThrowWay = ThrowWay.Thrown,
  ): number {
    this.restoreMessage(error);
    const id = this.log.write(EventKind.Throw, site, decision, cause, call, way, error);
    if (isObject(error)) {
      const shadow = this.heap.shadow(error);
      shadow.thrown = id;
      shadow.thrownSite = site;
    } else this.thrownPrimitives[this.thrownPrimitives.length] = { id, error };
    this.escaped[this.escaped.length] = { id, error };
    return id;
  }

  /**
   * The language throws when the stack is full, at a place where nothing can be recorded. The function that was
   * entered last is the one that filled it, unless only few calls were running: then other code did.
   */
  noteOverflow(error: unknown): void {
    if (!(error instanceof RangeError) || error.message !== OVERFLOW_MESSAGE || this.thrownAt(error) !== 0)
      return;
    const { log, current } = this;
    let calls = 0;
    for (let id = current; id > 0 && calls < FEWEST_CALLS; id = log.decisionOf(id)) {
      const kind = log.kindOf(id);
      if (kind === EventKind.Call || kind === EventKind.Entry) calls++;
    }
    if (calls === FEWEST_CALLS) this.throws(log.siteOf(current), log.decisionOf(current), error, 0, current);
  }

  /** Set by the hooks: gives an error that the engine threw in recorded code its throw event. */
  noteEngineError: (error: unknown, isFresh: boolean) => void = () => {};

  /**
   * The throw event of an error; 0 when it was thrown by something that is not recorded. `isFresh`: nothing else has
   * run since then.
   */
  thrownAt(error: unknown, isFresh = false): number {
    if (isObject(error)) {
      if (!shadowOf(error)?.thrown) this.noteEngineError(error, isFresh);
      return shadowOf(error)?.thrown ?? 0;
    }
    for (let i = this.thrownPrimitives.length - 1; i >= 0; i--) {
      if (objectIs(this.thrownPrimitives[i]!.error, error)) return this.thrownPrimitives[i]!.id;
    }
    return 0;
  }

  /** The `throw` statement that threw an error last; 0 when something else did. */
  throwStatement(error: unknown): number {
    const thrown = isObject(error) ? 0 : this.thrownAt(error);
    const site = isObject(error) ? (shadowOf(error)?.thrownSite ?? 0) : thrown && this.log.siteOf(thrown);
    return this.sites[site]?.[0] === SiteKind.Throw ? site : 0;
  }

  /** The files of the program are being loaded, and nothing has called back yet. */
  isLoading = true;

  /** The error reached code that deals with it. */
  settleError(error: unknown): void {
    // An error of the engine gets its event when it is seen for the first time, and must not escape after this.
    this.thrownAt(error);
    forget(this.escaped, error);
    // A rejected promise looks at first as if the call that made it had dealt with the error.
    forget(this.swallowed, error);
  }

  /** Unrecorded code returned normally, so it dealt with all errors that were thrown while it ran. */
  protected settleErrorsSince(id: number): void {
    const { escaped, swallowed } = this;
    while (escaped.length && escaped[escaped.length - 1]!.id > id)
      swallowed[swallowed.length] = escaped.pop()!;
    if (swallowed.length > 100) swallowed.splice(0, 50);
  }
}

function forget(errors: EscapedError[], error: unknown): void {
  for (let i = errors.length - 1; i >= 0; i--) if (objectIs(errors[i]!.error, error)) errors.splice(i, 1);
}

export { isObject };

const Exception = typeof DOMException === 'undefined' ? null : DOMException;
const isDOMException = (error: unknown): error is DOMException =>
  Exception !== null && isObject(error) && !types.isProxy(error) && error instanceof Exception;
