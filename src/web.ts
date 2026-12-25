/**
 * howcome for a web page: runs one program in a module worker and answers questions about it. `tools/web.mjs` makes one
 * file of it, in which the modules of `src/web` stand for those of Node.
 */
import { EngineErrors, type EnginePlace } from './hooks/engine-errors.js';
import { Failures } from './hooks/failures.js';
import { type Added, addFile, codeAt } from './hooks/add-file.js';
import { withOriginalCode } from './hooks/original.js';
import { type Answer, type Location, NoAnswer, type ValueList } from './answer/questions.js';
import type { Place } from './answer/places.js';
import { Run } from './answer/run.js';
import { MOST_WIDTH, Printer } from './cli/print.js';
import { NotRecordable, RECORDER_NAME } from './instrument/index.js';
import { LineIndex } from './instrument/layout.js';
import { Builtins } from './runtime/builtins.js';
import type { Frame } from './runtime/core.js';
import { restoreFunctionText } from './runtime/function-text.js';
import { CHUNK_SIZE } from './runtime/log.js';
import { Recorder } from './runtime/recorder.js';
import type { TraceHeader } from './trace/format.js';
import { EventKind } from './trace/kinds.js';
import { Trace } from './trace/read.js';
import { writeTrace } from './trace/write.js';
import { type Console, makeConsole, RECORDED_METHODS } from './web/console.js';
import { inspect } from './web/inspect.js';
import { watchProxies } from './web/proxies.js';
import { type Frame as StackFrame, showPositions, stackFrames } from './web/stack.js';
import { afterTurn, Timers } from './web/timers.js';

export { type Answer, NoAnswer, type Place, type ValueList };

declare function addEventListener(
  type: 'unhandledrejection' | 'error',
  listener: (event: { reason: unknown; error: unknown; preventDefault(): void }) => void,
): void;

const { DateTimeFormat } = Intl;
const { ceil, max } = Math;
const { apply, defineProperty, deleteProperty } = Reflect;

/** Something that the program printed. */
export interface Printed {
  /** The method of `console`. */
  method: string;
  /** What Node writes. */
  text: string;
  /** Where the call is, counted from 1; 0 for output that is not recorded, such as that of `console.table`. */
  line: number;
  column: number;
  /** The event of the call, for `step`; 0 when the output is not recorded. */
  event: number;
}

/** A program that has ended. Every question throws `NoAnswer` when there is no answer. */
export interface Session {
  printed: Printed[];
  /** The error that ended the program, or the syntax error in it, as Node words it but without a stack trace. */
  error: string | null;
  /** Where the syntax error is, counted from 1. */
  syntaxErrorAt: { line: number; column: number } | null;
  /** `howcome why` */
  failure: Answer | null;
  /** Why a certain print has its text, by its position in `printed`. */
  why(printed: number): Answer;
  /** `howcome why <line>:<column> <expression>` */
  at(line: number, column: number | null, expression: string | null): Answer;
  /** `howcome why-not <line>` */
  whyNot(line: number): Answer;
  /** `howcome values <line> <expression>` */
  values(line: number, expression: string | null, most?: number): ValueList;
  /** `howcome why '#<event>'`, also for the `event` of a place. */
  step(event: number): Answer;
  /**
   * Every expression and variable that had a value, except literals and functions. They are in the order of the source;
   * one that is around another comes before it. Empty when the program is not recorded.
   */
  places(): Place[];
  /** The lines with code that did not run, for `whyNot`. */
  skipped(): number[];
}

export interface RunOptions {
  /** The name of the file in answers. */
  name?: string;
  /** Events that are kept. Each takes 30 bytes of memory, twice when the program ends. */
  events?: number;
  /** Called at once, while the program is still running. */
  onPrint?: (printed: Printed) => void;
}

/** Runs a program as an ES module, and resolves when it has ended: no timer that it started is left. */
export function run(source: string, options: RunOptions = {}): Promise<Session> {
  return new Promise((resolve, reject) => new Program(source, options, resolve, reject).start());
}

/** The text that the command line prints for an answer. */
export function text(answer: Answer | ValueList): string {
  let result = '';
  const printer = new Printer({ write: (part) => (result += part), columns: MOST_WIDTH }, 'howcome');
  if ('steps' in answer) printer.answer(answer);
  else printer.values(answer);
  return result;
}

/** A promise that is rejected with this ends the run; see `endWhenIdle`. */
const LAST = {};
const reject = Promise.reject.bind(Promise);

class Program {
  private readonly name: string;
  private readonly path: string;
  // Has to see the globals before anything replaces them.
  private readonly builtins = new Builtins();
  private readonly timers = new Timers(
    (error) => this.end({ error }),
    () => this.endWhenIdle(),
  );
  private readonly recorder: Recorder;
  private readonly failures: Failures;
  private readonly engineErrors: EngineErrors;
  private readonly startedAt = Date.now();
  private readonly lines: LineIndex;
  /** Everything that was printed, with the event that keeps its text. */
  private readonly prints: { printed: Printed; id: number }[] = [];
  /** The recorded call of a method of `console` that is running. */
  private calling: Frame | null = null;
  private added: Added | null = null;
  private readonly notRecorded: TraceHeader['notRecorded'] = [];
  private syntaxErrorAt: Session['syntaxErrorAt'] = null;
  private isLoaded = false;
  private isAsking = false;
  private isOver = false;

  constructor(
    private readonly source: string,
    private readonly options: RunOptions,
    private readonly resolve: (session: Session) => void,
    /** Gets an error of howcome itself. */
    private readonly reject: (error: unknown) => void,
  ) {
    const { name = 'program.js', events = 4e6 } = options;
    this.name = name;
    this.path = `/${name}`;
    this.lines = new LineIndex(source);
    watchProxies();
    this.timers.install();
    const methods = makeConsole((method, text) => this.print(method, text));
    defineProperty(globalThis, 'console', {
      value: methods,
      writable: true,
      enumerable: false,
      configurable: true,
    });
    // It looks for the builtins when it is made, so those that replace others have to be there already.
    this.recorder = new Recorder(max(2, ceil(events / CHUNK_SIZE)));
    this.recordPrints(methods);
    this.engineErrors = new EngineErrors(this.recorder, (error) => stackFrames(error).map(placeOf));
    this.failures = new Failures(this.recorder, () => this.engineErrors.isBlind);
  }

  start(): void {
    const { recorder, engineErrors, name } = this;
    const url = URL.createObjectURL(new Blob([this.rewritten()], { type: 'text/javascript' }));
    const { added } = this;
    if (added) {
      recorder.codeAt = (site) => codeAt(added.file, site);
      recorder.originalText = (message) => withOriginalCode(message, recorder.codeAt);
      restoreFunctionText(recorder);
    }
    showPositions({ url, name, mappings: added?.mappings ?? [] }, (error, frames) => {
      recorder.noteOverflow(error);
      engineErrors.onStack(error, frames.map(placeOf));
    });
    if (added) engineErrors.add(added, url);
    engineErrors.start();
    addEventListener('unhandledrejection', (event) => {
      event.preventDefault();
      if (event.reason === LAST) this.endIfIdle();
      else this.end({ error: asError(event.reason) });
    });
    addEventListener('error', (event) => {
      event.preventDefault();
      this.end({ error: event.error });
    });
    import(url)
      .finally(() => URL.revokeObjectURL(url))
      .then(
        () => {
          this.isLoaded = true;
          this.endWhenIdle();
        },
        (error: unknown) => this.end({ error }),
      );
  }

  /** The program with calls of the recorder; the program itself when it cannot be recorded. */
  private rewritten(): string {
    const { recorder, source, path } = this;
    try {
      this.added = addFile(recorder, path, { path, source }, 'module');
    } catch (error) {
      const isRefused = error instanceof NotRecordable;
      const reason = isRefused ? error.message : `it could not be parsed: ${String(error)}`;
      this.notRecorded.push({ path, reason });
      const { loc } = error as { loc?: { line: number; column: number } };
      if (loc) this.syntaxErrorAt = { line: loc.line, column: loc.column + 1 };
      return source;
    }
    // The program takes the recorder once, at its start, and must not come across it afterwards.
    const get = (): Recorder => {
      deleteProperty(globalThis, RECORDER_NAME);
      return recorder;
    };
    defineProperty(globalThis, RECORDER_NAME, { get, configurable: true });
    return this.added.code;
  }

  /** These models stand for those of the command line, which listen to the output streams of Node. */
  private recordPrints(methods: Console): void {
    for (const method of RECORDED_METHODS) {
      const builtin = methods[method]!;
      this.recorder.models.set(builtin, (_r: unknown, frame: Frame) => {
        const { calling } = this;
        this.calling = frame;
        try {
          return apply(builtin, frame.self, frame.args as never[]);
        } finally {
          this.calling = calling;
        }
      });
    }
  }

  private print(method: string, text: string): void {
    if (this.isOver) return;
    const { calling: frame, recorder, lines, added, prints } = this;
    const printed: Printed = { method, text, line: 0, column: 0, event: 0 };
    let id = 0;
    if (frame) {
      id = recorder.note(EventKind.Print, frame, [], [], text, 0, frame.id);
      const [, start] = added!.file.sites[frame.site - added!.file.siteBase]!;
      const { line, column } = lines.position(start);
      printed.line = line + 1;
      printed.column = column + 1;
      printed.event = frame.id;
    }
    prints[prints.length] = { printed, id };
    this.options.onPrint?.(printed);
  }

  /**
   * Reactions to promises that are waiting now can still start another timer. After them, the browser reports rejected
   * promises in the order in which they were rejected: once it reports this one, it has reported all of the program.
   */
  private endWhenIdle(): void {
    if (!this.isIdle || this.isAsking) return;
    this.isAsking = true;
    afterTurn(() => {
      if (this.isOver) return;
      if ('onunhandledrejection' in globalThis) void reject(LAST);
      else this.endIfIdle();
    });
  }
  private endIfIdle(): void {
    this.isAsking = false;
    if (this.isIdle) this.end();
  }
  private get isIdle(): boolean {
    return this.isLoaded && this.timers.isIdle;
  }

  /** Everything that is still waiting is dropped, as when a process ends. */
  private end(uncaught?: { error: unknown }): void {
    if (this.isOver) return;
    this.isOver = true;
    this.timers.stopAll();
    try {
      // Stack traces and the texts of objects need what the program has seen.
      if (uncaught) this.failures.crashed(uncaught.error);
      const error = uncaught ? textOf(uncaught.error) : null;
      this.builtins.restore();
      this.resolve(this.session(this.trace(), error && withoutStack(error)));
    } catch (error) {
      this.reject(error);
    }
  }

  private trace(): Trace {
    const { recorder, added, notRecorded, failures, path, startedAt } = this;
    const counts = [...(recorder.modules[0]?.counts ?? [])];
    const header = {
      argv: ['node', path],
      cwd: '/',
      pid: 1,
      parent: 0,
      thread: 0,
      startedAt,
      files: added ? [{ ...added.file, counts }] : [],
      notRecorded,
      failures: failures.list(),
      timeZone: new DateTimeFormat().resolvedOptions().timeZone,
    };
    let size = 0;
    writeTrace((part) => (size += part.length), recorder.log, recorder.heap, header);
    const data = new Uint8Array(size);
    let offset = 0;
    writeTrace(
      (part) => {
        data.set(part, offset);
        offset += part.length;
      },
      recorder.log,
      recorder.heap,
      header,
    );
    return new Trace(data.buffer, 'The recording');
  }

  private session(trace: Trace, error: string | null): Session {
    const { prints, name, syntaxErrorAt } = this;
    const result = { command: ['node', name], exitCode: error === null ? 0 : 1 };
    const answers = new Run({ traces: [trace], broken: [], lost: new Set(), result });
    const [investigation] = answers.all;
    const [file] = trace.header.files;
    const place = (line: number, column: number | null = null): Location => ({ path: name, line, column });
    return {
      printed: prints.map(({ printed }) => printed),
      error,
      syntaxErrorAt,
      failure: orNull(() => answers.failure(1)),
      why(number) {
        const print = prints[number];
        if (!print) throw new NoAnswer(`There is no print ${number}.`);
        const { id, printed } = print;
        if (id === 0) throw new NoAnswer(`What console.${printed.method} prints is not recorded.`);
        return investigation!.print(id, printed.text);
      },
      at: (line, column, expression) => answers.at(place(line, column), expression),
      whyNot: (line) => answers.whyNot(place(line)),
      values: (line, expression, most = 50) => answers.values(place(line), expression, most),
      step: (event) => investigation!.origin(event),
      places: () => (file ? investigation!.places(file).list() : []),
      skipped: () => (file ? investigation!.reach(file).skipped() : []),
    };
  }
}

const placeOf = ({ name, url, line, column }: StackFrame): EnginePlace => ({
  name: url ?? '',
  line,
  column,
  isAsync: /^async[ *]/.test(name),
});

function orNull(ask: () => Answer): Answer | null {
  try {
    return ask();
  } catch (error) {
    if (error instanceof NoAnswer) return null;
    throw error;
  }
}

/** What Node writes about an error in front of its stack trace. */
function withoutStack(text: string): string {
  const end = text.indexOf('\n    at ');
  return end < 0 ? text.replace(/^\[([^]*?)\](?: \{[^]*\})?$/, '$1') : text.slice(0, end);
}

const textOf = (error: unknown): string => (Object(error) === error ? inspect(error) : String(error));

/** Node dies of an error in any case, so it makes one when a promise was rejected with something else. */
function asError(reason: unknown): unknown {
  // Errors of Firefox and Safari have no `stack` of their own.
  if (reason instanceof Error || (Object(reason) === reason && Object.hasOwn(reason as object, 'stack')))
    return reason;
  const text =
    Object(reason) === reason ? `#<${(reason as object).constructor?.name ?? 'Object'}>` : String(reason);
  const error = new Error(
    'This error originated either by throwing inside of an async function without a catch block, or by rejecting a ' +
      `promise which was not handled with .catch(). The promise rejected with the reason "${text}".`,
  );
  error.name = 'UnhandledPromiseRejection';
  return Object.assign(error, { code: 'ERR_UNHANDLED_REJECTION' });
}
