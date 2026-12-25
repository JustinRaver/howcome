import { CHUNK_SIZE, type IntegerPool, type Log } from '../runtime/log.js';
import type { Heap } from '../runtime/heap.js';
import {
  EVENT_COLUMNS,
  HEAP_COLUMNS,
  type SectionName,
  TRACE_MAGIC,
  TRACE_VERSION,
  type TraceHeader,
} from './format.js';

const { stringify } = JSON;
const { floor } = Math;

type Column = Uint8Array | Int32Array | Uint32Array | Float64Array;
/** What the columns have one value for, when it is not the descriptions. */
const COUNTED_BY: Partial<Record<(typeof HEAP_COLUMNS)[number], 'properties' | 'results'>> = {
  keys: 'properties',
  tags: 'properties',
  values: 'properties',
  calls: 'results',
  ends: 'results',
};
const bytes = (column: Column): Uint8Array =>
  new Uint8Array(column.buffer, column.byteOffset, column.byteLength);

function* eventColumn(log: Log, name: (typeof EVENT_COLUMNS)[number]): Generator<Uint8Array> {
  const { nextId, firstId, chunks } = log;
  const firstChunk = floor(firstId / CHUNK_SIZE);
  const lastChunk = floor((nextId - 1) / CHUNK_SIZE);
  for (let number = firstChunk; number <= lastChunk; number++) {
    const column = chunks[number % chunks.length]![name];
    const from = number === firstChunk ? firstId % CHUNK_SIZE : 0;
    const to = number === lastChunk ? ((nextId - 1) % CHUNK_SIZE) + 1 : CHUNK_SIZE;
    yield bytes(column.subarray(from, to));
  }
}

function* poolBlocks(pool: IntegerPool): Generator<Uint8Array> {
  for (let i = 0; i < pool.blocks.length; i++) {
    const block = pool.blocks[i];
    if (block) yield bytes(block.subarray(0, (pool.starts[i + 1] ?? pool.length) - pool.starts[i]!));
  }
}

/** Hands out everything that was recorded, part by part. The columns are plain binary data, the header is JSON. */
export function writeTrace(
  write: (data: Uint8Array) => void,
  log: Log,
  heap: Heap,
  header: Omit<TraceHeader, 'version' | 'firstEvent' | 'nextEvent' | 'poolStart' | 'sections'>,
): void {
  const encoder = new TextEncoder();
  let offset = 0;
  const add = (data: Uint8Array): void => {
    write(data);
    offset += data.length;
  };
  const sections: TraceHeader['sections'] = [];
  const section = (name: SectionName, parts: Iterable<Uint8Array>): void => {
    // Typed arrays can only be read from positions that are a multiple of 8.
    add(new Uint8Array((8 - (offset % 8)) % 8));
    const start = offset;
    for (const part of parts) add(part);
    sections.push({ name, offset: start, length: offset - start });
  };
  add(encoder.encode(TRACE_MAGIC));
  for (const name of EVENT_COLUMNS) section(name, eventColumn(log, name));
  for (const name of HEAP_COLUMNS) {
    const count = COUNTED_BY[name] ? heap[COUNTED_BY[name]] : heap.descriptions + 1;
    section(`heap.${name}`, [bytes(heap[name].data.subarray(0, count))]);
  }
  section('pool', poolBlocks(log.pool));
  section('strings', [encoder.encode(stringify(log.strings))]);
  const firstKept = log.pool.blocks.findIndex((block) => block !== null);
  const complete: TraceHeader = {
    version: TRACE_VERSION,
    ...header,
    firstEvent: log.firstId,
    nextEvent: log.nextId,
    poolStart: log.pool.starts[firstKept] ?? 0,
    sections,
  };
  const start = offset;
  add(encoder.encode(stringify(complete)));
  const tail = new DataView(new ArrayBuffer(8));
  tail.setFloat64(0, start, true);
  add(new Uint8Array(tail.buffer));
}
