import {
  closeSync,
  existsSync,
  fstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import { crc32 } from 'node:zlib';
import { Trace, UnreadableTrace } from './read.js';
import { writeTrace } from './write.js';

const { isArray } = Array;
const { parse, stringify } = JSON;
const { max, min } = Math;
const { isInteger } = Number;

/** Behind the trace, as a number of 8 bytes, stands the checksum of everything in front of it. */
const CHECKSUM_LENGTH = 8;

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

/** What all processes of a run have left. */
export interface Recording {
  traces: Trace[];
  /** Why some traces cannot be read. */
  broken: string[];
  /** Files of processes that were killed before they could save what they recorded. */
  lost: Set<string>;
  /** Null when howcome was stopped before the command ended. */
  result: RunResult | null;
}

export function readRecording(folder: string): Recording {
  const recording: Recording = { traces: [], broken: [], lost: new Set(), result: readResult(folder) };
  for (const name of namesIn(folder)) {
    const path = join(folder, name);
    if (name.endsWith(RUNNING)) {
      for (const file of readFileSync(path, 'utf8').split('\n')) if (file) recording.lost.add(file);
    } else if (name.endsWith(TRACE)) {
      try {
        recording.traces.push(openTrace(path));
      } catch (error) {
        if (!(error instanceof UnreadableTrace)) throw error;
        recording.broken.push(error.message);
      }
    }
  }
  return recording;
}

function namesIn(folder: string): string[] {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
}

export function openTrace(path: string): Trace {
  const file = openSync(path, 'r');
  try {
    const data = new ArrayBuffer(max(fstatSync(file).size - CHECKSUM_LENGTH, 0));
    const bytes = new Uint8Array(data);
    // Shorter when the file is cut off meanwhile, and then the header is not where it has to be.
    for (let done = 0, count = 1; done < bytes.length && count > 0; done += count)
      count = readSync(file, bytes, done, min(bytes.length - done, 1 << 30), done);
    const checksum = new Float64Array(1);
    readSync(file, checksum, 0, CHECKSUM_LENGTH, data.byteLength);
    return new Trace(data, basename(path), checksum[0] === crc32(bytes));
  } finally {
    closeSync(file);
  }
}

type TraceContents = Parameters<typeof writeTrace> extends [unknown, ...infer Rest] ? Rest : never;

export function saveTrace(path: string, ...contents: TraceContents): void {
  const partial = `${path}.partial`;
  const file = openSync(partial, 'w');
  const write = (data: Uint8Array): void => {
    for (let done = 0; done < data.length;) done += writeSync(file, data, done, data.length - done);
  };
  let checksum = 0;
  writeTrace(
    (data) => {
      write(data);
      checksum = crc32(data, checksum);
    },
    ...contents,
  );
  write(new Uint8Array(Float64Array.of(checksum).buffer));
  closeSync(file);
  renameSync(partial, path);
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
