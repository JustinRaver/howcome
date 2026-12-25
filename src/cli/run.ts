import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { constants } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type RecordSettings, SETTINGS_VARIABLE } from '../hooks/settings.js';
import {
  hasRecording,
  noteSkipped,
  publishRun,
  recordings,
  runFolder,
  runId,
  RUNNING,
  STOP,
  writeResult,
} from '../trace/folder.js';

/** Milliseconds that a program gets to notice that it must end, before it gets the signal itself. */
const GRACE = 300;
const SOURCE_MAPS = '--enable-source-maps';

export interface RunOptions {
  include: string[];
  events: number;
}

/** The program could not be started at all. */
export class NotStarted extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

export interface Outcome {
  exitCode: number;
  recorded: boolean;
  /** Why nothing could be recorded, although the program ran. */
  problem?: string;
}

/** Makes the folder for one run. It becomes the last run when the program has recorded something. */
export function createRun(root: string): string {
  const id = runId();
  mkdirSync(runFolder(root, id), { recursive: true });
  writeFileSync(join(recordings(root), '.gitignore'), '*\n');
  return id;
}

/** The environment in which Node processes record themselves. */
export function recordingEnvironment(
  root: string,
  folder: string,
  options: RunOptions,
  command: string[] = [],
): NodeJS.ProcessEnv {
  const given = [...command, ...(process.env.NODE_OPTIONS ?? '').split(/\s+/)];
  const sourceMaps = given.includes(SOURCE_MAPS);
  const settings: RecordSettings = { root, folder, sourceMaps, ...options };
  const preload = fileURLToPath(new URL('../hooks/preload.cjs', import.meta.url));
  // The test runner of Node reads the maps for the places of tests only with this flag.
  const flag = `--require ${JSON.stringify(preload)} ${SOURCE_MAPS}`;
  return {
    ...process.env,
    NODE_OPTIONS: process.env.NODE_OPTIONS ? `${process.env.NODE_OPTIONS} ${flag}` : flag,
    [SETTINGS_VARIABLE]: JSON.stringify(settings),
  };
}

/** Runs a command so that every Node process in it records itself. */
export async function record(command: string[], root: string, options: RunOptions): Promise<Outcome> {
  let id: string;
  try {
    id = createRun(root);
  } catch (error) {
    const exitCode = await run(command, process.env, null);
    return { exitCode, recorded: false, problem: `${root} cannot be written (${codeOf(error)})` };
  }
  const folder = runFolder(root, id);
  try {
    const exitCode = await run(command, recordingEnvironment(root, folder, options, command), folder);
    const recorded = hasRecording(folder);
    try {
      if (recorded) {
        writeResult(folder, { command, exitCode });
        publishRun(root, id);
      } else noteSkipped(root, { command, exitCode });
    } catch (error) {
      // The program has ended already, and its exit code matters more than the recording.
      const problem = `the recording cannot be written to ${recordings(root)} (${codeOf(error)})`;
      return { exitCode, recorded: false, problem };
    }
    return { exitCode, recorded };
  } finally {
    if (!hasRecording(folder)) rmSync(folder, { recursive: true, force: true });
  }
}

const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? String(error);

function run(command: string[], env: NodeJS.ProcessEnv, folder: string | null): Promise<number> {
  const child = spawn(command[0]!, command.slice(1), { stdio: 'inherit', env });
  let stops = 0;
  // A program that is busy in a loop never runs its signal handlers, but its recorder looks for this file.
  const ask = (signal: NodeJS.Signals): void => {
    if (folder) writeFileSync(join(folder, STOP), signal);
    if (++stops > 1 && folder) killRecorded(folder);
  };
  let grace: NodeJS.Timeout | undefined;
  // A busy program ends by itself when it finds the file. The signal could end it before it has saved.
  const forward = (signal: NodeJS.Signals): void => {
    grace = setTimeout(() => child.kill(signal), folder ? GRACE : 0);
  };
  // A terminal sends SIGINT to the program as well; howcome has to stay to give its answer.
  const isInTerminal = [process.stdin, process.stdout, process.stderr].some((stream) => stream.isTTY);
  const onInterrupt = (): void => {
    ask('SIGINT');
    if (!isInTerminal) forward('SIGINT');
  };
  const onTerminate = (): void => {
    ask('SIGTERM');
    forward('SIGTERM');
  };
  process.on('SIGINT', onInterrupt);
  process.on('SIGTERM', onTerminate);
  return new Promise<number>((resolve, reject) => {
    child.on('error', (error) => reject(new NotStarted(codeOf(error))));
    child.on('exit', (code, signal) => resolve(code ?? 128 + (signal ? constants.signals[signal] : 0)));
  }).finally(() => {
    clearTimeout(grace);
    process.removeListener('SIGINT', onInterrupt);
    process.removeListener('SIGTERM', onTerminate);
  });
}

/** For the second Ctrl+C: ends processes that are stuck in code without any recorded step. */
function killRecorded(folder: string): void {
  for (const name of readdirSync(folder)) {
    if (!name.endsWith(RUNNING)) continue;
    try {
      process.kill(parseInt(name, 10), 'SIGKILL');
    } catch {
      // It has ended in the meantime.
    }
  }
}
