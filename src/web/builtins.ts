import { SafeMap } from '../runtime/safe.js';

const { getOwnPropertyDescriptor, getPrototypeOf, ownKeys, defineProperty, deleteProperty } = Reflect;
const { is } = Object;

type State = Map<PropertyKey, PropertyDescriptor>;

/**
 * Remembers what the language offers. On the command line another process answers the questions; here the same code
 * runs next to the program, which may have replaced or added methods of arrays, for example.
 */
export class Builtins {
  private readonly states = new SafeMap<object, State>();

  constructor() {
    this.keep(globalThis);
    for (const made of [
      [].values(),
      new Map().keys(),
      new Set().keys(),
      ''[Symbol.iterator](),
      ''.matchAll(/a/g),
    ])
      this.keep(getPrototypeOf(made));
    this.keep(getPrototypeOf(Uint8Array));
    this.keep(getPrototypeOf(function* () {}));
    for (const name of ownKeys(globalThis)) {
      const value: unknown = getOwnPropertyDescriptor(globalThis, name)?.value;
      if (typeof value === 'function' || Object.prototype.toString.call(value) === `[object ${String(name)}]`)
        this.keep(value as object);
    }
  }

  private keep(holder: unknown): void {
    if ((typeof holder !== 'object' && typeof holder !== 'function') || holder === null) return;
    if (this.states.has(holder)) return;
    const state: State = new SafeMap();
    this.states.set(holder, state);
    for (const key of ownKeys(holder)) state.set(key, getOwnPropertyDescriptor(holder, key)!);
    if (typeof holder === 'function') this.keep(holder.prototype);
  }

  /** Undoes what the program has changed. Frozen objects cannot have been changed. */
  restore(): void {
    this.states.forEach((state, holder) => {
      const keys = ownKeys(holder);
      for (let i = 0; i < keys.length; i++) if (!state.has(keys[i]!)) deleteProperty(holder, keys[i]!);
      state.forEach((before, key) => {
        const now = getOwnPropertyDescriptor(holder, key);
        if (!now || !is(now.value, before.value) || now.get !== before.get || now.set !== before.set)
          defineProperty(holder, key, before);
      });
    });
  }
}
