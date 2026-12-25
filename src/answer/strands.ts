import { SiteKind } from '../instrument/sites.js';
import { EventKind } from '../trace/kinds.js';
import type { Graph } from './graph.js';

/** Longer chains of decisions are compared as far as they are known. */
const MOST_STEPS = 1000;

/** The calls, elements and rounds of loops in which an event ran, the innermost one first. */
export type Strand = number[];

/** Tells runs of the same line apart: two calls of a function, or two rounds of a loop. */
export class Strands {
  private readonly known = new Map<number, Strand>();

  constructor(private readonly graph: Graph) {}

  of(id: number): Strand {
    let strand = this.known.get(id);
    if (!strand) this.known.set(id, (strand = this.find(id)));
    return strand;
  }

  private find(id: number): Strand {
    const { trace } = this.graph;
    const strand: Strand = [];
    let last = 0;
    let steps = 0;
    for (let at = id; at > 0 && trace.has(at) && steps < MOST_STEPS; at = trace.decision(at), steps++) {
      if (!this.opens(at, at === id)) continue;
      // Every round of a loop runs under the round before.
      const site = trace.siteId(at);
      if (site !== last) strand.push(at);
      last = site;
    }
    return strand;
  }

  private opens(id: number, isItself: boolean): boolean {
    const { trace } = this.graph;
    switch (trace.kind(id)) {
      case EventKind.Item:
        return true;
      case EventKind.Call:
      case EventKind.Entry:
        return !isItself;
      case EventKind.Branch:
        return !isItself && trace.siteKind(id) === SiteKind.Loop && this.graph.isTrue(id);
      default:
        return false;
    }
  }

  /** Whether two events cannot belong to one run of the code around them. */
  areApart(a: number, b: number): boolean {
    const [x, y] = [this.of(a), this.of(b)];
    return x.length > 0 && y.length > 0 && !x.includes(y[0]!) && !y.includes(x[0]!);
  }
}
