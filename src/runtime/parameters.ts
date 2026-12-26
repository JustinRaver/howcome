import { MOST_SHARED } from '../instrument/sites.js';
import type { Properties } from './properties.js';

const { defineProperty } = Object;

/**
 * Origins of the parameters of a function without "use strict" that uses `arguments`: there, each parameter and its
 * element of `arguments` are one variable. The recorded code reads and writes `o0`, `o1` and so on.
 */
export class Parameters {
  /** The origins that the elements of `arguments` had when they were last the same as the parameters. */
  private readonly known: number[];

  constructor(
    private readonly recorder: Properties,
    private readonly list: IArguments,
    private readonly own: number[],
  ) {
    this.known = recorder.elementOrigins(list, own.length);
  }

  originOf(position: number): number {
    const { list, own, known, recorder } = this;
    const origin = recorder.sharedOrigin(list, position, own[position]!, known[position]!);
    if (origin === 0) return own[position]!;
    return (own[position] = known[position] = origin);
  }

  assigned(position: number, origin: number): void {
    this.own[position] = origin;
    if (this.recorder.setShared(this.list, position, origin)) this.known[position] = origin;
  }
}

for (let i = 0; i < MOST_SHARED; i++) {
  defineProperty(Parameters.prototype, `o${i}`, {
    get(this: Parameters) {
      return this.originOf(i);
    },
    set(this: Parameters, origin: number) {
      this.assigned(i, origin);
    },
  });
}
