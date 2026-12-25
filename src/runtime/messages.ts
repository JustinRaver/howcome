/** Messages of errors that the engine would throw itself if the recorder did not do its work. */

/** How the engine names a value when it does not name the code. */
function described(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (value === null) return 'object null';
  const type = typeof value;
  return type === 'number' || type === 'boolean' ? `${type} ${String(value)}` : type;
}

/** `text` is what is iterated; empty in places where the engine does not name it. */
export function notIterable(text: string, value: unknown): string {
  if (text.startsWith('...')) {
    if (value !== null && value !== undefined)
      return 'Spread syntax requires ...iterable[Symbol.iterator] to be a function';
    return `${text.slice(3)} is not iterable (cannot read property ${String(value)})`;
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

export const notReadable = (value: unknown, key?: string): string =>
  `Cannot read properties of ${String(value)}${key === undefined ? '' : ` (reading '${key}')`}`;

/** `text` is what is taken apart; empty for a parameter. */
export function notDestructurable(text: string, value: unknown, key?: string): string {
  const what = text || described(value);
  return `Cannot destructure ${key === undefined ? `'${what}'` : `property '${key}' of '${what}'`} as it is ${String(value)}.`;
}
