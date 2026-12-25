import { styleText } from 'node:util';
import type { Answer, ValueList } from '../answer/questions.js';
import type { Row } from '../answer/rows.js';
import { shorten } from '../answer/format.js';

/** Longer lines are hard to read, also in a wide terminal. */
export const MOST_WIDTH = 118;
const LEAST_WIDTH = 60;
const UNKNOWN_WIDTH = 80;
const PLACE_COLUMN = 40;
const CODE_COLUMN = 48;

const shortenStart = (text: string, most: number): string =>
  text.length > most ? `…${text.slice(1 - most)}` : text;

/** Steps after the most important ones get only one line of output. */
const MOST_DETAILED = 8;
/** Notes may fill so many lines of the widest layout; a narrow one shows the same words on more lines. */
const NOTE_LINES = 2;

type Style = Parameters<typeof styleText>[0];

/** Where the text goes: a stream of Node, or anything that takes text. */
export interface Output {
  write(text: string): unknown;
  columns?: number;
  isTTY?: boolean;
  hasColors?(): boolean;
}

/** Widths of the columns. */
interface Layout {
  id: number;
  place: number;
  code: number;
}

/** Prints answers as annotated source lines. */
export class Printer {
  constructor(
    private readonly stream: Output,
    /** The command that starts howcome, as the user has to write it. */
    private readonly self: string,
    private readonly colors = !!stream.isTTY && !!stream.hasColors?.(),
  ) {}

  private get width(): number {
    return Math.min(
      MOST_WIDTH,
      Math.max(LEAST_WIDTH, this.stream.columns || Number(process.env.COLUMNS) || UNKNOWN_WIDTH),
    );
  }

  private style(style: Style, text: string): string {
    return this.colors ? styleText(style, text, { validateStream: false }) : text;
  }

  answer(answer: Answer): void {
    const { steps } = answer;
    const places = steps.map(({ file, line }) => shortenStart(`${file}:${line}`, PLACE_COLUMN));
    const layout: Layout = {
      id: Math.max(0, ...steps.map((step) => String(step.event).length)) + 1,
      place: Math.max(0, ...places.map((place) => place.length)),
      code: Math.min(CODE_COLUMN, Math.max(0, ...steps.map((step) => step.code.length))),
    };
    const output = ['', this.style('bold', limitLines(answer.summary)), ''];
    steps.forEach((step, i) => output.push(...this.step(step, places[i]!, layout)));
    const next = steps
      .filter((step) => step.event && step.relation !== 'start')
      .sort((x, y) => x.rank - y.rank)[0];
    if (next) {
      const process = answer.process && answer.process > 1 ? ` --process ${answer.process}` : '';
      output.push('', this.style('dim', `Ask about one step: ${this.self} why '#${next.event}'${process}`));
    }
    for (const remark of answer.remarks) output.push(this.style('dim', remark));
    this.stream.write(`${output.join('\n')}\n`);
  }

  /** A source line with its notes, beside it when they fit. Less important steps get only one line of output. */
  private step(step: Row, place: string, layout: Layout): string[] {
    const id = (step.event ? `#${step.event}` : '').padEnd(layout.id);
    const start = `${this.style('dim', id)}  ${this.style('cyan', place.padEnd(layout.place))}  `;
    const left = layout.id + layout.place + 4;
    const beside = this.width - left - layout.code - 4;
    const notes = step.notes.join('; ');
    if (!notes) return [start + around(step, this.width - left)];
    const isDetailed = step.rank <= MOST_DETAILED;
    if (!isDetailed || (notes.length <= beside && step.code.length <= layout.code)) {
      const note = notes.length <= beside ? notes : shorten(step.notes[0]!, Math.max(beside, 20));
      const code = around(step, layout.code).padEnd(layout.code);
      return [`${start}${code}  ${this.style('yellow', `← ${note}`)}`];
    }
    const lines = wrap(fitting(step.notes, MOST_WIDTH - left - 2), this.width - left - 2);
    return [
      start + around(step, this.width - left),
      ...lines.map((line) => `${' '.repeat(left + 2)}${this.style('yellow', line)}`),
    ];
  }

  values(list: ValueList): void {
    const width = longest(list.values, (v) => String(v.event)) + 1;
    const isLabelled = list.values.some(({ expression }) => !list.question.endsWith(` ${expression}`));
    const label = isLabelled ? longest(list.values, (v) => v.expression) + 2 : 0;
    const lines = list.values.map(({ event, expression, value }) => {
      const id = this.style('dim', (event ? `#${event}` : '').padEnd(width));
      return `${id}  ${isLabelled ? this.style('cyan', expression.padEnd(label)) : ''}${value}`;
    });
    if (list.count > list.values.length)
      lines.push(this.style('dim', `… ${list.count - list.values.length} more (--all shows them)`));
    for (const remark of list.remarks) lines.push(this.style('dim', remark));
    this.stream.write(`${lines.join('\n')}\n`);
  }

  message(text: string): void {
    this.stream.write(`${text}\n`);
  }
}

/** The length of the longest text; there can be more items than a call can have arguments. */
const longest = <T>(items: T[], textOf: (item: T) => string): number =>
  items.reduce((most, item) => Math.max(most, textOf(item).length), 0);

/** The answer comes first and the cause last, but messages of test libraries can fill a screen. */
function limitLines(text: string): string {
  const lines = text.trimEnd().split('\n');
  return lines.length > 6 ? [...lines.slice(0, 6), '…'].join('\n') : lines.join('\n');
}

/** The code of a step, cut to the part that the step is about when the line is too long. */
function around({ code, codeStart }: Row, most: number): string {
  if (code.length <= most || codeStart < most / 2) return shorten(code, most);
  // A little of what stands before helps to find the place in the file.
  const start = Math.min(codeStart - Math.floor(most / 4), code.length - most + 1);
  return shorten(`…${code.slice(start)}`, most);
}

/** As many notes as belong in an answer: always the first one, and never a part of one. */
function fitting(notes: string[], width: number): string {
  let text = notes.join('; ');
  for (let count = notes.length - 1; count > 0 && wrap(text, width).length > NOTE_LINES; count--)
    text = `${notes.slice(0, count).join('; ')}; …`;
  return text;
}

function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    if (line && line.length + word.length + 1 > width) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  return line ? [...lines, line] : lines;
}
