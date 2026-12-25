/** Lists of ascending numbers by the object that they belong to. There can be as many objects as events. */
export class Groups {
  private readonly starts: Int32Array;
  private readonly members: Int32Array;
  /** Long lists, which are asked for again and again. */
  private readonly long = new Map<number, number[]>();

  /** `visit` hands out all members with their objects, in ascending order, whenever it is called. */
  constructor(visit: (add: (object: number, member: number) => void) => void) {
    let count = 0;
    let largest = 0;
    visit((object) => {
      count++;
      if (object > largest) largest = object;
    });
    const starts = new Int32Array(largest + 2);
    visit((object) => void starts[object + 1]!++);
    for (let i = 1; i < starts.length; i++) starts[i]! += starts[i - 1]!;
    const next = starts.slice();
    this.members = new Int32Array(count);
    visit((object, member) => void (this.members[next[object]!++] = member));
    this.starts = starts;
  }

  first(object: number): number | undefined {
    return this.size(object) > 0 ? this.members[this.starts[object]!] : undefined;
  }

  of(object: number): number[] {
    const known = this.long.get(object);
    if (known) return known;
    const size = this.size(object);
    if (size === 0) return [];
    const start = this.starts[object]!;
    const list: number[] = [];
    for (let i = start; i < start + size; i++) list.push(this.members[i]!);
    if (size > SHORT) this.long.set(object, list);
    return list;
  }

  private size(object: number): number {
    return object >= 0 && object + 1 < this.starts.length
      ? this.starts[object + 1]! - this.starts[object]!
      : 0;
  }
}

const SHORT = 16;
