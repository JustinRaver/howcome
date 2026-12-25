import { types } from 'node:util';
import type { Modules } from '../modules.js';
import { wrote } from './object.js';

const { apply } = Reflect;

/** `test` and `exec` move `lastIndex`, which decides where the next search starts. */
export function installRegExpModels(recorder: Modules): void {
  for (const name of ['test', 'exec'] as const) {
    const builtin = RegExp.prototype[name] as (text: string) => unknown;
    recorder.models.set(builtin, (_r, frame) => {
      const { self } = frame;
      const args = frame.args as [string];
      if (!types.isRegExp(self) || recorder.isProxy(self)) return apply(builtin, self, args);
      const before = self.lastIndex;
      const result = apply(builtin, self, args);
      const { lastIndex } = self;
      if (lastIndex !== before) wrote(recorder, frame, self, 'lastIndex', frame.id, lastIndex);
      return result;
    });
  }
}
