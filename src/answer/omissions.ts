import type { Binding, Node } from '../instrument/scope.js';
import { SiteKind } from '../instrument/sites.js';
import { EventKind, Tag } from '../trace/kinds.js';
import { type Graph, lastBefore } from './graph.js';
import type { SourceFile } from './source.js';

interface BranchSite {
  siteId: number;
  arms: { yes: Node[]; no: Node[] };
}

interface Outcomes {
  taken: number[];
  avoided: number[];
}

/** The decisions in the source by what the code under them can change. */
interface BranchIndex {
  byBinding: Map<Binding, BranchSite[]>;
  byProperty: Map<string, BranchSite[]>;
  byHolder: Map<Binding | string, BranchSite[]>;
}

/** Skipped changes that are listed per decision, latest first. */
const MOST_OMISSIONS = 40;

const ENTERS = new Set<EventKind>([EventKind.Call, EventKind.Entry]);
const STORES = new Set<EventKind>([
  EventKind.Assign,
  EventKind.Param,
  EventKind.Write,
  EventKind.Create,
  EventKind.Call,
  EventKind.NativeCall,
]);
const DECIDES = new Set<SiteKind>([
  SiteKind.If,
  SiteKind.Loop,
  SiteKind.ForOf,
  SiteKind.ForIn,
  SiteKind.Conditional,
  SiteKind.Logical,
  SiteKind.Case,
]);

/** The node whose parts the decision chose from. */
export const decidingNode = (source: SourceFile, node: Node, kind: SiteKind): Node =>
  kind === SiteKind.Case ? (source.parent(node) ?? node) : node;

/** Finds decisions that kept a variable, a property or an object from getting another value. */
export class Omissions {
  constructor(private readonly graph: Graph) {}

  private branches: BranchIndex | null = null;

  private branchIndex(): BranchIndex {
    if (this.branches) return this.branches;
    const byBinding = new Map<Binding, BranchSite[]>();
    const byProperty = new Map<string, BranchSite[]>();
    const byHolder = new Map<Binding | string, BranchSite[]>();
    const put = <K>(map: Map<K, BranchSite[]>, key: K, site: BranchSite): void => {
      const known = map.get(key);
      if (known) known.push(site);
      else map.set(key, [site]);
    };
    for (const file of this.graph.trace.header.files) {
      const source = this.graph.source(file);
      file.sites.forEach(([kind], i) => {
        if (!DECIDES.has(kind)) return;
        const siteId = file.siteBase + i;
        const node = source.node(siteId);
        const arms = node && source.arms(decidingNode(source, node, kind));
        if (!arms) return;
        const bindings = new Set<Binding>();
        const properties = new Set<string>();
        const holders = new Set<Binding | string>();
        for (const part of [...arms.yes, ...arms.no]) {
          const changes = source.changes(part);
          for (const binding of changes.bindings) bindings.add(binding);
          for (const property of changes.properties) properties.add(property);
          for (const holder of changes.contents) holders.add(holder);
        }
        const site = { siteId, arms };
        for (const binding of bindings) put(byBinding, binding, site);
        for (const property of properties) put(byProperty, property, site);
        for (const holder of holders) if (holder) put(byHolder, holder, site);
      });
    }
    return (this.branches = { byBinding, byProperty, byHolder });
  }

  /**
   * Decisions between `definition` and `use` whose other outcome could have stored another value. They explain
   * values that are wrong because something did not happen.
   */
  ofVariable(definition: number, use: number): number[] {
    const { trace } = this.graph;
    if (definition === 0 || !trace.has(use)) return [];
    if (definition > 0 && !trace.has(definition)) return [];
    const kind = definition > 0 ? trace.kind(definition) : EventKind.Assign;
    const siteId = trace.siteId(definition);
    const file = trace.fileOfSite(siteId);
    if (!file) return [];
    const source = this.graph.source(file);
    if (kind === EventKind.Write || kind === EventKind.Create) return [];
    const name = source.boundName(siteId);
    const binding = name && source.bindings.get(name);
    if (!binding) return [];
    const sites = this.branchIndex().byBinding.get(binding);
    const from = definition > 0 ? definition : this.startOfVariable(source, binding, use);
    return this.skipped(sites, from, use, (part, of) => of.changes(part).bindings.has(binding));
  }

  /** A variable that starts with a literal has no event of its own: the call of its function is close enough. */
  private startOfVariable(source: SourceFile, binding: Binding, use: number): number {
    const { trace } = this.graph;
    let at = use;
    while (at > 0 && trace.has(at) && !ENTERS.has(trace.kind(at))) at = trace.decision(at);
    const start = trace.has(at) ? this.graph.node(use) : undefined;
    if (!start || trace.fileOfSite(trace.siteId(use)) !== source.file) return 0;
    const owner = binding.value ? source.enclosingFunction(binding.value) : null;
    return owner && owner === source.enclosingFunction(start) ? at : 0;
  }

  /** The same for a property that was read: decisions that kept it from being written. */
  ofProperty(key: string, since: number, use: number): number[] {
    const sites = this.branchIndex().byProperty.get(key);
    return this.skipped(sites, since, use, (part, of) => of.changes(part).properties.has(key));
  }

  /** The first event with each object, usually the one that made it. */
  private readonly firstUse = new Map<number, number>();
  private holdersOf: Map<number, Set<number>> | null = null;
  /** The variables and properties that an object was stored in during the run. */
  private holders(object: number): Set<Binding | string> {
    const { trace } = this.graph;
    if (!this.holdersOf) {
      this.holdersOf = new Map();
      for (let id = trace.first; id < trace.end; id++) {
        if (!STORES.has(trace.kind(id))) continue;
        const value = trace.value(id);
        if (value?.tag !== Tag.Object) continue;
        // The number of a call is older than the object that it returned.
        const isNew = trace.kind(id) !== EventKind.Call && !this.firstUse.has(value.payload);
        if (isNew) this.firstUse.set(value.payload, id);
        const sites = this.holdersOf.get(value.payload);
        if (sites) sites.add(trace.siteId(id));
        else this.holdersOf.set(value.payload, new Set([trace.siteId(id)]));
      }
    }
    const holders = new Set<Binding | string>();
    for (const siteId of this.holdersOf.get(object) ?? []) {
      const file = trace.fileOfSite(siteId);
      const source = file && this.graph.source(file);
      const node = source?.node(siteId);
      if (!source || !node) continue;
      const name = source.boundName(siteId);
      const holder =
        source.holderOfValue(node) ??
        (name ? source.holder(name) : node.type === 'AssignmentExpression' ? source.holder(node.left) : null);
      if (holder) holders.add(holder);
    }
    return holders;
  }

  /** Decisions that kept something from being added to or removed from an object. */
  ofContents(object: number, moment: number): number[] {
    const { byHolder } = this.branchIndex();
    const found = new Set<number>();
    const holders = this.holders(object);
    const start = this.firstUse.get(object) ?? moment;
    for (const holder of holders) {
      const changesIt = (part: Node, of: SourceFile): boolean => of.changes(part).contents.has(holder);
      for (const id of this.skipped(byHolder.get(holder), start, moment, changesIt)) found.add(id);
    }
    return [...found];
  }

  private skipped(
    sites: BranchSite[] | undefined,
    from: number,
    to: number,
    changesIt: (part: Node, of: SourceFile) => boolean,
  ): number[] {
    const found: number[] = [];
    for (const { siteId, arms } of sites ?? []) {
      const source = this.graph.source(this.graph.trace.fileOfSite(siteId)!);
      const { taken, avoided } = this.outcomes(siteId);
      const add = (events: number[]): void => {
        const last = lastBefore(events, to);
        for (let i = last; i >= 0 && i > last - MOST_OMISSIONS && events[i]! > from; i--)
          found.push(events[i]!);
      };
      if (arms.yes.some((part) => changesIt(part, source))) add(avoided);
      if (arms.no.some((part) => changesIt(part, source))) add(taken);
    }
    return found;
  }

  private readonly outcomesOf = new Map<number, Outcomes>();
  /** The events of a decision by the way that it went. */
  private outcomes(siteId: number): Outcomes {
    let outcomes = this.outcomesOf.get(siteId);
    if (!outcomes) {
      outcomes = { taken: [], avoided: [] };
      for (const id of this.graph.eventsAt(siteId))
        (this.graph.isTrue(id) ? outcomes.taken : outcomes.avoided).push(id);
      this.outcomesOf.set(siteId, outcomes);
    }
    return outcomes;
  }
}
