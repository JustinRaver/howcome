import { SafeMap } from './safe.js';
import { EventKind, Tag } from '../trace/kinds.js';
import type { Heap } from './heap.js';

const CHUNK_BITS = 16;
export const CHUNK_SIZE = 1 << CHUNK_BITS;
const CHUNK_MASK = CHUNK_SIZE - 1;

const LARGE = 1n << 256n;
/** Decimal digits of a huge number take long to compute, hexadecimal ones do not. */
const bigIntText = (value: bigint): string =>
  value < LARGE && value > -LARGE ? String(value) : value.toString(16).replace(/^-?/, '$&0x');

/** Longer strings are stored with their beginning only. */
export const LONGEST_STRING = 4000;
const MOST_STRING_CHARACTERS = 200_000_000;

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
  readonly blocks: (Int32Array | null)[] = [];
  private block = new Int32Array(0);
  private fill = 0;
  private start = -1;
  length = 0;

  /** Reserves `count` neighbouring slots and returns the position of the first one. */
  reserve(count: number): number {
    if (this.fill + count > this.block.length) {
      this.block = new Int32Array(Math.max(CHUNK_SIZE, count));
      this.blocks.push(this.block);
      this.starts.push((this.start = this.length));
      this.fill = 0;
    }
    const position = this.start + this.fill;
    this.fill += count;
    this.length = this.start + this.fill;
    return position;
  }

  readonly starts: number[] = [];

  /** Writes to a slot of the latest reservation. */
  set(position: number, value: number): void {
    this.block[position - this.start] = value;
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
  readonly chunks: Chunk[] = [];
  readonly pool = new IntegerPool();
  readonly strings: string[] = [];
  private readonly poolStarts: number[] = [];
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
  ) {
    this.chunks.push(this.chunk);
    this.poolStarts.push(0);
  }

  get nextId(): number {
    return this.base + this.fill;
  }

  /** The oldest event that is still stored. */
  get firstId(): number {
    const count = (this.base >> CHUNK_BITS) + 1;
    return count <= this.maxChunks ? 1 : this.base - (this.maxChunks - 1) * CHUNK_SIZE;
  }

  write(
    kind: EventKind,
    site: number,
    decision: number,
    a: number,
    b: number,
    c: number,
    value: unknown,
  ): number {
    // Encoding may add an object to the heap, but it never writes an event.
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

  private advance(): void {
    this.base += CHUNK_SIZE;
    this.fill = 0;
    const number = this.base >> CHUNK_BITS;
    if (number < this.maxChunks) {
      this.chunk = new Chunk();
      this.chunks.push(this.chunk);
    } else {
      this.chunk = this.chunks[number % this.maxChunks]!;
      this.pool.dropBefore(this.poolStarts[(number + 1) % this.maxChunks] ?? 0);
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

  kindOf(id: number): EventKind | undefined {
    return this.chunkOf(id)?.kind[id & CHUNK_MASK] as EventKind | undefined;
  }

  /** Marks an event whose result is not known yet. */
  open(id: number): void {
    this.chunk.tag[id & CHUNK_MASK] = Tag.Open;
  }

  /** Fills in the result of an event that was written before the result was known. */
  finish(id: number, b: number, value: unknown): void {
    const chunk = this.chunkOf(id);
    if (!chunk) return;
    this.encode(value);
    const i = id & CHUNK_MASK;
    chunk.b[i] = b;
    chunk.tag[i] = this.tag;
    chunk.value[i] = this.payload;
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
      case Tag.String:
        return (
          typeof value === 'string' && (value.length > LONGEST_STRING || this.strings[payload] === value)
        );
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
        this.payload = this.string(value.description ?? '');
        this.tag = Tag.Symbol;
        return;
      case 'bigint':
        this.payload = this.string(bigIntText(value));
        this.tag = Tag.BigInt;
        return;
    }
  }

  string(text: string): number {
    const kept =
      text.length > LONGEST_STRING ? `${text.slice(0, LONGEST_STRING)}… (${text.length} characters)` : text;
    let id = this.stringIds.get(kept);
    if (id === undefined) {
      const fits = this.stringCharacters < MOST_STRING_CHARACTERS;
      if (!fits && kept.length > 100) return this.string(`${kept.slice(0, 20)}… (not stored: too much text)`);
      id = this.strings.length;
      this.strings.push(kept);
      this.stringIds.set(kept, id);
      this.stringCharacters += kept.length;
    }
    return id;
  }

  /** Array positions are stored as negative numbers, other keys as string ids. */
  key(key: PropertyKey): number {
    if (typeof key === 'number') {
      if (key >= 0 && key < 0x7ffffffe && key === (key | 0)) return -(key + 1);
      return this.string(String(key));
    }
    if (typeof key === 'symbol') return this.string(`[${String(key.description ?? '')}]`);
    if (typeof key !== 'string') return this.string(String(key));
    if (key.length < 10 && /^(0|[1-9]\d*)$/.test(key)) return -(Number(key) + 1);
    return this.string(key);
  }
}
