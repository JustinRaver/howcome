import { LineIndex, originalPosition } from '../instrument/layout.js';
import { parse } from '../instrument/index.js';
import { children, type FunctionNode, isFunction, type Node } from '../instrument/scope.js';
import { SiteKind } from '../instrument/sites.js';
import { CHUNK_SIZE } from '../runtime/log.js';
import { OVERFLOW_MESSAGE } from '../runtime/messages.js';
import type { Recorder } from '../runtime/recorder.js';
import { isObject, SafeMap, valueIn } from '../runtime/safe.js';
import type { TraceFile } from '../trace/format.js';
import { EventKind, ThrowWay } from '../trace/kinds.js';
import type { Added } from './add-file.js';

const { getPrototypeOf } = Object;
const { abs, floor, max } = Math;

/** The errors that the language itself throws. Those of a program that makes them itself are recorded anyway. */
const OWN_ERRORS = new SafeMap<unknown, true>(
  [ReferenceError, TypeError, RangeError, SyntaxError, URIError, EvalError].map(
    ({ prototype }) => [prototype, true] as const,
  ),
);
/** V8 calls this function when a stack trace is read for the first time. */
const holder = Error as { prepareStackTrace?: unknown };

/** Events that are looked at to find the calls that errors came from. */
const MOST_SEARCHED = 50_000_000;

/**
 * Thrown while a stack is prepared, so that the engine does not keep a text for it. The text has the message of the
 * moment when it is made, and many programs add something to the message of an error that they have caught.
 */
const NO_TEXT = {};

/** More than the size of any file. */
const FAR = 2 ** 40;

/** A place in the code that the engine runs; line and column start at 1. */
export interface EnginePlace {
  name: string;
  line: number;
  column: number;
  /** The function goes on after an `await`, and the frame in front of it was not called by it just now. */
  isAsync: boolean;
}

/** The syntax that decides whether a part of it runs, with the sites and events that tell how it decided. */
const DECIDES: Partial<Record<Node['type'], { sites: SiteKind[]; events: EventKind[] }>> = {
  IfStatement: { sites: [SiteKind.If], events: [EventKind.Branch] },
  ConditionalExpression: { sites: [SiteKind.Conditional], events: [EventKind.Branch] },
  LogicalExpression: { sites: [SiteKind.Logical], events: [EventKind.Branch] },
  WhileStatement: { sites: [SiteKind.Loop], events: [EventKind.Branch] },
  DoWhileStatement: { sites: [SiteKind.Loop], events: [EventKind.Branch] },
  ForStatement: { sites: [SiteKind.Loop], events: [EventKind.Branch] },
  ForOfStatement: { sites: [SiteKind.ForOf], events: [EventKind.Item] },
  ForInStatement: { sites: [SiteKind.ForIn], events: [EventKind.Item] },
  SwitchCase: { sites: [SiteKind.Case], events: [EventKind.Case] },
  CatchClause: { sites: [SiteKind.Catch], events: [EventKind.Catch] },
};

/** Whether a part of a node only runs after the node has decided something. */
function isDecided(node: Node, part: Node): boolean {
  switch (node.type) {
    case 'IfStatement':
    case 'WhileStatement':
    case 'ConditionalExpression':
      return part !== node.test;
    case 'ForStatement':
      return part === node.body || part === node.update;
    case 'ForOfStatement':
    case 'ForInStatement':
      return part !== node.right;
    case 'LogicalExpression':
      return part === node.right;
    case 'SwitchCase':
      return part !== node.test;
    case 'CatchClause':
      return part === node.body;
    default:
      return false;
  }
}

interface KnownFile {
  file: TraceFile;
  mappings: Added['mappings'];
  index: LineIndex | null;
  program: Node | null;
}

/** A frame of recorded code. */
interface Frame {
  file: TraceFile;
  program: Node;
  offset: number;
  /** The syntax around the place, from the program to the innermost node. */
  path: Node[];
  /** Null at the top of a file. */
  fn: FunctionNode | null;
  isAsync: boolean;
}

/**
 * Gives errors that the engine throws in the middle of recorded code an event of their own, for example for a name that
 * does not exist. The recorder sees such an error only later, and the top of its stack tells where it came from.
 */
export class EngineErrors {
  private readonly files = new SafeMap<string, KnownFile>();
  private isLooking = false;
  /** Only the frames are wanted, not the text of the stack. */
  private isAsking = false;
  private isFresh = false;
  /** Calls that an error of the engine has ended. */
  private readonly failed = new Set<number>();
  private searched = 0;
  private prepare: unknown;

  constructor(
    private readonly recorder: Recorder,
    /** For engines whose stack traces are only a text. */
    private readonly framesOf: (error: Error) => EnginePlace[] = () => [],
    /** Runs work that uses methods which the program can have replaced. */
    private readonly during: (work: () => void) => void = (work) => work(),
  ) {}

  /** Called when stack traces are prepared in the way of howcome. */
  start(): void {
    this.prepare = holder.prepareStackTrace;
    this.recorder.noteEngineError = (error, isFresh) => this.look(error, isFresh);
  }

  /** The program has a function of its own for stack traces, so nothing can be learned from them. */
  get isBlind(): boolean {
    return holder.prepareStackTrace !== this.prepare;
  }

  /** `names`: how stack traces call the file. */
  add({ file, mappings }: Added, ...names: string[]): void {
    const known = { file, mappings, index: null, program: null };
    for (const name of names) this.files.set(name, known);
  }

  private look(error: unknown, isFresh: boolean): void {
    if (this.isLooking || this.isBlind || !isOwn(error)) return;
    this.isFresh = isFresh;
    this.isAsking = true;
    try {
      // Reading the stack for the first time calls `onStack`.
      void error.stack;
    } catch (thrown) {
      if (thrown !== NO_TEXT) throw thrown;
    } finally {
      this.isAsking = false;
    }
    this.note(error, this.framesOf(error));
    this.isFresh = false;
  }

  /**
   * Called while the engine makes the text of a stack. `places`: all its frames, the innermost one first, also those
   * of the recorder and of the engine.
   */
  onStack(error: unknown, places: EnginePlace[]): void {
    this.recorder.isMakingStack = true;
    try {
      this.note(error, places);
    } finally {
      this.recorder.isMakingStack = false;
    }
    if (this.isAsking) throw NO_TEXT;
  }

  private note(error: unknown, places: EnginePlace[]): void {
    const top = places.length > 0 ? places[0]! : null;
    if (!top || !this.files.has(top.name) || this.isLooking || !isOwn(error)) return;
    this.isLooking = true;
    try {
      if (this.recorder.thrownAt(error) === 0) this.during(() => this.record(error, places));
    } finally {
      this.isLooking = false;
    }
  }

  private record(error: Error, places: EnginePlace[]): void {
    const [top] = places;
    const { file, offset, path, fn } = this.frameAt(top!)!;
    // Such code makes its errors itself, and nothing in it is recorded.
    if (file.leftAlone.some(({ start, end }) => start <= offset && offset < end)) return;
    const frames: Frame[] = [];
    for (const place of places) {
      const frame = this.frameAt(place);
      if (frame) frames.push(frame);
      if (place.isAsync) break;
    }
    const entry = fn ? this.findEntry(frames) : 0;
    const decision = fn && entry === 0 ? 0 : this.decisionOver(file, path, entry);
    const way = (ThrowWay.Engine + offset) as ThrowWay;
    this.recorder.throws(siteAt(file, offset), decision, error, 0, 0, way);
    if (entry > 0) this.failed.add(entry);
  }

  private frameAt({ name, line, column, isAsync }: EnginePlace): Frame | null {
    const known = this.files.get(name);
    if (!known) return null;
    const { file, mappings } = known;
    known.index ??= new LineIndex(file.source);
    known.program ??= parse(file.source, file.goal);
    const { program } = known;
    const place = originalPosition(mappings, { line: line - 1, column: column - 1 });
    const offset = known.index.offset(place.line) + place.column;
    const path = pathTo(program, offset);
    return { file, program, offset, path, fn: path.findLast(isFunction) ?? null, isAsync };
  }

  /** The event that made the code at the end of `path` run: a condition, or the call of its function. */
  private decisionOver(file: TraceFile, path: Node[], entry: number): number {
    const inner = path.findLastIndex(isFunction);
    for (let i = path.length - 1; i > inner + 1; i--) {
      const node = path[i - 1]!;
      const decides = DECIDES[node.type];
      if (!decides || !isDecided(node, path[i]!)) continue;
      const found = this.lastOf(file, node, decides, entry);
      if (found) return found;
    }
    return entry;
  }

  /** The latest event of a deciding node that belongs to a call. */
  private lastOf(
    file: TraceFile,
    node: Node,
    { sites, events }: { sites: SiteKind[]; events: EventKind[] },
    entry: number,
  ): number {
    const { log } = this.recorder;
    // The site of a case is its test.
    const { start, end } = node.type === 'SwitchCase' && node.test ? node.test : node;
    const wanted = new Set<number>();
    file.sites.forEach(([kind, from, to], i) => {
      if (sites.includes(kind) && from === start && to === end) wanted.add(file.siteBase + i);
    });
    if (wanted.size === 0) return 0;
    for (let id = log.nextId - 1; id > entry && id >= log.firstId; id--)
      if (wanted.has(log.siteOf(id)) && events.includes(log.kindOf(id)!) && this.entryOf(id) === entry)
        return id;
    return 0;
  }

  /** The call that started the function in which an event happened; 0 at the top of a file. */
  private entryOf(id: number): number {
    const { log } = this.recorder;
    for (let at = log.decisionOf(id); at >= log.firstId; at = log.decisionOf(at))
      if (isEntry(log.kindOf(at))) return at;
    return 0;
  }

  /**
   * The call that the innermost frame belongs to; 0 when it is not certain. When an error is seen late, for example by
   * a test runner, other functions have run in the meantime. So a call has to fit to the whole stack, and must not have
   * come to an end.
   */
  private findEntry(frames: Frame[]): number {
    const { log } = this.recorder;
    // An error of an asynchronous function is always seen late.
    const isCertain = this.isFresh && !frames.some(({ fn, isAsync }) => isAsync || fn?.async);
    // The right one can be among the events that were dropped.
    if (!isCertain && log.firstId > 1) return 0;
    const isFn = this.functionTest(frames[0]!);
    const ended = new Set<number>();
    /** Calls of which an event was seen, and whether that was one of the function. */
    const seen = new Map<number, boolean>();
    let found = 0;
    for (let id = log.nextId - 1; id >= log.firstId; id--) {
      // It would take too long to go through everything for thousands of errors.
      if (this.searched++ > MOST_SEARCHED) return 0;
      const kind = log.kindOf(id);
      if (kind === EventKind.Return) ended.add(this.column('b', id));
      else if (isEntry(kind) && !ended.has(id) && !this.failed.has(id)) {
        const callee = log.openCallee(id) ?? this.calleeOf(id);
        const isIt = callee > 0 ? isFn.callee(callee) : (seen.get(id) ?? log.openCallee(id) === null);
        if (isIt && this.fits(id, frames)) {
          if (isCertain) return id;
          if (found) return 0;
          found = id;
        }
      }
      const around = log.decisionOf(id);
      if (around > 0 && !seen.has(around) && isEntry(log.kindOf(around)))
        seen.set(around, isFn.body(log.siteOf(id)));
    }
    return found;
  }

  /** Tells for a site whether it is the function of a frame, and whether it is in the code of that function. */
  private functionTest({ file, program, fn }: Frame): Record<'callee' | 'body', (site: number) => boolean> {
    const { sites } = this.recorder;
    const known = new Map<number, boolean>();
    return {
      callee: (site) => {
        const [kind, start, end] = sites[site] ?? [];
        return kind === SiteKind.Function && isIn(file, site) && start === fn?.start && end === fn.end;
      },
      body: (site) => {
        let is = known.get(site);
        if (is === undefined) {
          is = isIn(file, site) && pathTo(program, sites[site]![1]).findLast(isFunction) === fn;
          known.set(site, is);
        }
        return is;
      },
    };
  }

  /** Whether the calls around a call are those of the stack, as far as both are known. */
  private fits(entry: number, frames: Frame[]): boolean {
    const { log, sites } = this.recorder;
    for (let i = 1, id = entry; i < frames.length; i++) {
      if (frames[i - 1]!.isAsync || log.kindOf(id) !== EventKind.Call) return true;
      const { file, offset, isAsync } = frames[i]!;
      const site = log.siteOf(id);
      const [, start, end] = sites[site]!;
      // The place of an asynchronous frame is its `await`.
      if (isAsync) return true;
      if (!isIn(file, site) || offset < start || offset >= end) return false;
      id = this.entryOf(id);
    }
    return true;
  }

  /** The site of the function that a call started; 0 when it is not known. */
  private calleeOf(id: number): number {
    const { log } = this.recorder;
    return log.kindOf(id) === EventKind.Entry ? log.siteOf(id) : max(-this.column('a', id), 0);
  }

  private column(name: 'a' | 'b', id: number): number {
    const { chunks } = this.recorder.log;
    return chunks[floor(id / CHUNK_SIZE) % chunks.length]![name][id % CHUNK_SIZE]!;
  }
}

const isEntry = (kind: EventKind | undefined): boolean => kind === EventKind.Call || kind === EventKind.Entry;

const isIn = ({ siteBase, sites }: TraceFile, site: number): boolean =>
  site >= siteBase && site < siteBase + sites.length;

const isOwn = (error: unknown): error is Error =>
  isObject(error) &&
  OWN_ERRORS.has(getPrototypeOf(error)) &&
  // The program can have put a getter there, which must not run.
  valueIn(error, 'message') !== OVERFLOW_MESSAGE;

/** The nodes around an offset, from the program to the innermost one. */
function pathTo(program: Node, offset: number): Node[] {
  const path: Node[] = [];
  for (let node: Node | undefined = program; node;) {
    path.push(node);
    node = [...children(node)].find(({ start, end }) => start <= offset && offset < end);
  }
  return path;
}

/** The innermost site around an offset, or else the one that begins next to it. */
function siteAt({ sites, siteBase }: TraceFile, offset: number): number {
  let best = 0;
  let least = Infinity;
  sites.forEach(([, start, end], i) => {
    const isAround = start <= offset && offset < end;
    const size = isAround ? end - start : FAR + abs(start - offset);
    if (size < least) [best, least] = [siteBase + i, size];
  });
  return best;
}
