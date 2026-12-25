/** An element that only one of two lists has. */
export interface Single {
  position: number;
  /** The first element of the other list that comes after the place where this one is missing. */
  gap: number;
}

/** How two lists differ. */
export interface Alignment {
  /** Elements that stand at the same place of both lists and are not equal. */
  pairs: [first: number, second: number][];
  /** Elements that only the first list has, and those that only the second one has. */
  extra: Single[];
  missing: Single[];
  /** Whether both lists have elements in common that come in another order. */
  isReordered: boolean;
}

/** Tells how much two different elements have in common, from 0 to 1. */
export type Likeness = (first: number, second: number) => number;

type Anchor = [first: number, second: number];

/** Lists that differ by more insertions and removals are compared in a simpler way. The work grows with the square. */
const MOST_EDITS = 100;
/** So many possible pairs are compared to find those that are most alike. */
const MOST_LIKENESSES = 400;

/** Aligns two lists of numbers, in which equal elements have equal numbers. */
export function align(first: number[], second: number[], likeness: Likeness): Alignment {
  const found: Alignment = { pairs: [], extra: [], missing: [], isReordered: false };
  const shorter = Math.min(first.length, second.length);
  let start = 0;
  while (start < shorter && first[start] === second[start]) start++;
  let same = 0;
  while (same < shorter - start && first.at(-1 - same) === second.at(-1 - same)) same++;
  const ends: Anchor = [first.length - same, second.length - same];
  const [a, b] = [first.slice(start, ends[0]), second.slice(start, ends[1])];
  const common = commonElements(a, b) ?? commonByNumber(a, b);
  const anchors = common.map(([i, j]): Anchor => [i + start, j + start]);
  let from: Anchor = [start, start];
  for (const anchor of [...anchors, ends]) {
    between(from, anchor, likeness, found);
    from = [anchor[0] + 1, anchor[1] + 1];
  }
  return withoutMoved(found, first, second);
}

/**
 * A longest common subsequence, by the greedy algorithm of Myers (1986). Null when the lists need more than
 * `MOST_EDITS` insertions and removals.
 */
function commonElements(a: number[], b: number[]): Anchor[] | null {
  if (Math.abs(a.length - b.length) > MOST_EDITS) return null;
  /** For each diagonal how far it is reached in `a`, after 0, 1, 2 … edits. */
  const history: Map<number, number>[] = [];
  let reached = new Map<number, number>();
  for (let edits = 0; edits <= MOST_EDITS; edits++) {
    const next = new Map<number, number>();
    for (let diagonal = -edits; diagonal <= edits; diagonal += 2) {
      let at = edits === 0 ? 0 : before(reached, diagonal, a.length, b.length).at;
      if (at < 0) continue;
      while (at < a.length && at - diagonal < b.length && a[at] === b[at - diagonal]) at++;
      next.set(diagonal, at);
      if (at === a.length && at - diagonal === b.length) return wayBack(history, diagonal, a, b);
    }
    history.push(next);
    reached = next;
  }
  return null;
}

/** The best way to a diagonal by one more edit; `at` is -1 when there is none. */
function before(
  reached: Map<number, number>,
  diagonal: number,
  mostA: number,
  mostB: number,
): { at: number; from: number } {
  const left = reached.get(diagonal - 1);
  const above = reached.get(diagonal + 1);
  const removed = left !== undefined && left < mostA ? left + 1 : -1;
  const added = above !== undefined && above - diagonal <= mostB ? above : -1;
  return removed > added ? { at: removed, from: diagonal - 1 } : { at: added, from: diagonal + 1 };
}

function wayBack(history: Map<number, number>[], end: number, a: number[], b: number[]): Anchor[] {
  const anchors: Anchor[] = [];
  let diagonal = end;
  let at = a.length;
  for (let edits = history.length; edits >= 0; edits--) {
    const step = edits === 0 ? null : before(history[edits - 1]!, diagonal, a.length, b.length);
    const start = step ? step.at : 0;
    while (at > start) {
      at--;
      anchors.push([at, at - diagonal]);
    }
    if (!step) break;
    at = history[edits - 1]!.get(step.from)!;
    diagonal = step.from;
  }
  return anchors.reverse();
}

/** The elements that both lists have, when they come in the same order; otherwise none. */
function commonByNumber(a: number[], b: number[]): Anchor[] {
  const [countsA, countsB] = [countsOf(a), countsOf(b)];
  const kept = (list: number[]): number[] => {
    const taken = new Map<number, number>();
    const positions: number[] = [];
    list.forEach((one, i) => {
      const count = taken.get(one) ?? 0;
      if (count >= Math.min(countsA.get(one) ?? 0, countsB.get(one) ?? 0)) return;
      taken.set(one, count + 1);
      positions.push(i);
    });
    return positions;
  };
  const [first, second] = [kept(a), kept(b)];
  const isInOrder = first.every((position, i) => a[position] === b[second[i]!]);
  return isInOrder ? first.map((position, i) => [position, second[i]!]) : [];
}

export function countsOf(list: Iterable<number>): Map<number, number> {
  const counts = new Map<number, number>();
  for (const one of list) counts.set(one, (counts.get(one) ?? 0) + 1);
  return counts;
}

/** What is between two elements that both lists have. As many as possible stand for each other. */
function between([i, j]: Anchor, [endI, endJ]: Anchor, likeness: Likeness, found: Alignment): void {
  const [countA, countB] = [endI - i, endJ - j];
  const isLonger = countA > countB;
  const [few, many] = isLonger ? [countB, countA] : [countA, countB];
  const chosen = mostAlike(few, many, (x, y) => (isLonger ? likeness(i + y, j + x) : likeness(i + x, j + y)));
  let next = 0;
  for (let y = 0; y < many; y++) {
    if (chosen[next] === y) {
      found.pairs.push(isLonger ? [i + y, j + next] : [i + next, j + y]);
      next++;
    } else if (isLonger) found.extra.push({ position: i + y, gap: j + next });
    else found.missing.push({ position: j + y, gap: i + next });
  }
}

/** For each element of a list the one that stands for it in a longer list, without changing their order. */
function mostAlike(few: number, many: number, likeness: Likeness): number[] {
  if (few === many || few * many > MOST_LIKENESSES) return Array.from({ length: few }, (_, i) => i);
  const best = [Array<number>(many + 1).fill(0)];
  for (let x = 1; x <= few; x++) {
    const row = Array<number>(many + 1).fill(-1);
    for (let y = x; y <= many; y++)
      row[y] = Math.max(row[y - 1]!, best[x - 1]![y - 1]! + likeness(x - 1, y - 1));
    best.push(row);
  }
  const chosen: number[] = [];
  for (let x = few, y = many; x > 0; y--) {
    if (y > x && best[x]![y - 1]! >= best[x]![y]!) continue;
    chosen.push(y - 1);
    x--;
  }
  return chosen.reverse();
}

/** Takes out the elements that both lists have at different places. */
function withoutMoved({ pairs, extra, missing }: Alignment, first: number[], second: number[]): Alignment {
  const left = countsOf([...pairs.map(([i]) => first[i]!), ...extra.map(({ position }) => first[position]!)]);
  const right = countsOf([
    ...pairs.map(([, j]) => second[j]!),
    ...missing.map(({ position }) => second[position]!),
  ]);
  const moved = new Map([...left].map(([one, count]) => [one, Math.min(count, right.get(one) ?? 0)]));
  const isReordered = [...moved.values()].some((count) => count > 0);
  if (!isReordered) return { pairs, extra, missing, isReordered };
  const isMoved = (list: number[], positions: number[]): Set<number> => {
    const open = new Map(moved);
    return new Set(
      positions.filter((position) => {
        const count = open.get(list[position]!) ?? 0;
        open.set(list[position]!, count - 1);
        return count > 0;
      }),
    );
  };
  const movedFirst = isMoved(first, [...pairs.map(([i]) => i), ...extra.map(({ position }) => position)]);
  const movedSecond = isMoved(second, [...pairs.map(([, j]) => j), ...missing.map((one) => one.position)]);
  const result: Alignment = { pairs: [], extra: [], missing: [], isReordered };
  for (const [i, j] of pairs) {
    if (!movedFirst.has(i) && !movedSecond.has(j)) result.pairs.push([i, j]);
    else if (!movedFirst.has(i)) result.extra.push({ position: i, gap: j });
    else if (!movedSecond.has(j)) result.missing.push({ position: j, gap: i });
  }
  result.extra.push(...extra.filter(({ position }) => !movedFirst.has(position)));
  result.missing.push(...missing.filter(({ position }) => !movedSecond.has(position)));
  return result;
}
