import { isMainThread } from 'node:worker_threads';
import type { Builtins } from '../runtime/builtins.js';
import type { Failures } from './failures.js';
import type { Loader } from './loader.js';
import { addEmitter, crashReport, firstPlace, type Place } from './stack.js';

const { apply } = Reflect;

type Monitor = (error: unknown, origin: string) => void;
const EVENT = 'uncaughtExceptionMonitor';

/** Notes the error that a program dies of, and prints it like Node does, with the source line of the program. */
export function reportCrashes(failures: Failures, loader: Loader, builtins: Builtins): void {
  const onCrash: Monitor = (error, origin) => {
    if (isHandled()) return;
    failures.crashed(error, origin === 'uncaughtException');
    if (!isMainThread) return;
    // Node shows the `throw` statement, but for promises and with source maps the place of the error.
    const site = origin === 'uncaughtException' ? failures.throwStatement(error, loader.isModule) : 0;
    const placeOf = (site: number): Place | null => builtins.during(() => loader.placeOf(site));
    const lineAt = (place: Place | null): string | null | undefined =>
      place && builtins.during(() => loader.sourceLine(place.name, place.line));
    let place = (site && placeOf(site)) || firstPlace(error);
    let line = lineAt(place);
    // Node knows the place in a file that it cannot parse.
    if (typeof line !== 'string' && !(error instanceof SyntaxError)) {
      // For an error that Node itself threw, the call in the program.
      const call = failures.siteOf(error);
      place = call ? placeOf(call) : null;
      line = lineAt(place);
    }
    addEmitter(error);
    const report = place && typeof line === 'string' ? crashReport(error, place, line) : null;
    if (report === null) return;
    // Exiting here would leave out the monitors of the program.
    const listeners = process.rawListeners(EVENT) as Monitor[];
    // By index and without methods, because the program can have replaced them.
    let own = 0;
    while (own < listeners.length && listeners[own] !== onCrash) own++;
    for (let i = own + 1; i < listeners.length; i++) apply(listeners[i]!, process, [error, origin]);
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
