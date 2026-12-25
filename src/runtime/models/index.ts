import { format } from 'node:util';
import { EventKind } from '../../trace/kinds.js';
import type { Modules } from '../modules.js';
import { installArrayModels } from './array.js';
import { installCollectionModels } from './collections.js';
import { installObjectModels } from './object.js';
import { installPromiseModels } from './promise.js';

/** Builtins that move values around get a model; all others count as one opaque step from operands to result. */
export function installModels(recorder: Modules): void {
  installArrayModels(recorder);
  installObjectModels(recorder);
  installCollectionModels(recorder);
  installPromiseModels(recorder);
  installConsoleModels(recorder);
}

/** The text of every line that the program prints is kept, for `howcome why --print`. */
function installConsoleModels(recorder: Modules): void {
  if (typeof console === 'undefined') return;
  for (const name of ['log', 'info', 'debug', 'warn', 'error'] as const) {
    const builtin = console[name];
    recorder.models.set(builtin, (_r, frame) => {
      const result = Reflect.apply(builtin, frame.self, frame.args) as unknown;
      recorder.note(EventKind.Print, frame, [], [], format(...frame.args), 0, frame.id);
      return result;
    });
  }
}
