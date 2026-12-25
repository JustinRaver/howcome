import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';
import { RECORDED_FRAMES, RECORDER_SCRIPT } from '../runtime/messages.js';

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
): void {
  const holder = Error as unknown as { prepareStackTrace: Prepare };
  const standard = holder.prepareStackTrace;
  if (Error.stackTraceLimit === FRAMES) Error.stackTraceLimit = RECORDED_FRAMES;
  holder.prepareStackTrace = function ErrorPrepareStackTrace(error, trace) {
    onRead(error, trace);
    const own = trace.filter((frame) => {
      const name = frame.getScriptNameOrSourceURL();
      if (name === HOOKS_SCRIPT && !hasHooks()) return false;
      return !name?.startsWith(recorderFolder) && name !== RECORDER_SCRIPT;
    });
    if (own.length === 0) return standard(error, trace);
    const text = standard(
      error,
      Error.stackTraceLimit === RECORDED_FRAMES ? own.slice(0, FRAMES) : own.slice(0, Error.stackTraceLimit),
    );
    if (typeof text !== 'string') return text;
    const named = text.replace(UNNAMED_COMPILE, '$1Module._compile (');
    return withoutMaps(named, own, isTranslated);
  };
}

/**
 * With a source map Node writes paths for the URLs of modules, and `<anonymous>` for functions without a name. For
 * files that have a map only because howcome rewrote them, this restores what Node writes otherwise.
 */
function withoutMaps(
  text: string,
  trace: NodeJS.CallSite[],
  isTranslated: (name: string) => boolean,
): string {
  let result = text;
  for (const name of new Set(trace.map((frame) => frame.getScriptNameOrSourceURL()))) {
    if (!name || !/^(file:|\/|[A-Za-z]:)/.test(name) || isTranslated(name)) continue;
    const path = name.startsWith('file:') ? fileURLToPath(name) : name;
    result = result
      .split('\n')
      .map((line) => {
        if (!line.startsWith('    at ') || !line.includes(`(${path}:`)) return line;
        return line.replace(`(${path}:`, () => `(${name}:`).replace(ANONYMOUS, '$1$2');
      })
      .join('\n');
  }
  return result;
}

/** The engine finds the name of a method on its object, and howcome has put another function there. */
const UNNAMED_COMPILE = /^(\s+at )Module\.<anonymous> \((?=node:internal\/modules\/cjs\/loader:)/gm;

const ANONYMOUS = /^(\s+at (?:async )?)<anonymous> \((.*)\)$/;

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
  const symbol = Object.getOwnPropertySymbols(error).find((s) => s.description === ADDS_EMITTER);
  const add = symbol && (error as unknown as Record<symbol, unknown>)[symbol];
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
  const head = `${name}:${line}\n${text}\n${' '.repeat(column - 1)}^\n`;
  const end = `\nNode.js ${process.version}\n`;
  if (error instanceof Error) return `${head}\n${inspect(error)}\n${end}`;
  if (Object(error) === error) return `\n${head}${inspect(error)}\n${end}`;
  // Node prints nothing for a symbol.
  const value = typeof error === 'symbol' ? '' : String(error);
  return `\n${head}${value}\n(Use \`node --trace-uncaught ...\` to show where the exception was thrown)\n${end}`;
}
