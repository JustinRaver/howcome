import { SafeWeakMap } from '../runtime/safe.js';

const { defineProperty } = Object;
const NativeProxy = Proxy;

/** The targets of all proxies: the language does not tell a proxy from other objects. */
const targets = new SafeWeakMap<object, object>();

export const isProxy = (value: unknown): value is object => targets.has(value as object);
export const targetOf = (proxy: object): object | undefined => targets.get(proxy);

/** Gives the program a `Proxy` whose objects can be recognised. */
export function watchProxies(): void {
  const { revocable } = NativeProxy;
  const watched = function Proxy(target: object, handler: ProxyHandler<object>): object {
    if (!new.target) throw new TypeError("Constructor Proxy requires 'new'");
    const proxy = new NativeProxy(target, handler);
    targets.set(proxy, target);
    return proxy;
  };
  const methods = {
    revocable(target: object, handler: ProxyHandler<object>): { proxy: object; revoke: () => void } {
      const made = revocable(target, handler);
      targets.set(made.proxy, target);
      return made;
    },
  };
  // The builtin has none, and a function cannot lose its own.
  watched.prototype = undefined;
  const hidden = { writable: true, enumerable: false, configurable: true };
  defineProperty(watched, 'revocable', { ...hidden, value: methods.revocable });
  defineProperty(globalThis, 'Proxy', { ...hidden, value: watched });
}
