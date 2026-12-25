/** Hands out what has the lowest cost first; with equal costs, what came first. */
export class Queue<T extends { cost: number }> {
  /** A binary heap: every one goes before the two at twice its position. */
  private readonly heap: { item: T; order: number }[] = [];
  private arrived = 0;

  get length(): number {
    return this.heap.length;
  }

  add(item: T): void {
    const { heap } = this;
    const added = { item, order: this.arrived++ };
    let at = heap.length;
    while (at > 0) {
      const above = (at - 1) >> 1;
      if (!goesBefore(added, heap[above]!)) break;
      heap[at] = heap[above]!;
      at = above;
    }
    heap[at] = added;
  }

  take(): T | undefined {
    const { heap } = this;
    const first = heap[0];
    const last = heap.pop();
    if (!first || !last || heap.length === 0) return first?.item;
    let at = 0;
    for (;;) {
      let below = 2 * at + 1;
      if (below >= heap.length) break;
      if (below + 1 < heap.length && goesBefore(heap[below + 1]!, heap[below]!)) below++;
      if (!goesBefore(heap[below]!, last)) break;
      heap[at] = heap[below]!;
      at = below;
    }
    heap[at] = last;
    return first.item;
  }
}

const goesBefore = (x: { item: { cost: number }; order: number }, y: typeof x): boolean =>
  x.item.cost < y.item.cost || (x.item.cost === y.item.cost && x.order < y.order);
