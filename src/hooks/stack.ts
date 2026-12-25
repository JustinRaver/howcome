import { inspect } from 'node:util';

type Prepare = (error: Error, trace: NodeJS.CallSite[]) => unknown;

/**
 * Leaves the frames of the recorder out of stack traces. Node itself restores the positions of the original files
 * with the source maps that the loader adds.
 */
export function hideRecorderFrames(recorderFolder: string): void {
  const holder = Error as unknown as { prepareStackTrace: Prepare };
  const standard = holder.prepareStackTrace;
  holder.prepareStackTrace = function ErrorPrepareStackTrace(error, trace) {
    const own = trace.filter((frame) => !frame.getFileName()?.startsWith(recorderFolder));
    return standard(error, own.length ? own : trace);
  };
}

const FIRST_FRAME = /^\s+at (?:.*\()?((?:file:\/\/)?\/.*|[A-Za-z]:\\.*):(\d+):(\d+)\)?$/m;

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
