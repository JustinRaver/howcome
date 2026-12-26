import type { Node } from '../instrument/scope.js';
import { isPrivateKey, isSymbolKey } from '../instrument/sites.js';
import { EventKind, momentBeforeChange, ObjectKind, Tag } from '../trace/kinds.js';
import type { EncodedValue } from '../trace/read.js';
import type { Place } from './elements.js';
import { type Graph, lastBefore } from './graph.js';

/** A place in an array, or the entry of a Set or Map with this number, after the event `moment`. */
export interface Spot {
  object: number;
  position: number;
  moment: number;
}

/** How an element came to its place. */
export interface Arrival {
  /**
   * `stored`: the event wrote it there. `kept`: the event is the call of a condition that let it through.
   * `converted`: the event is the call of a function that gave it. `moved`: it only comes from somewhere else.
   * `listed`: the event wrote the property that `Object.keys` or the like has listed.
   */
  way: 'stored' | 'kept' | 'converted' | 'moved' | 'listed';
  /** 0 when the element was only moved, or when the property was there from the start. */
  event: number;
  /** Origin of the value; 0 when only the places in `from` tell it. */
  origin: number;
  /** Where the elements were that led to this one. */
  from: Spot[];
  /** The call that put the elements in another order. */
  arrangedBy?: number;
}

/** Neighbouring elements of a new array that come from neighbouring places of another list. */
export interface Piece {
  /** Position in the new array. */
  start: number;
  length: number;
  /** The first of the places that they come from. Null for a single value or an unknown list. */
  source: Spot | null;
  /** Origin of a single value. */
  origin: number;
}

/** Neighbouring elements that were moved together by the changes of an array. */
interface Moved {
  start: number;
  end: number;
  /** What to add to their positions to get those before the changes. */
  shift: number;
}

/** What a new list was made of. */
export type Layout =
  /** Those elements of a list for which a condition was true. */
  | { how: 'selection'; source: Spot; kept: number[]; rejected: number[] }
  /** One call of a function for each element. */
  | { how: 'conversion'; calls: number[]; source: Piece | null }
  /** The elements of all lists that a function gave. */
  | { how: 'parts'; calls: number[]; source: Spot; pieces: Piece[] }
  | { how: 'pieces'; pieces: Piece[] }
  | { how: 'reversal'; source: Spot }
  | { how: 'sorting'; source: Spot }
  /** The names, values or both of the properties of an object, and the events that added these. */
  | { how: 'properties'; object: number; names: string[]; addedBy: number[] }
  /** The members of a Set, or the entries of a Map, that a list has given it. */
  | { how: 'members'; source: Spot };

const MOST_NESTED = 100;
/** Insertions and removals at more places than this are not followed for elements that were not described. */
const MOST_MOVED = 300;
const COLLECTIONS = new Set<ObjectKind>([ObjectKind.Set, ObjectKind.Map]);

/** Follows the elements of arrays through the builtins that made the arrays or changed them. */
export class Lineage {
  constructor(private readonly graph: Graph) {}

  // Which event made an object

  private makers: Map<number, number> | null = null;
  /** The event that made an object, when it was a literal or a call of code that is not recorded; otherwise 0. */
  makerOf(object: number): number {
    if (!this.makers) {
      this.makers = new Map();
      const { trace } = this.graph;
      for (let id = trace.first; id < trace.end; id++) {
        const kind = trace.kind(id);
        if (kind !== EventKind.Create && (kind !== EventKind.NativeCall || trace.b(id) !== 0)) continue;
        const value = trace.value(id);
        if (value?.tag === Tag.Object && !this.makers.has(value.payload)) this.makers.set(value.payload, id);
      }
    }
    return this.makers.get(object) ?? 0;
  }

  // What stands where

  /** What stands at a place. Descriptions keep only the first elements, but the calls that made the others are there. */
  at(spot: Spot): Place {
    const { objects } = this.graph;
    for (let { object, position, moment } = spot, steps = 0; steps < MOST_NESTED; steps++) {
      const state = objects.stateAt(object, moment);
      if (state.kind !== ObjectKind.Array) return state.entries[position];
      const place = state.elements.at(position);
      if (place !== undefined || position >= state.size) return place;
      const made = this.madeAt(object, position, moment);
      const { origin, from } = this.fromMaker(object, made, undefined) ?? { origin: 0, from: [] };
      if (origin !== 0) return { origin, value: this.graph.trace.value(origin) };
      if (!from[0]) return undefined;
      ({ object, position, moment } = from[0]);
    }
    return undefined;
  }

  /**
   * The position that an element had when its array was made; -1 when it is not known. Only for an element that
   * nothing is known about: no change has put it there, but changes at other places can have moved it.
   */
  private madeAt(object: number, position: number, moment: number): number {
    let moves = this.moves.get(object);
    if (moves?.moment !== moment) {
      moves = { moment, stretches: this.movesOf(object, moment) };
      this.moves.set(object, moves);
    }
    const stretch = moves.stretches.find(({ end }) => position < end);
    return stretch && position >= stretch.start ? position + stretch.shift : -1;
  }

  private readonly moves = new Map<number, { moment: number; stretches: Moved[] }>();
  /** Where the elements that are there since an array was made came from. */
  private movesOf(object: number, moment: number): Moved[] {
    const { trace, objects } = this.graph;
    if (objects.isDescribedAgain(object, moment)) return [];
    const changes = objects.changesOf(object);
    const found: Moved[] = [{ start: 0, end: objects.stateAt(object, moment).size, shift: 0 }];
    /** Index of the first stretch that was at a position or behind it at that time. */
    const cutAt = (position: number): number => {
      const index = found.findIndex(({ end, shift }) => end + shift > position);
      if (index < 0) return found.length;
      const { start, end, shift } = found[index]!;
      if (start + shift >= position) return index;
      const middle = position - shift;
      found.splice(index, 1, { start, end: middle, shift }, { start: middle, end, shift });
      return index + 1;
    };
    for (let i = lastBefore(changes, moment + 1); i >= 0 && found.length > 0; i--) {
      const kind = trace.kind(changes[i]!);
      if (kind === EventKind.Refill || found.length > MOST_MOVED) return [];
      if (kind !== EventKind.Splice) continue;
      const { start, removed, added } = this.spliceAt(changes[i]!);
      const first = cutAt(start);
      found.splice(first, cutAt(start + added) - first);
      for (let k = first; k < found.length; k++) found[k]!.shift += removed - added;
    }
    return found;
  }

  /** Origin of the value at a place; 0 when it is not known. */
  originAt(spot: Spot): number {
    for (let at: Spot | undefined = spot, steps = 0; at && steps < MOST_NESTED; steps++) {
      const origin = this.at(at)?.origin;
      if (origin) return origin;
      const arrival = this.arrival(at);
      if (arrival?.origin) return arrival.origin;
      at = arrival?.from[0];
    }
    return 0;
  }

  /** The place in a list that a loop, a callback or `list[i]` has taken an element from; null for everything else. */
  spotOf(id: number): Spot | null {
    const { graph } = this;
    const { trace, objects } = graph;
    const at = trace.c(id);
    switch (trace.kind(id)) {
      case EventKind.Item:
        return { object: graph.objectId(trace.a(id)), position: at, moment: id };
      case EventKind.ReadComputed: {
        const [object, key] = [trace.list(at, 0), objects.keyText(trace.list(at, 1))];
        const isElement = objects.kindOf(object) === ObjectKind.Array && /^\d+$/.test(key);
        return isElement ? { object, position: Number(key), moment: id } : null;
      }
      case EventKind.Param: {
        const call = trace.b(id);
        if (!trace.has(call) || !graph.isCallback(call)) return null;
        const caller = trace.decision(call);
        // `reduce` gives the sum first.
        const isElement = at === (/reduce(Right)?$/.test(trace.extra(caller).t ?? '') ? 1 : 0);
        const position = isElement ? graph.element(call) : null;
        if (position === null) return null;
        return { object: graph.objectId(graph.receiver(caller)), position, moment: call };
      }
      default:
        return null;
    }
  }

  /** How an element came to its place; null when that is not certain. */
  arrival(spot: Spot): Arrival | null {
    const { objects } = this.graph;
    const isArray = objects.kindOf(spot.object) === ObjectKind.Array;
    // `list[5]` can also ask for an element behind the end.
    if (isArray && spot.position >= objects.stateAt(spot.object, spot.moment).size) return null;
    const value = this.at(spot)?.value;
    const arrival = isArray ? this.arrivalInArray(spot, value) : this.arrivalInCollection(spot);
    if (!arrival) return null;
    const { trace } = this.graph;
    const { way, event, origin, from } = arrival;
    // The positions are calculated, and the recorded values have to agree.
    if (
      way === 'stored' ? !this.fits(trace.value(origin || event), value) : !this.isFrom(from[0], value, way)
    )
      return null;
    return arrival;
  }

  private fits(known: EncodedValue | undefined, value: EncodedValue | undefined): boolean {
    return !known || !value || this.graph.objects.isSame(known, value);
  }

  private isFrom(spot: Spot | undefined, value: EncodedValue | undefined, way: Arrival['way']): boolean {
    if (!spot || way === 'converted' || way === 'listed') return true;
    const { objects } = this.graph;
    if (this.fits(this.at(spot)?.value, value)) return true;
    // The elements that a Map gives are its keys, its values or new pairs of both.
    if (objects.kindOf(spot.object) !== ObjectKind.Map) return false;
    const entry = objects.stateAt(spot.object, spot.moment).entries[spot.position];
    return (
      this.fits(entry?.key, value) || (value?.tag === Tag.Object && this.isPairOf(value.payload, entry!.key))
    );
  }

  private isPairOf(pair: number, key: EncodedValue | undefined): boolean {
    const { objects, trace } = this.graph;
    if (objects.kindOf(pair) !== ObjectKind.Array) return false;
    return objects.isSame(objects.stateAt(pair, trace.end).elements.at(0)?.value, key);
  }

  private arrivalInArray(spot: Spot, value: EncodedValue | undefined): Arrival | null {
    const { trace, objects } = this.graph;
    const { object, moment } = spot;
    const changes = objects.changesOf(object);
    let { position } = spot;
    for (let i = lastBefore(changes, moment + 1); i >= 0; i--) {
      const change = changes[i]!;
      const at = trace.c(change);
      switch (trace.kind(change)) {
        case EventKind.Splice: {
          const { start, removed, added } = this.spliceAt(change);
          if (position < start) break;
          if (position < start + added)
            return { way: 'stored', event: change, origin: trace.list(at, 4 + position - start), from: [] };
          position += removed - added;
          break;
        }
        case EventKind.Refill:
          return this.arrivalByRefill(change, object, position, value);
        case EventKind.Write:
        case EventKind.Foreign:
          if (this.positionOf(trace.list(at, 1)) !== position) break;
          return { way: 'stored', event: change, origin: change, from: [] };
        case EventKind.Delete:
          if (this.positionOf(trace.list(at, 1)) === position) return null;
      }
    }
    return this.fromMaker(object, position, value);
  }

  /** Where a change replaced which elements. */
  spliceAt(change: number): { start: number; removed: number; added: number } {
    const { trace } = this.graph;
    const at = trace.c(change);
    return { start: trace.list(at, 1) >>> 0, removed: trace.list(at, 2) >>> 0, added: trace.list(at, 3) };
  }

  /** The position that the key of a change stands for; -1 for a name. */
  private positionOf(key: number): number {
    if (key < 0) return -key - 1;
    const text = this.graph.objects.keyText(key);
    return /^\d+$/.test(text) ? Number(text) : -1;
  }

  /** The elements were put in another order, or some of them were replaced. */
  private arrivalByRefill(
    change: number,
    object: number,
    position: number,
    value: EncodedValue | undefined,
  ): Arrival | null {
    const { trace } = this.graph;
    const origin = trace.list(trace.c(change), 2 + position);
    const call = trace.decision(change);
    const method = this.graph.builtin(call);
    const moment = momentBeforeChange(change);
    const { size } = this.graph.objects.stateAt(object, moment);
    // A hole that came later, with an element behind the end of the list.
    if (position >= size) return null;
    if (method === 'reverse') {
      const from = { object, position: size - 1 - position, moment };
      return { way: 'moved', event: 0, origin, from: [from], arrangedBy: call };
    }
    if (method === 'sort') return this.reordered({ object, position: 0, moment }, value, origin, call);
    return method === 'fill' ? { way: 'stored', event: change, origin, from: [] } : null;
  }

  /** Finds an element in the list that it comes from, when it is there only once. */
  private reordered(
    source: Spot,
    value: EncodedValue | undefined,
    origin: number,
    arrangedBy: number,
  ): Arrival | null {
    const { objects } = this.graph;
    const { size } = objects.stateAt(source.object, source.moment);
    let found = -1;
    for (let position = 0; position < size; position++) {
      const place = this.at({ ...source, position });
      if (!place || !objects.isSame(place.value, value)) continue;
      if (origin !== 0 && this.originAt({ ...source, position }) === origin) {
        found = position;
        break;
      }
      found = found === -1 ? position : -2;
    }
    const from = [{ ...source, position: found }];
    return found < 0 ? null : { way: 'moved', event: 0, origin, from, arrangedBy };
  }

  private arrivalInCollection(spot: Spot): Arrival | null {
    const { trace, objects } = this.graph;
    const { object, position, moment } = spot;
    const entry = objects.stateAt(object, moment).entries[position];
    if (!entry) return null;
    // A Map can have got another value for the same key later.
    const added = this.lastAdded(object, moment, (key) => objects.isSame(trace.value(key), entry.key));
    if (added) return { way: 'stored', event: added, origin: added, from: [] };
    const layout = this.layout(object);
    if (layout?.how !== 'members') return null;
    const { source } = layout;
    const { size } = objects.stateAt(source.object, source.moment);
    for (let i = 0; i < size; i++) {
      const from = { ...source, position: i };
      const value = this.at(from)?.value;
      const isIt =
        objects.isSame(value, entry.key) ||
        (value?.tag === Tag.Object && this.isPairOf(value.payload, entry.key));
      if (isIt) return { way: 'moved', event: 0, origin: entry.origin, from: [from] };
    }
    return null;
  }

  /** The event that added an entry or a property; 0 when it was there from the start. */
  private lastAdded(object: number, moment: number, isIt: (key: number) => boolean): number {
    const { trace, objects } = this.graph;
    const changes = objects.changesOf(object);
    let added = 0;
    for (let i = lastBefore(changes, moment + 1); i >= 0; i--) {
      const change = changes[i]!;
      const kind = trace.kind(change);
      if (kind === EventKind.Refill) break;
      if (kind !== EventKind.EntryWrite && kind !== EventKind.Delete) continue;
      if (!isIt(trace.list(trace.c(change), 2))) continue;
      if (kind === EventKind.Delete) break;
      added = change;
    }
    return added;
  }

  // What an array was made of

  private fromMaker(object: number, position: number, value: EncodedValue | undefined): Arrival | null {
    const layout = this.layout(object);
    switch (layout?.how) {
      case 'selection': {
        const event = layout.kept[position];
        const element = event === undefined ? null : this.graph.element(event);
        if (event === undefined || element === null) return null;
        const from = { ...layout.source, position: element, moment: event };
        return { way: 'kept', event, origin: this.graph.arguments(event)[0] ?? 0, from: [from] };
      }
      case 'conversion': {
        const event = layout.calls[position];
        if (event === undefined) return null;
        const from = layout.source && spotIn(layout.source, position);
        return { way: 'converted', event, origin: event, from: from ? [from] : [] };
      }
      case 'parts': {
        const index = pieceAround(layout.pieces, position);
        const piece = layout.pieces[index];
        const event = layout.calls[index];
        if (!piece || event === undefined) return null;
        const outer = { ...layout.source, position: this.graph.element(event) ?? index, moment: event };
        const inner = spotIn(piece, position);
        const origin = inner ? 0 : event;
        return { way: 'converted', event, origin, from: inner ? [inner, outer] : [outer] };
      }
      case 'pieces': {
        const piece = layout.pieces[pieceAround(layout.pieces, position)];
        const spot = piece && spotIn(piece, position);
        if (spot) return { way: 'moved', event: 0, origin: 0, from: [spot] };
        return piece?.origin ? this.fromValue(piece.origin, this.makerOf(object)) : null;
      }
      case 'reversal': {
        const { size } = this.graph.objects.stateAt(layout.source.object, layout.source.moment);
        const from = { ...layout.source, position: size - 1 - position };
        return { way: 'moved', event: 0, origin: 0, from: [from], arrangedBy: this.makerOf(object) };
      }
      case 'sorting':
        return value ? this.reordered(layout.source, value, 0, this.makerOf(object)) : null;
      case 'properties':
        return { way: 'listed', event: layout.addedBy[position]!, origin: 0, from: [] };
      default:
        return null;
    }
  }

  /** A single value in a literal or a call: a generator gave it, or the source says that it is there. */
  private fromValue(origin: number, maker: number): Arrival {
    const { trace } = this.graph;
    const given =
      origin > 0 && trace.has(origin) && trace.kind(origin) === EventKind.Item ? trace.b(origin) : 0;
    const isYielded = given > 0 && trace.has(given) && trace.kind(given) === EventKind.Yield;
    return { way: 'stored', event: isYielded ? given : maker, origin, from: [] };
  }

  /** For each property of an object the event before `moment` that added it; 0 when it was there from the start. */
  private additions(object: number, names: string[], moment: number): number[] {
    const { trace, objects } = this.graph;
    const added = new Map<string, number>();
    const maker = this.makerOf(object);
    if (maker) for (const name of objects.stateAt(object, maker).named.keys()) added.set(name, 0);
    for (const change of objects.changesOf(object)) {
      if (change >= moment) break;
      const kind = trace.kind(change);
      if (kind !== EventKind.Write && kind !== EventKind.Delete && kind !== EventKind.Foreign) continue;
      const name = objects.keyText(trace.list(trace.c(change), 1));
      if (kind === EventKind.Delete) added.delete(name);
      else if (!added.has(name)) added.set(name, change);
    }
    return names.map((name) => added.get(name) ?? 0);
  }

  private readonly layouts = new Map<number, Layout | null>();
  /** What the call or the literal that made a list has put into it; null when that is not known. */
  layout(object: number): Layout | null {
    let layout = this.layouts.get(object);
    if (layout === undefined) {
      const { trace } = this.graph;
      const maker = this.makerOf(object);
      const isLiteral = maker > 0 && trace.kind(maker) === EventKind.Create;
      layout = isLiteral ? this.literalLayout(maker) : this.callLayout(maker, object);
      this.layouts.set(object, layout);
    }
    return layout;
  }

  private callLayout(call: number, object: number): Layout | null {
    const { graph } = this;
    const { objects, trace } = graph;
    const method = graph.builtin(call);
    if (method === null) return null;
    const { size } = objects.stateAt(object, trace.momentOf(call));
    const source: Spot = { object: graph.objectId(graph.receiver(call)), position: 0, moment: call };
    const isArray = objects.kindOf(source.object) === ObjectKind.Array;
    const calls = graph.callbacks(call);
    switch (isArray || /^[A-Z]/.test(method) ? method : null) {
      case 'filter': {
        const kept = calls.filter((one) => graph.isTrue(one));
        const rejected = calls.filter((one) => !graph.isTrue(one));
        return kept.length === size ? { how: 'selection', source, kept, rejected } : null;
      }
      case 'map': {
        // A hole gets no call.
        const isWhole = calls.length === size && calls.every((one, i) => graph.element(one) === i);
        const all = { start: 0, length: size, source, origin: 0 };
        return isWhole ? { how: 'conversion', calls, source: all } : null;
      }
      case 'flatMap': {
        const pieces = this.piecesOf(calls, calls, 1);
        return isComplete(pieces, size) ? { how: 'parts', calls, source, pieces } : null;
      }
      case 'slice': {
        const start = this.positionArgument(call, 0, source);
        if (start === null) return null;
        const from = { ...source, position: start };
        return { how: 'pieces', pieces: [{ start: 0, length: size, source: from, origin: 0 }] };
      }
      case 'splice': {
        const change = objects.changesOf(source.object).find((one) => trace.decision(one) === call);
        if (change === undefined) return null;
        const from = { ...source, position: this.spliceAt(change).start };
        return { how: 'pieces', pieces: [{ start: 0, length: size, source: from, origin: 0 }] };
      }
      case 'toSpliced': {
        const start = this.positionArgument(call, 0, source);
        const [, , ...added] = graph.arguments(call);
        if (start === null) return null;
        const pieces: Piece[] = [{ start: 0, length: start, source, origin: 0 }];
        added.forEach((origin, i) => pieces.push({ start: start + i, length: 1, source: null, origin }));
        const length = size - start - added.length;
        const { size: before } = objects.stateAt(source.object, call);
        const rest = { ...source, position: before - length };
        pieces.push({ start: size - length, length, source: rest, origin: 0 });
        return { how: 'pieces', pieces };
      }
      case 'concat':
        return this.wholeLayout(
          this.piecesOf([graph.receiver(call), ...graph.arguments(call)], call, 1),
          size,
        );
      case 'flat': {
        const [given] = graph.arguments(call);
        const depth = given === undefined ? 1 : this.numberOf(given);
        if (depth === null) return null;
        return this.wholeLayout(this.piecesOf([graph.receiver(call)], call, depth + 1), size);
      }
      case 'toReversed':
        return { how: 'reversal', source };
      case 'toSorted':
        return { how: 'sorting', source };
      case 'Array.from':
        return this.fromLayout(call, size);
      case 'Object.keys':
      case 'Object.values':
      case 'Object.entries': {
        const from = graph.objectId(graph.arguments(call)[0] ?? 0);
        if (objects.kindOf(from) !== ObjectKind.Object) return null;
        const names = this.namesIn(from, call);
        const addedBy = this.additions(from, names, call);
        return names.length === size ? { how: 'properties', object: from, names, addedBy } : null;
      }
      case 'Set':
      case 'Map': {
        const from = graph.objectId(graph.arguments(call)[0] ?? 0);
        const isList = objects.kindOf(from) === ObjectKind.Array;
        return isList ? { how: 'members', source: { object: from, position: 0, moment: call } } : null;
      }
      default:
        return null;
    }
  }

  /** What `Object.keys` gives. */
  private namesIn(object: number, moment: number): string[] {
    const { objects } = this.graph;
    const visible = objects.visible(object, objects.stateAt(object, moment).named, moment);
    return [...visible.keys()].filter((name) => !isPrivateKey(name) && !isSymbolKey(name));
  }

  private wholeLayout(pieces: Piece[], size: number): Layout | null {
    return isComplete(pieces, size) ? { how: 'pieces', pieces } : null;
  }

  /** The elements of the lists among some values, and the other values themselves, one behind the other. */
  private piecesOf(origins: number[], moment: number | number[], depth: number): Piece[] {
    const { objects } = this.graph;
    const pieces: Piece[] = [];
    let start = 0;
    const add = (value: EncodedValue | undefined, origin: number, at: number, left: number): void => {
      const object = value?.tag === Tag.Object ? value.payload : 0;
      if (left === 0 || !object || objects.kindOf(object) !== ObjectKind.Array) {
        pieces.push({ start, length: 1, source: null, origin });
        start++;
        return;
      }
      const { size, elements } = objects.stateAt(object, at);
      const source = { object, position: 0, moment: at };
      const hasLists =
        left > 1 &&
        [...elements.known()].some(
          ({ value: one }) => one?.tag === Tag.Object && objects.kindOf(one.payload) === ObjectKind.Array,
        );
      if (hasLists)
        for (let position = 0; position < size; position++) {
          const place = this.at({ ...source, position });
          if (place === null) continue;
          const isList =
            place?.value?.tag === Tag.Object && objects.kindOf(place.value.payload) === ObjectKind.Array;
          if (isList) add(place.value, place.origin, at, left - 1);
          else pieces.push({ start: start++, length: 1, source: { ...source, position }, origin: 0 });
        }
      else {
        pieces.push({ start, length: size, source, origin: 0 });
        start += size;
      }
    };
    origins.forEach((origin, i) => {
      const at = typeof moment === 'number' ? moment : this.graph.doneAt(moment[i]!);
      add(this.graph.trace.value(origin), origin, at, depth);
    });
    return pieces;
  }

  /** An array literal with a spread. */
  private literalLayout(maker: number): Layout | null {
    const { trace, objects } = this.graph;
    const at = trace.c(maker);
    const count = trace.list(at, 1);
    const fixed = trace.extra(maker).e;
    const node = this.graph.node(maker);
    if (node?.type !== 'ArrayExpression') return null;
    if (count < 0) {
      const single = (origin: number | null, start: number): Piece => ({
        start,
        length: 1,
        source: null,
        origin: origin ?? 0,
      });
      return { how: 'pieces', pieces: (fixed ?? []).map(single) };
    }
    const pieces: Piece[] = [];
    let start = 0;
    let spreads = 0;
    for (const element of node.elements as (Node | null)[]) {
      if (element?.type !== 'SpreadElement') {
        pieces.push({ start, length: 1, source: null, origin: trace.list(at, 3 + 2 * start) });
        start++;
        continue;
      }
      const end = trace.list(at, 2 + 2 * count + spreads++);
      const isEnd = end > 0 && trace.has(end) && trace.kind(end) === EventKind.ItemsEnd;
      const source = this.listBehind(isEnd ? trace.a(end) : end, maker);
      if (!isEnd && !source) return null;
      const length = isEnd ? trace.c(end) : objects.stateAt(source!.object, maker).size;
      if (source) pieces.push({ start, length, source, origin: 0 });
      else
        for (let i = start; i < start + length; i++)
          pieces.push({ start: i, length: 1, source: null, origin: trace.list(at, 3 + 2 * i) });
      start += length;
    }
    return this.wholeLayout(pieces, count);
  }

  /** The array or collection whose elements come out when something is iterated, such as `map.values()`. */
  private listBehind(origin: number, moment: number): Spot | null {
    const { objects } = this.graph;
    const object = this.graph.objectId(origin);
    const kind = objects.kindOf(object);
    if (kind === ObjectKind.Array || COLLECTIONS.has(kind)) return { object, position: 0, moment };
    const maker = object ? this.makerOf(object) : 0;
    const method = this.graph.builtin(maker);
    if (!method || !/^(keys|values|entries)$/.test(method)) return null;
    const list = this.graph.objectId(this.graph.receiver(maker));
    // The keys of an array are its positions, and no elements.
    if (objects.kindOf(list) === ObjectKind.Array && method !== 'values') return null;
    return { object: list, position: 0, moment };
  }

  private fromLayout(call: number, size: number): Layout | null {
    const { graph } = this;
    const { trace } = graph;
    const [given = 0, convert = 0] = graph.arguments(call);
    const calls = convert ? graph.callbacks(call) : [];
    const source = this.listBehind(given, call);
    const all = source && { start: 0, length: size, source, origin: 0 };
    if (convert) return calls.length === size ? { how: 'conversion', calls, source: all } : null;
    if (all) return { how: 'pieces', pieces: [all] };
    const pieces: Piece[] = [];
    for (let id = call + 1; id <= trace.momentOf(call); id++) {
      if (trace.kind(id) !== EventKind.Item || trace.siteId(id) !== trace.siteId(call)) continue;
      if (trace.a(id) === given) pieces.push({ start: pieces.length, length: 1, source: null, origin: id });
    }
    return this.wholeLayout(pieces, size);
  }

  private numberOf(origin: number): number | null {
    const value = this.graph.trace.value(origin);
    if (value?.tag === Tag.Undefined) return 0;
    return value?.tag === Tag.Number ? Math.trunc(value.payload) || 0 : null;
  }

  /** A position that a call got as an argument; negative ones count from the end. */
  private positionArgument(call: number, index: number, list: Spot): number | null {
    const given = this.graph.arguments(call)[index];
    const wanted = given === undefined ? 0 : this.numberOf(given);
    if (wanted === null) return null;
    const { size } = this.graph.objects.stateAt(list.object, list.moment);
    return wanted < 0 ? Math.max(size + wanted, 0) : Math.min(wanted, size);
  }
}

const isComplete = (pieces: Piece[], size: number): boolean =>
  pieces.reduce((sum, { length }) => sum + length, 0) === size;

function spotIn({ start, source }: Piece, position: number): Spot | null {
  return source && { ...source, position: source.position + position - start };
}

/** Index of the piece with a position; -1 when there is none. */
function pieceAround(pieces: Piece[], position: number): number {
  let low = 0;
  let high = pieces.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const { start, length } = pieces[middle]!;
    if (position < start) high = middle - 1;
    else if (position >= start + length) low = middle + 1;
    else return middle;
  }
  return -1;
}
