import type { Node } from '../instrument/scope.js';
import { engineOffset } from './engine.js';
import { SiteKind } from '../instrument/sites.js';
import type { TraceFile } from '../trace/format.js';
import { AssignmentEffect, EventKind, momentBefore, momentBeforeChange, Tag } from '../trace/kinds.js';
import { oneLine } from './format.js';
import type { Investigation } from './questions.js';

/** An expression or a variable in the source that had a value. */
export interface Place {
  /** Its range, counted from 1; the end is behind the last character. */
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
  /** Where its last value comes from: an event, or a negative number for a value that the source itself fixes. */
  event: number;
  /** The last value. */
  value: string;
  /** How many values it had: one for each time that the place was reached. */
  count: number;
  /** The last `MOST_VALUES` of them, in the order of the run. */
  values: { event: number; value: string }[];
}

/** A value that a place had. */
export interface Had {
  /** The event at which the place had it. */
  id: number;
  /** Where it came from. */
  origin: number;
  /** It was assigned there, but not stored. */
  isAttempt?: boolean;
}
export interface Known {
  start: number;
  end: number;
  /** Values that the place itself got (or was assigned without effect), or else those that the code around it took from there, by the site. */
  own: Had[];
  used: Map<number, Had[]>;
  /** Values that only one event has used, such as one that ended a chain with `?.` or made the code around it fail. */
  single: Had[];
  /** Whether `own` holds what was stored there. */
  isTarget: boolean;
}

const LARGEST_VALUE = 100;
const MOST_VALUES = 20;
const NO_VALUE = /^(Literal|(Arrow)?FunctionExpression|ClassExpression|Super|Import|MetaProperty)$/;
const RESULTS = new Set<EventKind>([
  ...[EventKind.Assign, EventKind.Operation, EventKind.Read, EventKind.ReadComputed, EventKind.Pick],
  ...[
    EventKind.Call,
    EventKind.NativeCall,
    EventKind.Create,
    EventKind.Text,
    EventKind.Await,
    EventKind.Yield,
  ],
]);
/** Calls of builtins have such events too, for what they change. */
const WRITES = new Set<EventKind>([EventKind.Write, EventKind.Attempt]);

/** Everything in a file that had a value. */
export class Places {
  private readonly known = new Map<string, Known>();

  constructor(
    private readonly investigation: Investigation,
    private readonly file: TraceFile,
  ) {
    const { graph } = investigation;
    const source = graph.source(this.file);
    this.file.sites.forEach((_, i) => {
      const siteId = this.file.siteBase + i;
      const events = graph.eventsAt(siteId);
      const node = events.length ? source.node(siteId) : undefined;
      if (node) this.addSite(siteId, node, events);
    });
    this.addFixed();
  }

  /** In the order of the source; what is around another place comes first. */
  list(): Place[] {
    return [...this.known.values()]
      .sort((x, y) => x.start - y.start || y.end - x.end)
      .flatMap((known) => this.place(known) ?? []);
  }

  /** The places on a line that have a certain text. */
  matching(line: number, text: string): Known[] {
    const { trace, graph } = this.investigation;
    const source = graph.source(this.file);
    return [...this.known.values()].filter(
      (known) =>
        trace.placeAt(this.file, known.start).line === line &&
        this.valuesOf(known).length > 0 &&
        oneLine(source.text(known)) === text,
    );
  }

  /** In the order of the run. */
  valuesOf({ own, used, single }: Known): Had[] {
    let had = own;
    // Each part of a pattern uses the value that the pattern takes apart.
    if (had.length === 0) for (const list of used.values()) if (list.length > had.length) had = list;
    if (own.length === 0) had = [...had, ...single];
    return had.toSorted((x, y) => x.id - y.id);
  }

  private place(known: Known): Place | null {
    const { start, end } = known;
    const { trace, notes } = this.investigation;
    const had = this.valuesOf(known).filter(({ isAttempt }) => !isAttempt);
    if (had.length === 0) return null;
    const values = had.slice(-MOST_VALUES).map(({ id, origin }) => ({
      event: origin,
      value: notes.format.origin(origin, id, LARGEST_VALUE),
    }));
    const from = trace.placeAt(this.file, start);
    const to = trace.placeAt(this.file, end);
    return {
      line: from.line,
      column: from.column,
      endLine: to.line,
      endColumn: to.column,
      ...values.at(-1)!,
      count: had.length,
      values,
    };
  }

  private knownAt({ start, end }: Node): Known {
    const key = `${start}:${end}`;
    let known = this.known.get(key);
    if (!known) {
      known = { start, end, own: [], used: new Map(), single: [], isTarget: false };
      this.known.set(key, known);
    }
    return known;
  }

  private addSite(siteId: number, node: Node, events: number[]): void {
    const { trace, graph } = this.investigation;
    const source = graph.source(this.file);
    const isOldValue = node.type === 'UpdateExpression' && !node.prefix;
    // `a.n += 1` also reads `a.n`, but the place is told by what it stores.
    const parent = source.parent(node);
    const isTarget = node.type === 'MemberExpression' && !!parent && targetNode(parent) === node;
    const isValue = isExpression(node) && !isOldValue && !isTarget;
    const decided = new Set(
      events.filter((id) => trace.kind(id) === EventKind.Pick).map((id) => trace.b(id)),
    );
    const stored: number[] = [];
    let target: Node | null = null;
    if (this.file.sites[siteId - this.file.siteBase]![0] === SiteKind.Optional) this.addEnds(node, events);
    for (const id of events) {
      const kind = trace.kind(id);
      if (kind === EventKind.Print || this.investigation.isCallbackOf(id)) continue;
      // The event itself can change the value.
      const before = this.momentBeforeStart(id);
      for (const [part, origin] of this.parts(id, node, siteId)) {
        const isReceiver = node.type === 'CallExpression' && this.isObjectOf(node.callee, part);
        // The access of the method has used it already, unless it was found without one.
        if (isReceiver && trace.has(trace.a(id)) && graph.node(trace.a(id)) === node.callee) continue;
        this.addUse(part, { id: before, origin }, isReceiver ? null : siteId);
      }
      if (kind === EventKind.Throw && trace.b(id) === 0 && engineOffset(trace, id) === null)
        this.addFailed(id, node);
      const value = trace.value(id);
      if (value?.tag === Tag.Open) continue;
      if (this.investigation.targetOf(id, node) !== null) {
        stored.push(id);
        target ??= source.boundName(siteId) ?? targetNode(node);
      }
      if (!isValue || !this.isResult(id, node, decided.has(id))) continue;
      const origin = kind === EventKind.Write || kind === EventKind.Attempt ? this.assigned(id) : id;
      if (origin !== 0) this.knownAt(node).own.push({ id: graph.doneAt(id), origin });
    }
    if (!target) return;
    const final = this.investigation.finalValues(stored);
    // `i++` gives what `i` was, after a conversion to a number.
    if (isOldValue && target.type === 'Identifier') {
      const had = this.knownAt(node).own;
      for (const id of final) had.push({ id, origin: trace.a(id) });
    }
    const known = this.knownAt(target);
    const { own } = known;
    if (target === node) own.length = 0;
    known.isTarget = true;
    for (const id of final) own.push({ id, origin: id, isAttempt: trace.kind(id) === EventKind.Attempt });
  }

  /** `node`: an access or a call with `?.`, which has events only when it ends the chain. */
  private addEnds(node: Node, events: number[]): void {
    const { trace, graph } = this.investigation;
    const source = graph.source(this.file);
    const base =
      node.type === 'MemberExpression' ? node.object : node.type === 'CallExpression' ? node.callee : null;
    let chain: Node | undefined = node;
    while (chain && chain.type !== 'ChainExpression') chain = source.parent(chain);
    const isPart = !!chain && (chain.start !== node.start || chain.end !== node.end);
    for (const id of events) {
      const kind = trace.kind(id);
      if (kind === EventKind.Branch && base)
        this.addUse(base, { id: momentBefore(id), origin: trace.a(id) }, null);
      // The chain as a whole is undefined, too.
      if (kind === EventKind.Pick && isPart) this.knownAt(chain!).own.push({ id, origin: id });
    }
  }

  /** The parts of an expression that had a value before the expression failed. */
  private addFailed(id: number, node: Node): void {
    const { graph, trace } = this.investigation;
    // In `a.n += 1` the addition can fail instead, and its own event has all the parts.
    if (trace.value(trace.a(id))?.tag === Tag.Open) return;
    const culprit = this.culprit(node);
    if (culprit) this.addUse(culprit, { id: momentBefore(id), origin: trace.a(id) }, null);
    const target = node.type === 'AssignmentExpression' ? node.left : node;
    const others: Node[] = target.type === 'MemberExpression' && target.computed ? [target.property] : [];
    if (node.type === 'AssignmentExpression') others.push(node.right);
    if (node.type === 'CallExpression' || node.type === 'NewExpression') others.push(...node.arguments);
    const source = graph.source(this.file);
    for (const other of others) {
      const binding = source.bindings.get(other);
      const origin = binding && graph.variables.storeBefore(id, binding, source);
      if (origin && !this.canBeLater(origin, id, node, other))
        this.addUse(other, { id: momentBefore(id), origin }, null);
    }
  }

  /** Whether a variable can have got its value after `part` of an expression, which then has read another one. */
  private canBeLater(store: number, failed: number, node: Node, part: Node): boolean {
    const { trace } = this.investigation;
    const source = this.investigation.graph.source(this.file);
    if (source.bindings.get(part)?.assigned && source.changes(node).waits) return true;
    const start = trace.decision(failed);
    for (let at = store; trace.has(at) && at > start; at = trace.decision(at)) {
      if (trace.decision(at) !== start) continue;
      const siteId = trace.siteId(at);
      const [, from, to] = trace.site(siteId) ?? [0, -1, -1];
      return trace.fileOfSite(siteId) === this.file && from >= part.end && to <= node.end;
    }
    return false;
  }

  /** The part of an expression that an error is about when the expression itself has failed. */
  private culprit(node: Node): Node | null {
    switch (node.type) {
      case 'AssignmentExpression':
        return node.left.type === 'MemberExpression' ? node.left.object : null;
      case 'CallExpression':
      case 'NewExpression':
        return node.callee;
      case 'ForOfStatement':
        return node.right;
      case 'ObjectPattern':
      case 'ArrayPattern':
        return this.takenApart(node);
      default:
        return null;
    }
  }

  private isObjectOf(access: Node, node: Node): boolean {
    return access.type === 'MemberExpression' && access.object === node;
  }

  /** `siteId`: the place of the event that used the value; null when no other event has used it at this time. */
  private addUse(node: Node, had: Had, siteId: number | null): void {
    // An origin of 0 says that it is not known where the value comes from.
    if (had.origin === 0 || !isExpression(node)) return;
    // `Math` and `console` always are the same.
    if (this.investigation.trace.site(-had.origin)?.[0] === SiteKind.Global) return;
    const { single, used } = this.knownAt(node);
    const list = siteId === null ? single : used.get(siteId);
    if (list) list.push(had);
    else used.set(siteId!, [had]);
  }

  /** The parts of an expression whose values an event has used. */
  private parts(id: number, node: Node, siteId: number): [Node, number][] {
    const { trace, graph } = this.investigation;
    const source = graph.source(this.file);
    const a = trace.a(id);
    switch (trace.kind(id)) {
      case EventKind.Throw:
        if (engineOffset(trace, id) !== null) return [];
        // Only these name the operand and not a call.
        if (node.type !== 'MemberExpression' && node.type !== 'ThrowStatement') return [];
        break;
      case EventKind.Assign: {
        const parent = source.parent(node);
        if (parent?.type === 'VariableDeclarator' && parent.init && parent.id.type === 'Identifier')
          return [[parent.init, a]];
        break;
      }
      case EventKind.Write:
      case EventKind.Attempt: {
        const target = targetNode(node);
        if (target?.type !== 'MemberExpression') break;
        const parts: [Node, number][] = [...this.investigation.operands(id), [target.object, a]];
        if (target.computed) parts.push([target.property, trace.list(trace.c(id), 2)]);
        return parts;
      }
      case EventKind.Pick:
        if (node.type !== 'ConditionalExpression') break;
        return [[graph.isTrue(trace.b(id)) ? node.consequent : node.alternate, a]];
      case EventKind.ItemsEnd:
        if (trace.c(id) > 0 || isAsyncLoop(node)) return [];
        break;
      case EventKind.Read:
      case EventKind.Item:
        if (isAsyncLoop(node)) return [];
        if (trace.kind(id) === EventKind.Item && !this.isFirstItem(siteId, id)) return [];
        if (node.type !== 'MemberExpression' && node.type !== 'ForOfStatement') {
          const taken = this.takenApart(node);
          return taken ? [[taken, a]] : [];
        }
        break;
      case EventKind.Return:
        // The body of an arrow function.
        if (isExpression(node)) return [[node, a]];
        break;
      case EventKind.Part:
        // It comes with the access itself.
        return [];
      case EventKind.Yield:
        // Without an origin, this can also be the value that the generator got back.
        return node.type === 'YieldExpression' && node.argument ? [[node.argument, a]] : [];
      case EventKind.Create: {
        const at = trace.c(id);
        const origins = new Map<string, number>();
        for (let i = 0; i < trace.list(at, 1); i++)
          origins.set(graph.objects.keyText(trace.list(at, 2 + 2 * i)), trace.list(at, 3 + 2 * i));
        return [...partsOf(node)].map(([key, part]) => [part, origins.get(key) ?? 0]);
      }
      case EventKind.ReadComputed:
        if (node.type === 'MemberExpression' && node.computed)
          return [...this.investigation.operands(id), [node.property as Node, trace.list(trace.c(id), 2)]];
        break;
    }
    return this.file.sites[siteId - this.file.siteBase]![0] === SiteKind.Optional
      ? []
      : this.investigation.operands(id);
  }

  /** Before an access has done anything. A getter, a setter or the trap of a proxy runs before the event of the access. */
  private momentBeforeStart(id: number): number {
    const { trace } = this.investigation;
    const kind = trace.kind(id);
    if (kind === EventKind.Read || kind === EventKind.ReadComputed) {
      const from = trace.b(id);
      const entry = trace.has(from) && trace.kind(from) === EventKind.Return ? trace.b(from) : 0;
      const isGetter = trace.has(entry) && trace.kind(entry) === EventKind.Entry && trace.b(entry) === 1;
      return momentBefore(isGetter && trace.decision(entry) === trace.decision(id) ? entry : id);
    }
    const effect = kind === EventKind.Attempt ? trace.list(trace.c(id), 3) : AssignmentEffect.Stored;
    if (effect !== AssignmentEffect.Setter && effect !== AssignmentEffect.Proxy) return momentBefore(id);
    for (let at = id - 1; at > 0 && trace.has(at); at--)
      if (trace.decision(at) === trace.decision(id) && trace.kind(at) === EventKind.Entry)
        return momentBefore(at);
      else if (trace.decision(at) === trace.decision(id)) break;
    // Without a trap, the target gets the value, which the recorder notices afterwards.
    let start = id;
    while (trace.has(start - 1) && trace.kind(start - 1) === EventKind.Foreign) start--;
    return start < id ? momentBeforeChange(start) : momentBefore(id);
  }

  /** Whether an event gives the value of an expression, and not only that of a part or a side effect. */
  private isResult(id: number, node: Node, isDecided: boolean): boolean {
    const kind = this.investigation.trace.kind(id);
    if (kind === EventKind.Yield) return this.isReceived(id, node);
    if (kind === EventKind.Branch) return !isDecided && this.isShortened(id, node);
    // `o.count += 1` first computes and then writes.
    return targetNode(node)?.type === 'MemberExpression' ? WRITES.has(kind) : RESULTS.has(kind);
  }

  /** The value of an assignment to a property is what was assigned, although another value or none can be stored. */
  private assigned(id: number): number {
    const { trace } = this.investigation;
    const given = trace.value(trace.b(id));
    const stored = trace.value(id);
    const isSame = given && stored && given.tag === stored.tag && Object.is(given.payload, stored.payload);
    return isSame ? id : trace.b(id);
  }

  /** Whether a generator got a value back from `next`, instead of handing one out. */
  private isReceived(id: number, node: Node): boolean {
    const { trace } = this.investigation;
    if (node.type === 'YieldExpression' && node.delegate) return false;
    return trace.a(id) === 0 && (trace.b(id) !== 0 || trace.value(id)?.tag === Tag.Undefined);
  }

  /** Whether the left side of `&&`, `||` or `??` already was the result. */
  private isShortened(id: number, node: Node): boolean {
    if (node.type !== 'LogicalExpression' && node.type !== 'AssignmentExpression') return false;
    return this.investigation.graph.isTrue(id) !== node.operator.startsWith('&&');
  }

  /**
   * A loop takes many elements, but looks up the collection once. Each part of a pattern has a site of its own, which
   * always takes the same position first.
   */
  private isFirstItem(siteId: number, id: number): boolean {
    const { trace, graph } = this.investigation;
    const first = graph.eventsAt(siteId).find((other) => trace.kind(other) === EventKind.Item)!;
    if (trace.c(first) >= 0) return trace.c(id) === trace.c(first);
    // `for await` and `for…in` do not count, but each round depends on the one before.
    for (let at = trace.decision(id); at > 0 && trace.has(at); at = trace.decision(at)) {
      if (trace.siteId(at) === siteId) return false;
      if (trace.kind(at) === EventKind.Call || trace.kind(at) === EventKind.Entry) return true;
    }
    return true;
  }

  /** For a part of a pattern in a declaration: the expression that the declaration takes apart. */
  private takenApart(node: Node): Node | null {
    const source = this.investigation.graph.source(this.file);
    let pattern: Node | undefined = node;
    while (pattern && !pattern.type.endsWith('Pattern')) pattern = source.parent(pattern);
    const parent = pattern && source.parent(pattern);
    return parent?.type === 'VariableDeclarator' && parent.id === pattern ? (parent.init ?? null) : null;
  }

  /** Names that always have the same value have no event where they are declared. */
  private addFixed(): void {
    const { graph } = this.investigation;
    const source = graph.source(this.file);
    const reach = this.investigation.reach(this.file);
    this.file.sites.forEach(([kind, start, end], i) => {
      if (kind !== SiteKind.Constant) return;
      const parent = source.parent(source.nodeAt(start, end)!);
      if (parent?.type !== 'VariableDeclarator') return;
      const { line } = this.investigation.trace.placeAt(this.file, parent.start);
      if (reach.at(line).kind !== 'ran') return;
      this.knownAt(parent.id).own.push({ id: 0, origin: -(this.file.siteBase + i) });
    });
  }
}

const isExpression = (node: Node): boolean =>
  /Expression$|^Identifier$|^TemplateLiteral$/.test(node.type) && !NO_VALUE.test(node.type);

/** The collection of `for await` can change before the first element is there, and nothing tells how it was before. */
const isAsyncLoop = (node: Node): boolean => node.type === 'ForOfStatement' && node.await;

/** What an assignment to a property gives a value to. */
function targetNode(node: Node): Node | null {
  if (node.type === 'AssignmentExpression') return node.left as Node;
  return node.type === 'UpdateExpression' ? (node.argument as Node) : null;
}

/** The values in the literal of an object or an array that end up under a key that the source tells. */
function partsOf(node: Node): Map<string, Node> {
  const parts = new Map<string, Node>();
  if (node.type === 'ArrayExpression') {
    if (node.elements.some((element) => element?.type === 'SpreadElement')) return parts;
    node.elements.forEach((element, i) => element && parts.set(String(i), element));
  }
  if (node.type !== 'ObjectExpression') return parts;
  for (const property of node.properties) {
    // It can replace anything in front of it.
    if (property.type === 'SpreadElement' || property.computed) {
      parts.clear();
      continue;
    }
    const { key, value, kind } = property;
    const name = key.type === 'Identifier' ? key.name : String((key as { value: unknown }).value);
    if (kind === 'init') parts.set(name, value);
    else parts.delete(name);
  }
  return parts;
}
