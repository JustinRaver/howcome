const { setPrototypeOf } = Object;
const { defineProperty, getOwnPropertyDescriptor, ownKeys } = Reflect;
type AnyClass = new (...args: never[]) => object;

/**
 * A copy of a builtin collection that keeps working when the program replaces methods of the original, as
 * polyfills do.
 */
function protect<T extends AnyClass>(builtin: T): T {
  const copy = class extends (builtin as unknown as new () => object) {};
  for (const key of ownKeys(builtin.prototype as object)) {
    if (key === 'constructor') continue;
    const descriptor = getOwnPropertyDescriptor(builtin.prototype as object, key)!;
    defineProperty(copy.prototype, key, descriptor);
  }
  setPrototypeOf(copy.prototype, null);
  return copy as unknown as T;
}

export const SafeMap = protect(Map);
export type SafeMap<K, V> = Map<K, V>;
export const SafeWeakMap = protect(WeakMap);
export const { isArray } = Array;

const { apply, getPrototypeOf } = Reflect;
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
