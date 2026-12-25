import { inspect } from 'node:util';
import type { EscapedError } from '../runtime/core.js';
import type { Recorder } from '../runtime/recorder.js';
import type { Failure } from '../trace/format.js';

const MOST_FAILURES = 200;

/** Collects the errors that `howcome why` can explain. */
export class Failures {
  private crash: Failure | null = null;

  constructor(private readonly recorder: Recorder) {}

  /** The program is about to die of this error. */
  crashed(error: unknown): void {
    this.recorder.noteOverflow(error);
    this.recorder.restoreMessage(error);
    this.crash = describe(this.recorder.thrownAt(error), error, 'crash');
  }

  /** The site of the `throw` statement that Node would show; 0 when it shows where the error was made. */
  throwStatement(error: unknown, isModule: boolean): number {
    const { recorder } = this;
    // Node loads modules with promises.
    return isModule && recorder.isLoading ? 0 : recorder.throwStatement(error);
  }

  /** The site of the recorded code that an error came out of; 0 when it is not known. */
  siteOf(error: unknown): number {
    const id = this.recorder.thrownAt(error);
    return id && this.recorder.log.siteOf(id);
  }

  list(): Failure[] {
    if (this.crash) return [this.crash];
    const { escaped, swallowed } = this.recorder;
    // A runner that calls test functions directly catches their errors inside a call that returns normally. Programs
    // also do that with errors that do not matter, so failed assertions come first, then the latest error.
    const inRunner =
      escaped.length === 0
        ? [...swallowed.filter(isAssertion), ...swallowed.filter((e) => !isAssertion(e)).reverse()]
        : [];
    return [
      ...escaped.map(({ id, error }) => describe(id, error, 'escaped')),
      ...inRunner.map(({ id, error }) => describe(id, error, 'swallowed')),
    ].slice(0, MOST_FAILURES);
  }
}

const isAssertion = ({ error }: EscapedError): boolean =>
  error instanceof Error && (error.name === 'AssertionError' || 'actual' in error);

function describe(event: number, error: unknown, kind: Failure['kind']): Failure {
  if (!(error instanceof Error)) {
    const isPrimitive = Object(error) !== error;
    const message = isPrimitive ? String(error) : inspect(error, { customInspect: false });
    return { event, name: '', message, stack: '', kind };
  }
  return { event, name: error.name, message: String(error.message), stack: String(error.stack), kind };
}
