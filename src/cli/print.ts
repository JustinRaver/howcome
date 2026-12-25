import { styleText } from 'node:util';
import type { Answer, ValueList } from '../answer/questions.js';
import { shorten } from '../answer/format.js';

const WIDTH = 118;
const CODE_WIDTH = 58;

type Style = Parameters<typeof styleText>[0];

/** Prints answers as annotated source lines. */
export class Printer {
  constructor(
    private readonly stream: NodeJS.WriteStream,
    private readonly colors = stream.isTTY && stream.hasColors(),
  ) {}

  private style(style: Style, text: string): string {
    return this.colors ? styleText(style, text, { validateStream: false }) : text;
  }

  answer(answer: Answer): void {
    const { steps } = answer;
    const output: string[] = ['', this.style('bold', limitLines(answer.summary)), ''];
    const place = (i: number): string => `${steps[i]!.file}:${steps[i]!.line}`;
    const idWidth = Math.max(...steps.map((s) => String(s.event).length), 1) + 1;
    const placeWidth = Math.max(...steps.map((_, i) => place(i).length), 0);
    const code = steps.map((s) => shorten(s.code, CODE_WIDTH));
    const codeWidth = Math.max(...code.map((c) => c.length), 0);
    const left = idWidth + placeWidth + 4;
    steps.forEach((step, i) => {
      const id = step.event ? `#${step.event}` : '';
      const start = `${this.style('dim', id.padEnd(idWidth))}  ${this.style('cyan', place(i).padEnd(placeWidth))}  `;
      const notes = step.notes.join('; ');
      if (!notes) output.push(start + code[i]!);
      else if (left + codeWidth + 5 + notes.length <= WIDTH) {
        output.push(`${start}${code[i]!.padEnd(codeWidth)}  ${this.style('yellow', `← ${notes}`)}`);
      } else {
        output.push(start + code[i]!);
        for (const line of wrap(notes, WIDTH - left - 4))
          output.push(`${' '.repeat(left + 2)}${this.style('yellow', line)}`);
      }
    });
    if (steps.length)
      output.push(
        '',
        this.style('dim', `Ask about one step: howcome why '#${steps.find((s) => s.event)?.event ?? 1}'`),
      );
    for (const remark of answer.remarks) output.push(this.style('dim', remark));
    this.stream.write(`${output.join('\n')}\n`);
  }

  values(list: ValueList): void {
    const width = Math.max(...list.values.map((v) => String(v.event).length), 1) + 1;
    const lines = list.values.map(
      ({ event, value }) => `${this.style('dim', (event ? `#${event}` : '').padEnd(width))}  ${value}`,
    );
    if (list.count > list.values.length)
      lines.push(this.style('dim', `… ${list.count - list.values.length} more (--all shows them)`));
    for (const remark of list.remarks) lines.push(this.style('dim', remark));
    this.stream.write(`${lines.join('\n')}\n`);
  }

  message(text: string): void {
    this.stream.write(`${text}\n`);
  }
}

/** The answer comes first and the cause last, but messages of test libraries can fill a screen. */
function limitLines(text: string): string {
  const lines = text.trimEnd().split('\n');
  return lines.length > 6 ? [...lines.slice(0, 6), '…'].join('\n') : lines.join('\n');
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
