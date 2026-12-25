import { List, SafeMap } from './safe.js';

const { defineProperty, deleteProperty, getPrototypeOf, isExtensible, ownKeys, setPrototypeOf } = Reflect;
const { getOwnPropertyDescriptor, hasOwn, is } = Object;
const { toString } = Object.prototype;

/** The properties of one object in their order, and the same ones to look up. */
interface State {
  holder: object;
  keys: PropertyKey[];
  owns: PropertyDescriptor[];
  byKey: Map<PropertyKey, PropertyDescriptor>;
}

/** What howcome uses while the program runs. To look at all builtins each time would take too long. */
export const USED_WHILE_RUNNING = [
  ...['Array', 'BigInt', 'Boolean', 'Error', 'Function', 'JSON', 'Map', 'Math', 'Number', 'Object'],
  ...['RangeError', 'Reflect', 'RegExp', 'Set', 'String', 'Symbol', 'SyntaxError', 'TypeError', 'WeakMap'],
  ...['Float64Array', 'Int32Array', 'Uint8Array', 'TextDecoder', 'TextEncoder', 'URL', 'parseInt'],
];

/** Programs set these to change how their own errors look, so they always count. */
const isForErrors = (holder: object, key: PropertyKey): boolean =>
  holder === Error && (key === 'prepareStackTrace' || key === 'stackTraceLimit');

/** What the program had made of a property; `own` is null when it had deleted it. */
interface Swapped {
  holder: object;
  key: PropertyKey;
  own: PropertyDescriptor | null;
  /** All keys of the holder in their order. */
  keys: PropertyKey[];
}

/**
 * Remembers what the language offers. Parts of howcome run next to the program, which may have replaced or added
 * methods of arrays, for example.
 */
export class Builtins {
  private readonly states: State[] = new List();
  private readonly known = new SafeMap<object, true>();

  /** `names`: the global variables that matter; all of them when it is missing. */
  constructor(private readonly names?: string[]) {
    const globals = this.stateOf(globalThis);
    const generators = getPrototypeOf(function* () {}) as { prototype: object };
    for (const made of [
      [].values(),
      new Map().keys(),
      new Set().keys(),
      ''[Symbol.iterator](),
      ''.matchAll(/a/g),
    ])
      this.keep(getPrototypeOf(made));
    this.keep(getPrototypeOf(Uint8Array));
    this.keep(generators);
    this.keep(generators.prototype);
    this.keep(getPrototypeOf(generators.prototype));
    for (const name of names ?? ownKeys(globalThis)) {
      const own = describe(globalThis, name);
      if (!own) continue;
      note(globals, name, own);
      const value: unknown = own.value;
      if (typeof value === 'function' || toString.call(value) === `[object ${String(name)}]`)
        this.keep(value as object);
    }
  }

  private keep(holder: unknown): void {
    if ((typeof holder !== 'object' && typeof holder !== 'function') || holder === null) return;
    if (this.known.has(holder)) return;
    const state = this.stateOf(holder);
    for (const key of ownKeys(holder))
      if (!isForErrors(holder, key)) note(state, key, describe(holder, key)!);
    if (typeof holder === 'function') this.keep(holder.prototype);
  }

  private stateOf(holder: object): State {
    const state: State = { holder, keys: new List(), owns: new List(), byKey: new SafeMap() };
    this.states[this.states.length] = state;
    this.known.set(holder, true);
    return state;
  }

  /** Undoes what the program has changed. */
  restore(): void {
    this.swap();
  }

  /** Runs `work`, which must not call the program, with the builtins as they were at the start. */
  during<T>(work: () => T): T {
    const swapped = this.swap();
    try {
      return work();
    } finally {
      for (let i = 0; i < swapped.length; i++) giveBack(swapped[i]!);
      for (let i = 0; i < swapped.length; i++)
        if (i === 0 || swapped[i]!.holder !== swapped[i - 1]!.holder) giveBackOrder(swapped[i]!);
    }
  }

  private swap(): Swapped[] {
    const swapped: Swapped[] = new List();
    // This runs for every file that is loaded, and mostly finds nothing.
    for (let i = 0; i < this.states.length; i++) {
      const state = this.states[i]!;
      const { holder } = state;
      // Other variables of the program do not disturb the code that runs meanwhile.
      const canStay = holder === globalThis && this.names !== undefined;
      let keys = canStay ? null : ownKeys(holder);
      if (keys && !hasSameKeys(state, keys)) takeAway(state, keys, swapped);
      for (let k = 0; k < state.keys.length; k++) {
        const key = state.keys[k]!;
        const before = state.owns[k]!;
        const now = getOwnPropertyDescriptor(holder, key);
        if (now && isSame(now, before)) continue;
        if (now) setPrototypeOf(now, null);
        keys ??= ownKeys(holder);
        if (now ? replace(holder, key, now, before) : defineProperty(holder, key, before))
          swapped[swapped.length] = { holder, key, own: now ?? null, keys };
      }
    }
    return swapped;
  }
}

function note(state: State, key: PropertyKey, own: PropertyDescriptor): void {
  state.keys[state.keys.length] = key;
  state.owns[state.owns.length] = own;
  state.byKey.set(key, own);
}

function hasSameKeys(state: State, keys: PropertyKey[]): boolean {
  if (keys.length !== state.keys.length) return false;
  for (let i = 0; i < keys.length; i++) if (keys[i] !== state.keys[i]) return false;
  return true;
}

/** Takes away what the program has added to an object. */
function takeAway({ holder, byKey }: State, keys: PropertyKey[], swapped: Swapped[]): void {
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    if (byKey.has(key) || isForErrors(holder, key)) continue;
    const own = describe(holder, key)!;
    if (remove(holder, key)) swapped[swapped.length] = { holder, key, own, keys };
  }
}

/** The descriptor of a property without a prototype, for the program can have defined `get` for all objects. */
function describe(holder: object, key: PropertyKey): PropertyDescriptor | undefined {
  const descriptor = getOwnPropertyDescriptor(holder, key);
  if (descriptor) setPrototypeOf(descriptor, null);
  return descriptor;
}

/** `now` still has a prototype, on which the program can have defined all of these. */
const isSame = (now: PropertyDescriptor, before: PropertyDescriptor): boolean =>
  hasOwn(now, 'value')
    ? before.writable !== undefined && is(now.value, before.value)
    : now.get === before.get && now.set === before.set;

/** False when nothing can be changed, as in a frozen object. */
function replace(
  holder: object,
  key: PropertyKey,
  now: PropertyDescriptor,
  before: PropertyDescriptor,
): boolean {
  if (now.configurable) return defineProperty(holder, key, before);
  // One that cannot be configured any more can still take a value.
  const value = { __proto__: null, value: before.value as unknown } as PropertyDescriptor;
  return now.writable === true && hasOwn(before, 'value') && defineProperty(holder, key, value);
}

function remove(holder: object, key: PropertyKey): boolean {
  // In an object that takes no new properties it could not be put back.
  return isExtensible(holder) && deleteProperty(holder, key);
}

function giveBack({ holder, key, own }: Swapped): void {
  if (own) defineProperty(holder, key, own);
  else deleteProperty(holder, key);
}

/** Properties that were taken away come back as the last ones, so those that were behind them have to follow. */
function giveBackOrder({ holder, keys }: Swapped): void {
  if (!isExtensible(holder)) return;
  let first = 0;
  for (const now = ownKeys(holder); first < keys.length && now[first] === keys[first];) first++;
  for (let i = first; i < keys.length; i++) {
    const own = describe(holder, keys[i]!);
    if (own?.configurable && deleteProperty(holder, keys[i]!)) defineProperty(holder, keys[i]!, own);
  }
}
