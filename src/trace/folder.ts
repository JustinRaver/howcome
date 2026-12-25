import {
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

const { isArray } = Array;
const { parse, stringify } = JSON;
const { isInteger } = Number;

const FOLDER = '.howcome';
const RESULT = 'result.json';
/** What a process has loaded while it runs. It is replaced by the trace when the process ends. */
export const RUNNING = '.running';
export const TRACE = '.trace';
/** Asks all processes of a run to save what they have and to end. Contains the name of the signal. */
export const STOP = 'stop';

/** `.howcome` in the folder where the command was started: one folder per run, and `last` leads to the latest. */
export const recordings = (root: string): string => join(root, FOLDER);
export const runFolder = (root: string, id: string): string => join(recordings(root), 'runs', id);
export const lastRun = (root: string): string => join(recordings(root), 'last');
const skippedFile = (root: string): string => join(recordings(root), 'skipped.json');

export interface RunResult {
  command: string[];
  exitCode: number;
}

export const writeResult = (folder: string, result: RunResult): void =>
  writeFileSync(join(folder, RESULT), stringify(result));

/** Null when howcome was stopped before the command ended, or when the file is damaged. */
export function readResult(folder: string): RunResult | null {
  return readJson(join(folder, RESULT), isResult);
}

const isResult = (value: unknown): value is RunResult =>
  typeof value === 'object' &&
  value !== null &&
  isArray((value as RunResult).command) &&
  isInteger((value as RunResult).exitCode);

function readJson<T>(path: string, isValid: (value: unknown) => value is T): T | null {
  try {
    const value: unknown = parse(readFileSync(path, 'utf8'));
    return isValid(value) ? value : null;
  } catch {
    return null;
  }
}

export function hasRecording(folder: string): boolean {
  return readdirSync(folder).some((name) => name.endsWith(TRACE) || name.endsWith(RUNNING));
}

/** Makes a finished run the last one, and removes the finished runs before it. */
export function publishRun(root: string, id: string): void {
  const last = lastRun(root);
  const next = `${last}-${id}`;
  symlinkSync(join('runs', id), next, 'junction');
  try {
    renameSync(next, last);
  } catch (error) {
    rmSync(next, { force: true });
    throw error;
  }
  rmSync(skippedFile(root), { force: true });
  const runs = join(recordings(root), 'runs');
  for (const other of readdirSync(runs)) {
    const folder = join(runs, other);
    if (other !== id && (existsSync(join(folder, RESULT)) || !isAlive(other)))
      rmSync(folder, { recursive: true, force: true });
  }
}

/** The id of a run starts with the process that records it. */
export const runId = (): string => `${process.pid}-${Date.now()}`;

function isAlive(id: string): boolean {
  try {
    process.kill(parseInt(id, 10), 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** The recording before stays, but a question about it must say that a later command was not recorded. */
export function noteSkipped(root: string, result: RunResult): void {
  if (existsSync(lastRun(root))) writeFileSync(skippedFile(root), stringify(result));
}
export const readSkipped = (root: string): RunResult | null => readJson(skippedFile(root), isResult);
