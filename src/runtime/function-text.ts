import type { Recorder } from './recorder.js';

/** Makes `toString` of recorded functions return what the programmer wrote. */
export function restoreFunctionText(recorder: Recorder, textOfSite: (site: number) => string): void {
  const standard = Function.prototype.toString;
  const holder = {
    toString(this: unknown): string {
      const text = Reflect.apply(standard, this, []) as string;
      if (this === holder.toString) return 'function toString() { [native code] }';
      const site = typeof this === 'function' ? recorder.siteOf(this) : -1;
      return site > 0 ? textOfSite(site) : text;
    },
  };
  Object.defineProperty(Function.prototype, 'toString', {
    value: holder.toString,
    writable: true,
    enumerable: false,
    configurable: true,
  });
}
