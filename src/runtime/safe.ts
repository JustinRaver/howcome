const { hasOwn, setPrototypeOf } = Object;
const { apply, defineProperty, getOwnPropertyDescriptor, getPrototypeOf, ownKeys } = Reflect;
type AnyClass = new (...args: never[]) => object;

/**
 * A copy of a builtin collection that keeps working when the program replaces methods of the original, as
 * polyfills do, or puts properties on the prototypes that all objects have.
 */
function protect<T extends AnyClass>(builtin: T): T {
  const copy = class extends (builtin as unknown as new () => object) {};
  for (const key of ownKeys(builtin.prototype as object)) {
    if (key === 'constructor') continue;
    const descriptor = getOwnPropertyDescriptor(builtin.prototype as object, key)!;
    defineProperty(copy.prototype, key, descriptor);
  }
  setPrototypeOf(copy.prototype, null);
  // What `slice` and `splice` make is a protected list, too.
  defineProperty(copy, Symbol.species, { value: copy });
  return copy as unknown as T;
}

export const SafeMap = protect(Map);
export type SafeMap<K, V> = Map<K, V>;
export const SafeWeakMap = protect(WeakMap);
export const { isArray } = Array;

/**
 * A list for the state of the recorder. A setter for `5` on `Array.prototype` would run when an ordinary list grows,
 * and a getter when it is read behind its end. Add with `list[list.length] = value`, because `push` is only fast for
 * ordinary lists, and visit by index, because a program can replace the iterator of all lists.
 */
export const List = protect(Array);

/** A list with the values of another one from `start` to `end`. */
export function listOf<T>(source: ArrayLike<T>, start = 0, end = source.length): T[] {
  const list = new List<T>();
  for (let i = start; i < end; i++) list[i - start] = source[i]!;
  return list;
}

/** The values of two lists as one. */
export function joined<T>(first: ArrayLike<T>, second: ArrayLike<T>): T[] {
  const list = listOf(first);
  for (let i = 0; i < second.length; i++) list[list.length] = second[i]!;
  return list;
}

/** The value of an own property; undefined when there is none, or a getter that would run. */
export function valueIn(object: object, key: PropertyKey): unknown {
  const descriptor = getOwnPropertyDescriptor(object, key);
  // A descriptor is an ordinary object, for which the program can have defined `value` on `Object.prototype`.
  return descriptor !== undefined && hasOwn(descriptor, 'value') ? descriptor.value : undefined;
}

/** Gives an object a property that can be changed and deleted. */
export function define(object: object, key: PropertyKey, value: unknown, enumerable: boolean): void {
  // Without a prototype, for the program can have defined `get` for all objects.
  const descriptor = { __proto__: null, value, writable: true, configurable: true, enumerable };
  defineProperty(object, key, descriptor as PropertyDescriptor);
}

const { includes, indexOf, slice, startsWith } = String.prototype;
// The methods of texts, also when the program has replaced them.
export const partOfText = (text: string, start: number, end?: number): string =>
  apply(slice, text, [start, end]);
/** Puts `other` where a part of the text is. */
export function withPart(text: string, part: string, other: string): string {
  const start = placeOfText(text, part);
  return start < 0 ? text : partOfText(text, 0, start) + other + partOfText(text, start + part.length);
}
export const hasText = (text: string, part: string): boolean => apply(includes, text, [part]);
export const placeOfText = (text: string, part: string): number => apply(indexOf, text, [part]);
export const isAtStart = (text: string, part: string): boolean => apply(startsWith, text, [part]);

const mapEntries = Map.prototype.entries;
const setEntries = Set.prototype.entries;
interface Step {
  done?: boolean;
  value: [unknown, unknown];
}
type Next = () => Step;
const mapNext = (getPrototypeOf(new Map().entries()) as { next: Next }).next;
const setNext = (getPrototypeOf(new Set().entries()) as { next: Next }).next;

/** Visits the first entries of a Map or Set without anything that a program can replace. */
export function eachEntry(
  collection: object,
  isMap: boolean,
  most: number,
  visit: (key: unknown, value: unknown) => void,
): void {
  const iterator = apply(isMap ? mapEntries : setEntries, collection, []);
  for (let i = 0; i < most; i++) {
    const { done, value } = apply(isMap ? mapNext : setNext, iterator, []);
    if (done) return;
    visit(value[0], value[1]);
  }
}
export const Numbers = Float64Array;
