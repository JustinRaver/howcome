import { type Binding, children, isFunction, type Node } from '../instrument/scope.js';
import { EventKind, ObjectKind } from '../trace/kinds.js';
import type { Graph } from './graph.js';
import type { Spot } from './lineage.js';
import type { SourceFile } from './source.js';

/** Steps along the origins of a function and through the lists that it was in. */
const MOST_STEPS = 100;

/**
 * Finds the event that made the function which a call runs. The variables around a function belong to the code that
 * made it, whoever calls it later.
 */
export class Closures {
  constructor(private readonly graph: Graph) {}

  /** The last answer, because it is nearly always asked for twice. */
  private last: { enter: number; made: number | null } = { enter: 0, made: null };

  /**
   * An event that sees the same variables around `fn`, the function that a call or entry runs, as `fn` itself does.
   * It is never later than the call. Null when it is not known.
   */
  madeAt(enter: number, fn: Node): number | null {
    if (this.last.enter !== enter) this.last = { enter, made: this.find(enter, fn) };
    return this.last.made;
  }

  private find(enter: number, fn: Node): number | null {
    const { graph } = this;
    const { trace } = graph;
    if (trace.kind(enter) === EventKind.Call)
      return this.follow(trace.a(enter), graph.isCallback(enter) ? trace.decision(enter) : enter, fn);
    // Code that is not recorded calls a function that it has just got, unless it keeps such functions for later.
    const made = this.madeForCaller(enter, fn);
    return made === null || this.isKept(trace.siteId(enter), fn) ? null : made;
  }

  private madeForCaller(entry: number, fn: Node): number | null {
    const { graph } = this;
    const { trace } = graph;
    const caller = trace.b(entry) ? 0 : trace.a(entry);
    if (!trace.has(caller) || trace.kind(caller) !== EventKind.NativeCall) return null;
    const found = graph
      .arguments(caller)
      .map((origin) => this.follow(origin, caller, fn))
      .filter((made) => made !== null);
    return found.length === 1 ? found[0]! : null;
  }

  private readonly keptSites = new Map<number, boolean>();
  /** Whether code that is not recorded has called a function of the source without having just got it. */
  private isKept(site: number, fn: Node): boolean {
    const { trace } = this.graph;
    let isKept = this.keptSites.get(site);
    if (isKept === undefined) {
      const entries = this.graph.eventsAt(site).filter((id) => trace.kind(id) === EventKind.Entry);
      isKept = entries.some((id) => this.madeForCaller(id, fn) === null);
      this.keptSites.set(site, isKept);
    }
    return isKept;
  }

  /** `by`: the event that has taken the function from `origin`. */
  private follow(origin: number, by: number, fn: Node): number | null {
    const { trace } = this.graph;
    for (let steps = 0; steps < MOST_STEPS; steps++) {
      if (origin < 0) return this.isShownBy(by, -origin, fn) ? by : null;
      if (origin === 0 || !trace.has(origin)) return null;
      switch (trace.kind(origin)) {
        case EventKind.Assign:
        case EventKind.Return:
        case EventKind.Pick:
          [by, origin] = [origin, trace.a(origin)];
          break;
        case EventKind.Write:
        case EventKind.EntryWrite:
        case EventKind.Call:
        case EventKind.Await:
          [by, origin] = [origin, trace.b(origin)];
          break;
        case EventKind.Param: {
          const at = origin;
          [by, origin] = [trace.b(at), trace.a(at)];
          if (origin < 0) return this.isShownBy(by, -origin, fn) ? by : this.inList(this.spotOf(at), fn);
          break;
        }
        case EventKind.Read:
        case EventKind.ReadComputed:
        case EventKind.Item: {
          const at = origin;
          [by, origin] = [at, trace.b(at)];
          if (origin < 0) return this.stored(at, fn);
          break;
        }
        default:
          return null;
      }
    }
    return null;
  }

  /** Where an object or a list got the function that was read from it, when it is the function in the source. */
  private stored(read: number, fn: Node): number | null {
    const { lineage, objects, trace } = this.graph;
    const spot = this.spotOf(read);
    if (spot) return this.inList(spot, fn);
    if (trace.kind(read) === EventKind.Item) return null;
    const at = trace.c(read);
    const isNamed = trace.kind(read) === EventKind.Read;
    const object = isNamed ? at : trace.list(at, 0);
    const maker = lineage.makerOf(object);
    if (!maker || !this.isShownBy(maker, -trace.b(read), fn)) return null;
    // `Object.assign` can have put the function of another object there.
    const key = isNamed ? (trace.extra(read).t ?? '') : objects.keyText(trace.list(at, 1));
    const first = objects.propertyAt(object, key, maker)?.value;
    return first && objects.isSame(first, trace.value(read)) ? maker : null;
  }

  /** The place in a list that an element was taken from; null for everything else. */
  private spotOf(id: number): Spot | null {
    const { graph } = this;
    const { trace, objects } = graph;
    const at = trace.c(id);
    if (trace.kind(id) === EventKind.Read) return null;
    if (trace.kind(id) === EventKind.Item)
      return { object: graph.objectId(trace.a(id)), position: at, moment: id };
    if (trace.kind(id) === EventKind.ReadComputed) {
      const [object, key] = [trace.list(at, 0), objects.keyText(trace.list(at, 1))];
      const isElement = objects.kindOf(object) === ObjectKind.Array && /^\d+$/.test(key);
      return isElement ? { object, position: Number(key), moment: id } : null;
    }
    const call = trace.b(id);
    const position = at === 0 && trace.has(call) && graph.isCallback(call) ? graph.element(call) : null;
    if (position === null) return null;
    return { object: graph.objectId(graph.receiver(trace.decision(call))), position, moment: call };
  }

  private inList(from: Spot | null, fn: Node): number | null {
    const { trace } = this.graph;
    let spot: Spot | undefined = from ?? undefined;
    for (let steps = 0; spot?.object && steps < MOST_STEPS; steps++) {
      const arrival = this.graph.lineage.arrival(spot);
      if (!arrival) return null;
      const { way, event, origin } = arrival;
      if (way === 'converted') return this.follow(event, event, fn);
      if (way === 'stored') {
        if (event === 0) return null;
        const isChange = trace.kind(event) === EventKind.Splice || trace.kind(event) === EventKind.Refill;
        return this.follow(origin, isChange ? trace.decision(event) : event, fn);
      }
      spot = arrival.from[0];
    }
    return null;
  }

  private readonly shown = new Map<string, boolean>();

  /** Whether the code of an event has the function in it, or the only name of it. */
  private isShownBy(id: number, site: number, fn: Node): boolean {
    const { trace } = this.graph;
    const file = trace.fileOfSite(site);
    if (!file || trace.fileOfSite(trace.siteId(id)) !== file) return false;
    const key = `${trace.siteId(id)} ${site} ${fn.start}`;
    let isShown = this.shown.get(key);
    if (isShown === undefined) {
      const source = this.graph.source(file);
      const [node, made] = [this.graph.node(id), source.node(site)];
      isShown = !!node && !!made && isSame(made, fn) && shows(node, made, source);
      this.shown.set(key, isShown);
    }
    return isShown;
  }
}

/** The place of a method is all of its text, and a class stands for its constructor. */
function isSame(made: Node, fn: Node): boolean {
  if (made.type === 'Property' || made.type === 'MethodDefinition') return made.value === fn;
  if (made.type !== 'ClassDeclaration' && made.type !== 'ClassExpression') return made === fn;
  return made.body.body.some(
    (part) => part.type === 'MethodDefinition' && part.kind === 'constructor' && part.value === fn,
  );
}

function shows(node: Node, made: Node, source: SourceFile): boolean {
  const parent = source.parent(node);
  // The place of `const next = () => {}` is the name.
  const start = parent?.type === 'VariableDeclarator' && parent.id === node ? parent : node;
  const isIts = (binding: Binding | null | undefined): boolean =>
    binding?.value === made && !binding.assigned && binding.declarations === 1;
  const open: Node[] = [start];
  for (let at = open.pop(); at; at = open.pop()) {
    if (at === made) return true;
    if (at.type === 'Identifier' && isIts(source.bindings.get(at))) return true;
    // What is inside of another function runs later, with variables of its own.
    if (at === start || !(isFunction(at) || at.type === 'PropertyDefinition')) open.push(...children(at));
  }
  return false;
}
