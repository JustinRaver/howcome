#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import {
  type Answer,
  Investigation,
  loadTraces,
  type Location,
  NoAnswer,
  type ValueList,
} from '../answer/questions.js';
import { Printer } from './print.js';
import { lastRun, record } from './run.js';

/** Exit codes of questions; see docs/JSON.md. A recorded command passes on its own exit code. */
const EXIT = { answered: 0, usage: 2, noAnswer: 3 } as const;

const HELP = `howcome: ask a program why a value is what it is

Record a run (the exit code is the one of the command):
  howcome [options] <command…>          howcome node app.js   howcome node --test
Ask about the last run:
  howcome why                           why did it fail
  howcome why file:line[:col] [expr]    why did this have that value
  howcome why --print "text"            why was this printed
  howcome why '#123'                    more about one step of an answer
  howcome why-not file:line             why did this line not run
  howcome values file:line [expr]       every value that this had

Options for recording:
  --include <package>   record a package in node_modules too (can be repeated)
  --events <number>     events to keep in memory, in millions (default 16)
  --quiet               do not explain a failure at the end
Options for questions:
  --json                print JSON for programs (docs/JSON.md)
  --lines <number>      source lines in an answer (default 14)
  --failure <number>    which failure, when there are several (default 1)
  --all                 list all values`;

interface Options {
  json: boolean;
  quiet: boolean;
  all: boolean;
  print: string | null;
  lines: number | null;
  failure: number;
  include: string[];
  events: number;
  help: boolean;
  version: boolean;
}

class UsageError extends Error {}

/** Reads options up to the first word that is none. With `everywhere` options may also follow other words. */
function parseOptions(args: string[], everywhere: boolean): { options: Options; rest: string[] } {
  const options: Options = {
    ...{ json: false, quiet: false, all: false, print: null, lines: null, failure: 1 },
    ...{ include: [], events: 16, help: false, version: false },
  };
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const value = (): string => {
      const next = args[++i];
      if (next === undefined) throw new UsageError(`${arg} needs a value`);
      return next;
    };
    const number = (): number => {
      const parsed = Number(value());
      if (!(parsed > 0)) throw new UsageError(`${arg} needs a positive number`);
      return parsed;
    };
    if (arg === '--json') options.json = true;
    else if (arg === '--quiet') options.quiet = true;
    else if (arg === '--all') options.all = true;
    else if (arg === '--print') options.print = value();
    else if (arg === '--lines') options.lines = number();
    else if (arg === '--failure') options.failure = number();
    else if (arg === '--include') options.include.push(value());
    else if (arg === '--events') options.events = number();
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--version') options.version = true;
    else if (arg.startsWith('--') && arg !== '--') throw new UsageError(`Unknown option ${arg}`);
    else {
      if (!everywhere) return { options, rest: args.slice(arg === '--' ? i + 1 : i) };
      if (arg !== '--') rest.push(arg);
    }
  }
  return { options, rest };
}

function parseLocation(text: string | undefined): Location {
  const match = /^(.+?):(\d+)(?::(\d+))?$/.exec(text ?? '');
  if (!match) throw new UsageError(`Expected file:line, got ${text ?? 'nothing'}`);
  return { path: match[1]!, line: Number(match[2]), column: match[3] ? Number(match[3]) : null };
}

/** The recorded processes, those that failed first. */
function investigations(options: Options): Investigation[] {
  const traces = loadTraces(lastRun(process.cwd()));
  if (traces.length === 0)
    throw new NoAnswer('Nothing is recorded here yet. Run your program with: howcome <command>');
  const failed = traces.filter((t) => t.header.failures.length > 0);
  const others = traces.filter((t) => t.header.failures.length === 0);
  return [...failed, ...others].map((trace) => {
    const investigation = new Investigation(trace);
    if (options.lines) investigation.lines = options.lines;
    return investigation;
  });
}

function explainFailure(all: Investigation[], wanted: number): Answer {
  const failures = all.flatMap((one) => one.trace.header.failures.map((failure) => ({ one, failure })));
  const known = failures.filter(({ failure }) => failure.event !== 0);
  const ordered = [...known, ...failures.filter(({ failure }) => failure.event === 0)];
  const chosen = ordered[wanted - 1];
  if (!chosen) {
    throw new NoAnswer(
      failures.length
        ? `The last run had only ${failures.length} failures.`
        : 'The last run did not fail. Ask about a line: howcome why file:line',
    );
  }
  const answer = chosen.one.failure(chosen.failure);
  if (ordered.length > 1 && wanted === 1) {
    answer.remarks.unshift(
      `There were ${ordered.length} failures; this is the first. See others with --failure 2.`,
    );
  }
  return answer;
}

/** The first process that knows the answer gives it. */
function ask<T>(all: Investigation[], question: (one: Investigation) => T): T {
  let reason: unknown;
  for (const one of all) {
    try {
      return question(one);
    } catch (error) {
      if (!(error instanceof NoAnswer)) throw error;
      reason ??= error;
    }
  }
  throw reason;
}

function answerQuestion(command: string, args: string[]): number {
  const { options, rest } = parseOptions(args, true);
  const printer = new Printer(process.stdout);
  const all = investigations(options);
  const show = (answer: Answer | ValueList): void => {
    if (options.json) process.stdout.write(`${JSON.stringify(answer, null, 2)}\n`);
    else if ('steps' in answer) printer.answer(answer);
    else printer.values(answer);
  };
  const [first, ...more] = rest;
  const expression = more.length ? more.join(' ') : null;
  if (command === 'values') {
    const location = parseLocation(first);
    show(ask(all, (one) => one.values(location, expression, options.all ? Infinity : 50)));
  } else if (command === 'why-not') {
    const location = parseLocation(first);
    show(ask(all, (one) => one.whyNot(location)));
  } else if (options.print !== null) {
    const text = options.print;
    show(
      ask(all, (one) => {
        const answer = one.printed(text);
        if (!answer)
          throw new NoAnswer(`Nothing that contains ${JSON.stringify(text)} was printed by recorded code.`);
        return answer;
      }),
    );
  } else if (first === undefined) show(explainFailure(all, options.failure));
  else if (/^#?\d+$/.test(first)) show(ask(all, (one) => one.event(Number(first.replace('#', '')))));
  else {
    const location = parseLocation(first);
    show(ask(all, (one) => one.at(location, expression)));
  }
  return EXIT.answered;
}

async function main(args: string[]): Promise<number> {
  const { options, rest } = parseOptions(args, false);
  if (options.version) {
    const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
      version: string;
    };
    process.stdout.write(`${version}\n`);
    return EXIT.answered;
  }
  const [command, ...others] = rest;
  if (options.help || command === undefined) {
    process.stdout.write(`${HELP}\n`);
    return options.help ? EXIT.answered : EXIT.usage;
  }
  if (command === 'why' || command === 'why-not' || command === 'values') {
    return answerQuestion(command, [...args.slice(0, args.indexOf(command)), ...others]);
  }
  const code = await record(rest, process.cwd(), { include: options.include, events: options.events * 1e6 });
  if (code !== 0 && !options.quiet) explainAfterRun(options);
  return code;
}

function explainAfterRun(options: Options): void {
  try {
    const answer = explainFailure(investigations(options), 1);
    if (options.json) process.stderr.write(`${JSON.stringify(answer, null, 2)}\n`);
    else new Printer(process.stderr).answer(answer);
  } catch (error) {
    if (!(error instanceof NoAnswer)) throw error;
    process.stderr.write(`\nhowcome: ${error.message}\n`);
  }
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  if (error instanceof UsageError) {
    process.stderr.write(`howcome: ${error.message}\n\n${HELP}\n`);
    process.exitCode = EXIT.usage;
  } else if (error instanceof NoAnswer) {
    process.stderr.write(`howcome: ${error.message}\n`);
    process.exitCode = EXIT.noAnswer;
  } else throw error;
}
