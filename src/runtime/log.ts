import { codeInText, List, partOfText, SafeMap } from './safe.js';
import { NO_TEXT } from '../instrument/sites.js';
import { type EventKind, Tag } from '../trace/kinds.js';
import type { StoredString } from '../trace/format.js';
import type { Heap } from './heap.js';

const { from: arrayFrom } = Array;
const { imul, max } = Math;
const { is: objectIs } = Object;

const CHUNK_BITS = 16;
export const CHUNK_SIZE = 1 << CHUNK_BITS;
const CHUNK_MASK = CHUNK_SIZE - 1;

const LARGE = 1n << 256n;
/** Decimal digits of a huge number take long to compute, hexadecimal ones do not. */
function bigIntText(value: bigint): string {
  if (value < LARGE && value > -LARGE) return `${value}`;
  return value < 0n ? `-0x${(-value).toString(16)}` : `0x${value.toString(16)}`;
}

/** Longer strings are stored with their beginning only. */
export const LONGEST_STRING = 4000;
/** V8 allows fewer characters in a string. */
const LONGER_THAN_ANY_STRING = 2 ** 29;
/** All texts are saved as one JSON text, which must stay below V8's limit even when many need escapes. */
const MOST_STRING_CHARACTERS = 80_000_000;
/** A `Map` holds at most 2 ** 24 entries, and an error of the recorder must never reach the program. */
const MOST_STRINGS = 4_000_000;
const NOT_STORED = 0;
/** So many symbols are told apart when they have the same description. */
const MOST_SYMBOLS = 100_000;
/** Long texts that are recognised without reading them, for programs that build several in turns. */
const RECENT_TEXTS = 8;

/** The number that a text writes like an array position; -1 for other texts. */
export function positionIn(text: string): number {
  // Neither a method of texts nor a regular expression: the program can replace what they use.
  if (text < '0' || text >= ':' || text.length > 10) return -1;
  const number = +text;
  return number >= 0 && number % 1 === 0 && `${number}` === text ? number : -1;
}

/** 1st, 2nd, 3rd, 4th … 11th … 21st */
function ordinal(count: number): string {
  const last = (count / 10) % 10 >= 1 && (count / 10) % 10 < 2 ? 0 : count % 10;
  return `${count}${last === 1 ? 'st' : last === 2 ? 'nd' : last === 3 ? 'rd' : 'th'}`;
}

/** 53 bits that depend on every character. */
export function hashOf(text: string): number {
  let [one, two] = [0x811c9dc5, 0x9e3779b9];
  for (let i = 0; i < text.length; i++) {
    const code = codeInText(text, i);
    one = imul(one ^ code, 0x01000193);
    two = imul(two ^ code, 0x85ebca6b) ^ (two >>> 13);
  }
  return (two >>> 11) * 2 ** 32 + (one >>> 0);
}

export class Chunk {
  readonly kind = new Uint8Array(CHUNK_SIZE);
  readonly tag = new Uint8Array(CHUNK_SIZE);
  readonly site = new Int32Array(CHUNK_SIZE);
  readonly decision = new Int32Array(CHUNK_SIZE);
  readonly a = new Int32Array(CHUNK_SIZE);
  readonly b = new Int32Array(CHUNK_SIZE);
  readonly c = new Int32Array(CHUNK_SIZE);
  readonly value = new Float64Array(CHUNK_SIZE);
}

/** A list of 32-bit integers in blocks, so that growing never copies. Old blocks are dropped with old events. */
export class IntegerPool {
  readonly blocks: (Int32Array | null)[] = new List();
  private block = new Int32Array(0);
  private fill = 0;
  private start = -1;
  length = 0;

  /** Reserves `count` neighbouring slots and returns the position of the first one. */
  reserve(count: number): number {
    if (this.fill + count > this.block.length) {
      this.block = new Int32Array(max(CHUNK_SIZE, count));
      this.blocks[this.blocks.length] = this.block;
      this.starts[this.starts.length] = this.start = this.length;
      this.fill = 0;
    }
    const position = this.start + this.fill;
    this.fill += count;
    this.length = this.start + this.fill;
    return position;
  }

  readonly starts: number[] = new List();

  /** Writes to a slot of the latest reservation. */
  set(position: number, value: number): void {
    this.block[position - this.start] = value;
  }

  /** Adds a flag to a slot that can be in an older block. */
  mark(position: number, flag: number): void {
    for (let i = this.starts.length - 1; i >= 0; i--) {
      const start = this.starts[i]!;
      if (start > position) continue;
      const block = this.blocks[i];
      if (block) block[position - start]! |= flag;
      return;
    }
  }

  /** Forgets everything before `position`. */
  dropBefore(position: number): void {
    for (let i = 0; i + 1 < this.starts.length && this.starts[i + 1]! <= position; i++) this.blocks[i] = null;
  }
}

/**
 * The events of a run as a struct of arrays. Event ids count up from 1. When the limit is reached, the oldest
 * chunk is used again, so memory stays bounded and the most recent events survive.
 */
export class Log {
  readonly chunks: Chunk[] = new List();
  readonly pool = new IntegerPool();
  /** The first one stands for all texts that came after the limit was reached. */
  readonly strings: StoredString[] = new List();
  private readonly poolStarts: number[] = new List();
  private readonly stringIds = new SafeMap<string, number>();
  private stringCharacters = 0;
  private chunk = new Chunk();
  private fill = 1;
  private base = 0;
  /** Encoded form of the last value given to `encode`. */
  tag: Tag = Tag.Undefined;
  payload = 0;

  constructor(
    private readonly heap: Heap,
    private readonly maxChunks: number,
    private readonly mostStrings = MOST_STRINGS,
    private readonly mostCharacters = MOST_STRING_CHARACTERS,
  ) {
    this.strings[NOT_STORED] = [0, 0];
    this.chunks[0] = this.chunk;
    this.poolStarts[0] = 0;
  }

  get nextId(): number {
    return this.base + this.fill;
  }

  /** The oldest event that is still stored. */
  firstId = 1;

  write(
    kind: EventKind,
    site: number,
    decision: number,
    a: number,
    b: number,
    c: number,
    value: unknown,
  ): number {
    // Encoding an object can write events about its changes, so it comes first.
    this.encode(value);
    let i = this.fill;
    if (i === CHUNK_SIZE) {
      this.advance();
      i = 0;
    }
    this.fill = i + 1;
    const { chunk } = this;
    chunk.kind[i] = kind;
    chunk.site[i] = site;
    chunk.decision[i] = decision;
    chunk.a[i] = a;
    chunk.b[i] = b;
    chunk.c[i] = c;
    chunk.tag[i] = this.tag;
    chunk.value[i] = this.payload;
    return this.base + i;
  }

  /** Called regularly while the program makes events, also when it never returns to the event loop. */
  onProgress: () => void = () => {};

  private advance(): void {
    this.onProgress();
    this.base += CHUNK_SIZE;
    this.fill = 0;
    const number = this.base >> CHUNK_BITS;
    if (number < this.maxChunks) {
      this.chunk = new Chunk();
      this.chunks[number] = this.chunk;
    } else {
      this.chunk = this.chunks[number % this.maxChunks]!;
      this.firstId = this.base - (this.maxChunks - 1) * CHUNK_SIZE;
      // One chunk late, because the list of an event is older than the event.
      this.pool.dropBefore(this.poolStarts[number % this.maxChunks] ?? 0);
    }
    this.poolStarts[number % this.maxChunks] = this.pool.length;
  }

  private chunkOf(id: number): Chunk | null {
    if (id >= this.base) return this.chunk;
    return id >= this.firstId ? this.chunks[(id >> CHUNK_BITS) % this.maxChunks]! : null;
  }

  siteOf(id: number): number {
    return this.chunkOf(id)?.site[id & CHUNK_MASK] ?? 0;
  }

  decisionOf(id: number): number {
    return this.chunkOf(id)?.decision[id & CHUNK_MASK] ?? 0;
  }

  setDecision(id: number, decision: number): void {
    const chunk = this.chunkOf(id);
    if (chunk) chunk.decision[id & CHUNK_MASK] = decision;
  }

  /** Adds which call has started the function of an entry. */
  startedBy(entry: number, call: number): void {
    const chunk = this.chunkOf(entry);
    if (!chunk) return;
    chunk.decision[entry & CHUNK_MASK] = call;
    chunk.a[entry & CHUNK_MASK] = call;
  }

  kindOf(id: number): EventKind | undefined {
    return this.chunkOf(id)?.kind[id & CHUNK_MASK] as EventKind | undefined;
  }

  /** Marks an event whose result is not known yet. `callee` is the site of the recorded function that runs. */
  open(id: number, callee = 0): void {
    this.chunk.tag[id & CHUNK_MASK] = Tag.Open;
    this.chunk.value[id & CHUNK_MASK] = callee;
  }

  /** The function that an open call runs; null for other events, and 0 when it is not recorded. */
  openCallee(id: number): number | null {
    const chunk = this.chunkOf(id);
    return chunk?.tag[id & CHUNK_MASK] === Tag.Open ? chunk.value[id & CHUNK_MASK]! : null;
  }

  /** Fills in the result of an event that was written before the result was known. */
  finish(id: number, b: number, value: unknown): void {
    // Encoding an object can write events about its changes, so it comes first.
    this.heap.isAfterCall = true;
    this.encode(value);
    this.heap.isAfterCall = false;
    if (this.tag === Tag.Object) this.heap.finished(id);
    const chunk = this.chunkOf(id);
    if (!chunk) return;
    const i = id & CHUNK_MASK;
    chunk.b[i] = b;
    chunk.tag[i] = this.tag;
    chunk.value[i] = this.payload;
  }

  /** Adds a flag to a call that was written already. */
  flag(id: number, flag: number): void {
    const chunk = this.chunkOf(id);
    if (chunk) this.pool.mark(chunk.c[id & CHUNK_MASK]!, flag);
  }

  textOf(id: number): string {
    let stored = this.strings[id]!;
    while (typeof stored !== 'string') stored = this.strings[stored[0]]!;
    return stored;
  }

  /** Whether the event `id` is still stored and has produced `value`. */
  recalls(id: number, value: unknown): boolean {
    const chunk = this.chunkOf(id);
    if (!chunk) return false;
    const i = id & CHUNK_MASK;
    switch (chunk.tag[i]) {
      case Tag.Symbol:
        return typeof value === 'symbol' && this.symbol(value) === chunk.value[i];
      case Tag.BigInt:
        return typeof value === 'bigint' && this.string(bigIntText(value)) === chunk.value[i];
      case Tag.Number:
        return objectIs(chunk.value[i], value);
      case Tag.Open:
        return false;
      default:
        return this.holds(id, value);
    }
  }

  /** Whether the event `id` is known to have produced `value`. Unknown cases count as yes. */
  holds(id: number, value: unknown): boolean {
    const chunk = this.chunkOf(id);
    if (!chunk) return true;
    const i = id & CHUNK_MASK;
    const payload = chunk.value[i]!;
    switch (chunk.tag[i]) {
      case Tag.Undefined:
        return value === undefined;
      case Tag.Null:
        return value === null;
      case Tag.False:
        return value === false;
      case Tag.True:
        return value === true;
      case Tag.Number:
        return payload === value || (typeof value === 'number' && payload !== payload && value !== value);
      case Tag.String: {
        if (typeof value !== 'string') return false;
        const stored = this.strings[payload]!;
        if (typeof stored === 'string') return stored === value;
        return payload === NOT_STORED || stored[1] === value.length;
      }
      case Tag.Symbol:
        return typeof value === 'symbol' && this.symbol(value) === payload;
      case Tag.Object:
        return (typeof value === 'object' && value !== null) || typeof value === 'function'
          ? this.heap.idOf(value) === payload
          : false;
      default:
        return true;
    }
  }

  encode(value: unknown): void {
    switch (typeof value) {
      case 'number':
        this.tag = Tag.Number;
        this.payload = value;
        return;
      case 'string':
        this.tag = Tag.String;
        this.payload = this.string(value);
        return;
      case 'undefined':
        this.tag = Tag.Undefined;
        this.payload = 0;
        return;
      case 'boolean':
        this.tag = value ? Tag.True : Tag.False;
        this.payload = 0;
        return;
      case 'object':
        if (value === null) {
          this.tag = Tag.Null;
          this.payload = 0;
          return;
        }
        this.payload = this.heap.see(value);
        this.tag = Tag.Object;
        return;
      case 'function':
        this.payload = this.heap.see(value);
        this.tag = Tag.Object;
        return;
      case 'symbol':
        this.payload = this.symbol(value);
        this.tag = Tag.Symbol;
        return;
      case 'bigint':
        this.payload = this.string(bigIntText(value));
        this.tag = Tag.BigInt;
        return;
    }
  }

  string(text: string): number {
    if (text.length > LONGEST_STRING) return this.longString(text);
    let id = this.stringIds.get(text);
    if (id === undefined) {
      if (this.strings.length >= this.mostStrings) return NOT_STORED;
      if (text.length > this.mostKept)
        return this.keepLong(text, this.string(partOfText(text, 0, this.mostKept)));
      id = this.strings.length;
      this.strings[id] = text;
      this.stringIds.set(text, id);
      this.stringCharacters += text.length;
    }
    return id;
  }

  /** How much of a text is stored; less when all texts together have become large. */
  private get mostKept(): number {
    return this.stringCharacters < this.mostCharacters ? LONGEST_STRING : 20;
  }

  // Reading any character of a string that `+` made copies all of it once. A program that adds to a long text again
  // and again would become quadratic, so the beginning of such a text comes from the texts that it was made of.

  private readonly recent: string[] = arrayFrom({ length: RECENT_TEXTS }, () => '');
  private readonly recentIds = new Int32Array(RECENT_TEXTS);
  private next = 0;
  private readonly longIds = new SafeMap<number, number>();

  private longString(text: string): number {
    // When nothing can be stored any more, the text must not be read either.
    if (this.strings.length >= this.mostStrings) return NOT_STORED;
    for (let i = 0; i < RECENT_TEXTS; i++) {
      const known = this.recent[i]!;
      if (known.length === text.length && known === text) return this.recentIds[i]!;
    }
    return this.keepLong(text, this.string(partOfText(text, 0, this.mostKept)));
  }

  private keepLong(text: string, start: number): number {
    const key = start * LONGER_THAN_ANY_STRING + text.length;
    let id = this.longIds.get(key);
    if (id === undefined) {
      if (this.strings.length >= this.mostStrings) return NOT_STORED;
      id = this.strings.length;
      this.strings[id] = [start, text.length];
      this.longIds.set(key, id);
    }
    this.recent[this.next] = text;
    this.recentIds[this.next] = id;
    this.next = (this.next + 1) % RECENT_TEXTS;
    return id;
  }

  /** Call this before `text` is written when it was made of `first`, the long text of the event `origin`, and more. */
  joined(text: string, first: string, origin: number): void {
    const chunk = origin > 0 ? this.chunkOf(origin) : null;
    if (chunk?.tag[origin & CHUNK_MASK] !== Tag.String) return;
    const rest = this.strings[chunk.value[origin & CHUNK_MASK]!]!;
    if (typeof rest === 'string' || rest[1] <= LONGEST_STRING) return;
    let start = rest[0];
    if (first !== '') {
      let beginning = this.strings[start]!;
      while (typeof beginning !== 'string') beginning = this.strings[beginning[0]]!;
      start = this.string(partOfText(first + beginning, 0, this.mostKept));
    }
    this.keepLong(text, start);
  }

  private readonly symbolIds = new SafeMap<symbol, number>();
  private readonly symbolsNamed = new SafeMap<string, number>();

  /**
   * Different symbols can have the same description, and a text can look like one. All of them are different keys, so
   * the second one with a description is numbered, and every symbol has a mark at its end.
   */
  private symbol(symbol: symbol): number {
    const known = this.symbolIds.get(symbol);
    if (known !== undefined) return known;
    const name = `Symbol(${symbol.description ?? ''})${NO_TEXT}`;
    if (this.symbolIds.size >= MOST_SYMBOLS) return this.string(name);
    const count = (this.symbolsNamed.get(name) ?? 0) + 1;
    this.symbolsNamed.set(name, count);
    const id = this.string(count > 1 ? `${ordinal(count)} ${name}` : name);
    this.symbolIds.set(symbol, id);
    return id;
  }

  private readonly exactIds = new SafeMap<number, number>();
  private lastLongKey = '';
  private lastLongId = NOT_STORED;

  /**
   * Long texts with the same start and the same length share an id, but they are different keys. All of a text has to
   * be read for that, as the engine does for a key.
   */
  private longKey(text: string): number {
    if (text === this.lastLongKey) return this.lastLongId;
    const hash = hashOf(text);
    let id = this.exactIds.get(hash);
    if (id === undefined) {
      const start = this.string(partOfText(text, 0, this.mostKept));
      if (this.strings.length >= this.mostStrings) return NOT_STORED;
      id = this.strings.length;
      this.strings[id] = [start, text.length, hash];
      this.exactIds.set(hash, id);
    }
    this.lastLongKey = text;
    this.lastLongId = id;
    return id;
  }

  /** What tells the key of an entry apart when its value cannot; 0 when the value is enough. */
  entryKey(key: unknown): number {
    return typeof key === 'string' && key.length > LONGEST_STRING ? this.longKey(key) : 0;
  }

  /** Array positions are stored as negative numbers, other keys as string ids. */
  key(key: PropertyKey): number {
    if (typeof key === 'number') {
      if (key >= 0 && key < 0x7ffffffe && key === (key | 0)) return -(key + 1);
      return this.string(String(key));
    }
    if (typeof key === 'symbol') return this.symbol(key);
    if (typeof key !== 'string') return this.string(String(key));
    if (key.length > LONGEST_STRING) return this.longKey(key);
    const position = key.length < 10 ? positionIn(key) : -1;
    return position >= 0 ? -(position + 1) : this.string(key);
  }
}
