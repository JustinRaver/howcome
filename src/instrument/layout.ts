import { MARK } from './context.js';

const { stringify } = JSON;
const { min } = Math;

export interface Position {
  line: number;
  column: number;
}

/** Converts offsets to lines and columns (both start at 0). */
export class LineIndex {
  private readonly starts: number[] = [0];
  constructor(text: string) {
    for (const match of text.matchAll(/\r\n|[\n\r\u2028\u2029]/g))
      this.starts.push(match.index + match[0].length);
  }

  position(offset: number): Position {
    let low = 0;
    let high = this.starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.starts[middle]! <= offset) low = middle;
      else high = middle - 1;
    }
    return { line: low, column: offset - this.starts[low]! };
  }

  offset(line: number): number {
    return this.starts[min(line, this.starts.length - 1)]!;
  }

  get lines(): number {
    return this.starts.length;
  }
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function vlq(value: number): string {
  let rest = value < 0 ? (-value << 1) | 1 : value << 1;
  let text = '';
  do {
    const digit = rest & 31;
    rest >>>= 5;
    text += BASE64[rest ? digit | 32 : digit]!;
  } while (rest);
  return text;
}

/** One entry per mapped place: [output line, output column, source line, source column]. */
export type Mapping = [number, number, number, number];

/** Where a place of the output comes from: the last mapping at or in front of it. `mappings` are in order. */
export function originalPosition(mappings: readonly Mapping[], { line, column }: Position): Position {
  let low = 0;
  let high = mappings.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    const [l, c] = mappings[middle]!;
    if (l < line || (l === line && c <= column)) low = middle;
    else high = middle - 1;
  }
  const found = mappings[low];
  return found ? { line: found[2], column: found[3] } : { line, column };
}

/**
 * Turns generated code with position marks into the final text. Every mark moves the output down to the line it
 * names, so that line numbers in stack traces, coverage and debuggers stay those of the original file.
 */
export function layOut(marked: string, index: LineIndex): { code: string; mappings: Mapping[] } {
  const mappings: Mapping[] = [];
  const pieces = marked.split(MARK);
  let code = pieces[0]!;
  let line = 0;
  let lineStart = 0;
  const track = (text: string, offset: number): void => {
    for (const match of text.matchAll(/\r\n|[\n\r\u2028\u2029]/g)) {
      line++;
      lineStart = offset + match.index + match[0].length;
    }
  };
  track(code, 0);
  let length = code.length;
  const output = [code];
  for (let i = 1; i < pieces.length; i++) {
    const piece = pieces[i]!;
    const end = piece.indexOf(';');
    const mapOnly = piece[0] === '~';
    const position = index.position(Number(piece.slice(mapOnly ? 1 : 0, end)));
    if (position.line > line && !mapOnly) {
      const padding = '\n'.repeat(position.line - line);
      output.push(padding);
      length += padding.length;
      line = position.line;
      lineStart = length;
    }
    const last = mappings[mappings.length - 1];
    const column = length - lineStart;
    if (last && last[0] === line && last[1] === column) mappings.pop();
    mappings.push([line, column, position.line, position.column]);
    const text = piece.slice(end + 1);
    track(text, length);
    output.push(text);
    length += text.length;
  }
  code = output.join('');
  return { code, mappings };
}

export function sourceMap(file: string, source: string, mappings: Mapping[]): string {
  let text = '';
  let line = 0;
  let column = 0;
  let sourceLine = 0;
  let sourceColumn = 0;
  let first = true;
  for (const [l, c, sl, sc] of mappings) {
    if (l > line) {
      text += ';'.repeat(l - line);
      line = l;
      column = 0;
      first = true;
    }
    if (!first) text += ',';
    first = false;
    text += vlq(c - column) + 'A' + vlq(sl - sourceLine) + vlq(sc - sourceColumn);
    column = c;
    sourceLine = sl;
    sourceColumn = sc;
  }
  return stringify({ version: 3, sources: [file], sourcesContent: [source], names: [], mappings: text });
}
