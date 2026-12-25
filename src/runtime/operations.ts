import { EventKind } from '../trace/kinds.js';
import { Core, NO_TRIGGER } from './core.js';
import { LONGEST_STRING } from './log.js';

const { Operation } = EventKind;

/** Operators, decisions and assignments. The parameters are always: site, decision, then value and origin pairs. */
export class Operations extends Core {
  /** The number before the last `++` or `--`, and its origin. */
  old: unknown = undefined;
  oldOrigin = 0;

  result(s: number, d: number, value: unknown, a: number, b: number): unknown {
    this.trigger = NO_TRIGGER;
    this.o = this.log.write(Operation, s, d, a, b, 0, value);
    return value;
  }

  /** An operator threw, for example because it mixes a BigInt with a number. */
  protected failed(s: number, d: number, error: unknown, a: number, b: number): never {
    this.trigger = NO_TRIGGER;
    // Otherwise the error comes from recorded code that converts the operand, such as `toString`.
    if (this.thrownAt(error) === 0) {
      const operation = this.log.write(Operation, s, d, a, b, 0, undefined);
      this.log.open(operation);
      this.throws(s, d, error, operation, 0);
    }
    throw error;
  }

  // Loose types: the operators have to accept every value, exactly as in the language.
  /* eslint-disable @typescript-eslint/no-explicit-any */
  add(s: number, d: number, a: any, ao: number, b: any, bo: number): unknown {
    let value: unknown;
    this.trigger = d;
    try {
      value = a + b;
    } catch (error) {
      this.failed(s, d, error, ao, bo);
    }
    if (typeof value === 'string' && value.length > LONGEST_STRING) this.keepSum(value, a, ao, b, bo);
    return this.result(s, d, value, ao, bo);
  }
  /** The sum is a long text: its beginning is known from the operands, so the text need not be read. */
  private keepSum(value: string, a: unknown, ao: number, b: unknown, bo: number): void {
    if (typeof a === 'string' && a.length > LONGEST_STRING) this.log.joined(value, '', ao);
    else if (
      typeof b === 'string' &&
      b.length > LONGEST_STRING &&
      (typeof a === 'string' || typeof a === 'number')
    )
      this.log.joined(value, String(a), bo);
  }
  sub(s: number, d: number, a: any, ao: number, b: any, bo: number): unknown {
    let value: unknown;
    this.trigger = d;
    try {
      value = a - b;
    } catch (error) {
      this.failed(s, d, error, ao, bo);
    }
    return this.result(s, d, value, ao, bo);
  }
  mul(s: number, d: number, a: any, ao: number, b: any, bo: number): unknown {
    let value: unknown;
    this.trigger = d;
    try {
      value = a * b;
    } catch (error) {
      this.failed(s, d, error, ao, bo);
    }
    return this.result(s, d, value, ao, bo);
  }
  div(s: number, d: number, a: any, ao: number, b: any, bo: number): unknown {
    let value: unknown;
    this.trigger = d;
    try {
      value = a / b;
    } catch (error) {
      this.failed(s, d, error, ao, bo);
    }
    return this.result(s, d, value, ao, bo);
  }
  mod(s: number, d: number, a: any, ao: number, b: any, bo: number): unknown {
    let value: unknown;
    this.trigger = d;
    try {
      value = a % b;
    } catch (error) {
      this.failed(s, d, error, ao, bo);
    }
    return this.result(s, d, value, ao, bo);
  }
  pow(s: number, d: number, a: any, ao: number, b: any, bo: number): unknown {
    let value: unknown;
    this.trigger = d;
    try {
      value = a ** b;
    } catch (error) {
      this.failed(s, d, error, ao, bo);
    }
    return this.result(s, d, value, ao, bo);
  }
  and(s: number, d: number, a: any, ao: number, b: any, bo: number): unknown {
    let value: unknown;
    this.trigger = d;
    try {
      value = a & b;
    } catch (error) {
      this.failed(s, d, error, ao, bo);
    }
    return this.result(s, d, value, ao, bo);
  }
  or(s: number, d: number, a: any, ao: number, b: any, bo: number): unknown {
    let value: unknown;
    this.trigger = d;
    try {
      value = a | b;
    } catch (error) {
      this.failed(s, d, error, ao, bo);
    }
    return this.result(s, d, value, ao, bo);
  }
  xor(s: number, d: number, a: any, ao: number, b: any, bo: number): unknown {
    let value: unknown;
    this.trigger = d;
    try {
      value = a ^ b;
    } catch (error) {
      this.failed(s, d, error, ao, bo);
    }
    return this.result(s, d, value, ao, bo);
  }
  shl(s: number, d: number, a: any, ao: number, b: any, bo: number): unknown {
    let value: unknown;
    this.trigger = d;
    try {
      value = a << b;
    } catch (error) {
      this.failed(s, d, error, ao, bo);
    }
    return this.result(s, d, value, ao, bo);
  }
  shr(s: number, d: number, a: any, ao: number, b: any, bo: number): unknown {
    let value: unknown;
    this.trigger = d;
    try {
      value = a >> b;
    } catch (error) {
      this.failed(s, d, error, ao, bo);
    }
    return this.result(s, d, value, ao, bo);
  }
  ushr(s: number, d: number, a: any, ao: number, b: any, bo: number): unknown {
    let value: unknown;
    this.trigger = d;
    try {
      value = a >>> b;
    } catch (error) {
      this.failed(s, d, error, ao, bo);
    }
    return this.result(s, d, value, ao, bo);
  }
  eq(s: number, d: number, a: any, ao: number, b: any, bo: number): unknown {
    let value: unknown;
    this.trigger = d;
    try {
      value = a == b;
    } catch (error) {
      this.failed(s, d, error, ao, bo);
    }
    return this.result(s, d, value, ao, bo);
  }
  ne(s: number, d: number, a: any, ao: number, b: any, bo: number): unknown {
    let value: unknown;
    this.trigger = d;
    try {
      value = a != b;
    } catch (error) {
      this.failed(s, d, error, ao, bo);
    }
    return this.result(s, d, value, ao, bo);
  }
  seq(s: number, d: number, a: any, ao: number, b: any, bo: number): unknown {
    return this.result(s, d, a === b, ao, bo);
  }
  sne(s: number, d: number, a: any, ao: number, b: any, bo: number): unknown {
    return this.result(s, d, a !== b, ao, bo);
  }
  lt(s: number, d: number, a: any, ao: number, b: any, bo: number): unknown {
    let value: unknown;
    this.trigger = d;
    try {
      value = a < b;
    } catch (error) {
      this.failed(s, d, error, ao, bo);
    }
    return this.result(s, d, value, ao, bo);
  }
  le(s: number, d: number, a: any, ao: number, b: any, bo: number): unknown {
    let value: unknown;
    this.trigger = d;
    try {
      value = a <= b;
    } catch (error) {
      this.failed(s, d, error, ao, bo);
    }
    return this.result(s, d, value, ao, bo);
  }
  gt(s: number, d: number, a: any, ao: number, b: any, bo: number): unknown {
    let value: unknown;
    this.trigger = d;
    try {
      value = a > b;
    } catch (error) {
      this.failed(s, d, error, ao, bo);
    }
    return this.result(s, d, value, ao, bo);
  }
  ge(s: number, d: number, a: any, ao: number, b: any, bo: number): unknown {
    let value: unknown;
    this.trigger = d;
    try {
      value = a >= b;
    } catch (error) {
      this.failed(s, d, error, ao, bo);
    }
    return this.result(s, d, value, ao, bo);
  }
  has(s: number, d: number, a: any, ao: number, b: any, bo: number): unknown {
    let value: unknown;
    this.trigger = d;
    try {
      value = a in b;
    } catch (error) {
      this.failed(s, d, error, ao, bo);
    }
    return this.result(s, d, value, ao, bo);
  }
  inst(s: number, d: number, a: any, ao: number, b: any, bo: number): unknown {
    let value: unknown;
    this.trigger = d;
    try {
      value = a instanceof b;
    } catch (error) {
      this.failed(s, d, error, ao, bo);
    }
    return this.result(s, d, value, ao, bo);
  }
  not(s: number, d: number, a: unknown, ao: number): unknown {
    return this.result(s, d, !a, ao, 0);
  }
  neg(s: number, d: number, a: any, ao: number): unknown {
    let value: unknown;
    this.trigger = d;
    try {
      value = -a;
    } catch (error) {
      this.failed(s, d, error, ao, 0);
    }
    return this.result(s, d, value, ao, 0);
  }
  pos(s: number, d: number, a: any, ao: number): unknown {
    let value: unknown;
    this.trigger = d;
    try {
      value = +a;
    } catch (error) {
      this.failed(s, d, error, ao, 0);
    }
    return this.result(s, d, value, ao, 0);
  }
  inv(s: number, d: number, a: any, ao: number): unknown {
    let value: unknown;
    this.trigger = d;
    try {
      value = ~a;
    } catch (error) {
      this.failed(s, d, error, ao, 0);
    }
    return this.result(s, d, value, ao, 0);
  }
  type(s: number, d: number, a: unknown, ao: number): unknown {
    return this.result(s, d, typeof a, ao, 0);
  }

  /** `++` and `--`. */
  step(s: number, d: number, a: any, ao: number, by: 1 | -1): unknown {
    let old = a;
    let origin = ao;
    if (typeof a !== 'number') {
      const before = a;
      old = a--;
      if (old !== before) origin = this.log.write(Operation, s, d, ao, 0, 0, old);
    }
    const next = typeof old === 'bigint' ? old + BigInt(by) : old + by;
    this.old = old;
    this.oldOrigin = origin;
    return this.result(s, d, next, origin, 0);
  }
  /* eslint-enable @typescript-eslint/no-explicit-any */

  text(s: number, d: number, value: string, origins: number[]): string {
    if (value.length > LONGEST_STRING) this.log.joined(value, this.sites[s]![3]!.v as string, origins[0]!);
    this.o = this.log.write(EventKind.Text, s, d, 0, 0, this.list([origins.length], origins), value);
    return value;
  }

  assign(s: number, d: number, value: unknown, origin: number): number {
    return this.log.write(EventKind.Assign, s, d, origin, 0, 0, value);
  }

  // Decisions. The result is the id of the decision, `t` tells which way it went.

  test(s: number, d: number, value: unknown, origin: number): number {
    this.t = !!value;
    return this.log.write(EventKind.Branch, s, d, origin, 0, 0, value);
  }

  private left(s: number, d: number, value: unknown, origin: number, goOn: boolean): number {
    this.t = goOn;
    this.v = value;
    return (this.o = this.log.write(EventKind.Branch, s, d, origin, 0, 0, value));
  }
  land(s: number, d: number, value: unknown, origin: number): number {
    return this.left(s, d, value, origin, !!value);
  }
  lor(s: number, d: number, value: unknown, origin: number): number {
    return this.left(s, d, value, origin, !value);
  }
  lnull(s: number, d: number, value: unknown, origin: number): number {
    return this.left(s, d, value, origin, value === null || value === undefined);
  }

  /** The alternative that a decision selected becomes the result. */
  pick(s: number, d: number, value: unknown, origin: number): unknown {
    this.o = this.log.write(EventKind.Pick, s, d, origin, d, 0, value);
    return value;
  }

  /** Whether a default value is needed. */
  missing(s: number, d: number, value: unknown, origin: number): number {
    this.t = value === undefined;
    return this.t ? this.log.write(EventKind.Branch, s, d, origin, 0, 0, value) : d;
  }

  /** The test of `?.`. When it is true the whole chain is `undefined`. */
  nullish(s: number, d: number, value: unknown, origin: number): boolean {
    if (value !== null && value !== undefined) return false;
    const test = this.log.write(EventKind.Branch, s, d, origin, 0, 0, value);
    this.o = this.log.write(EventKind.Pick, s, test, origin, test, 0, undefined);
    return true;
  }

  switched(s: number, d: number, value: unknown, origin: number): number {
    return this.log.write(EventKind.Branch, s, d, origin, 0, 0, value);
  }

  matches(s: number, d: number, subject: unknown, so: number, value: unknown, vo: number): number {
    this.v = value;
    return this.log.write(EventKind.Case, s, d, so, vo, 0, subject === value);
  }
}
