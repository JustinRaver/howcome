import type { LiteralValue, Site, SiteExtra, SiteKind } from '../instrument/sites.js';
import { LineIndex, originalPosition } from '../instrument/layout.js';
import {
  type SectionName,
  type StoredString,
  TRACE_MAGIC,
  TRACE_VERSION,
  type TraceFile,
  type TraceHeader,
} from './format.js';
import { EventKind, Tag } from './kinds.js';

const { parse } = JSON;
const { isInteger } = Number;

export interface EncodedValue {
  tag: Tag;
  payload: number;
}

export interface Place {
  file: TraceFile;
  /** Both count from 1. */
  line: number;
  column: number;
}

/** A recorded run. Events are addressed by id, static origins by negative site ids. */
export class Trace {
  readonly header: TraceHeader;
  readonly strings: string[];
  private readonly kinds: Uint8Array;
  private readonly tags: Uint8Array;
  private readonly siteColumn: Int32Array;
  private readonly decisions: Int32Array;
  private readonly columns: { a: Int32Array; b: Int32Array; c: Int32Array };
  private readonly values: Float64Array;
  private readonly pool: Int32Array;
  /** Descriptions of objects, and the properties that they consist of; see `Heap` in the recorder. */
  readonly heap: {
    objects: Int32Array;
    moments: Int32Array;
    kinds: Uint8Array;
    classNames: Int32Array;
    starts: Int32Array;
    counts: Int32Array;
    sizes: Uint32Array;
    keys: Int32Array;
    tags: Uint8Array;
    values: Float64Array;
    changes: Int32Array;
  };
  private readonly endOf = new Map<number, number>();
  private readonly lineIndexes = new Map<TraceFile, LineIndex>();

  /**
   * `name` appears in the message about damaged data. Its columns lead from one to the other, so nothing of it can be
   * used when it is not intact.
   */
  constructor(data: ArrayBuffer, name: string, isIntact = true) {
    this.header = readHeader(name, data, isIntact);
    const section = (name: SectionName) => this.header.sections.find((s) => s.name === name)!;
    const int32 = (name: SectionName) => new Int32Array(data, section(name).offset, section(name).length / 4);
    const uint32 = (name: SectionName) =>
      new Uint32Array(data, section(name).offset, section(name).length / 4);
    const uint8 = (name: SectionName) => new Uint8Array(data, section(name).offset, section(name).length);
    const float64 = (name: SectionName) =>
      new Float64Array(data, section(name).offset, section(name).length / 8);
    this.kinds = uint8('kind');
    this.tags = uint8('tag');
    this.siteColumn = int32('site');
    this.decisions = int32('decision');
    this.columns = { a: int32('a'), b: int32('b'), c: int32('c') };
    this.values = float64('value');
    this.pool = int32('pool');
    this.heap = {
      objects: int32('heap.objects'),
      moments: int32('heap.moments'),
      kinds: uint8('heap.kinds'),
      classNames: int32('heap.classNames'),
      starts: int32('heap.starts'),
      counts: int32('heap.counts'),
      sizes: uint32('heap.sizes'),
      keys: int32('heap.keys'),
      tags: uint8('heap.tags'),
      values: float64('heap.values'),
      changes: int32('heap.changes'),
    };
    const calls = int32('heap.calls');
    const ends = int32('heap.ends');
    calls.forEach((call, i) => this.endOf.set(call, ends[i]!));
    const { offset, length } = section('strings');
    this.strings = ['… (not stored: too many texts)'];
    for (const stored of parsed<StoredString[]>(name, textAt(data, offset, length)).slice(1))
      this.strings.push(typeof stored === 'string' ? stored : this.cut(...stored));
  }

  private cut(start: number, length: number, hash?: number): string {
    const more = hash === undefined ? '' : `, hash ${hash.toString(36)}`;
    return `${this.strings[start]!}… (${length} characters${more})`;
  }

  get first(): number {
    return this.header.firstEvent;
  }
  /** One more than the id of the last event. */
  get end(): number {
    return this.header.nextEvent;
  }
  has(id: number): boolean {
    return id >= this.first && id < this.end;
  }

  kind(id: number): EventKind {
    return this.kinds[id - this.first] as EventKind;
  }
  siteId(id: number): number {
    return id < 0 ? -id : this.siteColumn[id - this.first]!;
  }
  decision(id: number): number {
    return this.decisions[id - this.first]!;
  }
  a(id: number): number {
    return this.columns.a[id - this.first]!;
  }
  b(id: number): number {
    return this.columns.b[id - this.first]!;
  }
  c(id: number): number {
    return this.columns.c[id - this.first]!;
  }
  list(position: number, index: number): number {
    return this.pool[position - this.header.poolStart + index]!;
  }

  /** The value of an event, or of the literal behind a static origin. Undefined when the trace does not hold it. */
  value(id: number): EncodedValue | undefined {
    if (id < 0) {
      const literal = this.site(-id)?.[3]?.v;
      return literal === undefined ? undefined : this.encodeLiteral(literal);
    }
    if (!this.has(id)) return undefined;
    return { tag: this.tags[id - this.first] as Tag, payload: this.values[id - this.first]! };
  }

  /** The event after which the value of an event was there: calls first run what is inside them. */
  momentOf(id: number): number {
    return this.endOf.get(id) ?? id;
  }

  private encodeLiteral(value: LiteralValue): EncodedValue {
    if (value === null) return { tag: Tag.Null, payload: 0 };
    if (typeof value === 'boolean') return { tag: value ? Tag.True : Tag.False, payload: 0 };
    if (typeof value === 'number') return { tag: Tag.Number, payload: value };
    if (typeof value === 'string') return { tag: Tag.String, payload: this.addString(value) };
    if ('u' in value) return { tag: Tag.Undefined, payload: 0 };
    if ('n' in value) return { tag: Tag.Number, payload: Number(value.n) };
    return { tag: Tag.BigInt, payload: this.addString(value.big) };
  }

  private readonly added = new Map<string, number>();
  private addString(text: string): number {
    let id = this.added.get(text);
    if (id === undefined) {
      id = this.strings.push(text) - 1;
      this.added.set(text, id);
    }
    return id;
  }

  /** The text of a string value, or null for other values. */
  stringOf(value: EncodedValue | undefined): string | null {
    return value?.tag === Tag.String ? this.strings[value.payload]! : null;
  }

  // Source positions

  fileOfSite(siteId: number): TraceFile | undefined {
    const { files } = this.header;
    let low = 0;
    let high = files.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (files[middle]!.siteBase <= siteId) low = middle;
      else high = middle - 1;
    }
    const file = files[low];
    return file && siteId >= file.siteBase && siteId < file.siteBase + file.sites.length ? file : undefined;
  }

  site(siteId: number): Site | undefined {
    const file = this.fileOfSite(siteId);
    return file?.sites[siteId - file.siteBase];
  }
  siteKind(id: number): SiteKind | undefined {
    return this.site(this.siteId(id))?.[0];
  }
  extra(id: number): SiteExtra {
    const extra = this.site(this.siteId(id))?.[3] ?? {};
    if (!extra.t?.includes('[#')) return extra;
    // The text is the one of the engine, which writes `a[#b]` for `a.#b`.
    return {
      ...extra,
      t: extra.t.replace(/(\?\.)?\[(#[^\]]+)\]/g, (_, sign = '.', name) => `${sign}${name}`),
    };
  }

  private lineIndex(file: TraceFile): LineIndex {
    let index = this.lineIndexes.get(file);
    if (!index) this.lineIndexes.set(file, (index = new LineIndex(file.source)));
    return index;
  }

  /** Position of an offset in the file as the programmer wrote it. Line 0 is code that a tool has put in front of the code of the file. */
  placeAt(file: TraceFile, offset: number): Place {
    let position = this.lineIndex(file).position(offset);
    const [first] = file.original?.lines ?? [];
    if (first && (position.line < first[0] || (position.line === first[0] && position.column < first[1])))
      return { file, line: 0, column: 0 };
    if (file.original) position = originalPosition(file.original.lines, position);
    const { line, column } = position;
    return { file, line: line + 1, column: column + 1 };
  }

  /** Text of a line as the programmer wrote it. */
  lineText(file: TraceFile, line: number): string {
    return (file.original?.source ?? file.source).split('\n')[line - 1] ?? '';
  }
}

/** A trace that is damaged, or that another version of howcome has written. */
export class UnreadableTrace extends Error {}

const damaged = (name: string): UnreadableTrace => new UnreadableTrace(`${name} is damaged or was cut off`);

const decoder = new TextDecoder();
const textAt = (data: ArrayBuffer, start: number, length: number): string =>
  decoder.decode(new Uint8Array(data, start, length));

function parsed<T>(name: string, text: string): T {
  try {
    return parse(text) as T;
  } catch {
    throw damaged(name);
  }
}

const otherVersion = (name: string): UnreadableTrace =>
  new UnreadableTrace(`${name} was written by another version of howcome`);

function readHeader(name: string, data: ArrayBuffer, isIntact: boolean): TraceHeader {
  const { byteLength } = data;
  const magic = byteLength > 24 ? textAt(data, 0, 8) : '';
  const isTrace = magic === TRACE_MAGIC;
  if (!isTrace && /^HOWCOME\d$/.test(magic)) throw otherVersion(name);
  const start = isTrace ? new DataView(data).getFloat64(byteLength - 8, true) : -1;
  if (!isInteger(start) || start < 8 || start > byteLength - 8) throw damaged(name);
  const header = parsed<TraceHeader | null>(name, textAt(data, start, byteLength - 8 - start));
  if (header?.version !== TRACE_VERSION) throw otherVersion(name);
  if (!isIntact) throw damaged(name);
  return header;
}
