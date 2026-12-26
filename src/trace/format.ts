import type { LeftAlone } from '../instrument/index.js';
import type { Mark, Site } from '../instrument/sites.js';
import type { Mapping } from '../instrument/layout.js';

export const TRACE_MAGIC = 'HOWCOME2';
/** Goes up with every change of the format. */
export const TRACE_VERSION = 6;

/** A text, or for a long one the number of the text that it starts with, its length and, for a key, its hash. */
export type StoredString = string | [start: number, length: number, hash?: number];

export interface TraceFile {
  path: string;
  /** Text that the site offsets refer to: the source without types when it was TypeScript. */
  source: string;
  /** What the user wrote, when that is a different text with different lines. */
  original?: { path: string; lines: Mapping[]; source: string };
  siteBase: number;
  sites: Site[];
  marks: Mark[];
  /** How often each mark was reached. Empty when the file was loaded and never started. */
  counts: number[];
  leftAlone: LeftAlone[];
  goal: 'module' | 'commonjs';
}

export interface Failure {
  /** The throw event; 0 when the error came from somewhere that is not recorded. */
  event: number;
  name: string;
  message: string;
  stack: string;
  /** `crash`: the program died of it. `escaped`: unrecorded code, for example a test runner, got it. */
  /** `swallowed`: unrecorded code caught it. It only counts when the run failed, as with some test runners. */
  kind: 'crash' | 'escaped' | 'swallowed';
}

export interface TraceHeader {
  version: typeof TRACE_VERSION;
  argv: string[];
  cwd: string;
  pid: number;
  /** The process that started this one. */
  parent: number;
  thread: number;
  startedAt: number;
  firstEvent: number;
  nextEvent: number;
  poolStart: number;
  files: TraceFile[];
  notRecorded: { path: string; reason: string }[];
  failures: Failure[];
  /** The signal that ended the program, the last event before it, and the place of a program that was busy. */
  stopped?: { signal: string; event: number; at: string | null };
  sections: { name: SectionName; offset: number; length: number }[];
}

export const EVENT_COLUMNS = ['kind', 'tag', 'site', 'decision', 'a', 'b', 'c', 'value'] as const;
export const HEAP_COLUMNS = [
  'objects',
  'moments',
  'kinds',
  'classNames',
  'starts',
  'counts',
  'sizes',
  'changes',
  'keys',
  'tags',
  'values',
  'calls',
  'ends',
] as const;
export type SectionName =
  (typeof EVENT_COLUMNS)[number] | `heap.${(typeof HEAP_COLUMNS)[number]}` | 'pool' | 'strings';
