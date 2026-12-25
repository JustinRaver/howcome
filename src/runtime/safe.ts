type AnyClass = new (...args: never[]) => object;

/**
 * A copy of a builtin collection that keeps working when the program replaces methods of the original, as
 * polyfills do.
 */
function protect<T extends AnyClass>(builtin: T): T {
  const copy = class extends (builtin as unknown as new () => object) {};
  for (const key of Reflect.ownKeys(builtin.prototype as object)) {
    if (key === 'constructor') continue;
    const descriptor = Reflect.getOwnPropertyDescriptor(builtin.prototype as object, key)!;
    Reflect.defineProperty(copy.prototype, key, descriptor);
  }
  Object.setPrototypeOf(copy.prototype, null);
  return copy as unknown as T;
}

export const SafeMap = protect(Map);
export type SafeMap<K, V> = Map<K, V>;
export const SafeWeakMap = protect(WeakMap);
export const { isArray } = Array;
export const Numbers = Float64Array;
