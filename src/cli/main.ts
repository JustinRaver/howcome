#!/usr/bin/env node
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { nearest } from '../answer/format.js';
import { type Answer, type Location, NoAnswer, type ValueList } from '../answer/questions.js';
import { Run } from '../answer/run.js';
import { lastRun, readRecording, readSkipped } from '../trace/folder.js';
import { Printer } from './print.js';
import { NotStarted, type Outcome, record } from './run.js';

/** Exit codes of questions; see docs/JSON.md. A recorded command passes on its own exit code. */
const EXIT = { answered: 0, usage: 2, noAnswer: 3, notFound: 127 } as const;
const QUESTIONS = ['why', 'why-not', 'values'];

/** How the user can call this program again: after a local installation it is not on the PATH. */
const SELF = process.env.npm_command ? 'npx howcome' : 'howcome';

const HELP = `howcome: ask a program why a value is what it is

Record a run (the exit code is the one of the command):
  howcome [options] <command…>          howcome node app.js   howcome node --test
Ask about the last run:
  howcome why                           why did it fail
  howcome why file:line[:col] [expr]    why did this have that value
  howcome why --print "text"            why was this printed (by console.log and the like)
  howcome why '#123'                    more about one step of an answer
  howcome why-not file:line             why did this line not run
  howcome values file:line [expr]       every value that was assigned or computed there

Options for recording:
  --include <package>   record a package in node_modules too (can be repeated)
  --events <number>     events to keep in memory, in millions (default 16)
  --quiet               do not explain a failure at the end
  --json=<file>         write the explanation of a failure to a file as JSON
Options for questions:
  --json                print JSON for programs (docs/JSON.md)
  --lines <number>      source lines in an answer (default 16)
  --failure <number>    which failure, when there are several (default 1)
  --all                 list all values
  --process <number>    ask about this process, when there are several`;

interface Options {
  json: boolean;
  jsonFile: string | null;
  quiet: boolean;
  all: boolean;
  print: string | null;
  lines: number | null;
  failure: number;
  process: number | null;
  include: string[];
  events: number;
  help: boolean;
  version: boolean;
}

class UsageError extends Error {}

/** Reads options up to the first word that is none. With `everywhere` options may also follow other words. */
function parseOptions(args: string[], everywhere: boolean): { options: Options; rest: string[] } {
  const options: Options = {
    ...{
      json: false,
      jsonFile: null,
      process: null,
      quiet: false,
      all: false,
      print: null,
      lines: null,
      failure: 1,
    },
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
    else if (arg.startsWith('--json=')) options.jsonFile = arg.slice('--json='.length);
    else if (arg === '--process') options.process = number();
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

function openRun(options: Options, isJustRecorded = false): Run {
  const root = process.cwd();
  const run = new Run(readRecording(lastRun(root)), isJustRecorded ? null : readSkipped(root), SELF);
  run.process = options.process;
  if (options.lines) for (const investigation of run.all) investigation.lines = options.lines;
  return run;
}

function answerQuestion(command: string, args: string[]): number {
  const { options, rest } = parseOptions(args, true);
  if (options.jsonFile !== null) throw new UsageError('--json=<file> is for recording; use --json here');
  const printer = new Printer(process.stdout, SELF);
  const run = openRun(options);
  const show = (answer: Answer | ValueList): void => {
    if (options.json) process.stdout.write(`${JSON.stringify(answer, null, 2)}\n`);
    else if ('steps' in answer) printer.answer(answer);
    else printer.values(answer);
  };
  const [first, ...more] = rest;
  const expression = more.length ? more.join(' ') : null;
  if (command === 'values') {
    const location = parseLocation(first);
    show(run.values(location, expression, options.all ? Infinity : 50));
  } else if (command === 'why-not') {
    show(run.whyNot(parseLocation(first)));
  } else if (options.print !== null) {
    show(run.printed(options.print));
  } else if (first === undefined) show(run.failure(options.failure));
  else if (/^#?\d+$/.test(first)) show(run.event(Number(first.replace('#', '')), options.process));
  else {
    const location = parseLocation(first);
    show(run.at(location, expression));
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
  if (QUESTIONS.includes(command)) {
    return answerQuestion(command, [...args.slice(0, args.indexOf(command)), ...others]);
  }
  if (options.json) throw new UsageError('--json needs a file when a command is recorded: --json=<file>');
  let outcome: Outcome;
  try {
    outcome = await record(rest, process.cwd(), { include: options.include, events: options.events * 1e6 });
  } catch (error) {
    if (!(error instanceof NotStarted)) throw error;
    process.stderr.write(`howcome: ${notStartedText(rest, error.code)}\n`);
    return EXIT.notFound;
  }
  explainAfterRun(outcome, options);
  return outcome.exitCode;
}

/** One sentence about a command that cannot be started. */
function notStartedText([command = '', ...args]: string[], code: string): string {
  if (code !== 'ENOENT') return `${command} cannot be started (${code}).`;
  const question = nearest(command, QUESTIONS);
  if (question) return `There is no command ${command}. Did you mean: ${[SELF, question, ...args].join(' ')}`;
  if (existsSync(command) && statSync(command).isFile())
    return `${command} is a file. Did you mean: ${[SELF, 'node', command, ...args].join(' ')}`;
  return `There is no command ${command}.`;
}

function explainAfterRun({ exitCode, recorded, problem }: Outcome, options: Options): void {
  const say = (text: string): boolean => process.stderr.write(`\nhowcome: ${text}\n`);
  if (options.quiet) return;
  if (problem) say(`Nothing was recorded, because ${problem}.`);
  else if (!recorded) {
    if (exitCode !== 0) say('Nothing was recorded, because no JavaScript file of this project ran.');
    return;
  }
  if (!recorded) return;
  try {
    const run = openRun(options, true);
    const missing = run.notSeen(options.include);
    if (missing.length > 0) say(`--include ${missing.join(', ')}: no file of a package with that name ran.`);
    if (exitCode === 0) {
      // Errors that the program itself dealt with, for example an error handler of a web server.
      const count = run.failures().length;
      const what =
        count === 1 ? 'an error was thrown and handled' : `${count} errors were thrown and handled`;
      if (count > 0) say(`The program ended well, but ${what}. To see why: ${SELF} why`);
      return;
    }
    const answer = run.failure(1);
    if (options.jsonFile !== null) writeFileSync(options.jsonFile, `${JSON.stringify(answer, null, 2)}\n`);
    else new Printer(process.stderr, SELF).answer(answer);
  } catch (error) {
    if (!(error instanceof NoAnswer)) throw error;
    say(error.message);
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
