import type { Trace } from '../trace/read.js';

/** One of so many events, chosen by its number, keeps the answer for it. More would need too much memory. */
const KEPT = 16;
const SPREAD = 0x9e3779b1;
const isKept = (id: number): boolean => Math.imul(id, SPREAD) >>> 0 < 2 ** 32 / KEPT;

/**
 * Finds the first event with an answer on the way from an event through its decisions, or through other earlier events.
 * All rounds of a loop and all calls of a recursion are on one way, so what was found for one event is remembered for
 * those above it.
 */
export class Ways<T> {
  private readonly known = new Map<number, T>();

  constructor(
    private readonly trace: Trace,
    /** The answer of an event itself; undefined when that of its decision counts. */
    private readonly answer: (id: number) => T | undefined,
    /** The answer when the way ends at the start of the program (0) or at an event that was dropped. */
    private readonly end: (id: number) => T,
    private readonly next: (id: number) => number = (id) => trace.decision(id),
  ) {}

  from(id: number): T {
    const { trace, known } = this;
    const passed: number[] = [];
    let found: T | undefined;
    for (let at = id; found === undefined; at = this.next(at)) {
      if (at <= 0 || !trace.has(at)) {
        found = this.end(at);
        break;
      }
      const isStop = isKept(at);
      if (isStop) found = known.get(at);
      if (found !== undefined) break;
      if (isStop) passed.push(at);
      found = this.answer(at);
    }
    for (const at of passed) known.set(at, found);
    return found;
  }
}
