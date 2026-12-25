import { inspect } from 'node:util';
import type { EscapedError } from '../runtime/core.js';
import type { Recorder } from '../runtime/recorder.js';
import { List } from '../runtime/safe.js';
import type { Failure } from '../trace/format.js';

const MOST_FAILURES = 200;

/** A failure with an unknown place, because the program has its own `Error.prepareStackTrace`. */
export interface HiddenFailure extends Failure {
  isHidden?: true;
}

/** Collects the errors that `howcome why` can explain. */
export class Failures {
  private crash: Failure | null = null;

  constructor(
    private readonly recorder: Recorder,
    /** Whether the places in stack traces cannot be read. */
    private readonly isBlind: () => boolean = () => false,
  ) {}

  /** The program is about to die of this error. `isFresh`: it was thrown just now. */
  crashed(error: unknown, isFresh = false): void {
    this.recorder.noteOverflow(error);
    this.recorder.restoreMessage(error);
    this.crash = this.describe(this.recorder.thrownAt(error, isFresh), error, 'crash');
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
    const inOrder: EscapedError[] = new List();
    const others: EscapedError[] = new List();
    const isEscaped = escaped.length > 0;
    const known = isEscaped ? escaped : swallowed;
    for (let i = 0; i < known.length; i++) {
      const list = isEscaped || isAssertion(known[i]!) ? inOrder : others;
      list[list.length] = known[i]!;
    }
    for (let i = others.length - 1; i >= 0; i--) inOrder[inOrder.length] = others[i]!;
    // Properties of an error can be getters of the program, so its own prototypes have to stay in place.
    const failures: Failure[] = new List();
    for (let i = 0; i < inOrder.length && i < MOST_FAILURES; i++)
      failures[i] = this.describe(inOrder[i]!.id, inOrder[i]!.error, isEscaped ? 'escaped' : 'swallowed');
    return failures;
  }

  private describe(event: number, error: unknown, kind: Failure['kind']): HiddenFailure {
    const failure = describe(event, error, kind);
    return event === 0 && this.isBlind() ? { ...failure, isHidden: true } : failure;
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
