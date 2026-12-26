import type { Slot } from './objects.js';

/** What stands at a position of an array: null is a hole, undefined an element that was not kept. */
export type Place = Slot | null | undefined;

/** Neighbouring places. The places of a gap are all the same, so only their number is kept. */
type Stretch =
  { start: number; places: Place[] } | { start: number; places: null; length: number; all: null | undefined };

/** Shorter gaps are kept as places, and so much of a longer one is when something is stored inside. */
const PIECE = 64;
/** More places in one stretch would make every insertion and removal at the start of a long array move them all. */
const MOST_PLACES = 1024;
/** More values at once could be too many arguments for a call. */
const MOST_ARGUMENTS = 10_000;

const lengthOf = (stretch: Stretch): number => (stretch.places ? stretch.places.length : stretch.length);

/**
 * The elements of an array. An array can be far longer than the number of its elements, so time and memory only
 * depend on those that exist.
 */
export class Elements {
  length = 0;
  /** In the order of their starts, one next to the other, and none of them is empty. */
  private stretches: Stretch[] = [];

  /** The array becomes the owner of `places`. */
  static of(places: Place[]): Elements {
    const elements = new Elements();
    if (places.length > 0) elements.stretches = piecesOf(places);
    elements.number(0);
    elements.length = places.length;
    return elements;
  }

  at(position: number): Place {
    if (position >= this.length) return undefined;
    const stretch = this.stretches[this.find(position)]!;
    return stretch.places ? stretch.places[position - stretch.start] : stretch.all;
  }

  /** The places from `start` to `end`, for a part that is known to be short. */
  slice(start: number, end: number): Place[] {
    const length = Math.max(Math.min(end, this.length) - start, 0);
    return Array.from({ length }, (_, i) => this.at(start + i));
  }

  /** The end of a long gap around a position; the position itself when it is not in one. */
  endOfGap(position: number): number {
    if (position >= this.length) return Infinity;
    const stretch = this.stretches[this.find(position)]!;
    return stretch.places ? position : stretch.start + stretch.length;
  }

  /** All elements that are known, in order. */
  *known(): Iterable<Slot> {
    for (const { places } of this.stretches) if (places) for (const place of places) if (place) yield place;
  }

  hasHoles(): boolean {
    return this.stretches.some(({ places, ...gap }) =>
      places ? places.includes(null) : 'all' in gap && gap.all === null,
    );
  }

  /** What is between the end and the position becomes holes. */
  set(position: number, place: Place): void {
    if (position >= this.length) {
      this.extend(position, null);
      this.lastPlaces().push(place);
      this.length++;
      return;
    }
    const index = this.find(position);
    const stretch = this.stretches[index]!;
    if (stretch.places) stretch.places[position - stretch.start] = place;
    else {
      this.fillPiece(index, position - stretch.start);
      this.set(position, place);
    }
  }

  /** Makes the array longer. */
  extend(length: number, all: null | undefined): void {
    const added = length - this.length;
    if (added <= 0) return;
    if (added > PIECE) this.stretches.push({ start: this.length, places: null, length: added, all });
    else
      for (const places = this.lastPlaces(), end = places.length + added; places.length < end;)
        places.push(all);
    this.length = length;
  }

  /** Forgets everything from a position on. */
  shorten(length: number): void {
    const { stretches } = this;
    while (stretches.length > 0 && stretches.at(-1)!.start >= length) stretches.pop();
    const last = stretches.at(-1);
    if (last && last.start + lengthOf(last) > length) {
      if (last.places) last.places.length = length - last.start;
      else last.length = length - last.start;
    }
    this.length = Math.min(this.length, length);
  }

  /** Like `splice` of arrays: gives back what was removed, and becomes the owner of what is added. */
  replace(start: number, removed: number, added: Place[] | Elements): Place[] | Elements {
    const at = Math.min(start, this.length);
    const count = Math.min(removed, this.length - at);
    const { stretches } = this;
    let index = at < this.length ? this.find(at) : stretches.length - 1;
    // An element that is put between two stretches continues the one before.
    if (count === 0 && stretches[index]?.start === at && stretches[index - 1]?.places) index--;
    const around = stretches[index];
    const gone = new Elements();
    if (around?.places && !(added instanceof Elements) && at + count <= around.start + around.places.length) {
      const places = replacePart(around.places, at - around.start, count, added);
      if (around.places.length === 0) stretches.splice(index, 1);
      else if (around.places.length > 2 * MOST_PLACES)
        replacePart(stretches, index, 1, piecesOf(around.places));
      else index++;
      this.length += added.length - count;
      this.number(index);
      return places;
    }
    const first = this.split(at);
    gone.stretches = stretches.splice(first, this.split(at + count) - first);
    gone.length = count;
    gone.number(0);
    const more = added instanceof Elements ? added : Elements.of(added);
    const last = first + more.stretches.length;
    replacePart(stretches, first, 0, more.stretches);
    this.length += more.length - count;
    // Otherwise every change over a border, and every return from it, would leave shorter stretches.
    this.join(last);
    this.join(first);
    this.number(Math.max(first - 1, 0));
    return gone;
  }

  /** The last stretch that has places; made when there is none at the end. */
  private lastPlaces(): Place[] {
    const last = this.stretches.at(-1);
    if (last?.places && last.places.length < MOST_PLACES) return last.places;
    const places: Place[] = [];
    this.stretches.push({ start: this.length, places });
    return places;
  }

  /** Index of the stretch around a position. */
  private find(position: number): number {
    const { stretches } = this;
    let low = 0;
    let high = stretches.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (stretches[middle]!.start <= position) low = middle;
      else high = middle - 1;
    }
    return low;
  }

  /** Makes one stretch of a short one and the one before it. */
  private join(index: number): void {
    const [before, after] = [this.stretches[index - 1]?.places, this.stretches[index]?.places];
    if (!before || !after || before.length + after.length > MOST_PLACES) return;
    before.push(...after);
    this.stretches.splice(index, 1);
  }

  /** Puts the starts right after a change, from a stretch on. */
  private number(index: number): void {
    const { stretches } = this;
    const before = stretches[index - 1];
    let start = before ? before.start + lengthOf(before) : 0;
    for (let i = index; i < stretches.length; i++) {
      stretches[i]!.start = start;
      start += lengthOf(stretches[i]!);
    }
  }

  /** Makes a stretch begin at a position, and gives its index. */
  private split(position: number): number {
    if (position >= this.length) return this.stretches.length;
    const index = this.find(position);
    const stretch = this.stretches[index]!;
    const before = position - stretch.start;
    if (before === 0) return index;
    let behind: Stretch;
    if (stretch.places) behind = { start: position, places: stretch.places.splice(before) };
    else {
      behind = { start: position, places: null, length: stretch.length - before, all: stretch.all };
      stretch.length = before;
    }
    this.stretches.splice(index + 1, 0, behind);
    return index + 1;
  }

  /** Makes places of the part of a gap around an offset. */
  private fillPiece(index: number, offset: number): void {
    const { start, all } = this.stretches[index] as Stretch & { places: null };
    const from = start + offset - (offset % PIECE);
    const first = this.split(from);
    const gap = this.stretches[first]!;
    const length = Math.min(PIECE, lengthOf(gap));
    this.split(from + length);
    const places: Place[] = new Array<Place>(length).fill(all);
    const before = this.stretches[first - 1];
    if (before?.places && before.places.length < MOST_PLACES) {
      before.places.push(...places);
      this.stretches.splice(first, 1);
    } else this.stretches[first] = { start: from, places };
  }
}

/** Stretches of neighbouring places; their starts are not right yet. */
function piecesOf(places: Place[]): Stretch[] {
  if (places.length <= MOST_PLACES) return [{ start: 0, places }];
  return Array.from({ length: Math.ceil(places.length / MOST_PLACES) }, (_, i) => ({
    start: 0,
    places: places.slice(i * MOST_PLACES, (i + 1) * MOST_PLACES),
  }));
}

/** `splice` for any number of values. */
function replacePart<T>(list: T[], start: number, removed: number, added: T[]): T[] {
  if (added.length <= MOST_ARGUMENTS) return list.splice(start, removed, ...added);
  const gone = list.slice(start, start + removed);
  const behind = list.slice(start + removed);
  list.length = start;
  for (const value of added) list.push(value);
  for (const value of behind) list.push(value);
  return gone;
}
