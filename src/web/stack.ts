import { type Mapping, originalPosition } from '../instrument/layout.js';
import { FIELD_WRAPPER } from '../instrument/sites.js';
import { RECORDED_FRAMES } from '../runtime/messages.js';
import { hasText, partOfText } from '../runtime/safe.js';

const { apply } = Reflect;
const errorText = Error.prototype.toString;

/** The number of frames that Node shows. */
const FRAMES = 10;

export interface Frame {
  /** What stands in front of the position, for example `Array.map` or `async load`. */
  name: string;
  /** Null for code of the engine. */
  url: string | null;
  line: number;
  column: number;
}

type Prepare = (error: Error, frames: NodeJS.CallSite[]) => string;
/** The first one only works in the engine of Chrome; others give the text that they always give. */
const holder = Error as unknown as { prepareStackTrace?: Prepare; stackTraceLimit?: number };

export interface ProgramFile {
  url: string;
  name: string;
  mappings: Mapping[];
}
/** The file of the program, whose positions stack traces have to show. */
let program: ProgramFile | null = null;
let isPrepared = false;

function lineFor(name: string, { url, line, column }: Frame, { name: file, mappings }: ProgramFile): string {
  if (url === null) return `\n    at ${name} (<anonymous>)`;
  const place = originalPosition(mappings, { line: line - 1, column: column - 1 });
  const position = `${file}:${place.line + 1}:${place.column + 1}`;
  return name ? `\n    at ${name} (${position})` : `\n    at ${position}`;
}

/** The text that Node writes, without the frames of the recorder and of the page. */
function textFor(error: object, count: number, frame: (index: number) => Frame, file: ProgramFile): string {
  let text = apply(errorText, error, []) as string;
  let wrapper: Frame | null = null;
  for (let i = 0, shown = 0; i < count && shown < FRAMES; i++) {
    const found = frame(i);
    if (found.url !== null && found.url !== file.url) continue;
    // In Chrome it is a method of an object.
    if (partOfText(found.name, -FIELD_WRAPPER.length) === FIELD_WRAPPER) wrapper = found;
    else {
      text += lineFor(found.name, wrapper ?? found, file);
      wrapper = null;
      shown++;
    }
  }
  return text;
}

/** From now on stack traces show positions in the program. `onRead` gets every error whose stack is read, with its frames. */
export function showPositions(file: ProgramFile, onRead: (error: unknown, frames: Frame[]) => void): void {
  program = file;
  if (typeof holder.stackTraceLimit === 'number') holder.stackTraceLimit = RECORDED_FRAMES;
  holder.prepareStackTrace = (error, sites) => {
    isPrepared = true;
    onRead(error, sites.map(frameOf));
    return textFor(error, sites.length, (i) => frameOf(sites[i]!), file);
  };
  // Finds out whether the engine uses it.
  void new Error().stack;
}

function frameOf(site: NodeJS.CallSite): Frame {
  const url = site.getScriptNameOrSourceURL();
  const text = String(site);
  const end = text.lastIndexOf(' (');
  return {
    name: end < 0 ? '' : text.slice(0, end),
    url: site.isNative() || !url ? null : url,
    line: site.getLineNumber() ?? 1,
    column: site.getColumnNumber() ?? 1,
  };
}

/** A frame in Firefox and Safari. */
const OTHER_FRAME = /^(.*?)@(.*?)(?::(\d+):(\d+))?$/;
const TOP_LEVEL = /^(module|global) code$/;
/** Firefox names a function after the one around it. */
const IN_WRAPPER = `${FIELD_WRAPPER}/`;

/** The stack trace of an error as Node writes it, or what the program has put there. */
export function stackOf(error: object): unknown {
  const { stack } = error as { stack?: unknown };
  if (typeof stack !== 'string' || program === null || isPrepared) return stack;
  const frames = framesOf(stack);
  return frames ? textFor(error, frames.length, (i) => frames[i]!, program) : stack;
}

/** The frames of an error in Firefox and Safari. */
export function stackFrames({ stack }: Error): Frame[] {
  return typeof stack === 'string' && !isPrepared ? (framesOf(stack) ?? []) : [];
}

/** Null for a text that a program has put there. */
function framesOf(stack: string): Frame[] | null {
  const frames: Frame[] = [];
  const lines = stack.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] === '') continue;
    const found = OTHER_FRAME.exec(lines[i]!);
    if (!found) return null;
    const { 1: name = '', 2: url = '', 3: line, 4: column } = found;
    frames[frames.length] = {
      name: TOP_LEVEL.test(name) || hasText(name, IN_WRAPPER) ? '' : name,
      url: line ? url : null,
      line: Number(line),
      column: Number(column),
    };
  }
  return frames;
}
