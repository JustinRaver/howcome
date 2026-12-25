import { SafeMap } from '../runtime/safe.js';
import { inspect } from './inspect.js';

const { apply, defineProperty } = Reflect;
/** As in Node, longer times and texts count as 1 ms. */
const LONGEST = 2 ** 31 - 1;

type Callback = (...args: unknown[]) => void;
type Start = (callback: () => void, delay: number) => number;
type Stop = (id: unknown) => void;
const native = globalThis as unknown as {
  setTimeout: Start;
  setInterval: Start;
  clearTimeout: Stop;
  queueMicrotask: (callback: () => void) => void;
};
const {
  setTimeout: startOnce,
  setInterval: startRepeated,
  clearTimeout: stop,
  queueMicrotask: startSoon,
} = native;

/** Runs after everything that is waiting now, also after the reactions to promises. */
export const afterTurn = (callback: () => void): void => void startOnce(callback, 0);

/** The timers of the program: it is over when none is left. */
export class Timers {
  private readonly pending = new SafeMap<unknown, true>();

  constructor(
    /** Gets an error that a callback threw. */
    private readonly onError: (error: unknown) => void,
    /** Called when the last timer has ended. */
    private readonly onIdle: () => void,
  ) {}

  get isIdle(): boolean {
    return this.pending.size === 0;
  }

  /** Replaces the timers of the browser. */
  install(): void {
    const { pending } = this;
    const run = (callback: Callback, args: unknown[]): void => {
      try {
        apply(callback, globalThis, args);
      } catch (error) {
        this.onError(error);
      }
    };
    const starter =
      (start: Start, isRepeated: boolean) => (callback: Callback, delay: unknown, args: unknown[]) => {
        check(callback);
        const time = Number(delay);
        const id = start(
          () => {
            if (!isRepeated) pending.delete(id);
            run(callback, args);
            if (pending.size === 0) this.onIdle();
          },
          time >= 1 && time <= LONGEST ? time : 1,
        );
        pending.set(id, true);
        return id;
      };
    const once = starter(startOnce, false);
    const repeated = starter(startRepeated, true);
    const end = (id: unknown): void => {
      stop(id);
      if (pending.delete(id) && pending.size === 0) this.onIdle();
    };
    const functions = {
      setTimeout: (callback: Callback, delay?: unknown, ...args: unknown[]) => once(callback, delay, args),
      setInterval: (callback: Callback, delay?: unknown, ...args: unknown[]) =>
        repeated(callback, delay, args),
      clearTimeout: (id?: unknown) => end(id),
      clearInterval: (id?: unknown) => end(id),
      queueMicrotask: (callback: Callback) => {
        check(callback);
        startSoon(() => run(callback, []));
      },
    };
    for (const [name, value] of Object.entries(functions))
      defineProperty(globalThis, name, { value, writable: true, enumerable: true, configurable: true });
  }

  stopAll(): void {
    this.pending.forEach((_, id) => stop(id));
    this.pending.clear();
  }
}

/** Node refuses anything else, and `setTimeout(work(), 100)` is a common mistake. */
function check(callback: unknown): void {
  if (typeof callback === 'function') return;
  const error = new TypeError(
    `The "callback" argument must be of type function. Received ${received(callback)}`,
  );
  const code = 'ERR_INVALID_ARG_TYPE';
  // The code is part of the first line of the stack trace, but not of the name.
  error.name = `TypeError [${code}]`;
  void error.stack;
  delete (error as Partial<Error>).name;
  throw Object.assign(error, { code });
}

function received(value: unknown): string {
  if (value === null || value === undefined) return String(value);
  if (typeof value === 'object') {
    const name = (value as { constructor?: { name?: string } }).constructor?.name;
    return name ? `an instance of ${name}` : inspect(value, { depth: -1 });
  }
  const text = inspect(value);
  return `type ${typeof value} (${text.length > 28 ? `${text.slice(0, 25)}...` : text})`;
}
