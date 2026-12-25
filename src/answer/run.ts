import { join, resolve } from 'node:path';
import type { Failure, TraceFile } from '../trace/format.js';
import type { Recording, RunResult } from '../trace/folder.js';
import type { Trace } from '../trace/read.js';
import { type Answer, Investigation, type Location, NoAnswer, type ValueList } from './questions.js';

/** One loading of a file in one process. */
interface Entry {
  investigation: Investigation;
  file: TraceFile;
}

/** A recorded run of a command with all its processes. */
export class Run {
  /** The processes, those that failed first. */
  readonly all: Investigation[];
  private readonly lost: Set<string>;
  private readonly remarks: string[] = [];
  private readonly failed: boolean;
  private readonly exitCode: number | null;
  /** Only this process answers questions about lines, counted from 1. */
  process: number | null = null;

  constructor(
    { traces, broken, lost, result }: Recording,
    skipped: RunResult | null = null,
    /** The command that starts howcome, as the user has to write it. */
    private readonly self = 'howcome',
  ) {
    this.lost = lost;
    const [reason] = broken;
    if (reason && traces.length === 0) throw new NoAnswer(`The recording cannot be used: ${reason}.`);
    if (reason) this.remarks.push(`A part of the recording cannot be used: ${reason}.`);
    if (this.lost.size > 0) {
      const text = 'A process was killed before it could save its recording.';
      if (traces.length === 0) throw new NoAnswer(text);
      this.remarks.push(text);
    }
    if (traces.length === 0)
      throw new NoAnswer(`Nothing is recorded here yet. Run your program with: ${self} <command>`);
    this.exitCode = result?.exitCode ?? null;
    this.failed = result === null || result.exitCode !== 0;
    if (skipped) {
      const about = result ? ` This is about the run before: ${result.command.join(' ')}` : '';
      this.remarks.push(`The last command recorded nothing (${skipped.command.join(' ')}).${about}`);
    }
    const inOrder = traces.toSorted(
      (x, y) => x.header.startedAt - y.header.startedAt || x.header.pid - y.header.pid,
    );
    this.all = byFailure(inOrder).map((trace) => new Investigation(trace));
  }

  private finish<T extends Answer | ValueList>(answer: T, investigation: Investigation): T {
    if (this.all.length > 1) answer.process = this.all.indexOf(investigation) + 1;
    answer.remarks.push(...this.remarks);
    return answer;
  }

  /** Every loading of a file, in every process. */
  private entries(path: string): Entry[] {
    const entries = this.chosen(this.process).flatMap((investigation) =>
      investigation.files(path).map((file) => ({ investigation, file })),
    );
    if (entries.length > 0) return entries;
    if (this.isLost(path)) throw new NoAnswer(this.lostText(path));
    const skipped = this.all
      .flatMap(({ trace }) => trace.header.notRecorded)
      .find((file) => file.path === resolve(path));
    throw new NoAnswer(
      skipped ? `${path} was not recorded: ${skipped.reason}.` : `${path} did not run in the last recording.`,
    );
  }

  private isLost(path: string): boolean {
    return [...this.lost].some((file) => file === resolve(path) || file.endsWith(`/${path}`));
  }
  private lostText = (path: string): string =>
    `Nothing certain is known about ${path}: a process that used it was killed before it could save its recording.`;

  /** The processes that a question is about. */
  private chosen(number: number | null): Investigation[] {
    const chosen = number === null ? this.all : this.all.slice(number - 1, number);
    if (chosen.length === 0)
      throw new NoAnswer(`The last run had only ${counted(this.all.length, 'process', 'es')}.`);
    return chosen;
  }

  /** The answer of the first entry that has one. */
  private first<T extends Answer | ValueList>(entries: Entry[], question: (entry: Entry) => T): T {
    let reason: unknown;
    for (const entry of entries) {
      try {
        const answer = question(entry);
        const path = pathOf(entry);
        const others = [...new Set(entries.map(pathOf))].filter((other) => other !== path);
        if (others.length > 0)
          answer.remarks.unshift(`This is about ${path}. The same name also fits ${listed(others)}.`);
        return this.finish(answer, entry.investigation);
      } catch (error) {
        if (!(error instanceof NoAnswer)) throw error;
        reason ??= error;
      }
    }
    throw reason;
  }

  /** The same with a remark about other processes and loadings of the file in which there is an answer as well. */
  private firstOfSeveral<T extends Answer | ValueList>(
    entries: Entry[],
    question: (entry: Entry) => T,
    hasAnswer: (entry: Entry) => boolean,
  ): T {
    const answering = entries.filter(hasAnswer);
    const [entry] = answering;
    const answer = this.first(answering.length ? answering : entries, question);
    if (!entry) return answer;
    const path = pathOf(entry);
    const others = answering.slice(1).filter((other) => pathOf(other) === path);
    const numberOf = ({ investigation }: Entry): number => this.all.indexOf(investigation) + 1;
    const processes = [...new Set(others.map(numberOf))].filter((number) => number !== numberOf(entry));
    if (processes.length > 0)
      answer.remarks.unshift(
        `This is about one of ${processes.length + 1} processes in which the line has an answer. ` +
          `See the others with --process ${listed(processes.map(String), ' or ')}.`,
      );
    else if (others.length > 0)
      answer.remarks.unshift(`${path} was loaded ${others.length + 1} times; this is about the first time.`);
    return answer;
  }

  at(location: Location, expression: string | null): Answer {
    const entries = this.entries(location.path);
    const ran = entries.filter(({ investigation, file }) => investigation.hasEvents(file, location));
    if (ran.length === 0 && !this.reachedIn(entries, location).length) return this.whyNot(location, 'why');
    const useful = ran.length ? ran : this.reachedIn(entries, location);
    return this.firstOfSeveral(
      useful,
      ({ investigation, file }) => investigation.at(file, location, expression),
      ({ investigation, file }) => investigation.hasValues(file, location, expression),
    );
  }

  values(location: Location, expression: string | null, most: number): ValueList {
    return this.firstOfSeveral(
      this.entries(location.path),
      ({ investigation, file }) => investigation.values(file, location, expression, most),
      ({ investigation, file }) => investigation.hasValues(file, location, expression),
    );
  }

  private reachedIn(entries: Entry[], { line }: Location): Entry[] {
    return entries.filter(({ investigation, file }) => {
      const reached = investigation.reach(file).at(line);
      return (reached.kind === 'ran' || reached.kind === 'function') && reached.times > 0;
    });
  }

  whyNot(location: Location, question = 'why-not'): Answer {
    const entries = this.entries(location.path);
    const reached = this.reachedIn(entries, location);
    if (reached.length > 0) {
      let times = 0;
      for (const { investigation, file } of reached) {
        const found = investigation.reach(file).at(location.line);
        if ('times' in found) times += found.times;
      }
      return this.first(reached, ({ investigation, file }) =>
        investigation.whyNot(file, location, question, times),
      );
    }
    if (this.isLost(location.path)) throw new NoAnswer(this.lostText(location.path));
    // The process that came closest to the line tells the reason.
    const closest = entries.toSorted(
      (x, y) => y.investigation.closeness(y.file, location) - x.investigation.closeness(x.file, location),
    );
    return this.first(closest, ({ investigation, file }) => investigation.whyNot(file, location, question));
  }

  printed(text: string): Answer {
    for (const investigation of this.chosen(this.process)) {
      const answer = investigation.printed(text);
      if (answer) return this.finish(answer, investigation);
    }
    throw new NoAnswer(
      `Nothing that contains ${JSON.stringify(text)} was printed with console.log or a similar call in recorded code.`,
    );
  }

  event(id: number, number: number | null): Answer {
    const chosen = this.chosen(number);
    let reason: unknown;
    for (const investigation of chosen) {
      try {
        return this.finish(investigation.event(id), investigation);
      } catch (error) {
        if (!(error instanceof NoAnswer)) throw error;
        reason ??= error;
      }
    }
    throw reason;
  }

  /** The packages among `names` of which no file was recorded. */
  notSeen(names: string[]): string[] {
    const paths = this.all.flatMap(({ trace }) => trace.header.files.map(({ path }) => path));
    return names.filter((name) => !paths.some((path) => path.includes(join('/node_modules', name, '/'))));
  }

  /** All failures in the order in which they are explained: those with a known place first. */
  failures(isRunFailed = this.failed): { investigation: Investigation; failure: Failure }[] {
    const failures = this.chosen(this.process).flatMap((investigation) =>
      investigation.trace.header.failures.map((failure) => ({ investigation, failure })),
    );
    const certain = failures.some(({ failure }) => isCertain(failure));
    // Without any other explanation of a failed run, an assertion that a test runner caught is the reason.
    const chosen = failures.filter(({ failure }) => isCertain(failure) || (isRunFailed && !certain));
    return chosen.toSorted((x, y) => Number(x.failure.event === 0) - Number(y.failure.event === 0));
  }

  /** What is known about a run in which no error came out of the program, and the next question to ask. */
  private withoutError(): string {
    const { exitCode, self } = this;
    if (!exitCode) return `The last run has no recorded failure. Ask about a line: ${self} why file:line`;
    const start = `The program ended with code ${exitCode}, but howcome saw no error that came out of it`;
    for (const investigation of this.chosen(this.process)) {
      const ending = investigation.ending();
      if (!ending) continue;
      const { error, place } = ending;
      const reason = error ? `The last one that it caught was ${error}` : 'It called process.exit';
      return `${start}. ${reason}. To see why: ${self} why ${place}`;
    }
    return `${start}. Ask about a line: ${self} why file:line`;
  }

  failure(wanted: number): Answer {
    const failures = this.failures();
    const chosen = failures[wanted - 1];
    if (!chosen && wanted === 1) {
      const stopped = this.chosen(this.process).find(({ trace }) => trace.header.stopped);
      if (stopped) return this.finish(stopped.stopped(), stopped);
    }
    if (!chosen) {
      throw new NoAnswer(
        failures.length
          ? `The last run had only ${counted(failures.length, 'failure')}.`
          : this.withoutError(),
      );
    }
    const answer = chosen.investigation.failure(chosen.failure);
    if (failures.length > 1 && wanted === 1)
      answer.remarks.unshift(
        `There were ${failures.length} failures; this is the first. See others with --failure 2.`,
      );
    return this.finish(answer, chosen.investigation);
  }
}

const counted = (count: number, what: string, plural = 's'): string =>
  `${count} ${what}${count === 1 ? '' : plural}`;

const pathOf = ({ investigation, file }: Entry): string => investigation.rows.path(file);

const listed = (names: string[], separator = ', '): string =>
  names.length > 4 ? `${names.slice(0, 4).join(separator)}, …` : names.join(separator);

/**
 * Processes that failed come first. When a process and another one that it started both failed, the inner one
 * goes before: its failure is usually the cause of the outer one.
 */
function byFailure(traces: Trace[]): Trace[] {
  const failed = new Map(traces.filter((t) => t.header.failures.length > 0).map((t) => [t.header.pid, t]));
  const depth = (trace: Trace): number => {
    let count = 0;
    for (let at = failed.get(trace.header.parent); at && count < 10; at = failed.get(at.header.parent))
      count++;
    return count;
  };
  const rank = (trace: Trace): number => {
    if (trace.header.failures.some(isCertain)) return -depth(trace);
    return failed.has(trace.header.pid) ? 1 : 2;
  };
  return traces.toSorted((x, y) => rank(x) - rank(y));
}

const isCertain = (failure: Failure): boolean => failure.kind !== 'swallowed';
