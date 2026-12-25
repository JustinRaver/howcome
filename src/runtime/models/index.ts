import { EventKind } from '../../trace/kinds.js';
import type { Modules } from '../modules.js';
import { define, partOfText, valueIn } from '../safe.js';
import { installArrayModels } from './array.js';
import { installCollectionModels } from './collections.js';
import { installObjectModels } from './object.js';
import { installPromiseModels } from './promise.js';
import { installRegExpModels } from './regexp.js';

const { defineProperty, getOwnPropertyDescriptor, setPrototypeOf } = Object;
const { apply } = Reflect;

/**
 * Models avoid everything that a program could have replaced: they call the builtin they stand for through
 * `frame.fn`, and take arguments with object patterns, because array patterns use the iterator of arrays.
 */

/** Builtins that move values around get a model; all others count as one opaque step from operands to result. */
export function installModels(recorder: Modules): void {
  installArrayModels(recorder);
  installObjectModels(recorder);
  installCollectionModels(recorder);
  installPromiseModels(recorder);
  installRegExpModels(recorder);
  installConsoleModels(recorder);
}

/** The text of every line that the program prints is kept, for `howcome why --print`. */
function installConsoleModels(recorder: Modules): void {
  if (typeof console === 'undefined') return;
  for (const name of ['log', 'info', 'debug', 'warn', 'error'] as const) {
    const builtin = console[name];
    recorder.models.set(builtin, (_r, frame) => {
      const { result, text } = printed(name === 'warn' || name === 'error' ? 'stderr' : 'stdout', () =>
        apply(builtin, frame.self, frame.args),
      );
      if (text !== null) recorder.note(EventKind.Print, frame, [], [], text, 0, frame.id);
      return result;
    });
  }
}

interface Printed {
  result: unknown;
  /** Null when nothing was written. */
  text: string | null;
}

const withoutLineEnd = (text: string): string =>
  text[text.length - 1] === '\n' ? partOfText(text, 0, text.length - 1) : text;

/** Runs `print` and gives the text that it writes. Formatting the values again would run code of the program. */
function printed(name: 'stdout' | 'stderr', print: () => unknown): Printed {
  const stream = host[name];
  const own = getOwnPropertyDescriptor(stream, 'write');
  const write = stream.write as (...args: unknown[]) => boolean;
  let text: string | null = null;
  const listen = function (this: unknown, ...args: unknown[]): boolean {
    if (typeof args[0] === 'string') text = (text ?? '') + args[0];
    return apply(write, this, args);
  };
  define(stream, 'write', listen, own?.enumerable ?? false);
  try {
    const result = print();
    return { result, text: text === null ? null : withoutLineEnd(text) };
  } finally {
    // While it prints, the program can replace the method itself, for example to stop capturing its output.
    if (valueIn(stream, 'write') === listen) {
      if (own) defineProperty(stream, 'write', setPrototypeOf(own, null));
      else delete (stream as Partial<NodeJS.WriteStream>).write;
    }
  }
}

const host = globalThis.process;
