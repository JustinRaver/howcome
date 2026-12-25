import type * as acorn from 'acorn';
import type { Node } from '../instrument/scope.js';
import { SiteKind } from '../instrument/sites.js';
import { CallFlag, EventKind, ObjectKind, Tag } from '../trace/kinds.js';
import { Formatter, nearest, oneLine, shorten } from './format.js';
import type { Graph } from './graph.js';

const SEARCHES = new Set(['find', 'findLast', 'findIndex', 'findLastIndex', 'filter', 'some', 'every']);
const COMPARISONS = new Set(['===', '!==', '==', '!=', '<', '<=', '>', '>=', 'in', 'instanceof']);

/** Says in words what happened at an event. Everything comes from the trace; nothing is guessed. */
export class Notes {
  readonly format: Formatter;
  constructor(readonly graph: Graph) {
    this.format = new Formatter(graph);
  }

  /** Source text of the code behind an event. */
  code(id: number, most = 60): string {
    const { trace } = this.graph;
    const site = trace.site(trace.siteId(id));
    const file = trace.fileOfSite(trace.siteId(id));
    return site && file ? shorten(oneLine(file.source.slice(site[1], site[2])), most) : '';
  }

  private textOf(id: number, node: Node | null | undefined, most = 40): string {
    const file = this.graph.trace.fileOfSite(this.graph.trace.siteId(id));
    return node && file ? shorten(oneLine(file.source.slice(node.start, node.end)), most) : '';
  }

  /** What happened at an event, or an empty text when the source line says it all. */
  note(id: number): string {
    const { trace } = this.graph;
    if (id < 0) return this.staticNote(id);
    const value = this.format.value(trace.value(id), id);
    switch (trace.kind(id)) {
      case EventKind.Assign:
        return `${trace.extra(id).t ?? 'it'} is ${value}`;
      case EventKind.Param:
        return this.paramNote(id, value);
      case EventKind.Operation:
        return this.operationNote(id, value);
      case EventKind.Read:
      case EventKind.ReadComputed:
        return this.readNote(id, value);
      case EventKind.Write:
        return this.writeNote(id, value);
      case EventKind.EntryWrite:
        return `the entry ${this.keyOf(id)} becomes ${value}`;
      case EventKind.Call:
        return this.callNote(id, value);
      case EventKind.NativeCall:
        return this.nativeCallNote(id, value);
      case EventKind.Return:
        if (trace.siteKind(id) === SiteKind.FunctionEnd)
          return 'the function ends here without returning a value';
        return `returns ${value}`;
      case EventKind.Branch:
        return this.branchNote(id, value);
      case EventKind.Text:
        return `gives ${value}`;
      case EventKind.Throw:
        return `throws ${value}`;
      case EventKind.Entry:
        return trace.a(id)
          ? `called by ${this.code(trace.a(id), 50)}`
          : 'called by code that is not recorded';
      case EventKind.ForeignParam:
        return `${trace.extra(id).t ?? 'it'} is ${value}, passed in by code that is not recorded`;
      case EventKind.Item:
        return this.itemNote(id, value);
      case EventKind.ItemsEnd: {
        const count = trace.c(id);
        const isLoop = trace.siteKind(id) === SiteKind.ForOf;
        return `${isLoop ? 'the loop ends after' : 'there were only'} ${count} element${count === 1 ? '' : 's'}`;
      }
      case EventKind.Await:
        return `the promise gave ${value}`;
      case EventKind.Yield:
        return trace.b(id) ? `next() sent ${value}` : `yields ${value}`;
      case EventKind.Delete:
        return `${this.keyOf(id)} is deleted`;
      case EventKind.Foreign:
        return this.foreignNote(id, value);
      case EventKind.Catch:
        return `caught ${value}`;
      case EventKind.Case:
        return `${this.format.origin(trace.a(id), id, 30)} === ${this.format.origin(trace.b(id), id, 30)} is ${value}`;
      case EventKind.Splice:
      case EventKind.Refill:
        return `the array becomes ${this.arrayAfter(id)}`;
      case EventKind.Print:
        return `prints ${value}`;
      default:
        return '';
    }
  }

  private arrayAfter(id: number): string {
    const object = this.graph.trace.list(this.graph.trace.c(id), 0);
    return this.format.value({ tag: Tag.Object, payload: object }, id);
  }

  private staticNote(id: number): string {
    const { trace } = this.graph;
    const { t: name } = trace.extra(id);
    switch (trace.siteKind(id)) {
      case SiteKind.Constant:
        return `${name ?? 'it'} is ${this.format.value(trace.value(id), 0)}`;
      case SiteKind.Literal:
        return this.format.value(trace.value(id), 0);
      case SiteKind.Declaration:
        return `${name ?? 'it'} is declared without a value`;
      case SiteKind.Function:
        return name ? `function ${name}` : '';
      default:
        return '';
    }
  }

  keyOf(id: number): string {
    const { trace } = this.graph;
    const computed = trace.kind(id) !== EventKind.Read;
    if (!computed) return trace.extra(id).t ?? '';
    return this.graph.objects.keyText(trace.list(trace.c(id), 1));
  }

  objectOf(id: number): number {
    const { trace } = this.graph;
    return trace.kind(id) === EventKind.Read ? trace.c(id) : trace.list(trace.c(id), 0);
  }

  private operationNote(id: number, value: string): string {
    const { trace } = this.graph;
    const operator = trace.extra(id).t ?? '';
    const a = this.format.origin(trace.a(id), id, 32);
    const siteKind = trace.siteKind(id);
    if (siteKind === SiteKind.Update) return `goes from ${a} to ${value}`;
    if (siteKind === SiteKind.Unary) return `${operator}${/^\w/.test(operator) ? ' ' : ''}${a} is ${value}`;
    if (siteKind !== SiteKind.Binary) return `gives ${value}`;
    const text = `${a} ${operator} ${this.format.origin(trace.b(id), id, 32)}`;
    return `${text} ${COMPARISONS.has(operator) ? 'is' : '='} ${value}`;
  }

  /** Whether the property was found on the object itself or its prototypes. */
  isMissing(id: number): boolean {
    const { trace } = this.graph;
    const kind = trace.kind(id);
    if (kind !== EventKind.Read && kind !== EventKind.ReadComputed) return false;
    return trace.b(id) === 0 && trace.value(id)?.tag === Tag.Undefined && this.objectOf(id) !== 0;
  }

  private readNote(id: number, value: string): string {
    const { trace, objects } = this.graph;
    const text = this.code(id, 40);
    const key = this.keyOf(id);
    const shownKey =
      trace.kind(id) === EventKind.ReadComputed && this.graph.node(id)?.type === 'MemberExpression';
    const keyValue = shownKey
      ? ` (the key is ${this.format.origin(trace.list(trace.c(id), 2), id, 30)})`
      : '';
    if (!this.isMissing(id)) return `${text} is ${value}${keyValue}`;
    const state = objects.stateAt(this.objectOf(id), id);
    if (state.kind === ObjectKind.Promise)
      return `${text} is undefined: this is a Promise, an await is missing`;
    if (state.kind === ObjectKind.Array && /^-?\d+$/.test(key)) {
      const { size } = state;
      return `${text} is undefined: the index is ${key}, the array has ${size} element${size === 1 ? '' : 's'}`;
    }
    const names = [...state.named.keys()];
    if (names.length === 0) return `${text} is undefined: nothing was ever stored under "${key}"`;
    const similar = nearest(key, names);
    const has = similar
      ? `but it has "${similar}"`
      : `it has ${shorten(names.map((n) => `"${n}"`).join(', '), 60)}`;
    return `${text} is undefined: the object has no "${key}", ${has}`;
  }

  private writeNote(id: number, value: string): string {
    const node = this.graph.node(id);
    const target =
      node?.type === 'AssignmentExpression'
        ? node.left
        : node?.type === 'UpdateExpression'
          ? node.argument
          : null;
    const key = this.keyOf(id);
    const isComputed = target?.type === 'MemberExpression' && target.computed;
    const name = target ? this.textOf(id, target, 40) : key;
    return `${name}${isComputed ? ` (key ${JSON.stringify(key)})` : ''} becomes ${value}`;
  }

  private paramNote(id: number, value: string): string {
    const { trace } = this.graph;
    const name = oneLine(trace.extra(id).t ?? 'it');
    const call = trace.b(id);
    if (trace.a(id) === 0 && trace.has(call) && trace.kind(call) === EventKind.Call) {
      const passed = this.graph.arguments(call).length;
      if (trace.c(id) >= passed)
        return `${name} is undefined: the caller passed only ${passed} argument${passed === 1 ? '' : 's'}`;
    }
    return `${name} is ${value}`;
  }

  /** The call with the values of its arguments, like `shipping("eu", 1.3)`. */
  callText(id: number, most = 60): string {
    const callee = oneLine(this.graph.trace.extra(id).t ?? '');
    const parts = this.graph.arguments(id).map((origin) => this.format.origin(origin, id - 1, 28));
    return `${shorten(callee, 36)}(${shorten(parts.join(', '), most)})`;
  }

  private callNote(id: number, value: string): string {
    const { trace } = this.graph;
    const text = this.callText(id);
    if (trace.list(trace.c(id), 0) & CallFlag.Construct) return `${/^super/.test(text) ? '' : 'new '}${text}`;
    if (this.graph.isCallback(id))
      return `the function gave ${value} for ${text.slice(text.indexOf('(') + 1, -1)}`;
    return trace.value(id)?.tag === Tag.Open ? `${text} did not return` : `${text} returned ${value}`;
  }

  private nativeCallNote(id: number, value: string): string {
    const { trace } = this.graph;
    const callee = trace.extra(id).t ?? '';
    const method = /\.(\w+)$/.exec(callee)?.[1] ?? '';
    const callbacks = this.graph.callbacks(id);
    if (SEARCHES.has(method) && callbacks.length > 0) return this.searchNote(method, callbacks, value);
    if (/^(sort|toSorted)$/.test(method) && this.graph.arguments(id).length === 0) {
      return `gave ${value}; without a function, ${method}() compares elements as text`;
    }
    const isNew = (trace.list(trace.c(id), 0) & CallFlag.Construct) !== 0;
    const text = `${isNew ? 'new ' : ''}${this.receiverText(id, callee, method)}`;
    return trace.value(id)?.tag === Tag.Open ? `${text} threw` : `${text} gave ${value}`;
  }

  /** A builtin call with values: `"EU".toLowerCase()`, `Math.max(1, 2)`. */
  private receiverText(id: number, callee: string, method: string): string {
    const full = this.callText(id);
    const receiver = this.graph.receiver(id);
    const value = receiver && this.graph.trace.value(receiver);
    if (!method || !value) return full;
    if (value.tag === Tag.Object) {
      const kind = this.graph.objects.stateAt(value.payload, id).kind;
      if (kind !== ObjectKind.Array && kind !== ObjectKind.Date) return full;
    }
    return `${this.format.value(value, id - 1, 30)}.${method}${full.slice(shorten(oneLine(callee), 36).length)}`;
  }

  /** Why a search found what it found: the comparison inside the callback, for each element. */
  private searchNote(method: string, callbacks: number[], value: string): string {
    const { trace } = this.graph;
    const accepted = callbacks.filter((call) => this.graph.isTrue(call));
    const count = callbacks.length;
    const elements = `${count} element${count === 1 ? '' : 's'}`;
    let text = `${method}() gave ${value}: the condition was `;
    if (accepted.length === 0) text += `false for ${count === 1 ? 'the only element' : `all ${elements}`}`;
    else if (method === 'filter') text += `true for ${accepted.length} of ${elements}`;
    else
      text +=
        accepted.length === count && count > 1
          ? `true for all ${elements}`
          : `${this.graph.isTrue(callbacks[count - 1]!) ? 'true' : 'false'} for element ${count - 1}`;
    const tests = callbacks.slice(0, 4).flatMap((call) => {
      const result = trace.b(call);
      const test = result > 0 && trace.kind(result) === EventKind.Return ? trace.a(result) : 0;
      if (test <= 0 || trace.kind(test) !== EventKind.Operation || trace.siteKind(test) !== SiteKind.Binary)
        return [];
      return `${this.format.origin(trace.a(test), test, 20)} ${trace.extra(test).t ?? ''} ${this.format.origin(trace.b(test), test, 20)}`;
    });
    if (tests.length) text += ` (${tests.join(', ')}${count > tests.length ? ', …' : ''})`;
    return text;
  }

  private branchNote(id: number, value: string): string {
    const { trace } = this.graph;
    const outcome = this.graph.isTrue(id);
    switch (trace.siteKind(id)) {
      case SiteKind.Switch:
        return `the value is ${value}`;
      case SiteKind.Default:
        return `there was no value for ${oneLine(trace.extra(id).t ?? '')}, so it gets its default`;
      case SiteKind.Optional:
        return `${value} in front of ?. makes the result undefined`;
      case SiteKind.Logical:
        return `the left side is ${value}`;
      case SiteKind.Loop:
        return outcome ? `the loop goes on (${value})` : `the loop ends (${value})`;
      default:
        return `the condition is ${value === String(outcome) ? value : `${value}, which counts as ${String(outcome)}`}`;
    }
  }

  private itemNote(id: number, value: string): string {
    const { trace } = this.graph;
    const node = this.graph.node(id);
    if (trace.siteKind(id) === SiteKind.ForIn) return `the key is ${value}`;
    if (node?.type === 'ForOfStatement') {
      const { left } = node;
      const target = left.type === 'VariableDeclaration' ? left.declarations[0]!.id : left;
      return `${this.textOf(id, target as Node)} is ${value}${trace.c(id) >= 0 ? ` (element ${trace.c(id)})` : ''}`;
    }
    return `element ${trace.c(id)} is ${value}`;
  }

  private foreignNote(id: number, value: string): string {
    const { trace } = this.graph;
    const call = trace.a(id);
    const by =
      call && trace.has(call) ? `; the last such code that got the object is ${this.code(call, 40)}` : '';
    return `${this.code(id, 40)} is ${value}: it was changed by code that is not recorded${by}`;
  }

  calleeNode(id: number): acorn.CallExpression | null {
    const node = this.graph.node(id);
    return node?.type === 'CallExpression' ? node : null;
  }
}
