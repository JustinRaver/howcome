import { inspect } from 'node:util';
import { FIELD_WRAPPER } from '../instrument/sites.js';
import type { Builtins } from '../runtime/builtins.js';
import { limitOf, RECORDED_FRAMES, RECORDER_SCRIPT } from '../runtime/messages.js';
import { define, isAtStart } from '../runtime/safe.js';

// Taken before the program can replace them.
const { getOwnPropertySymbols } = Object;
const { apply } = Reflect;
const { repeat } = String.prototype;

type Prepare = (error: Error, trace: NodeJS.CallSite[]) => unknown;

/** Node's own limit. `RECORDED_FRAMES` leaves as many of the program after those of the recorder are gone. */
const FRAMES = 10;
/** The part of Node that runs the hooks of the loader. */
const HOOKS_SCRIPT = 'node:internal/modules/customization_hooks';

/**
 * Leaves the frames of the recorder out of stack traces. Node itself restores the positions of the original files
 * with the source maps that the loader adds. `onRead` gets every error whose stack is read for the first time,
 * with all of its frames.
 */
export function hideRecorderFrames(
  recorderFolder: string,
  isTranslated: (name: string) => boolean,
  onRead: (error: unknown, trace: NodeJS.CallSite[]) => void,
  /** Whether the program has hooks of its own, whose frames belong in its traces. */
  hasHooks: () => boolean,
  builtins: Builtins,
): void {
  const holder = Error as unknown as { prepareStackTrace: Prepare };
  const standard = holder.prepareStackTrace;
  if (Error.stackTraceLimit === FRAMES) Error.stackTraceLimit = RECORDED_FRAMES;
  holder.prepareStackTrace = function ErrorPrepareStackTrace(error, trace) {
    onRead(error, trace);
    const { stackTraceLimit } = Error;
    // A shorter limit than the trace is one that the program has set later.
    const isOwn = stackTraceLimit !== RECORDED_FRAMES && trace.length <= stackTraceLimit;
    const limit = limitOf(error) ?? (isOwn ? stackTraceLimit : FRAMES);
    const shown: NodeJS.CallSite[] = [];
    let wrappers = 0;
    // By index and without methods, because the program can have replaced them.
    for (let i = 0; i < trace.length && shown.length < limit + wrappers; i++) {
      const frame = trace[i]!;
      const name = frame.getScriptNameOrSourceURL();
      if (name === RECORDER_SCRIPT || (name === HOOKS_SCRIPT && !hasHooks())) continue;
      if (name && isAtStart(name, recorderFolder)) continue;
      if (frame.getFunctionName() === FIELD_WRAPPER) wrappers++;
      define(shown, shown.length, frame, true);
    }
    // Node asks the error for its name and message here, so this can run code of the program.
    const text = standard(error, shown);
    if (typeof text !== 'string') return text;
    return builtins.during(() => withoutMaps(text, shown, isTranslated));
  };
}

/**
 * With a source map Node writes paths for the URLs of modules, and names some functions in another way than the engine.
 * For files that have a map only because howcome rewrote them, this restores what Node writes otherwise.
 */
function withoutMaps(
  text: string,
  frames: NodeJS.CallSite[],
  isTranslated: (name: string) => boolean,
): string {
  const lines = text.split('\n');
  const shown: string[] = [];
  let caller = '';
  let outer = '';
  for (const frame of frames.toReversed()) {
    const own = String(frame);
    // The name of a method can have several lines.
    const written = lines.splice(-own.split('\n').length).join('\n');
    const file = frame.getScriptNameOrSourceURL();
    const position = PLACE.exec(written)?.[1];
    const isWrapper = frame.getFunctionName() === FIELD_WRAPPER;
    // It is a part of the function that called it, and has the exact place.
    if (isWrapper) shown.shift();
    if (!file || !position || !/^(file:|\/|[A-Za-z]:)/.test(file) || isTranslated(file)) {
      if (!isWrapper) outer = written.replace(UNNAMED_COMPILE, '$1Module._compile (');
      shown.unshift(isWrapper ? outer.replace(PLACE, PLACE.exec(written)?.[0] ?? '') : outer);
      continue;
    }
    if (!isWrapper) caller = own.slice(0, Math.max(own.lastIndexOf(` (${file}:`), 0));
    const place = `${file}:${position}`;
    shown.unshift(
      caller ? `    at ${caller} (${place})` : `    at ${own.startsWith('async ') ? 'async ' : ''}${place}`,
    );
  }
  return [...lines, ...shown].join('\n');
}

/** The engine finds the name of a method on its object, and howcome has put another function there. */
const UNNAMED_COMPILE = /^(\s+at )Module\.<anonymous> \((?=node:internal\/modules\/cjs\/loader:)/;

/** The line and the column at the end of a frame. */
const PLACE = /:(\d+:\d+)\)?$/;

const FIRST_FRAME = /^\s+at (?:.*\()?((?:file:\/\/)?\/.*|[A-Za-z]:\\.*):(\d+):(\d+)\)?$/m;

/** The first place in a stack trace, as `file:line`. */
export function firstFrame(stack: string): string | null {
  const frame = FIRST_FRAME.exec(stack);
  return frame && `${frame[1]!}:${frame[2]!}`;
}

export interface Place {
  /** Path or URL, as Node writes it in stack traces. */
  name: string;
  line: number;
  column: number;
}

/** Node adds where an `error` event was emitted when nothing listened to it. */
export function addEmitter(error: unknown): void {
  if (!(error instanceof Error)) return;
  const symbols = getOwnPropertySymbols(error);
  let add: unknown;
  for (let i = 0; i < symbols.length; i++)
    if (symbols[i]!.description === ADDS_EMITTER)
      add = (error as unknown as Record<symbol, unknown>)[symbols[i]!];
  if (typeof add !== 'function') return;
  try {
    error.stack = String(add());
  } catch {
    // The error of a worker has a fixed stack, for example. Node prints such an error without the addition, too.
  }
}
const ADDS_EMITTER = 'kEnhanceStackBeforeInspector';

/** The first place in a stack trace; null when there is none. */
export function firstPlace(error: unknown): Place | null {
  if (!(error instanceof Error) || typeof error.stack !== 'string') return null;
  const frame = FIRST_FRAME.exec(error.stack);
  return frame && { name: frame[1]!, line: Number(frame[2]), column: Number(frame[3]) };
}

/**
 * The text that Node prints when a program dies of an error. Node takes the source line from the place that threw,
 * which would be the recorder for errors like reading a property of undefined.
 */
export function crashReport(error: unknown, { name, line, column }: Place, text: string): string {
  const head = `${name}:${line}\n${text}\n${apply(repeat, ' ', [column - 1])}^\n`;
  const end = `\nNode.js ${process.version}\n`;
  if (error instanceof Error) return `${head}\n${inspect(error)}\n${end}`;
  if (Object(error) === error) return `\n${head}${inspect(error)}\n${end}`;
  // Node prints nothing for a symbol.
  const value = typeof error === 'symbol' ? '' : String(error);
  return `\n${head}${value}\n(Use \`node --trace-uncaught ...\` to show where the exception was thrown)\n${end}`;
}
