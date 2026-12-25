import { inspect } from 'node:util';

type Prepare = (error: Error, trace: NodeJS.CallSite[]) => unknown;

/** Node's own limit, and one that leaves as many frames of the program after those of the recorder are gone. */
const FRAMES = 10;
const RECORDED_FRAMES = 60;

/**
 * Leaves the frames of the recorder out of stack traces. Node itself restores the positions of the original files
 * with the source maps that the loader adds. `onRead` gets every error whose stack is read for the first time.
 */
export function hideRecorderFrames(recorderFolder: string, onRead: (error: unknown) => void): void {
  const holder = Error as unknown as { prepareStackTrace: Prepare };
  const standard = holder.prepareStackTrace;
  if (Error.stackTraceLimit === FRAMES) Error.stackTraceLimit = RECORDED_FRAMES;
  holder.prepareStackTrace = function ErrorPrepareStackTrace(error, trace) {
    onRead(error);
    const own = trace.filter((frame) => !frame.getFileName()?.startsWith(recorderFolder));
    if (own.length === 0) return standard(error, trace);
    const text = standard(error, Error.stackTraceLimit === RECORDED_FRAMES ? own.slice(0, FRAMES) : own);
    return typeof text === 'string' ? text.replace(UNNAMED_COMPILE, '$1Module._compile (') : text;
  };
}

/** The engine finds the name of a method on its object, and howcome has put another function there. */
const UNNAMED_COMPILE = /^(\s+at )Module\.<anonymous> \((?=node:internal\/modules\/cjs\/loader:)/gm;

const FIRST_FRAME = /^\s+at (?:.*\()?((?:file:\/\/)?\/.*|[A-Za-z]:\\.*):(\d+):(\d+)\)?$/m;

/** The first place in a stack trace, as `file:line`. */
export function firstFrame(stack: string): string | null {
  const frame = FIRST_FRAME.exec(stack);
  return frame && `${frame[1]!}:${frame[2]!}`;
}

/**
 * The text that Node prints when a program dies of an error. Node takes the source line from the place that threw,
 * which would be the recorder for errors like reading a property of undefined.
 */
export function crashReport(
  error: unknown,
  sourceLine: (file: string, line: number) => string | undefined,
): string | null {
  if (!(error instanceof Error) || typeof error.stack !== 'string') return null;
  const frame = FIRST_FRAME.exec(error.stack);
  const text = frame && sourceLine(frame[1]!, Number(frame[2]));
  if (!frame || text === undefined) return null;
  const pointer = `${' '.repeat(Number(frame[3]) - 1)}^`;
  return `${frame[1]!}:${frame[2]!}\n${text}\n${pointer}\n\n${inspect(error)}\n\nNode.js ${process.version}\n`;
}
