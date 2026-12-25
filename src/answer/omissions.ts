import type { Binding, Node } from '../instrument/scope.js';
import { SiteKind } from '../instrument/sites.js';
import { EventKind, ObjectKind, Tag } from '../trace/kinds.js';
import { type Edge, type Graph, lastBefore } from './graph.js';
import type { Arms, SourceFile } from './source.js';
import { Ways } from './ways.js';

interface BranchSite {
  siteId: number;
  arms: Arms;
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

/** Whether skipped code would have changed what is asked for; `maybe` when the source does not tell the object. */
type Verdict = 'yes' | 'maybe' | 'no';
type Omission = Edge & { kind: 'omission' };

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
const LOOPS = /^(While|DoWhile|For|ForOf|ForIn)Statement$/;
const COLLECTIONS = new Set<ObjectKind>([ObjectKind.Array, ObjectKind.Map, ObjectKind.Set]);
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

/** The objects that a variable held. */
interface FirstObjects {
  /** The first event with each of them. */
  firstOf: Map<number, number>;
  /** These events in the order of the run. */
  events: number[];
}

interface ObjectSet {
  has(object: number): boolean;
  /** There is no other object in it. */
  isOnly: boolean;
}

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
  ofVariable(definition: number, use: number): Omission[] {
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
    const changesIt = (part: Node, of: SourceFile): Verdict =>
      of.changes(part).bindings.has(binding) ? 'yes' : 'no';
    const found = this.skipped(sites, from, use, changesIt, binding.name);
    // The same variable of another call or of another round is not this one.
    const scope = binding.scope.node;
    const home = this.homeOf(use, source, scope);
    for (const edge of found)
      if (home === null || this.homeOf(edge.to, source, scope) !== home) delete edge.skips;
    return found;
  }

  /** By the node of the scope. */
  private readonly homes = new Map<Node, Ways<number | null>>();

  /** The call or the round of a loop that made the variables of a scope for an event; 0 for those of the file. */
  homeOf(id: number, source: SourceFile, scope: Node): number | null {
    let homes = this.homes.get(scope);
    if (!homes) this.homes.set(scope, (homes = this.homesOf(source, scope)));
    return id > 0 ? homes.from(id) : 0;
  }

  private homesOf(source: SourceFile, scope: Node): Ways<number | null> {
    const { trace } = this.graph;
    const isAround = (node: Node | undefined): boolean =>
      !!node && node.start <= scope.start && node.end >= scope.end;
    const nodeOf = (siteId: number): Node | undefined =>
      trace.fileOfSite(siteId) === source.file ? source.node(siteId) : undefined;
    /** Whether the function around a place makes the variables. */
    const isInOwner = remembered((siteId: number): boolean => {
      const node = nodeOf(siteId);
      const owner = node && source.enclosingFunction(node);
      return !!owner && owner.type !== 'Program' && isAround(owner);
    });
    const isLoopAround = remembered((siteId: number): boolean => {
      const loop = nodeOf(siteId);
      return !!loop && LOOPS.test(loop.type) && loop !== scope && isAround(loop);
    });
    const answer = (at: number): number | null | undefined => {
      const next = trace.decision(at);
      if (next <= 0) return 0;
      if (!trace.has(next)) return null;
      const isHome = ENTERS.has(trace.kind(next))
        ? isInOwner(trace.siteId(at))
        : isLoopAround(trace.siteId(next));
      return isHome ? next : undefined;
    };
    return new Ways(trace, answer, () => null);
  }

  /** A variable that starts with a literal has no event of its own: the call of its function is close enough. */
  private startOfVariable(source: SourceFile, binding: Binding, use: number): number {
    const { trace } = this.graph;
    const at = this.graph.callAround(use);
    const start = trace.has(at) ? this.graph.node(use) : undefined;
    if (!start || trace.fileOfSite(trace.siteId(use)) !== source.file) return 0;
    const owner = binding.value ? source.enclosingFunction(binding.value) : null;
    return owner && owner === source.enclosingFunction(start) ? at : 0;
  }

  /** The same for a property that was read: decisions that kept it from being written. */
  ofProperty(key: string, object: number, since: number, use: number): Omission[] {
    const sites = this.branchIndex().byProperty.get(key);
    return this.skipped(sites, since, use, (part, of) => this.changesMember(part, of, key, object, use), key);
  }

  /** Whether code changes a property of an object, or its contents when `key` is null. */
  private changesMember(
    part: Node,
    of: SourceFile,
    key: string | null,
    object: number,
    moment: number,
  ): Verdict {
    // Only these have the methods that the source shows; other classes can call anything `push` or `sort`.
    const isBuiltin = COLLECTIONS.has(this.graph.objects.kindOf(object));
    let verdict: Verdict = 'no';
    for (const member of of.changes(part).members) {
      if (member.key !== key) continue;
      const known = this.objectsIn(member.object, of, moment);
      if (known === null) verdict = 'maybe';
      else if (known.has(object)) {
        if (known.isOnly && (key !== null || isBuiltin)) return 'yes';
        verdict = 'maybe';
      }
    }
    return verdict;
  }

  private readonly members = new Map<Node, { moment: number; objects: Set<number> | null }>();

  /** The objects that an expression stood for until some moment; null when that is not known. */
  private objectsIn(node: Node, source: SourceFile, moment: number): ObjectSet | null {
    if (node.type === 'Identifier') {
      const binding = source.bindings.get(node);
      const objects = binding ? this.valuesOf(source).get(binding) : undefined;
      if (!objects || !(objects.events[0]! < moment)) return null;
      return {
        has: (object) => objects.firstOf.get(object)! < moment,
        isOnly: objects.events.length === 1 || objects.events[1]! >= moment,
      };
    }
    if (node.type !== 'MemberExpression' || node.computed || node.property.type !== 'Identifier') return null;
    let known = this.members.get(node);
    if (known?.moment !== moment) {
      const holders = this.holdersIn(node.object, source, moment);
      known = { moment, objects: holders && this.membersOf(holders, node.property.name, moment) };
      this.members.set(node, known);
    }
    const found = known.objects;
    return found && { has: (object) => found.has(object), isOnly: found.size === 1 };
  }

  /** The same as a list. */
  private holdersIn(node: Node, source: SourceFile, moment: number): Iterable<number> | null {
    if (node.type === 'Identifier') {
      const binding = source.bindings.get(node);
      const objects = binding ? this.valuesOf(source).get(binding) : undefined;
      if (!objects) return null;
      const count = lastBefore(objects.events, moment) + 1;
      return count > 0 ? objects.events.slice(0, count).map((id) => this.graph.objectId(id)) : null;
    }
    if (node.type !== 'MemberExpression' || node.computed || node.property.type !== 'Identifier') return null;
    const holders = this.holdersIn(node.object, source, moment);
    return holders && this.membersOf(holders, node.property.name, moment);
  }

  /** What a property of some objects held; null when that was no object everywhere. */
  private membersOf(holders: Iterable<number>, name: string, moment: number): Set<number> | null {
    const found = new Set<number>();
    for (const holder of holders) {
      const value = this.graph.objects.propertyAt(holder, name, moment)?.value;
      if (value?.tag !== Tag.Object) return null;
      found.add(value.payload);
    }
    return found;
  }

  private readonly values = new Map<SourceFile, Map<Binding, FirstObjects>>();
  /** The objects that each variable of a file held. */
  private valuesOf(source: SourceFile): Map<Binding, FirstObjects> {
    let values = this.values.get(source);
    if (!values) {
      values = new Map();
      this.values.set(source, values);
      for (let i = 0; i < source.file.sites.length; i++) {
        const siteId = source.file.siteBase + i;
        const events = this.graph.eventsAt(siteId);
        const name = events.length ? source.boundName(siteId) : null;
        const binding = name && source.bindings.get(name);
        if (!binding) continue;
        let objects = values.get(binding);
        if (!objects) values.set(binding, (objects = { firstOf: new Map(), events: [] }));
        const { firstOf } = objects;
        for (const id of events) {
          const object = this.graph.objectId(id);
          if (object && !(firstOf.get(object)! <= id)) firstOf.set(object, id);
        }
      }
      for (const objects of values.values())
        objects.events = [...objects.firstOf.values()].sort((x, y) => x - y);
    }
    return values;
  }

  /** The first event with each object, usually the one that made it. */
  private readonly firstUse = new Map<number, number>();
  /** The sites where each object was stored; nearly always there is only one. */
  private holdersOf: Map<number, number | Set<number>> | null = null;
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
        const siteId = trace.siteId(id);
        const sites = this.holdersOf.get(value.payload);
        if (sites === undefined) this.holdersOf.set(value.payload, siteId);
        else if (typeof sites !== 'number') sites.add(siteId);
        else if (sites !== siteId) this.holdersOf.set(value.payload, new Set([sites, siteId]));
      }
    }
    const holders = new Set<Binding | string>();
    const sites = this.holdersOf.get(object) ?? [];
    for (const siteId of typeof sites === 'number' ? [sites] : sites) {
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

  /**
   * Decisions that kept something from being added to or removed from an object, as it was at `moment`. Only those
   * between `since` and `until`, when these are given.
   */
  ofContents(object: number, moment: number, since = 0, until = moment): Omission[] {
    const { byHolder } = this.branchIndex();
    const found = new Map<number, Omission>();
    const holders = this.holders(object);
    const start = Math.max(this.firstUse.get(object) ?? moment, since);
    for (const holder of holders) {
      const changesIt = (part: Node, of: SourceFile): Verdict =>
        of.changes(part).contents.has(holder) ? this.changesMember(part, of, null, object, moment) : 'no';
      const name = typeof holder === 'string' ? holder : holder.name;
      for (const edge of this.skipped(byHolder.get(holder), start, until, changesIt, name))
        if (!found.get(edge.to)?.skips) found.set(edge.to, edge);
    }
    return [...found.values()];
  }

  /** The decisions that ended the loops around an event early, before a moment. */
  endsOfLoops(inside: number, moment: number): Omission[] {
    const { trace } = this.graph;
    const found: Omission[] = [];
    let last = 0;
    for (let at = trace.decision(inside); trace.has(at); at = trace.decision(at)) {
      const site = trace.siteId(at);
      if (ENTERS.has(trace.kind(at))) break;
      const loop = this.graph.node(at);
      // Every round of some loops runs under the round before.
      if (site === last || !loop || !LOOPS.test(loop.type)) continue;
      last = site;
      const jump = this.jumpOutOf(loop, this.lastRound(at, moment), moment);
      if (jump) found.push({ to: jump, kind: 'omission', mode: 'run' });
    }
    return found;
  }

  /** The last round of a loop that has begun before a moment; 0 when the loop came to its end before. */
  private lastRound(round: number, moment: number): number {
    const { trace } = this.graph;
    const events = this.graph.eventsAt(trace.siteId(round));
    const isChain = trace.kind(round) === EventKind.Branch;
    const end = Math.min(this.graph.endOfCall(round), moment);
    let last = round;
    for (let i = lastBefore(events, round + 1) + 1; i < events.length && events[i]! <= moment; i++) {
      const id = events[i]!;
      const isSame = isChain
        ? id <= end
        : trace.decision(id) === trace.decision(round) && trace.a(id) === trace.a(round) && trace.c(id) !== 0;
      if (!isSame) break;
      if (!this.graph.isTrue(id)) return 0;
      last = id;
    }
    return last;
  }

  /** The condition in the last round of a loop that led to a jump out of it; 0 when there was none. */
  private jumpOutOf(loop: Node, round: number, moment: number): number {
    if (round === 0) return 0;
    const { trace } = this.graph;
    const file = trace.fileOfSite(trace.siteId(round))!;
    const source = this.graph.source(file);
    for (let id = Math.min(this.graph.endOfCall(round), moment); id > round; id--) {
      if (trace.kind(id) !== EventKind.Branch || trace.fileOfSite(trace.siteId(id)) !== file) continue;
      const node = this.graph.node(id);
      if (node?.type !== 'IfStatement' || node.start < loop.start || node.end > loop.end) continue;
      const arm = this.graph.isTrue(id) ? node.consequent : node.alternate;
      if (arm && source.jumpsOut(arm, loop)) return id;
    }
    return 0;
  }

  private skipped(
    sites: BranchSite[] | undefined,
    from: number,
    to: number,
    changesIt: (part: Node, of: SourceFile) => Verdict,
    name: string,
  ): Omission[] {
    const found: Omission[] = [];
    for (const { siteId, arms } of sites ?? []) {
      const source = this.graph.source(this.graph.trace.fileOfSite(siteId)!);
      const { taken, avoided } = this.outcomes(siteId);
      const add = (events: number[], parts: Node[]): void => {
        const last = lastBefore(events, to);
        if (last < 0 || events[last]! <= from) return;
        const verdicts = parts.map((part) => {
          const one = changesIt(part, source);
          return one === 'yes' && arms.unsure?.has(part) ? 'maybe' : one;
        });
        const verdict = verdicts.find((one) => one === 'yes') ?? verdicts.find((one) => one === 'maybe');
        if (!verdict) return;
        for (let i = last; i >= 0 && i > last - MOST_OMISSIONS && events[i]! > from; i--) {
          const edge: Omission = { to: events[i]!, kind: 'omission', mode: 'run' };
          if (verdict === 'yes') edge.skips = name;
          found.push(edge);
        }
      };
      add(avoided, arms.yes);
      add(taken, arms.no);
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

function remembered<K, V>(find: (key: K) => V): (key: K) => V {
  const known = new Map<K, V>();
  return (key) => {
    let value = known.get(key);
    if (value === undefined) known.set(key, (value = find(key)));
    return value;
  };
}
