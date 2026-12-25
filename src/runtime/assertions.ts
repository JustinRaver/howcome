import { types } from 'node:util';
import { isAtStart, withPart } from './safe.js';

const { hasOwn } = Object;
const PREFIX = 'The expression evaluated to a falsy value:\n\n  ';

/**
 * `assert(x)` reads the code of its caller from the file on disk to show it. Its caller is the recorder, so the
 * message is given the code that the programmer wrote.
 */
export function restoreAssertMessage(error: unknown, codeOfCall: () => string): void {
  if (!types.isNativeError(error) || !hasOwn(error, 'generatedMessage')) return;
  const { message } = error;
  if (!isAtStart(message, PREFIX)) return;
  const { stack } = error;
  error.message = `${PREFIX}${codeOfCall()}\n`;
  if (stack) error.stack = withPart(stack, message, error.message);
}
