import type { Binding, Node } from '../instrument/scope.js';
import { SiteKind } from '../instrument/sites.js';
import { EventKind, ObjectKind, Tag } from '../trace/kinds.js';
import { type Edge, type Graph, lastBefore } from './graph.js';
import { Kept, type Skipped } from './kept.js';
import { addAll } from './lists.js';
import { Readers } from './readers.js';
import type { Arms, Change, Member, Moment, SourceFile } from './source.js';
import { ENTERS, LOOPS } from './variables.js';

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

/**
 * Whether skipped code would have changed what is asked for; `maybe` when that is not certain. `late`: only after a
 * wait, so it depends on the code that uses the value.
 */
type Verdict = 'yes' | 'late' | 'maybe' | 'no';
const VERDICTS: Verdict[] = ['yes', 'late', 'maybe', 'no'];
const stronger = (a: Verdict, b: Verdict): Verdict => (VERDICTS.indexOf(a) < VERDICTS.indexOf(b) ? a : b);
const BY_MOMENT: Record<Moment, Verdict> = { 'at once': 'yes', 'after a wait': 'late', sometime: 'maybe' };
const verdictOf = (changes: Change[]): Verdict =>
  changes.reduce<Verdict>((all, { comes }) => stronger(all, BY_MOMENT[comes]), 'no');

/** The verdict for one run of the decision that skipped the code. */
type Judge = (at: number) => Verdict;
/** Judges a part of the skipped code. */
type Changes = (part: Node, skipped: Skipped) => Verdict | Judge;
type Omission = Edge & { kind: 'omission' };

/** Skipped code that changes a property whose name is another one each time. */
interface ComputedChange {
  member: Member;
  source: SourceFile;
  /** The code would have come to the change, and its object and its key would still have been the same. */
  isSure: boolean;
  /** The decisions that skipped it, by the name that the property would have had. */
  byKey: Map<string, number[]>;
}

/** Skipped changes that are listed per decision, latest first. */
const MOST_OMISSIONS = 40;
/** Runs of a decision that are looked at for them. */
const MOST_JUDGED = 400;
/** Runs of a decision that are looked at for the names of properties, latest first. */
const MOST_NAMED = 20_000;

const STORES = new Set<EventKind>([
  EventKind.Assign,
  EventKind.Param,
  EventKind.Write,
  EventKind.Create,
  EventKind.Call,
  EventKind.NativeCall,
]);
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
  private readonly kept = new Kept();
  private readonly readers: Readers;

  constructor(private readonly graph: Graph) {
    this.readers = new Readers(graph);
  }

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
   * Decisions between `definition` and `user`, an event that needs the value, whose other outcome could have stored
   * another value. They explain values that are wrong because something did not happen.
   */
  ofVariable(definition: number, user: number): Omission[] {
    const { trace } = this.graph;
    if (definition === 0 || !trace.has(user)) return [];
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
    const use = this.readers.of(user, definition, binding, source);
    if (use === 0) return [];
    const sites = this.branchIndex().byBinding.get(binding);
    const from = definition > 0 ? definition : this.startOfVariable(source, binding, use);
    const changesIt: Changes = (part, by) => {
      const { bindings, sets } = by.source.changes(part);
      return bindings.has(binding) ? verdictOf(sets.filter((set) => set.binding === binding)) : 'no';
    };
    const found = this.skipped(sites, from, use, changesIt, binding.name);
    if (found.length === 0) return found;
    // The same variable of another call or of another round is not this one.
    const { variables } = this.graph;
    const scope = binding.scope.node;
    const home = variables.homeOf(definition > 0 ? definition : use, source, scope);
    for (const edge of found)
      if (home === null || variables.homeOf(edge.to, source, scope) !== home) delete edge.skips;
    return found;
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
    const changesIt: Changes = (part, skipped) => this.changesMember(part, skipped, key, object, use);
    const found = this.skipped(sites, since, use, changesIt, key);
    addAll(found, this.ofComputed(key, object, since, use));
    return found;
  }

  /** The same for code such as `settings[name] = value`. */
  private ofComputed(key: string, object: number, since: number, use: number): Omission[] {
    const { byHolder } = this.branchIndex();
    const sites = new Set<BranchSite>();
    for (const holder of this.holders(object)) for (const site of byHolder.get(holder) ?? []) sites.add(site);
    const found: Omission[] = [];
    for (const site of sites)
      for (const { member, source, isSure, byKey } of this.computedAt(site)) {
        const events = byKey.get(key) ?? [];
        for (let i = lastBefore(events, use); i >= 0 && events[i]! > since; i--) {
          if (found.length >= MOST_OMISSIONS) return found;
          const holder = this.graph.variables.valueBefore(events[i]!, member.object.node, source);
          if (holder && (holder.tag !== Tag.Object || holder.payload !== object)) continue;
          const edge: Omission = { to: events[i]!, kind: 'omission', mode: 'run' };
          const isInTime =
            member.comes === 'at once' ||
            (member.comes === 'after a wait' && this.isWaitedFor(events[i]!, use));
          if (holder && isSure && isInTime) edge.skips = key;
          found.push(edge);
        }
      }
    return found;
  }

  private readonly computed = new Map<BranchSite, ComputedChange[]>();
  private computedAt(site: BranchSite): ComputedChange[] {
    let found = this.computed.get(site);
    if (found) return found;
    this.computed.set(site, (found = []));
    const { arms } = site;
    const { taken, avoided } = this.outcomes(site.siteId);
    for (const [events, parts] of [[avoided, arms.yes] as const, [taken, arms.no] as const]) {
      const skipped = this.skippedBy(site, parts);
      const { source } = skipped;
      for (const part of parts)
        for (const member of source.changes(part).members) {
          const { computed, object } = member;
          // At the decision, a variable of the called function has no value or that of another call.
          if (!computed || computed.calls.length > 0) continue;
          const finds = [object, computed].map((name) => this.kept.finds(name, member, skipped));
          if (finds.includes('something else') || (object.calls.length > 0 && finds[0] !== 'the same'))
            continue;
          const isSure = !finds.includes('unknown') && !arms.unsure?.has(part);
          found.push({ member, source, isSure, byKey: this.byKeyBefore(events, computed.node, source) });
        }
    }
    return found;
  }

  private skippedBy({ siteId }: BranchSite, parts: Node[]): Skipped {
    const { trace } = this.graph;
    const source = this.graph.source(trace.fileOfSite(siteId)!);
    const [kind] = trace.site(siteId)!;
    return { source, by: decidingNode(source, source.node(siteId)!, kind), parts };
  }

  private byKeyBefore(events: number[], node: Node, source: SourceFile): Map<string, number[]> {
    const byKey = new Map<string, number[]>();
    for (const id of events.slice(-MOST_NAMED)) {
      const key = this.graph.variables.keyBefore(id, node, source);
      if (key === null) continue;
      const known = byKey.get(key);
      if (known) known.push(id);
      else byKey.set(key, [id]);
    }
    return byKey;
  }

  /**
   * Whether code changes a property of an object, or its contents when `key` is null. That is certain only for the
   * contents of `holder`.
   */
  private changesMember(
    part: Node,
    skipped: Skipped,
    key: string | null,
    object: number,
    moment: number,
    holder: Binding | string | null = null,
  ): Verdict | Judge {
    const { source } = skipped;
    // Only these have the methods that the source shows; other classes can call anything `push` or `sort`.
    const isSure = key !== null || COLLECTIONS.has(this.graph.objects.kindOf(object));
    let verdict: Verdict = 'no';
    const open: { node: Node; comes: Moment }[] = [];
    for (const member of source.changes(part).members) {
      if (member.key !== key) continue;
      const { node } = member.object;
      const known = this.objectsIn(node, source, moment);
      if (known && !known.has(object)) continue;
      const isOther = key === null && source.holder(node) !== holder;
      // The skipped code can change another object than the one that the variable holds at the decision.
      if (isOther || this.kept.finds(member.object, member, skipped) !== 'the same')
        verdict = stronger(verdict, 'maybe');
      else if (isSure && known?.isOnly && isOnlyOne(node, source))
        verdict = stronger(verdict, BY_MOMENT[member.comes]);
      else open.push({ node, comes: member.comes });
    }
    if (open.length === 0 || verdict === 'yes') return verdict;
    return (at) => {
      let one: Verdict = verdict;
      for (const { node, comes } of open) {
        const value = this.graph.variables.valueBefore(at, node, source);
        const isIt = value?.tag === Tag.Object && value.payload === object;
        if (isIt || !value) one = stronger(one, isIt && isSure ? BY_MOMENT[comes] : 'maybe');
      }
      return one;
    };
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
    const key = node.type === 'MemberExpression' ? source.keyOf(node) : null;
    if (key === null || node.type !== 'MemberExpression') return null;
    let known = this.members.get(node);
    if (known?.moment !== moment) {
      const holders = this.holdersIn(node.object, source, moment);
      known = { moment, objects: holders && this.membersOf(holders, key, moment) };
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
    const key = node.type === 'MemberExpression' ? source.keyOf(node) : null;
    if (key === null || node.type !== 'MemberExpression') return null;
    const holders = this.holdersIn(node.object, source, moment);
    return holders && this.membersOf(holders, key, moment);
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
      const changesIt: Changes = (part, skipped) =>
        skipped.source.changes(part).contents.has(holder)
          ? this.changesMember(part, skipped, null, object, moment, holder)
          : 'no';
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
    changesIt: Changes,
    name: string,
  ): Omission[] {
    const found: Omission[] = [];
    for (const site of sites ?? []) {
      const { arms } = site;
      const { taken, avoided } = this.outcomes(site.siteId);
      const add = (events: number[], parts: Node[]): void => {
        const last = lastBefore(events, to);
        if (last < 0 || events[last]! <= from) return;
        const skipped = this.skippedBy(site, parts);
        const firstWait = parts.findIndex((part) => skipped.source.changes(part).waits);
        const judges = parts
          .map((part, i) => ({
            judge: changesIt(part, skipped),
            isSure: !arms.unsure?.has(part),
            isLate: firstWait >= 0 && i > firstWait,
          }))
          .filter(({ judge }) => judge !== 'no');
        if (judges.length === 0) return;
        let count = 0;
        for (let i = last; i >= 0 && i > last - MOST_JUDGED && events[i]! > from; i--) {
          const at = events[i]!;
          const verdicts = judges.map(({ judge, isSure, isLate }): Verdict => {
            const one = typeof judge === 'string' ? judge : judge(at);
            const isInTime = one === 'late' || (one === 'yes' && isLate) ? this.isWaitedFor(at, to) : true;
            return one === 'no' || (one !== 'maybe' && isSure && isInTime) ? one : 'maybe';
          });
          const edge: Omission = { to: at, kind: 'omission', mode: 'run' };
          if (verdicts.includes('yes') || verdicts.includes('late')) edge.skips = name;
          else if (!verdicts.includes('maybe')) continue;
          found.push(edge);
          if (++count >= MOST_OMISSIONS) break;
        }
      };
      add(avoided, arms.yes);
      add(taken, arms.no);
    }
    return found;
  }

  private around: { use: number; calls: Set<number> } | null = null;
  /** The calls that were running at an event, from the innermost one on. */
  private callsAround(use: number): Set<number> {
    if (this.around?.use === use) return this.around.calls;
    const calls = new Set<number>();
    for (let call = this.graph.callAround(use); !calls.has(call); call = this.callOutside(call))
      calls.add(call);
    this.around = { use, calls };
    return calls;
  }

  private callOutside(call: number): number {
    const { trace } = this.graph;
    return trace.has(call) ? this.graph.callAround(trace.decision(call)) : call;
  }

  /** Whether the code around `use` goes on only after the end of the calls that a decision was made in. */
  private isWaitedFor(decision: number, use: number): boolean {
    const { trace } = this.graph;
    const around = this.callsAround(use);
    for (let call = this.graph.callAround(decision); !around.has(call); call = this.callOutside(call)) {
      const file = trace.has(call) ? trace.fileOfSite(trace.siteId(call)) : undefined;
      const node = file && this.graph.node(call);
      if (!node || !this.graph.source(file).waitsFor(node)) return false;
    }
    return true;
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

/** Whether there is only one variable of this name during the whole run, which never gets another value. */
function isOnlyOne(node: Node, source: SourceFile): boolean {
  const binding = node.type === 'Identifier' && source.bindings.get(node);
  return !!binding && !binding.assigned && binding.scope.node.type === 'Program';
}
