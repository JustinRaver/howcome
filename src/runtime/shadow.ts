import { types } from 'node:util';
import { isObject, List, sparsePositions } from './safe.js';
import type { Trust } from './trust.js';

const { create } = Object;
const { min } = Math;

/** Origins of the named properties of an object. No prototype, so every key is safe. */
export type Slots = Record<PropertyKey, number>;
const SlotTable = function () {} as unknown as new () => Slots;
SlotTable.prototype = create(null) as object;
export const newSlots = (): Slots => new SlotTable();

/** The origins of the elements of an array: 0 where none is known. */
export class Origins {
  /** The first element is at `start`, so that a queue can lose it without moving all others. */
  private start = 0;

  constructor(private list: (number | undefined)[] = new List()) {}

  get length(): number {
    return this.list.length - this.start;
  }

  get(position: number): number {
    return this.list[this.start + position] ?? 0;
  }

  set(position: number, origin: number): void {
    if (position > LONGEST_QUEUE && this.start > 0) this.move(0);
    this.list[this.start + position] = origin;
  }

  resize(length: number): void {
    if (length > LONGEST_QUEUE && this.start > 0) this.move(0);
    this.list.length = this.start + length;
  }

  /** Replaces a part, like `splice` of arrays. */
  replace(at: number, removed: number, added: readonly number[]): void {
    const { length } = this;
    const by = added.length - removed;
    const isLong = length > LONGEST_QUEUE;
    if (isLong && by !== 0 && at + removed < length) this.moveFew(at + removed, by);
    else if (by < 0 && at === 0) {
      this.start -= by;
      if (this.start > SPARE && this.start > this.length) this.move(0);
    } else if (by > 0 && at === 0 && length > 0) {
      if (this.start < by) this.move(by + length);
      this.start -= by;
    } else if (by !== 0) {
      const { list, start } = this;
      const from = start + at + removed;
      const end = start + length;
      if (by < 0) {
        for (let i = from; i < end; i++) list[i + by] = list[i];
        list.length = end + by;
      } else for (let i = end - 1; i >= from; i--) list[i + by] = list[i];
    }
    for (let i = 0; i < added.length; i++) this.set(at + i, added[i]!);
  }

  /** Puts the first element at `start`. */
  private move(start: number): void {
    const list = new List<number | undefined>();
    const positions = sparsePositions(this.list);
    const { length } = this;
    list.length = start;
    const count = positions ? positions.length : this.list.length;
    for (let i = positions ? 0 : this.start; i < count; i++) {
      const position = positions ? positions[i]! : i;
      if (position >= this.start) list[position - this.start + start] = this.list[position];
    }
    list.length = start + length;
    this.list = list;
    this.start = start;
  }

  /** Moves the origins from a position on, when only few of the elements exist. */
  private moveFew(from: number, by: number): void {
    const list = new List<number | undefined>();
    const { length } = this;
    const positions = sparsePositions(this.list);
    const count = positions ? positions.length : length;
    for (let i = 0; i < count; i++) {
      const position = positions ? positions[i]! : i;
      if (position < from + min(by, 0)) list[position] = this.list[position];
      else if (position >= from) list[position + by] = this.list[position];
    }
    list.length = length + by;
    this.list = list;
  }
}
const SPARE = 1000;
/** Longer arrays mostly consist of holes. A list cannot be longer than an array, so there is no room for `start`. */
const LONGEST_QUEUE = 2 ** 25;

/** More elements than an answer looks at, and small enough for a field that takes no memory of its own. */
export const NEVER_MOVED = 2 ** 30 - 1;

/** Where the result of a promise, or the values handed out by a generator, come from. */
export interface Cell {
  origin: number;
  /** The promise that this one takes its result from. */
  link: Cell | null;
  /** Fills in what can only be known when the result is there. */
  settle: ((value: unknown) => void) | null;
  /** Origin of the value that `next` sent into a generator. */
  sent: number;
  /** How a promise ended, as far as that is seen. In a browser nothing else tells it when a promise is printed. */
  state: CellState;
  /** What it was resolved or rejected with. */
  value: unknown;
}

export const CellState = { Open: 0, Resolved: 1, Rejected: 2 } as const;
export type CellState = (typeof CellState)[keyof typeof CellState];

export const newCell = (origin = 0): Cell => ({
  origin,
  link: null,
  settle: null,
  sent: 0,
  state: CellState.Open,
  value: undefined,
});

export function close(cell: Cell, state: CellState, value: unknown): void {
  if (cell.state !== CellState.Open) return;
  cell.state = state;
  cell.value = value;
}

/** Origins for an iterator that a builtin made from a known collection. They are looked up at every step. */
export class StepCell implements Cell {
  link = null;
  sent = 0;
  origin = 0;
  state = CellState.Open;
  value = undefined;
  /** Set by the model of `next`: the running call takes a step that this cell has seen. */
  isStepping = false;
  /** Unrecorded code took steps, so nobody knows how far the iterator is. */
  private isLost = false;
  readonly settle: (value: unknown) => void;
  constructor(originOf: (value: unknown) => number) {
    this.settle = (value) => {
      this.origin = this.isLost ? 0 : originOf(value);
    };
  }
  /** A call that is not recorded had the iterator. */
  passed(): void {
    if (this.isStepping) this.isStepping = false;
    else {
      this.isLost = true;
      this.origin = 0;
    }
  }
}

export interface EntryOrigins {
  get(key: unknown): { key: number; value: number } | undefined;
  set(key: unknown, origins: { key: number; value: number }): unknown;
  delete(key: unknown): boolean;
}

/** What the recorder knows about one object. It is attached to the object invisibly. */
export class Shadow {
  /** Origins of array elements. */
  elements: Origins | null = null;
  named: Slots | null = null;
  /** Origins that all objects of one literal share, as long as they are not overwritten. */
  shared: Slots | null = null;
  /** Origins of the values in a Map, or of the members of a Set, by key. */
  entries: EntryOrigins | null = null;
  /** Origin of every property that has no origin of its own: the call that made the object. */
  base = 0;
  /** The last call of unrecorded code that got the object. */
  handedTo = 0;
  /** How many of the calls that `Heap.giverOf` looks at are known not to have given the object. */
  searched = 0;
  /** For arrays: some element is a getter, so reading it would run code. */
  hasAccessors = false;
  /** The throw event, for errors. */
  thrown = 0;
  /** The site that threw it last. */
  thrownSite = 0;
  /** The latest description of the object; 0 when there is none. */
  description = 0;
  /** That description leaves out the contents. */
  isBrief = false;
  /** The objects inside are described with their contents too, as an answer about this object shows them. */
  isDeep = false;
  /** Length of an array or size of a collection after the last recorded change. Not kept for other objects. */
  size = 0;
  /** Unrecorded code has or had the object. */
  isReleased = false;
  /** Such code can still have it: only builtins of the language are known not to keep what they get. */
  isKept = false;
  /** From this position on an array can have other elements than in the last description. */
  movedFrom = NEVER_MOVED;
  /** Recorded code made the object, which cannot be seen from its origins yet: a constructor is running. */
  isMade = false;
  /** For functions: whether `new` works. Null when nobody has tried it. */
  canConstruct: boolean | null = null;
  /** For arrays of bytes: the memory that they look at. */
  memory: Shadow | null = null;
  /** For memory: the first array that was made for it, and whether there are others. */
  owner = 0;
  isShared = false;
  /** When the object was last known to be as recorded; see `Heap.epoch`. */
  epoch = 0;
  /** How far inside of another object it was then: the deeper, the less was looked at inside of it. */
  level = 0;
  cell: Cell | null = null;
  /** For functions made by `bind`: what they call. */
  bound: {
    fn: unknown;
    origin: number;
    self: unknown;
    selfOrigin: number;
    args: unknown[];
    origins: number[];
  } | null = null;
  /** For functions: site of a recorded function, -1 for other functions, 0 when not looked up yet. */
  site = 0;
  model: unknown = null;
  /** For functions: what they may do to objects that they get; see `Trust`. */
  trust: Trust = 0;
  constructor(readonly id: number) {}
}

class Identity {
  constructor(target: object) {
    return target;
  }
}

/**
 * Attaches the shadow as a private field. That is invisible to the program, works for frozen objects and proxies,
 * and unlike a WeakMap costs nothing in the garbage collector.
 */
class Attached extends Identity {
  #shadow: Shadow;
  constructor(target: object, shadow: Shadow) {
    super(target);
    this.#shadow = shadow;
  }
  static of(target: object): Shadow | undefined {
    return #shadow in target ? target.#shadow : undefined;
  }
}

export const shadowOf = Attached.of;
export const attach = (object: object, shadow: Shadow): void => void new Attached(object, shadow);

export const cellOf = (value: unknown): Cell | null =>
  isObject(value) ? (shadowOf(value)?.cell ?? null) : null;
/** Generators and iterators have a cell as well, but `await` gives them as they are. */
export const promiseCellOf = (value: unknown): Cell | null => (types.isPromise(value) ? cellOf(value) : null);
/** The cell that another one takes its result from in the end. */
export function sourceOf(cell: Cell): Cell {
  let at = cell;
  for (let steps = 0; at.link && steps < 1000; steps++) at = at.link;
  return at;
}
