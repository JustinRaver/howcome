import { isProxy } from './proxies.js';

const { getOwnPropertyDescriptor, getPrototypeOf, prototype: ObjectPrototype } = Object;
const { apply } = Reflect;
const { isView } = ArrayBuffer;
const { isPrototypeOf, toString: toText } = ObjectPrototype;
const { toStringTag } = Symbol;

type Method = (this: never, ...args: never[]) => unknown;

/** The getter of a property, which throws an error for objects of other classes. */
const getter = (holder: object, name: PropertyKey): Method =>
  getOwnPropertyDescriptor(holder, name)!.get as Method;
const isObject = (value: unknown): value is object =>
  (typeof value === 'object' && value !== null) || typeof value === 'function';

/** Whether an object was made by a class or one that extends it. Asking a proxy would run code of the program. */
function isBelow(value: unknown, prototype: object): value is object {
  if (!isObject(value) || isProxy(value)) return false;
  const own = getPrototypeOf(value) as object | null;
  return own === prototype || (own !== null && apply(isPrototypeOf, prototype, [own]));
}

/** Makes a test for objects of a class with `method`, a builtin that only takes them. */
const isOf =
  <T>({ prototype }: { prototype: object }, method: Method) =>
  (value: unknown): value is T => {
    // The error of the builtin is slow.
    if (!isBelow(value, prototype)) return false;
    try {
      apply(method, value as never, [prototype as never]);
      return true;
    } catch {
      return false;
    }
  };

/** The name that the language itself gives to an object, unless the program has given it another one. */
const hasTag = (value: object, tag: string): boolean =>
  !(toStringTag in value) && apply(toText, value, []) === `[object ${tag}]`;
const { prototype: promises } = Promise;
const { prototype: errors } = Error;
const arrayTag = getter(getPrototypeOf(Uint8Array.prototype) as object, toStringTag);
const { isError } = Error as unknown as { isError?: (value: unknown) => boolean };

/** The part of `types` in `node:util` that is needed here, built from what the language itself offers. */
export const types = {
  isProxy,
  isMap: isOf<Map<unknown, unknown>>(Map, getter(Map.prototype, 'size')),
  isSet: isOf<Set<unknown>>(Set, getter(Set.prototype, 'size')),
  isWeakMap: isOf<WeakMap<object, unknown>>(WeakMap, WeakMap.prototype.has),
  isWeakSet: isOf<WeakSet<object>>(WeakSet, WeakSet.prototype.has),
  isDate: isOf<Date>(Date, Date.prototype.getTime),
  isRegExp: isOf<RegExp>(RegExp, getter(RegExp.prototype, 'global')),
  isArrayBuffer: isOf<ArrayBuffer>(ArrayBuffer, getter(ArrayBuffer.prototype, 'byteLength')),
  /** An object that only inherits from `Promise` counts as well: the language has no exact test without an effect. */
  isPromise: (value: unknown): value is Promise<unknown> => isBelow(value, promises),
  isNativeError: (value: unknown): value is Error =>
    isError ? !isProxy(value) && isError(value) : isBelow(value, errors) && hasTag(value, 'Error'),
  isArgumentsObject: (value: unknown): value is IArguments =>
    isObject(value) && !isProxy(value) && hasTag(value, 'Arguments'),
  isTypedArray: (value: unknown): value is NodeJS.TypedArray =>
    isView(value) && apply(arrayTag, value as never, []) !== undefined,
  isDataView: (value: unknown): value is DataView =>
    isView(value) && apply(arrayTag, value as never, []) === undefined,
  /** The language has no test without an effect. */
  isGeneratorObject: (_value: unknown): boolean => true,
  isModuleNamespaceObject(value: unknown): value is object {
    if (typeof value !== 'object' || value === null || isProxy(value) || getPrototypeOf(value) !== null)
      return false;
    const tag = getOwnPropertyDescriptor(value, toStringTag);
    return tag?.value === 'Module' && !tag.writable && !tag.configurable;
  },
};
