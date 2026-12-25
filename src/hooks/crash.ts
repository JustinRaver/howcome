import { isMainThread } from 'node:worker_threads';
import type { Failures } from './failures.js';
import type { Loader } from './loader.js';
import { addEmitter, crashReport, firstPlace } from './stack.js';

const { apply } = Reflect;

type Monitor = (error: unknown, origin: string) => void;
const EVENT = 'uncaughtExceptionMonitor';

/** Notes the error that a program dies of, and prints it like Node does, with the source line of the program. */
export function reportCrashes(failures: Failures, loader: Loader): void {
  const onCrash: Monitor = (error, origin) => {
    if (isHandled()) return;
    failures.crashed(error, origin === 'uncaughtException');
    if (!isMainThread) return;
    // Node shows the `throw` statement, but for promises and with source maps the place of the error.
    const site = origin === 'uncaughtException' ? failures.throwStatement(error, loader.isModule) : 0;
    let place = (site && loader.placeOf(site)) || firstPlace(error);
    let line = place && loader.sourceLine(place.name, place.line);
    // Node knows the place in a file that it cannot parse.
    if (typeof line !== 'string' && !(error instanceof SyntaxError)) {
      // For an error that Node itself threw, the call in the program.
      const call = failures.siteOf(error);
      place = call ? loader.placeOf(call) : null;
      line = place && loader.sourceLine(place.name, place.line);
    }
    addEmitter(error);
    const report = place && typeof line === 'string' ? crashReport(error, place, line) : null;
    if (report === null) return;
    // Exiting here would leave out the monitors of the program.
    const listeners = process.rawListeners(EVENT) as Monitor[];
    for (const listener of listeners.slice(listeners.indexOf(onCrash) + 1))
      apply(listener, process, [error, origin]);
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
