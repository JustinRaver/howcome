import { SafeMap } from './safe.js';

const { getPrototypeOf } = Object;
const { getOwnPropertyDescriptor, ownKeys } = Reflect;

/** What a function that is not recorded may do to the objects that it gets. */
export const Trust = {
  Unknown: 0,
  /** It only reads them. */
  Reads: 1,
  /** It may change them while it runs, but does not keep them. */
  Changes: 2,
  /** Nothing is known about it, so it may also change them later. */
  Keeps: 3,
} as const;
export type Trust = (typeof Trust)[keyof typeof Trust];

type Methods = Record<PropertyKey, unknown>;

/** Builtins of the language that change an object which they get. Arrays, Maps and Sets have models instead. */
const CHANGING: [holder: unknown, names: PropertyKey[]][] = [
  [Object, ['assign', 'defineProperty', 'defineProperties', 'setPrototypeOf']],
  [Reflect, ['set', 'defineProperty', 'deleteProperty', 'setPrototypeOf', 'apply', 'construct']],
  [JSON, ['parse']],
  [String.prototype, ['match', 'matchAll', 'replace', 'replaceAll', 'search', 'split']],
  [
    RegExp.prototype,
    ['exec', 'test', 'compile', Symbol.match, Symbol.matchAll, Symbol.replace, Symbol.search, Symbol.split],
  ],
  [Atomics, ownKeys(Atomics)],
  [ArrayBuffer.prototype, ['resize', 'transfer', 'transferToFixedLength']],
  [Error, ['captureStackTrace']],
];
const CHANGING_ARRAYS = [
  'set',
  'fill',
  'sort',
  'reverse',
  'copyWithin',
  'push',
  'pop',
  'shift',
  'unshift',
  'splice',
];

const NAMESPACES = ['Math', 'JSON', 'Reflect', 'Atomics', 'Intl'];
const CLASSES = [
  ...['Object', 'Function', 'Array', 'String', 'Number', 'Boolean', 'Symbol', 'BigInt', 'RegExp', 'Date'],
  ...[
    'Map',
    'Set',
    'WeakMap',
    'WeakSet',
    'WeakRef',
    'Promise',
    'ArrayBuffer',
    'SharedArrayBuffer',
    'DataView',
  ],
  ...['Error', 'AggregateError', 'EvalError', 'RangeError', 'ReferenceError', 'SyntaxError', 'TypeError'],
  ...['URIError', 'Iterator', 'URL', 'URLSearchParams', 'TextEncoder', 'TextDecoder'],
];
const FUNCTIONS = [
  ...['parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURI', 'encodeURIComponent', 'decodeURI'],
  ...['decodeURIComponent', 'escape', 'unescape', 'structuredClone', 'btoa', 'atob'],
];

/** Knows the builtins of the language as they were before the program could replace them. */
export class Trusted {
  private readonly known = new SafeMap<unknown, Trust>();

  constructor() {
    const globals = globalThis as unknown as Methods;
    const TypedArray = getPrototypeOf(Uint8Array) as { prototype: object };
    for (const name of NAMESPACES) this.addAll(globals[name]);
    for (const name of FUNCTIONS) this.add(globals[name]);
    for (const name of CLASSES) this.addClass(globals[name]);
    this.addClass(TypedArray);
    for (const name of ownKeys(globalThis))
      if (typeof name === 'string' && /^(Big)?(Ui|I|F)[a-z]+\d+(Clamped)?Array$/.test(name))
        this.addClass(globals[name]);
    for (const iterator of [[].values(), new Map().keys(), new Set().keys(), ''[Symbol.iterator]()])
      this.addAll(getPrototypeOf(iterator));
    this.addAll(getPrototypeOf(function* () {}.prototype));
    for (const [holder, names] of CHANGING)
      for (const name of names) this.mark((holder as Methods)[name], Trust.Changes);
    for (const holder of [Array.prototype, TypedArray.prototype] as unknown as Methods[])
      for (const name of CHANGING_ARRAYS) this.mark(holder[name], Trust.Changes);
    for (const holder of [Date.prototype, DataView.prototype] as unknown as Methods[])
      for (const name of ownKeys(holder))
        if (typeof name === 'string' && name.startsWith('set')) this.mark(holder[name], Trust.Changes);
  }

  private mark(fn: unknown, trust: Trust): void {
    if (typeof fn === 'function') this.known.set(fn, trust);
  }

  /** A function that only reads the objects that it gets. */
  add(fn: unknown): void {
    this.mark(fn, Trust.Reads);
  }

  /** The same for all methods and getters of an object. */
  addAll(holder: unknown): void {
    if ((typeof holder !== 'object' && typeof holder !== 'function') || holder === null) return;
    for (const name of ownKeys(holder)) {
      const descriptor = getOwnPropertyDescriptor(holder, name)!;
      this.add(descriptor.value);
      this.add(descriptor.get);
    }
  }

  private addClass(fn: unknown): void {
    if (typeof fn !== 'function') return;
    this.add(fn);
    this.addAll(fn);
    this.addAll(fn.prototype);
  }

  of(fn: unknown): Trust {
    return this.known.get(fn) ?? Trust.Keeps;
  }
}
