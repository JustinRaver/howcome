import type { Node } from '../instrument/scope.js';
import { SiteKind } from '../instrument/sites.js';
import { AssignmentEffect, CallFlag, ChangeReason, EventKind, ObjectKind, Tag } from '../trace/kinds.js';
import { Formatter, nearest, oneLine, shorten } from './format.js';
import type { Graph } from './graph.js';

const SEARCHES = new Set(['find', 'findLast', 'findIndex', 'findLastIndex', 'filter', 'some', 'every']);
const COMPARISONS = new Set(['===', '!==', '==', '!=', '<', '<=', '>', '>=', 'in', 'instanceof']);

const MONTHS = [
  ...['January', 'February', 'March', 'April', 'May', 'June', 'July'],
  ...['August', 'September', 'October', 'November', 'December'],
];

/** Name of a variable or parameter without its default; a pattern has no name. */
function targetName(text: string | undefined): string {
  if (!text) return 'it';
  if (/^[[{]/.test(text)) return 'the argument';
  return oneLine(text.replace(/\s*=[^]*/, ''));
}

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
    const value = this.format.value(trace.value(id), trace.momentOf(id));
    switch (trace.kind(id)) {
      case EventKind.Assign:
        return `${targetName(trace.extra(id).t)} is ${value}${this.defaultHint(id)}`;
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
        return this.entryNote(id, value);
      case EventKind.Attempt:
        return this.attemptNote(id, value);
      case EventKind.Part: {
        const key = trace.c(id) === 0 ? '' : this.keyOf(id);
        return `${key === '' ? 'the value' : /^\d+$/.test(key) ? `element ${key}` : `"${key}"`} is ${value}`;
      }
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
        if (this.graph.isOverflow(id))
          return `the stack is full: ${this.graph.depth(trace.b(id))} calls are running inside each other`;
        return `throws ${value}`;
      case EventKind.Entry:
        if (trace.a(id)) return `called by ${this.code(trace.a(id), 50)}`;
        // Getters, setters and iterators run without a call in the source.
        return trace.b(id)
          ? 'called by the language itself'
          : 'called by the language itself or by code that is not recorded';
      case EventKind.ForeignParam:
        return `${targetName(trace.extra(id).t)} is ${value}, passed in by ${this.callerOf(trace.a(id))}`;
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
        return this.isEntry(id)
          ? `deletes ${this.format.origin(this.keyOrigin(id), id, 30)}`
          : `deletes "${this.keyOf(id)}"`;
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
    const isOpen = trace.value(id)?.tag === Tag.Open;
    const a = this.format.origin(trace.a(id), id, 32);
    const siteKind = trace.siteKind(id);
    if (isOpen && siteKind !== SiteKind.Binary) return `${operator} ${a} threw`;
    if (siteKind === SiteKind.Update) return `goes from ${a} to ${value}`;
    if (siteKind === SiteKind.Unary) return `${operator}${/^\w/.test(operator) ? ' ' : ''}${a} is ${value}`;
    if (siteKind !== SiteKind.Binary) return `gives ${value}`;
    const text = `${a} ${operator} ${this.format.origin(trace.b(id), id, 32)}`;
    if (isOpen) return `${text} threw`;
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
    const key = this.keyOf(id);
    const isPattern = this.graph.node(id)?.type === 'Property';
    const text = isPattern ? key : this.code(id, 40);
    const shownKey =
      trace.kind(id) === EventKind.ReadComputed && this.graph.node(id)?.type === 'MemberExpression';
    const keyValue =
      shownKey && trace.list(trace.c(id), 2) !== 0
        ? ` (the key is ${this.format.origin(trace.list(trace.c(id), 2), id, 30)})`
        : '';
    const stored = trace.b(id);
    if (stored > 0 && trace.has(stored) && trace.kind(stored) === EventKind.Delete) {
      return `${text} is ${value}: "${key}" was deleted`;
    }
    if (!this.isMissing(id)) return `${text} is ${value}${keyValue}${this.defaultHint(id)}`;
    const state = objects.stateAt(this.objectOf(id), id);
    if (state.kind === ObjectKind.Promise)
      return `${text} is undefined: this is a Promise, an await is missing`;
    if (state.kind === ObjectKind.Array && /^-?\d+$/.test(key)) {
      const { size } = state;
      return `${text} is undefined: the index is ${key}, the array has ${size} element${size === 1 ? '' : 's'}`;
    }
    if (state.kind === ObjectKind.Environment) return `${text} is undefined: process.env has no "${key}"`;
    if (state.kind === ObjectKind.Module) return `${text} is undefined`;
    const names = [...state.named.keys()];
    const given = shownKey ? trace.value(trace.list(trace.c(id), 2)) : undefined;
    if (given?.tag === Tag.Object) {
      const has = names.length
        ? `; the object has ${shorten(names.map((n) => `"${n}"`).join(', '), 60)}`
        : '';
      return `${text} is undefined: the key is ${this.format.value(given, id, 30)}, not a text${has}`;
    }
    if (names.length === 0) return `${text} is undefined: nothing was ever stored under "${key}"`;
    const similar = nearest(key, names);
    const has = similar
      ? `but it has "${similar}"`
      : `it has ${shorten(names.map((n) => `"${n}"`).join(', '), 60)}`;
    return `${text} is undefined: the object has no "${key}", ${has}`;
  }

  private writeNote(id: number, value: string): string {
    const { trace, objects } = this.graph;
    const given = trace.value(trace.b(id));
    // Typed arrays and the length of arrays convert what they get.
    const isConverted =
      given &&
      this.graph.node(id)?.type === 'AssignmentExpression' &&
      !objects.isSame(given, trace.value(id));
    const reason = isConverted ? `, because it cannot hold ${this.format.value(given, id, 30)}` : '';
    return `${this.targetText(id)} becomes ${value}${reason}`;
  }

  /** What an assignment is to, as the source writes it. */
  private targetText(id: number): string {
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
    return `${name}${isComputed ? ` (key ${JSON.stringify(key)})` : ''}`;
  }

  private paramNote(id: number, value: string): string {
    const { trace } = this.graph;
    const name = targetName(trace.extra(id).t);
    const call = trace.b(id);
    if (trace.a(id) === 0 && trace.has(call) && trace.kind(call) === EventKind.Call) {
      const passed = this.graph.arguments(call).length;
      if (trace.c(id) >= passed)
        return `${name} is undefined: the caller passed only ${passed} argument${passed === 1 ? '' : 's'}`;
    }
    return `${name} is ${value}${this.defaultHint(id)}`;
  }

  /** Whether the note names something surprising, so that it must not be left out of a long list. */
  isTelling(id: number): boolean {
    const { trace } = this.graph;
    if (id < 0) return false;
    if (trace.kind(id) !== EventKind.NativeCall) return this.isMissing(id) || this.defaultHint(id) !== '';
    const callee = trace.extra(id).t ?? '';
    const isNew = (trace.list(trace.c(id), 0) & CallFlag.Construct) !== 0;
    const method = /\.(\w+)$/.exec(callee)?.[1] ?? '';
    return (
      this.monthHint(id, callee, isNew) !== '' ||
      this.lastIndexHint(id, method) !== '' ||
      this.thenHint(id, method) !== ''
    );
  }

  /** A default value is only used for undefined, which surprises when the value is null. */
  /** Who called the function that began with `entry`, which is not a call in recorded code. */
  private callerOf(entry: number): string {
    const { trace } = this.graph;
    const call = trace.has(entry) ? trace.a(entry) : 0;
    if (call > 0) return this.code(call, 40);
    return trace.has(entry) && trace.b(entry) ? 'the language itself' : 'code that is not recorded';
  }

  private defaultHint(id: number): string {
    const node = this.graph.node(id);
    const source = this.graph.trace.fileOfSite(this.graph.trace.siteId(id));
    const parent = node && source && this.graph.source(source).parent(node);
    const hasDefault =
      node?.type === 'AssignmentPattern' ||
      (node?.type === 'Property' && node.value.type === 'AssignmentPattern') ||
      (parent?.type === 'AssignmentPattern' && parent.left === node);
    return hasDefault && this.graph.trace.value(id)?.tag === Tag.Null
      ? ', and null does not use the default'
      : '';
  }

  /** The call with the values of its arguments, like `shipping("eu", 1.3)`. */
  callText(id: number, most = 60): string {
    const callee = oneLine(this.graph.trace.extra(id).t ?? '');
    const parts = this.graph.arguments(id).map((origin) => this.format.origin(origin, id - 1, 28));
    return `${shorten(callee, 36)}(${shorten(parts.join(', '), most)})`;
  }

  /** For a function that ran: where and with what it was called. */
  startNote(id: number): string {
    const callee = this.graph.trace.extra(id).t ?? '';
    if (this.graph.isCallback(id)) return `called by ${shorten(oneLine(callee), 36)}${this.givenTo(id)}`;
    // A function that is called where it is written has no name.
    if (callee.startsWith('(intermediate value)') && !callee.includes(').')) return 'called here';
    return `called here: ${this.callText(id)}`;
  }

  /** What a builtin passed to a callback; it usually passes more than the function takes. */
  private givenTo(id: number): string {
    const isReduce = /reduce(Right)?$/.test(this.graph.trace.extra(id).t ?? '');
    const given = this.graph.arguments(id).slice(0, isReduce ? 2 : 1);
    return given.length
      ? ` for ${given.map((origin) => this.format.origin(origin, id - 1, 28)).join(', ')}`
      : '';
  }

  private callNote(id: number, value: string): string {
    const { trace } = this.graph;
    if (this.graph.isCallback(id)) return `the function gave ${value}${this.givenTo(id)}`;
    const text = this.callText(id);
    if (trace.list(trace.c(id), 0) & CallFlag.Construct) return `${/^super/.test(text) ? '' : 'new '}${text}`;
    return trace.value(id)?.tag === Tag.Open ? `${text} did not return` : `${text} returned ${value}`;
  }

  private nativeCallNote(id: number, value: string): string {
    const { trace } = this.graph;
    const callee = trace.extra(id).t ?? '';
    const method = /\.(\w+)$/.exec(callee)?.[1] ?? '';
    const callbacks = this.graph.callbacks(id);
    if (callee === 'require') return `loads ${this.format.origin(this.graph.arguments(id)[0] ?? 0, id)}`;
    if (SEARCHES.has(method) && callbacks.length > 0) return this.searchNote(method, callbacks, value);
    if (/^(sort|toSorted)$/.test(method) && this.graph.arguments(id).length === 0) {
      return `gave ${value}; without a function, ${method}() compares elements as text`;
    }
    const isNew = (trace.list(trace.c(id), 0) & CallFlag.Construct) !== 0;
    const text = `${isNew ? 'new ' : ''}${this.receiverText(id, callee, method)}`;
    if (trace.value(id)?.tag === Tag.Open) return `${text} threw`;
    if (value.startsWith(`${callee}: `)) return `creates ${value}`;
    return `${text} gave ${value}${this.monthHint(id, callee, isNew)}${this.lastIndexHint(id, method)}${this.thenHint(id, method)}`;
  }

  /** `then` skips an argument that is no function without a word. */
  private thenHint(id: number, method: string): string {
    if (method !== 'then') return '';
    const { objects, trace } = this.graph;
    const receiver = this.graph.objectId(this.graph.receiver(id));
    if (!receiver || objects.kindOf(receiver) !== ObjectKind.Promise) return '';
    const [first] = this.graph.arguments(id);
    const value = first ? trace.value(first) : undefined;
    if (!value || value.tag === Tag.Undefined || value.tag === Tag.Null) return '';
    const isFunction = value.tag === Tag.Object && objects.kindOf(value.payload) === ObjectKind.Function;
    const isUnclear = value.tag === Tag.Object && objects.kindOf(value.payload) === ObjectKind.Proxy;
    return isFunction || isUnclear ? '' : '; then() ignores this argument, because it is not a function';
  }

  private monthHint(id: number, callee: string, isNew: boolean): string {
    const month = this.graph.arguments(id)[1];
    if (!month || (callee !== 'Date.UTC' && !(isNew && callee === 'Date'))) return '';
    const value = this.graph.trace.value(month);
    if (value?.tag !== Tag.Number || !MONTHS[value.payload]) return '';
    return ` (months count from 0: ${value.payload} is ${MONTHS[value.payload]})`;
  }

  /** Only a regular expression with the flag g or y starts at `lastIndex`. */
  private lastIndexHint(id: number, method: string): string {
    if (method !== 'test' && method !== 'exec') return '';
    const { trace, objects } = this.graph;
    const object = this.graph.objectId(this.graph.receiver(id));
    if (!object || objects.kindOf(object) !== ObjectKind.RegExp) return '';
    const { named } = objects.stateAt(object, id - 1);
    const start = named.get('lastIndex');
    const source = named.get('source')?.value;
    if (start?.value?.tag !== Tag.Number || start.value.payload === 0) return '';
    if (source?.tag !== Tag.String || !/\/[a-z]*[gy][a-z]*$/.test(trace.strings[source.payload] ?? ''))
      return '';
    // The program can also set `lastIndex` itself.
    const { origin } = start;
    const match = trace.has(origin) ? trace.b(origin) : 0;
    const isAfterMatch = trace.has(match) && trace.siteId(match) === trace.siteId(origin);
    return ` (it started at lastIndex ${start.value.payload}${isAfterMatch ? ', where the match before ended' : ''})`;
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

  /** Origin of the key that an event used on an object. */
  private keyOrigin(id: number): number {
    const { trace } = this.graph;
    return trace.list(trace.c(id), 2);
  }

  /** Whether an event is about an entry of a Map or Set instead of a property. */
  private isEntry(id: number): boolean {
    const { trace } = this.graph;
    return trace.c(id) !== 0 && trace.list(trace.c(id), 1) === 0;
  }

  private entryNote(id: number, value: string): string {
    if (this.graph.objects.kindOf(this.objectOf(id)) === ObjectKind.Set) return `adds ${value}`;
    return `the entry for ${this.format.origin(this.keyOrigin(id), id, 30)} becomes ${value}`;
  }

  /** An assignment that did not simply store its value. */
  private attemptNote(id: number, value: string): string {
    const { trace } = this.graph;
    const effect = trace.list(trace.c(id), 3) as AssignmentEffect;
    const target = this.targetText(id);
    switch (effect) {
      case AssignmentEffect.Setter:
        return `the setter of ${target} gets ${value}`;
      case AssignmentEffect.Proxy:
        return `the Proxy gets ${value} for ${target}`;
      default:
        return `the assignment of ${value} to ${target} has no effect: the property cannot be changed`;
    }
  }

  private foreignNote(id: number, value: string): string {
    const { trace } = this.graph;
    const call = trace.a(id);
    const name = this.isEntry(id)
      ? `the entry for ${this.format.origin(this.keyOrigin(id), id, 30)}`
      : `"${this.keyOf(id)}"`;
    const reason = trace.list(trace.c(id), 3);
    const hasCall = call > 0 && trace.has(call);
    const text = hasCall ? this.code(call, 40) : '';
    if (hasCall && reason === ChangeReason.Builtin) return `${name} is ${value} after ${text}`;
    if (reason === ChangeReason.Memory)
      return `${name} is ${value}: it was changed through another array for the same memory`;
    if (hasCall && trace.extra(call).t === 'Proxy')
      return `${name} is ${value}: it was changed through the Proxy`;
    const last = hasCall ? `; the last such code that got the object is ${text}` : '';
    return `${name} is ${value}: it was changed by code that is not recorded${last}`;
  }
}
