import type { Recorder } from './recorder.js';

const { defineProperty } = Object;
const { apply } = Reflect;

/** Makes `toString` of recorded functions return what the programmer wrote. */
export function restoreFunctionText(recorder: Recorder): void {
  const standard = Function.prototype.toString;
  const holder = {
    toString(this: unknown): string {
      const text = apply(standard, this, []) as string;
      if (this === holder.toString) return 'function toString() { [native code] }';
      const site = typeof this === 'function' ? recorder.siteOf(this) : -1;
      return site > 0 ? recorder.codeAt(site) : text;
    },
  };
  defineProperty(Function.prototype, 'toString', {
    value: holder.toString,
    writable: true,
    enumerable: false,
    configurable: true,
  });
}
