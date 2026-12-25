import type { Node } from '../instrument/scope.js';
import { SiteKind } from '../instrument/sites.js';
import type { TraceFile } from '../trace/format.js';
import { EventKind, Tag } from '../trace/kinds.js';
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
  /** How many values it had. */
  count: number;
}

interface Had {
  /** The event at which the place had the value. */
  id: number;
  origin: number;
}
interface Known {
  start: number;
  end: number;
  /** Values that the place itself got, or else those that the code around it took from there, by the site. */
  own: Had[];
  used: Map<number, Had[]>;
}

const LARGEST_VALUE = 100;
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

/** Everything in a file that had a value, in the order of the source; what is around another place comes first. */
export class Places {
  private readonly known = new Map<string, Known>();

  constructor(
    private readonly investigation: Investigation,
    private readonly file: TraceFile,
  ) {}

  list(): Place[] {
    const { graph } = this.investigation;
    const source = graph.source(this.file);
    this.file.sites.forEach((_, i) => {
      const siteId = this.file.siteBase + i;
      const events = graph.eventsAt(siteId);
      const node = events.length ? source.node(siteId) : undefined;
      if (node) this.addSite(siteId, node, events);
    });
    this.addFixed();
    return [...this.known.values()]
      .sort((x, y) => x.start - y.start || y.end - x.end)
      .flatMap((known) => this.place(known) ?? []);
  }

  private place({ start, end, own, used }: Known): Place | null {
    const { trace, notes } = this.investigation;
    let had = own;
    // A receiver is used by the access of the method and by the call.
    if (had.length === 0) for (const list of used.values()) if (list.length > had.length) had = list;
    const last = had.reduce<Had | null>((x, y) => (!x || y.id > x.id ? y : x), null);
    if (!last) return null;
    const from = trace.placeAt(this.file, start);
    const to = trace.placeAt(this.file, end);
    return {
      line: from.line,
      column: from.column,
      endLine: to.line,
      endColumn: to.column,
      event: last.origin,
      value: notes.format.origin(last.origin, last.id, LARGEST_VALUE),
      count: had.length,
    };
  }

  private knownAt({ start, end }: Node): Known {
    const key = `${start}:${end}`;
    let known = this.known.get(key);
    if (!known) this.known.set(key, (known = { start, end, own: [], used: new Map() }));
    return known;
  }

  private addSite(siteId: number, node: Node, events: number[]): void {
    const { trace, graph } = this.investigation;
    const source = graph.source(this.file);
    const isValue = isExpression(node) && !(node.type === 'UpdateExpression' && !node.prefix);
    const decided = new Set(
      events.filter((id) => trace.kind(id) === EventKind.Pick).map((id) => trace.b(id)),
    );
    const stored: number[] = [];
    let target: Node | null = null;
    for (const id of events) {
      const kind = trace.kind(id);
      if (kind === EventKind.Print || this.investigation.isCallbackOf(id)) continue;
      for (const [part, origin] of this.parts(id, node, siteId)) this.addUse(siteId, part, { id, origin });
      const value = trace.value(id);
      if (value?.tag === Tag.Open) continue;
      if (kind !== EventKind.Attempt && this.investigation.targetOf(id, node) !== null) {
        stored.push(id);
        target ??= source.boundName(siteId) ?? targetNode(node);
      }
      const isResult =
        RESULTS.has(kind) ||
        (WRITES.has(kind) && node.type === 'AssignmentExpression') ||
        (kind === EventKind.Branch && !decided.has(id) && this.isShortened(id, node));
      if (isValue && isResult) this.knownAt(node).own.push({ id, origin: id });
    }
    if (!target) return;
    const { own } = this.knownAt(target);
    if (target === node) own.length = 0;
    for (const id of this.investigation.finalValues(stored)) own.push({ id, origin: id });
  }

  private addUse(siteId: number, node: Node, had: Had): void {
    // An origin of 0 says that it is not known where the value comes from.
    if (had.origin === 0 || !isExpression(node)) return;
    // `Math` and `console` always are the same.
    if (this.investigation.trace.site(-had.origin)?.[0] === SiteKind.Global) return;
    const { used } = this.knownAt(node);
    const list = used.get(siteId);
    if (list) list.push(had);
    else used.set(siteId, [had]);
  }

  /** The parts of an expression whose values an event has used. */
  private parts(id: number, node: Node, siteId: number): [Node, number][] {
    const { trace, graph } = this.investigation;
    const source = graph.source(this.file);
    const a = trace.a(id);
    switch (trace.kind(id)) {
      case EventKind.Throw:
        // Only these name the operand and not a call.
        if (node.type !== 'MemberExpression' && node.type !== 'ThrowStatement') return [];
        break;
      case EventKind.Assign: {
        const parent = source.parent(node);
        if (parent?.type === 'VariableDeclarator' && parent.init && parent.id.type === 'Identifier')
          return [[parent.init, a]];
        break;
      }
      case EventKind.Read:
      case EventKind.Item:
        if (node.type !== 'MemberExpression' && node.type !== 'ForOfStatement') {
          const taken = this.takenApart(node);
          return taken ? [[taken, a]] : [];
        }
        break;
      case EventKind.Return:
        // The body of an arrow function.
        if (isExpression(node)) return [[node, a]];
        break;
      case EventKind.Yield:
        return node.type === 'YieldExpression' && node.argument && !node.delegate ? [[node.argument, a]] : [];
      case EventKind.Create: {
        const at = trace.c(id);
        const count = trace.list(at, 1);
        const values = Array.from({ length: Math.max(count, 0) }, (_, i) => trace.list(at, 3 + 2 * i));
        const parts = node.type === 'ArrayExpression' ? node.elements : propertiesOf(node);
        if (parts.some((part) => part?.type === 'SpreadElement')) return [];
        return parts.flatMap((part, i): [Node, number][] => (part ? [[part, values[i] ?? 0]] : []));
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

  /** Whether the left side of `&&`, `||` or `??` already was the result. */
  private isShortened(id: number, node: Node): boolean {
    if (node.type !== 'LogicalExpression' && node.type !== 'AssignmentExpression') return false;
    return this.investigation.graph.isTrue(id) !== node.operator.startsWith('&&');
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

/** What an assignment to a property gives a value to. */
function targetNode(node: Node): Node | null {
  if (node.type === 'AssignmentExpression') return node.left as Node;
  return node.type === 'UpdateExpression' ? (node.argument as Node) : null;
}

/** The values in an object literal; empty for one that is more than a list of names and values. */
function propertiesOf(node: Node): (Node | null)[] {
  if (node.type !== 'ObjectExpression') return [];
  return node.properties.map((property) => (property.type === 'Property' ? property.value : property));
}
