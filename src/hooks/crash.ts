import { isMainThread } from 'node:worker_threads';
import type { Failures } from './failures.js';
import type { Loader } from './loader.js';
import { crashReport } from './stack.js';

type Monitor = (error: unknown, origin: string) => void;
const EVENT = 'uncaughtExceptionMonitor';

/** Notes the error that a program dies of, and prints it like Node does, with the source line of the program. */
export function reportCrashes(failures: Failures, loader: Loader): void {
  const onCrash: Monitor = (error, origin) => {
    if (isHandled()) return;
    failures.crashed(error);
    if (origin !== 'uncaughtException' || !isMainThread) return;
    const report = crashReport(error, (file, line) => loader.sourceLine(file, line));
    if (report === null) return;
    // Exiting here would leave out the monitors of the program.
    const listeners = process.rawListeners(EVENT) as Monitor[];
    for (const listener of listeners.slice(listeners.indexOf(onCrash) + 1))
      Reflect.apply(listener, process, [error, origin]);
    process.stderr.write(report);
    process.exit(1);
  };
  process.on(EVENT, onCrash);
}

/** Whether the program itself deals with errors that nobody caught. */
function isHandled(): boolean {
  if (process.listenerCount('uncaughtException') > 0 || process.hasUncaughtExceptionCaptureCallback())
    return true;
  // Only a program that loaded `node:domain` has this property.
  return !!(process as { domain?: unknown }).domain;
}
