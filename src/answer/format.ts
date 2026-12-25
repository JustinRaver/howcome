import { SiteKind } from '../instrument/sites.js';
import { ObjectKind, Tag } from '../trace/kinds.js';
import type { EncodedValue } from '../trace/read.js';
import type { Graph } from './graph.js';
import type { ObjectState, Slot } from './objects.js';

export const shorten = (text: string, most: number): string =>
  text.length > most ? `${text.slice(0, Math.max(1, most - 1))}…` : text;

export const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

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
      case Tag.Symbol: {
        // Regular expressions in the source are stored in the same way as symbols.
        const text = trace.strings[value.payload]!;
        return text.startsWith('/') ? text : `Symbol(${text})`;
      }
      case Tag.BigInt:
        return `${trace.strings[value.payload]!}n`;
      case Tag.Open:
        return 'nothing, because it threw';
      case Tag.Object:
        return this.object(value.payload, moment, most, depth);
    }
  }

  /** The value of an origin. */
  origin(id: number, moment: number, most = 60): string {
    if (id === 0) return '?';
    const { trace } = this.graph;
    const value = trace.value(id);
    if (value || id > 0) return this.value(value, Math.max(id, moment), most);
    const file = trace.fileOfSite(-id);
    const site = trace.site(-id);
    if (!file || !site) return '?';
    return trace.extra(id).t && site[0] !== SiteKind.Global
      ? `function ${trace.extra(id).t}`
      : shorten(oneLine(file.source.slice(site[1], site[2])), Math.min(most, 24));
  }

  private object(id: number, moment: number, most: number, depth: number): string {
    const state = this.graph.objects.stateAt(id, moment);
    const slot = (one: Slot | undefined): string =>
      one ? this.value(one.value, moment, Math.max(12, Math.floor(most / 2)), depth + 1) : 'empty';
    switch (state.kind) {
      case ObjectKind.Function:
        return state.className ? `function ${state.className}` : 'a function';
      case ObjectKind.Date: {
        const time = state.named.get('time')?.value.payload ?? NaN;
        return Number.isNaN(time) ? 'Invalid Date' : `Date ${new Date(time).toISOString()}`;
      }
      case ObjectKind.RegExp:
        return this.graph.trace.strings[state.named.get('source')?.value.payload ?? 0] ?? 'a RegExp';
      case ObjectKind.Error: {
        const message = this.graph.trace.stringOf(state.named.get('message')?.value);
        return shorten(`${state.className || 'Error'}: ${message ?? ''}`, most);
      }
      case ObjectKind.Promise:
        return 'a Promise';
      case ObjectKind.Proxy:
        return 'a Proxy';
      case ObjectKind.Array:
        if (depth > 1) return `[${state.size} elements]`;
        return this.list('[', ']', state.elements.length, (i) => slot(state.elements[i]), state.size, most);
      default:
        return this.namedObject(state, slot, most, depth);
    }
  }

  private namedObject(state: ObjectState, slot: (one: Slot) => string, most: number, depth: number): string {
    const prefix = state.className && state.className !== 'Object' ? `${state.className} ` : '';
    if (depth > 1) return `${prefix}{…}`;
    const entries = [...state.named];
    const separator = state.kind === ObjectKind.Map ? ' → ' : ': ';
    const entry = (i: number): string => {
      const [key, one] = entries[i]!;
      if (state.kind === ObjectKind.Set) return slot(one);
      const shown =
        separator === ' → ' ? JSON.stringify(key) : /^[\w$#]+$/.test(key) ? key : JSON.stringify(key);
      return shown + separator + slot(one);
    };
    return prefix + this.list('{', '}', entries.length, entry, state.size, most);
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
    if (parts.length === 0) return size > 0 ? `${open}${size} items${close}` : open + close;
    const space = open === '{' ? ' ' : '';
    return open + space + parts.join(', ') + space + close;
  }
}

/** The most similar name, when one is close enough to be meant. */
export function nearest(wanted: string, names: Iterable<string>): string | null {
  let best: string | null = null;
  let least = Math.max(1, Math.floor(wanted.length / 3)) + 1;
  for (const name of names) {
    const same =
      name.toLowerCase().replace(/[^a-z0-9]/g, '') === wanted.toLowerCase().replace(/[^a-z0-9]/g, '');
    const distance = same ? 0 : editDistance(wanted.toLowerCase(), name.toLowerCase(), least);
    if (distance < least) {
      least = distance;
      best = name;
    }
  }
  return best;
}

/** Edits between two words, where swapping two neighbours counts as one. */
function editDistance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) >= limit) return limit;
  const rows: number[][] = [Array.from({ length: b.length + 1 }, (_, i) => i)];
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const change = rows[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1);
      let least = Math.min(change, rows[i - 1]![j]! + 1, row[j - 1]! + 1);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        least = Math.min(least, rows[i - 2]![j - 2]! + 1);
      row.push(least);
    }
    rows.push(row);
  }
  return rows[a.length]![b.length]!;
}
