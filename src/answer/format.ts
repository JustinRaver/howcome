import { isFunction } from '../instrument/scope.js';
import { SiteKind } from '../instrument/sites.js';
import { EventKind, ObjectKind, Tag } from '../trace/kinds.js';
import type { EncodedValue } from '../trace/read.js';
import { MOST_OF_NAME, shorten } from './facts.js';
import type { Graph } from './graph.js';
import type { ObjectState, Slot } from './objects.js';

export const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

const counted = (count: number, name: string): string => `${count} ${name}${count === 1 ? '' : 's'}`;

/** Prints recorded values the way they would be written in source code, short enough for one line. */
export class Formatter {
  constructor(private readonly graph: Graph) {}

  /** `moment` is the event at which objects are shown: later changes are left out. */
  value(value: EncodedValue | undefined, moment: number, most = 60, depth = 0): string {
    const { trace } = this.graph;
    if (!value) return 'a value that was not kept';
    switch (value.tag) {
      case Tag.Undefined:
        return 'undefined';
      case Tag.Null:
        return 'null';
      case Tag.False:
        return 'false';
      case Tag.True:
        return 'true';
      case Tag.Number:
        return Object.is(value.payload, -0) ? '-0' : String(value.payload);
      case Tag.String:
        return shorten(JSON.stringify(trace.strings[value.payload]!), most);
      case Tag.Symbol:
        return `Symbol(${shorten(trace.strings[value.payload]!, most)})`;
      case Tag.BigInt:
        return `${shorten(trace.strings[value.payload]!, most)}n`;
      case Tag.Open:
        return 'nothing, because it threw';
      case Tag.Getter:
        return '[Getter]';
      case Tag.Object:
        return this.object(value.payload, moment, most, depth);
    }
  }

  /** The value of an origin. */
  origin(id: number, moment: number, most = 60): string {
    if (id === 0) return '?';
    const { trace } = this.graph;
    const value = trace.value(id);
    // The value of a call is there when it ends; before that, only an object that is being made can be used.
    const isUsed = moment > id && id > 0;
    if (value || id > 0)
      return this.value(value, isUsed ? moment : Math.max(trace.momentOf(id), moment), most);
    const file = trace.fileOfSite(-id);
    const site = trace.site(-id);
    if (!file || !site) return '?';
    const name = trace.extra(id).t;
    return name && site[0] !== SiteKind.Global
      ? `${site[0] === SiteKind.Class ? 'class' : 'function'} ${name}`
      : shorten(oneLine(file.source.slice(site[1], site[2])), Math.min(most, 24));
  }

  private object(id: number, moment: number, most: number, depth: number): string {
    const state = this.graph.objects.stateAt(id, moment);
    const inner = Math.max(12, Math.floor(most / 2));
    const slot = (one: Slot | null | undefined): string => {
      if (one === null) return 'empty';
      if (!one?.value) return one && one.origin < 0 ? this.origin(one.origin, moment, inner) : '?';
      return this.value(one.value, moment, inner, depth + 1);
    };
    const visible = this.graph.objects.visible(id, state.named, moment);
    switch (state.kind) {
      case ObjectKind.Function:
        return state.className || 'a function';
      case ObjectKind.Date: {
        const time = state.named.get('time')?.value?.payload;
        if (time === undefined) return 'a Date';
        return Number.isNaN(time) ? 'Invalid Date' : `Date ${new Date(time).toISOString()}`;
      }
      case ObjectKind.RegExp:
        return shorten(this.graph.trace.stringOf(state.named.get('source')?.value) ?? 'a RegExp', most);
      case ObjectKind.Error: {
        const message = this.graph.trace.stringOf(state.named.get('message')?.value);
        const name = state.className || 'Error';
        return message === null ? name : shorten(`${name}: ${message}`, most);
      }
      case ObjectKind.Promise:
        return 'a Promise';
      case ObjectKind.Proxy:
        return 'a Proxy';
      case ObjectKind.Environment:
        return 'process.env';
      case ObjectKind.Module:
        return 'the exports of a module';
      case ObjectKind.Array:
        return this.array(state, slot, most, depth);
      default:
        return this.stepper(id, state) ?? this.namedObject(state, visible, slot, most, depth);
    }
  }

  /** Generators and iterators have nothing inside that can be seen. */
  private stepper(id: number, { kind, className, isKnown, size, named }: ObjectState): string | null {
    if (kind !== ObjectKind.Object || !isKnown || size > 0 || named.size > 0) return null;
    if (className === '') return this.generators().get(id) ?? null;
    return / Iterator$/.test(className) ? `${/^[AEIOU]/.test(className) ? 'an' : 'a'} ${className}` : null;
  }

  /** Whether an object gives its elements only once. */
  isIterator(id: number): boolean {
    if (this.generators().has(id)) return true;
    return / Iterator$/.test(this.graph.objects.stateAt(id, this.graph.trace.end).className);
  }

  private known: Map<number, string> | null = null;
  /** What the calls of recorded generator functions gave. */
  private generators(): Map<number, string> {
    if (this.known) return this.known;
    this.known = new Map();
    const { trace } = this.graph;
    for (let id = trace.first; id < trace.end; id++) {
      const value = trace.kind(id) === EventKind.Call ? trace.value(id) : undefined;
      if (value?.tag !== Tag.Object || trace.a(id) >= 0) continue;
      const node = this.graph.node(trace.a(id));
      if (node && isFunction(node) && node.generator)
        this.known.set(value.payload, node.async ? 'an async generator' : 'a generator');
    }
    return this.known;
  }

  private array(
    state: ObjectState,
    slot: (one: Slot | null | undefined) => string,
    most: number,
    depth: number,
  ): string {
    const prefix = state.className && state.className !== 'Array' ? `${state.className} ` : '';
    if (Number.isNaN(state.size)) return `${prefix}[…]`;
    if (depth > 1 || !state.isKnown) return `${prefix}[${counted(state.size, 'element')}]`;
    return prefix + this.list('[', ']', state.size, (i) => slot(state.elements.at(i)), state.size, most);
  }

  private namedObject(
    state: ObjectState,
    visible: Map<string, Slot>,
    slot: (one: Slot) => string,
    most: number,
    depth: number,
  ): string {
    const prefix = state.className && state.className !== 'Object' ? `${state.className} ` : '';
    if (depth > 1 || !state.isKnown) return `${prefix}{…}`;
    if (state.kind === ObjectKind.Map || state.kind === ObjectKind.Set) {
      const entry = (i: number): string => {
        const one = state.entries[i]!;
        const key = slot({ value: one.key, origin: 0 });
        return state.kind === ObjectKind.Set ? key : `${key} → ${slot(one)}`;
      };
      return prefix + this.list('{', '}', state.entries.length, entry, state.size, most);
    }
    const entries = [...visible];
    const size = Math.max(state.size - (state.named.size - visible.size), entries.length);
    const entry = (i: number): string => {
      const [key, one] = entries[i]!;
      return `${/^[\w$#]+$/.test(key) ? shorten(key, MOST_OF_NAME) : shorten(JSON.stringify(key), MOST_OF_NAME)}: ${slot(one)}`;
    };
    return prefix + this.list('{', '}', entries.length, entry, size, most);
  }

  private list(
    open: string,
    close: string,
    count: number,
    item: (i: number) => string,
    size: number,
    most: number,
  ): string {
    const parts: string[] = [];
    let length = 0;
    for (let i = 0; i < count; i++) {
      const text = item(i);
      if (i > 0 && length + text.length > most) {
        parts.push(`… ${Math.max(size, count) - i} more`);
        break;
      }
      parts.push(text);
      length += text.length + 2;
    }
    if (parts.length === 0) return open + close;
    const space = open === '{' ? ' ' : '';
    return open + space + parts.join(', ') + space + close;
  }
}

const plain = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, '');
/** Longer names are made by programs, such as the keys of a cache, and nobody mistypes them. */
const LONGEST_TYPED = 60;
/** So many edits make a word another one. */
const farFrom = (wanted: string): number =>
  Math.max(1, Math.floor(Math.min(wanted.length, LONGEST_TYPED) / 3)) + 1;

/** The most similar name, when one is close enough to be meant. */
export function nearest(wanted: string, names: Iterable<string>): string | null {
  let best: string | null = null;
  let least = farFrom(wanted);
  for (const name of names) {
    const distance = isPlainSame(wanted, name) ? 0 : editDistance(wanted, name, least, lowerAt);
    if (distance < least) {
      least = distance;
      best = name;
    }
    if (least === 0) break;
  }
  return best;
}

/** Whether `nearest` would find a name. */
export function hasNear(wanted: string, names: Iterable<string>): boolean {
  const far = farFrom(wanted);
  for (const name of names)
    if (editDistance(wanted, name, far, lowerAt) < far || isPlainSame(wanted, name)) return true;
  return false;
}

/** Whether two names differ only in upper and lower case, or in one letter when they are not too short for that. */
export const areNearlySame = (a: string, b: string): boolean =>
  a.toLowerCase() === b.toLowerCase() ||
  (Math.min(a.length, b.length) > 2 && editDistance(a, b, 2, codeAt) < 2);

/** The code of a character, or -1 for one that is neither a letter nor a digit of ASCII. */
function plainAt(name: string, at: number): number {
  const code = lowerAt(name, at);
  return (code >= 97 && code <= 122) || (code >= 48 && code <= 57) ? code : -1;
}

/**
 * Whether two names have the same letters and digits. Most names differ in one of the first, and then nothing else of
 * them is looked at: a program can ask an object with very many long names very often.
 */
function isPlainSame(a: string, b: string): boolean {
  for (let i = 0, j = 0; ; i++, j++) {
    while (i < a.length && plainAt(a, i) < 0) if (a.charCodeAt(i++) > 127) return plain(a) === plain(b);
    while (j < b.length && plainAt(b, j) < 0) if (b.charCodeAt(j++) > 127) return plain(a) === plain(b);
    if (i >= a.length || j >= b.length) return i >= a.length && j >= b.length;
    if (plainAt(a, i) !== plainAt(b, j)) return false;
  }
}

type CodeAt = (name: string, at: number) => number;
const codeAt: CodeAt = (name, at) => name.charCodeAt(at);
/** Without a difference between upper and lower case. */
const lowerAt: CodeAt = (name, at) => {
  const code = name.charCodeAt(at);
  if (code >= 65 && code <= 90) return code + 32;
  return code > 127 ? name[at]!.toLowerCase().charCodeAt(0) : code;
};

/**
 * Edits between two words, where swapping two neighbours counts as one; `limit` when there are as many or more. Of long
 * names only a short piece may differ, because the work grows with the product of the lengths of what differs.
 */
function editDistance(a: string, b: string, limit: number, at: CodeAt): number {
  if (Math.abs(a.length - b.length) >= limit) return limit;
  // What is the same at both ends needs no edits.
  let start = 0;
  let end = 0;
  const shorter = Math.min(a.length, b.length);
  while (start < shorter && at(a, start) === at(b, start)) start++;
  while (end < shorter - start && at(a, a.length - 1 - end) === at(b, b.length - 1 - end)) end++;
  const [rows, columns] = [a.length - start - end, b.length - start - end];
  if (rows === 0 || columns === 0) return Math.min(rows + columns, limit);
  if (limit <= 1 || Math.max(rows, columns) > LONGEST_TYPED) return limit;
  let before: number[] = [];
  let above = Array.from({ length: columns + 1 }, (_, i) => i);
  for (let i = 1; i <= rows; i++) {
    const row = [i];
    let least = i;
    const [own, last] = [at(a, start + i - 1), at(a, start + i - 2)];
    for (let j = 1; j <= columns; j++) {
      const other = at(b, start + j - 1);
      const change = above[j - 1]! + (own === other ? 0 : 1);
      let edits = Math.min(change, above[j]! + 1, row[j - 1]! + 1);
      if (i > 1 && j > 1 && own === at(b, start + j - 2) && last === other)
        edits = Math.min(edits, before[j - 2]! + 1);
      row.push(edits);
      least = Math.min(least, edits);
    }
    // No later row can have less, except by a swap with the row before.
    if (least >= limit && Math.min(...above) >= limit) return limit;
    before = above;
    above = row;
  }
  return Math.min(above[columns]!, limit);
}
