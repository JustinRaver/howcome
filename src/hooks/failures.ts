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
    this.crash = describe(this.recorder.thrownAt(error), error, 'crash');
  }

  list(exitCode: number): Failure[] {
    if (this.crash) return [this.crash];
    const { escaped, swallowed } = this.recorder;
    // A runner that calls test functions directly catches their errors inside a call that returns normally.
    const inRunner = exitCode !== 0 && escaped.length === 0 ? swallowed.filter(isAssertion) : [];
    return [...escaped, ...inRunner]
      .slice(0, MOST_FAILURES)
      .map(({ id, error }) => describe(id, error, 'escaped'));
  }
}

const isAssertion = ({ error }: EscapedError): boolean =>
  error instanceof Error && (error.name === 'AssertionError' || 'actual' in error);

function describe(event: number, error: unknown, kind: Failure['kind']): Failure {
  if (!(error instanceof Error)) return { event, name: '', message: String(error), stack: '', kind };
  return { event, name: error.name, message: String(error.message), stack: String(error.stack), kind };
}
