import type { Binding } from '../instrument/scope.js';
import { SiteKind } from '../instrument/sites.js';
import { EventKind } from '../trace/kinds.js';
import { type Graph, lastBefore } from './graph.js';
import type { Spot } from './lineage.js';
import type { SourceFile } from './source.js';

/** Lists that an element came through. */
const MOST_LISTS = 100;
/** Events of the same code in other calls or rounds, until a search ends without an answer. */
const MOST_PASSED = 100;
/** Code that can put a value into an object or a list. */
const HANDS_ON = new Set<SiteKind>([SiteKind.Call, SiteKind.New, SiteKind.Object, SiteKind.Array]);

/**
 * Finds the event whose code has read a variable for another event. What happens to the variable later has no
 * influence on the value any more, for example when the value was put into a list and is found there.
 */
export class Readers {
  constructor(private readonly graph: Graph) {}

  /** `user` needs the value that the event `definition` gave to the variable. 0 when the reader is not known. */
  of(user: number, definition: number, binding: Binding, source: SourceFile): number {
    const { variables } = this.graph;
    const scope = binding.scope.node;
    const home = definition > 0 ? variables.homeOf(definition, source, scope) : null;
    // In another call or round, the same code reads another variable.
    const readsIt = (id: number): boolean =>
      this.reads(id, binding, source) && (home === null || variables.homeOf(id, source, scope) === home);
    const itself = this.partsOf(user).find(readsIt);
    if (itself !== undefined) return itself;
    const storing = this.storedBy(user);
    if (storing > definition && readsIt(storing)) return storing;
    return home === null ? 0 : this.firstAfter(definition, user, home, binding, source);
  }

  /** The events that belong to the code of one. */
  private partsOf(id: number): number[] {
    const { trace } = this.graph;
    // The call has read what a parameter gets.
    if (trace.kind(id) === EventKind.Param) return [trace.b(id), id];
    // `switch (state)` has read it before the first `case`.
    let choice = id;
    while (trace.has(choice) && trace.kind(choice) === EventKind.Case) choice = trace.decision(choice);
    return choice === id ? [id] : [id, choice];
  }

  /** Whether the code of an event itself reads a variable, or an import when the variable is in another file. */
  private reads(id: number, binding: Binding, { file }: SourceFile): boolean {
    const { trace } = this.graph;
    const siteId = trace.siteId(id);
    const own = trace.has(id) && trace.fileOfSite(siteId);
    if (!own) return false;
    const reads = this.graph.source(own).readsOf(siteId);
    return own === file ? reads.has(binding) : [...reads].some(({ kind }) => kind === 'import');
  }

  /** The literal, the call or the assignment that has put a value where another event has found it. */
  private storedBy(id: number): number {
    const { lineage, trace } = this.graph;
    let spot: Spot | null | undefined = lineage.spotOf(id);
    if (!spot) {
      const kind = trace.kind(id);
      const isNamed = kind === EventKind.Read;
      if (!isNamed && kind !== EventKind.ReadComputed) return 0;
      return lineage.makerOf(isNamed ? trace.c(id) : trace.list(trace.c(id), 0));
    }
    for (let steps = 0; spot?.object && steps < MOST_LISTS; steps++) {
      const arrival = lineage.arrival(spot);
      if (!arrival || arrival.way === 'converted' || arrival.way === 'listed') return 0;
      const { event, from, way } = arrival;
      if (way === 'stored') {
        const isChange = trace.kind(event) === EventKind.Splice || trace.kind(event) === EventKind.Refill;
        return isChange ? trace.decision(event) : event;
      }
      spot = from[0];
    }
    return 0;
  }

  /**
   * The first event after `definition` whose code can have handed the variable on. The one that did is not earlier, so
   * what was skipped before the first one is a reason for the value in any case.
   */
  private firstAfter(
    definition: number,
    user: number,
    home: number,
    binding: Binding,
    source: SourceFile,
  ): number {
    let first = user;
    for (const siteId of this.sitesWith(binding, source)) {
      const events = this.graph.eventsAt(siteId);
      const start = lastBefore(events, definition + 1) + 1;
      for (let i = start; events[i]! < first; i++) {
        if (i - start >= MOST_PASSED) return 0;
        if (this.graph.variables.homeOf(events[i]!, source, binding.scope.node) === home) first = events[i]!;
      }
    }
    return first === user ? 0 : first;
  }

  private readonly sites = new Map<Binding, number[]>();
  /** The literals and calls whose code reads a variable. */
  private sitesWith(binding: Binding, source: SourceFile): number[] {
    let sites = this.sites.get(binding);
    if (!sites) {
      const { sites: all, siteBase } = source.file;
      const { start, end } = binding.scope.node;
      sites = [];
      for (const [i, [kind, from]] of all.entries())
        if (HANDS_ON.has(kind) && from >= start && from < end && source.readsOf(siteBase + i).has(binding))
          sites.push(siteBase + i);
      this.sites.set(binding, sites);
    }
    return sites;
  }
}
