import { SiteKind } from '../instrument/sites.js';
import { EventKind, Tag } from '../trace/kinds.js';
import type { EncodedValue } from '../trace/read.js';
import type { Graph } from './graph.js';

/**
 * The part of a text that is asked about, from `start` up to `end`. It is empty when text is missing at that place.
 */
export interface Focus {
  start: number;
  end: number;
}

/** One of the values that a text was put together from. */
export interface Part {
  origin: number;
  focus: Focus;
}

/** Where two texts differ, as a part of each. Null when they are equal. */
export function difference(a: string, b: string): [Focus, Focus] | null {
  if (a === b) return null;
  const shorter = Math.min(a.length, b.length);
  let start = 0;
  while (start < shorter && a[start] === b[start]) start++;
  let same = 0;
  while (same < shorter - start && a[a.length - 1 - same] === b[b.length - 1 - same]) same++;
  return [
    { start, end: a.length - same },
    { start, end: b.length - same },
  ];
}

/** A value and the text that it became inside a longer one. */
interface Piece {
  origin: number;
  text: string;
}

/**
 * Follows a part of a text to the values that it was made of: through concatenations, templates, `join`, `slice`
 * and the like. Null when the event does something else, or when the pieces do not give exactly the recorded result.
 */
export function partsOf(graph: Graph, id: number, focus: Focus): Part[] | null {
  const { trace } = graph;
  if (id <= 0 || !trace.has(id)) return null;
  const text = trace.stringOf(trace.value(id));
  if (text === null) return null;
  switch (trace.kind(id)) {
    case EventKind.Operation: {
      const operator = trace.extra(id).t;
      if (operator !== '+' && operator !== '+=') return null;
      return within([pieceOf(graph, trace.a(id)), pieceOf(graph, trace.b(id))], text, focus);
    }
    case EventKind.Text:
      return within(templatePieces(graph, id), text, focus);
    case EventKind.NativeCall:
      return trace.b(id) ? null : fromBuiltin(graph, id, text, focus);
    default:
      return null;
  }
}

function pieceOf(graph: Graph, origin: number): Piece {
  return { origin, text: textOf(graph, graph.trace.value(origin)) };
}

/** What a primitive value becomes in a text. For others the comparison with the result fails, as it should. */
function textOf(graph: Graph, value: EncodedValue | undefined): string {
  switch (value?.tag) {
    case Tag.String:
      return graph.trace.stringOf(value)!;
    case Tag.Number:
      return String(value.payload);
    case Tag.Undefined:
      return 'undefined';
    case Tag.Null:
      return 'null';
    case Tag.True:
      return 'true';
    case Tag.False:
      return 'false';
    default:
      return '';
  }
}

function templatePieces(graph: Graph, id: number): Piece[] {
  const { trace } = graph;
  const node = graph.node(id);
  if (node?.type !== 'TemplateLiteral') return [];
  return node.quasis.flatMap((quasi, i) => {
    const fixed = { origin: 0, text: quasi.value.cooked ?? '' };
    return i < node.expressions.length ? [fixed, pieceOf(graph, trace.list(trace.c(id), 1 + i))] : [fixed];
  });
}

/** The pieces that overlap the focus. An empty focus between two pieces touches both. */
function within(pieces: Piece[], whole: string, focus: Focus): Part[] | null {
  if (pieces.map((piece) => piece.text).join('') !== whole) return null;
  const parts: Part[] = [];
  let at = 0;
  for (const { origin, text } of pieces) {
    const start = Math.max(focus.start - at, 0);
    const end = Math.min(focus.end - at, text.length);
    const touches = focus.start === focus.end ? start <= end : start < end;
    if (touches && origin !== 0) parts.push({ origin, focus: { start, end } });
    at += text.length;
  }
  return parts;
}

function fromBuiltin(graph: Graph, id: number, text: string, focus: Focus): Part[] | null {
  const { trace } = graph;
  if (trace.siteKind(id) !== SiteKind.Call) return null;
  const callee = trace.extra(id).t ?? '';
  const method = /\.(\w+)$/.exec(callee)?.[1];
  const receiver = graph.receiver(id);
  const [first = 0] = graph.arguments(id);
  if (callee === 'String') return within([pieceOf(graph, first)], text, focus);
  if (method === 'join') {
    const separator = graph.arguments(id).length ? textOf(graph, trace.value(first)) : ',';
    const { elements } = graph.objects.stateAt(graph.objectId(receiver), id);
    const pieces: Piece[] = [];
    for (let i = 0; i < elements.length; i++) {
      if (i > 0) pieces.push({ origin: first, text: separator });
      const end = elements.endOfGap(i);
      if (end > i) {
        pieces.push({ origin: first, text: separator.repeat(end - i - 1) });
        i = end - 1;
        continue;
      }
      const slot = elements.at(i);
      const isEmpty = !slot || slot.value?.tag === Tag.Undefined || slot.value?.tag === Tag.Null;
      pieces.push({ origin: slot?.origin ?? 0, text: isEmpty ? '' : textOf(graph, slot.value) });
    }
    return within(pieces, text, focus);
  }
  if (method === 'concat')
    return within(
      [receiver, ...graph.arguments(id)].map((origin) => pieceOf(graph, origin)),
      text,
      focus,
    );
  const source = trace.stringOf(trace.value(receiver));
  if (source === null) return null;
  const offset = offsetIn(method, source, text, trace.value(first));
  if (offset < 0 || (/^to(Lower|Upper)Case$/.test(method!) && source.length !== text.length)) return null;
  return [{ origin: receiver, focus: { start: focus.start + offset, end: focus.end + offset } }];
}

/** Position in `source` of the text that a method cut out of it; -1 for other methods. */
function offsetIn(method: string | undefined, source: string, text: string, first?: EncodedValue): number {
  switch (method) {
    case 'toLowerCase':
    case 'toUpperCase':
    case 'toString':
    case 'trimEnd':
      return 0;
    case 'trim':
    case 'trimStart':
      return source.length - source.trimStart().length;
    case 'slice':
    case 'substring':
    case 'substr':
    case 'charAt': {
      if (first?.tag !== Tag.Number) return -1;
      const start =
        first.payload < 0 && method !== 'substring' ? source.length + first.payload : first.payload;
      return source.startsWith(text, start) ? start : -1;
    }
    default:
      return -1;
  }
}
