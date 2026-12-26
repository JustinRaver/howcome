/** Messages of errors that the engine would throw itself if the recorder did not do its work. */

import { isAtStart, isObject, partOfText, SafeWeakMap } from './safe.js';

const { apply, construct } = Reflect;
type Callable = (...args: unknown[]) => unknown;
type Newable = new (...args: unknown[]) => unknown;

/** The name of code that the recorder makes from text, so that its frames can be left out like the others. */
export const RECORDER_SCRIPT = 'howcome-recorder';
export const RECORDER_CODE = `\n//# sourceURL=${RECORDER_SCRIPT}`;

/** Frames of the recorder that can be on top of the ones of the program. */
const RECORDER_FRAMES = 8;

/** Error with more frames than the limit of the program → that limit. */
const limits = new SafeWeakMap<object, number>();
export const limitOf = (error: object): number | undefined => limits.get(error);

/** Lets `make` give or throw an error with room for the frames of the recorder, which are left out when it is printed. */
export function withRoom<T>(make: () => T): T {
  const { stackTraceLimit } = Error;
  if (typeof stackTraceLimit !== 'number' || stackTraceLimit >= RECORDED_FRAMES) return make();
  try {
    Error.stackTraceLimit = stackTraceLimit + RECORDER_FRAMES;
    const made = make();
    if (isObject(made)) limits.set(made, stackTraceLimit);
    return made;
  } catch (error) {
    if (isObject(error)) limits.set(error, stackTraceLimit);
    throw error;
  } finally {
    Error.stackTraceLimit = stackTraceLimit;
  }
}

/** The limit while Node's own one is not changed by the program; see `hideRecorderFrames`. */
export const RECORDED_FRAMES = 60;

export const OVERFLOW_MESSAGE = 'Maximum call stack size exceeded';

export const typeError = (message: string): TypeError => withRoom(() => new TypeError(message));

/** How the engine names a value when it does not name the code. */
function described(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (value === null) return 'object null';
  const type = typeof value;
  if (type === 'string') return `string "${value as string}"`;
  return type === 'number' || type === 'boolean' ? `${type} ${String(value)}` : type;
}

/** `text` is what is iterated, or `: x` for a property of `x`; empty in places where the engine does not name it. */
export function notIterable(text: string, value: unknown): string {
  if (isAtStart(text, ': ')) {
    const what = partOfText(text, 2);
    if (value === null || value === undefined)
      return notDestructurable(what, value, 'Symbol(Symbol.iterator)');
    return `${what || described(value)} is not iterable (cannot read property Symbol(Symbol.iterator))`;
  }
  if (isAtStart(text, '...')) {
    if (value !== null && value !== undefined)
      return 'Spread syntax requires ...iterable[Symbol.iterator] to be a function';
    return `${partOfText(text, 3)} is not iterable (cannot read property ${String(value)})`;
  }
  if (text) return `${text} is not iterable`;
  return `${described(value)} is not iterable (cannot read property Symbol(Symbol.iterator))`;
}

export const notAsyncIterable = (text: string, value: unknown): string =>
  value === null || value === undefined
    ? notReadable(value, 'Symbol(Symbol.asyncIterator)')
    : text
      ? `${text} is not async iterable`
      : 'undefined is not a function';

export const notAFunction = (value: unknown): string => `${described(value)} is not a function`;

/** Before Node 26, the engine names the code when `Function.prototype.call` is called on something else. */
export const namesLostCall = ((): boolean => {
  try {
    apply(Function.prototype.call, 1, []);
  } catch (error) {
    return (error as Error).message === 'apply is not a function';
  }
  return false;
})();

/** The error for something that cannot be called where the engine itself uses `Reflect`. */
export function thrownBy(fn: unknown, args: unknown[], isConstruct: boolean): unknown {
  return withRoom(() => {
    try {
      return isConstruct ? construct(fn as Newable, args) : apply(fn as Callable, undefined, args);
    } catch (error) {
      return error;
    }
  });
}

export const notReadable = (value: unknown, key?: string): string =>
  `Cannot read properties of ${String(value)}${key === undefined ? '' : ` (reading '${key}')`}`;

/** Firefox and Safari write the code that failed into the message, which here is that of the recorder. */
const namesCode = ((): boolean => {
  try {
    return (undefined as unknown as { x: boolean }).x;
  } catch (error) {
    return (error as Error).message !== notReadable(undefined, 'x');
  }
})();

export function nameKey(error: unknown, object: unknown, key: unknown): void {
  if (!namesCode || !(error instanceof TypeError)) return;
  const isText = typeof key === 'string' || typeof key === 'number';
  error.message = notReadable(object, isText ? `${key}` : undefined);
}

/** `text` is what is taken apart; empty for a parameter. */
export function notDestructurable(text: string, value: unknown, key?: string): string {
  const what = text || described(value);
  return `Cannot destructure ${key === undefined ? `'${what}'` : `property '${key}' of '${what}'`} as it is ${String(value)}.`;
}
