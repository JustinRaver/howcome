import type { Node } from '../instrument/scope.js';
import { plainKey, SiteKind } from '../instrument/sites.js';
import {
  AssignmentEffect,
  CallFlag,
  ChangeReason,
  EventKind,
  momentBefore,
  ObjectKind,
  Tag,
  ThrowWay,
} from '../trace/kinds.js';
import { engineOffset } from './engine.js';
import {
  type BranchKind,
  type ChangeCause,
  type Fact,
  type Hint,
  keyText,
  type MissingReason,
  MONTHS,
  quote,
  say,
  shorten,
} from './facts.js';
import { Formatter, nearest, oneLine } from './format.js';
import { type Graph, lastBefore } from './graph.js';
import { isLocalMethod, localTime, timeZoneOf } from './local-time.js';

const OBJECT_NAMES = new Set(Object.getOwnPropertyNames(Object.prototype));
const ARRAY_NAMES = new Set(Object.getOwnPropertyNames(Array.prototype));
const SEARCHES = new Set(['find', 'findLast', 'findIndex', 'findLastIndex', 'filter', 'some', 'every']);
/** With more names, a similar one is there by chance, and to search it for each lookup of a cache takes seconds. */
const MOST_NAMES = 2000;
const NOTHING: Fact = { kind: 'nothing' };
const BRANCHES: Partial<Record<SiteKind, BranchKind>> = {
  [SiteKind.Switch]: 'switch',
  [SiteKind.Default]: 'default',
  [SiteKind.Optional]: 'optional',
  [SiteKind.Logical]: 'logical',
  [SiteKind.Loop]: 'loop',
};

/** Name of a variable or parameter without its default; a pattern has no name. */
function targetName(text: string | undefined): string {
  if (!text) return 'it';
  if (/^[[{]/.test(text)) return 'the argument';
  return oneLine(text.replace(/\s*=[^]*/, ''));
}

/** A fact that an answer states about an event. */
export interface Stated {
  event: number;
  /** The event that this one explains. */
  parent: number;
  fact: Fact;
  note: string;
}

/** Descriptions keep what is inside of these under a name that is not a property. */
const INSIDE: Partial<Record<ObjectKind, string>> = {
  [ObjectKind.Date]: 'time',
  [ObjectKind.RegExp]: 'source',
};

/** Tells what happened at an event. Everything comes from the trace; nothing is guessed. */
export class Notes {
  private timeZone: { name: string | null } | null = null;
  readonly format: Formatter;
  /** For checks of what answers state: gets every fact whose words are printed. */
  onFact: ((stated: Stated) => void) | null = null;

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

  /** Source text of a part of the code around an event. */
  partText(id: number, node: Node): string {
    return this.textOf(id, node);
  }

  private textOf(id: number, node: Node | null | undefined, most = 40): string {
    const file = this.graph.trace.fileOfSite(this.graph.trace.siteId(id));
    return node && file ? shorten(oneLine(file.source.slice(node.start, node.end)), most) : '';
  }

  /** What happened at an event in words, or an empty text when the source line says it all. */
  note(id: number): string {
    return say(this.fact(id));
  }

  /** The words of a fact that an answer states outside of its rows. */
  told(event: number, fact: Fact): string {
    const note = say(fact);
    this.onFact?.({ event, parent: 0, fact, note });
    return note;
  }

  /** What happened at an event. */
  fact(id: number): Fact {
    const { trace } = this.graph;
    if (id < 0) return this.staticFact(id);
    const value = this.format.value(trace.value(id), trace.momentOf(id));
    switch (trace.kind(id)) {
      case EventKind.Assign:
        return this.valueFact(id, value);
      case EventKind.Param:
        return this.paramFact(id, value);
      case EventKind.Operation:
        return this.operationFact(id, value);
      case EventKind.Read:
      case EventKind.ReadComputed:
        return this.readFact(id, value);
      case EventKind.Write:
        return this.writeFact(id, value);
      case EventKind.EntryWrite:
        if (this.graph.objects.kindOf(this.objectOf(id)) === ObjectKind.Set)
          return { kind: 'member added', value };
        return { kind: 'entry', key: this.format.origin(this.keyOrigin(id), id, 30), value };
      case EventKind.Attempt:
        return this.attemptFact(id, value);
      case EventKind.Part:
        return { kind: 'part', key: trace.c(id) === 0 ? '' : this.keyOf(id), value };
      case EventKind.Call:
        return this.callFact(id, value);
      case EventKind.NativeCall:
        return this.nativeCallFact(id, value);
      case EventKind.Return:
        return { kind: 'returns', value: trace.siteKind(id) === SiteKind.FunctionEnd ? null : value };
      case EventKind.Branch:
        return this.branchFact(id, value);
      case EventKind.Text:
        return { kind: 'gives', value };
      case EventKind.Throw:
        return this.throwFact(id, value);
      case EventKind.Entry:
        if (trace.a(id)) return { kind: 'started', by: this.code(trace.a(id), 50) };
        // Getters, setters and iterators run without a call in the source.
        return {
          kind: 'started',
          by: trace.b(id) ? 'the language itself' : 'the language itself or by code that is not recorded',
        };
      case EventKind.ForeignParam:
        return {
          kind: 'given',
          name: targetName(trace.extra(id).t),
          value,
          by: this.callerOf(trace.a(id)),
        };
      case EventKind.Item:
        return this.itemFact(id, value);
      case EventKind.ItemsEnd:
        return { kind: 'no more items', count: trace.c(id), isLoop: trace.siteKind(id) === SiteKind.ForOf };
      case EventKind.Await: {
        const result = trace.value(id);
        if (result?.tag === Tag.Open)
          return this.graph.throwFrom(id) ? { kind: 'rejected' } : { kind: 'awaited', value: null };
        const given = trace.a(id);
        // `await` gives everything that is no promise as it is.
        const isPlain = given < 0 || this.graph.objects.isSame(trace.value(given), result);
        return { kind: isPlain ? 'gives' : 'awaited', value };
      }
      case EventKind.Yield:
        return { kind: trace.b(id) ? 'sent' : 'yields', value };
      case EventKind.Delete:
        return this.isEntry(id)
          ? { kind: 'deletes', key: this.format.origin(this.keyOrigin(id), id, 30), isEntry: true }
          : { kind: 'deletes', key: this.keyOf(id), isEntry: false };
      case EventKind.Foreign:
        return this.foreignFact(id, value);
      case EventKind.Catch:
        return { kind: 'caught', value };
      case EventKind.Case:
        return {
          kind: 'case',
          a: this.format.origin(trace.a(id), id, 30),
          b: this.format.origin(trace.b(id), id, 30),
          value,
        };
      case EventKind.Splice:
      case EventKind.Refill:
        return this.contentsFact(id);
      case EventKind.Print:
        return { kind: 'prints', value };
      default:
        return NOTHING;
    }
  }

  private contentsFact(id: number): Fact {
    const { objects, trace } = this.graph;
    const object = trace.list(trace.c(id), 0);
    const kind = objects.kindOf(object);
    if (kind === ObjectKind.Map || kind === ObjectKind.Set)
      return { kind: 'cleared', type: kind === ObjectKind.Map ? 'Map' : 'Set' };
    return { kind: 'array', value: this.format.value({ tag: Tag.Object, payload: object }, id) };
  }

  private staticFact(id: number): Fact {
    const { trace } = this.graph;
    const { t: name } = trace.extra(id);
    switch (trace.siteKind(id)) {
      case SiteKind.Constant: {
        const value = this.format.value(trace.value(id), 0);
        return { kind: 'value', name: name ?? 'it', value, isNullKept: false };
      }
      case SiteKind.Literal:
        return { kind: 'fixed', value: this.format.value(trace.value(id), 0) };
      case SiteKind.Declaration:
        return { kind: 'declared', name: name ?? 'it' };
      case SiteKind.Function:
        return name ? { kind: 'function', name } : NOTHING;
      default:
        return NOTHING;
    }
  }

  private valueFact(id: number, value: string): Fact {
    const name = targetName(this.graph.trace.extra(id).t);
    return { kind: 'value', name, value, isNullKept: this.isNullKept(id) };
  }

  private throwFact(id: number, value: string): Fact {
    const { trace } = this.graph;
    const call = trace.b(id);
    if (this.graph.isOverflow(id)) return { kind: 'stack is full', calls: this.graph.depth(call) };
    if (!call || !trace.has(call)) return { kind: 'throws', value };
    const way = trace.c(id);
    if (way === ThrowWay.Rejected || trace.kind(call) === EventKind.Await) return { kind: 'rejected' };
    if (way === ThrowWay.Rejects) return { kind: 'rejects', text: this.callText(call, 80) };
    return { kind: 'throws', value };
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

  /** Whether `++` or `--` only made a number of its operand here. */
  isConversion(id: number): boolean {
    const { trace } = this.graph;
    return id > 0 && trace.has(id) && trace.kind(id) === EventKind.Operation && trace.c(id) === 1;
  }

  private operationFact(id: number, value: string): Fact {
    const { trace } = this.graph;
    const operator = trace.extra(id).t ?? '';
    const hasThrown = trace.value(id)?.tag === Tag.Open;
    // `x++` goes on from the number that it has made of x, but tells the change from the value itself.
    const isAfterConversion = trace.siteKind(id) === SiteKind.Update && this.isConversion(trace.a(id));
    const a = this.format.origin(isAfterConversion ? trace.a(trace.a(id)) : trace.a(id), id, 32);
    switch (trace.siteKind(id)) {
      case SiteKind.Update:
        if (hasThrown) return { kind: 'unary', operator, a, value, hasThrown };
        return { kind: this.isConversion(id) ? 'converted' : 'update', from: a, to: value };
      case SiteKind.Unary:
        return { kind: 'unary', operator, a, value, hasThrown };
      case SiteKind.Binary:
        return {
          kind: 'binary',
          operator,
          a,
          b: this.format.origin(trace.b(id), id, 32),
          value,
          hasThrown,
        };
      default:
        return hasThrown ? { kind: 'unary', operator, a, value, hasThrown } : { kind: 'gives', value };
    }
  }

  /** Whether the object, which is not a Proxy, had no such property, neither itself nor from its prototypes. */
  isMissing(id: number): boolean {
    const { trace, objects } = this.graph;
    const kind = trace.kind(id);
    if (kind !== EventKind.Read && kind !== EventKind.ReadComputed) return false;
    const object = this.objectOf(id);
    return (
      trace.b(id) === 0 &&
      trace.value(id)?.tag === Tag.Undefined &&
      object !== 0 &&
      objects.kindOf(object) !== ObjectKind.Proxy &&
      objects.kindOf(object) !== ObjectKind.Module
    );
  }

  private readFact(id: number, value: string): Fact {
    const { trace } = this.graph;
    const key = this.keyOf(id);
    const text = this.graph.node(id)?.type === 'Property' ? key : this.code(id, 40);
    const stored = trace.b(id);
    if (stored > 0 && trace.has(stored) && trace.kind(stored) === EventKind.Delete)
      return { kind: 'deleted', text, value, key };
    // A computed key in brackets; patterns and destructured names show theirs already.
    const isComputed =
      trace.kind(id) === EventKind.ReadComputed && this.graph.node(id)?.type === 'MemberExpression';
    const keyOrigin = isComputed ? trace.list(trace.c(id), 2) : 0;
    if (this.isMissing(id)) return { kind: 'missing', text, key, why: this.whyMissing(id, key, keyOrigin) };
    const from = this.inheritedFrom(id, key);
    if (from) {
      const isArray = this.graph.objects.kindOf(this.objectOf(id)) === ObjectKind.Array;
      return { kind: 'inherited', text, value, key, from, isArray };
    }
    const fact: Fact = { kind: 'read', text, value, isNullKept: this.isNullKept(id) };
    if (keyOrigin !== 0) fact.key = this.format.origin(keyOrigin, id, 30);
    return fact;
  }

  /**
   * The builtin prototype that a value comes from although the program looks into an object or an array as a
   * dictionary; an empty text when that is not so. Calls of methods are left out, because they mean the prototype.
   */
  private inheritedFrom(id: number, key: string): string {
    const { trace, objects } = this.graph;
    if (trace.b(id) !== 0 || !(OBJECT_NAMES.has(key) || ARRAY_NAMES.has(key))) return '';
    const object = this.objectOf(id);
    const kind = objects.kindOf(object);
    if (object === 0 || (kind !== ObjectKind.Object && kind !== ObjectKind.Array)) return '';
    const node = this.graph.node(id);
    const file = trace.fileOfSite(trace.siteId(id));
    const parent = node && file && this.graph.source(file).parent(node);
    const isCalled = parent?.type === 'CallExpression' && parent.callee === node;
    if (isCalled && (kind === ObjectKind.Array || trace.kind(id) === EventKind.Read)) return '';
    const state = objects.stateAt(object, id);
    if (!state.isKnown || state.named.has(key)) return '';
    if (kind === ObjectKind.Array) {
      if (state.className !== 'Array' || key === 'length') return '';
      return ARRAY_NAMES.has(key) ? 'Array.prototype' : 'Object.prototype';
    }
    const isComplete = state.named.size >= state.size;
    return state.className === 'Object' && isComplete && OBJECT_NAMES.has(key) ? 'Object.prototype' : '';
  }

  private whyMissing(id: number, key: string, keyOrigin: number): MissingReason {
    const { trace, objects } = this.graph;
    const state = objects.stateAt(this.objectOf(id), id);
    if (state.kind === ObjectKind.Promise) return { of: 'promise' };
    if (state.kind === ObjectKind.Environment) return { of: 'environment' };
    if (state.kind === ObjectKind.Array && /^(0|-?[1-9]\d*)$/.test(key) && !Number.isNaN(state.size)) {
      const index = Number(key);
      return index >= 0 && index < state.size
        ? { of: 'hole', index }
        : { of: 'array', index, size: state.size };
    }
    const inside = INSIDE[state.kind];
    const names = state.size > MOST_NAMES ? [] : [...state.named.keys()].filter((name) => name !== inside);
    const given = keyOrigin ? trace.value(keyOrigin) : undefined;
    if (given?.tag === Tag.Object)
      return { of: 'key object', given: this.format.value(given, id, 30), names };
    const isCollection = state.kind === ObjectKind.Map || state.kind === ObjectKind.Set;
    if (isCollection || /^Weak(Map|Set)$/.test(state.className)) {
      const hasEntry = state.entries.some((entry) => trace.stringOf(entry.key) === key);
      const className = state.className || (state.kind === ObjectKind.Set ? 'Set' : 'Map');
      const isSet = state.kind === ObjectKind.Set || className === 'WeakSet';
      return { of: 'collection', className, isSet, hasEntry };
    }
    if (!state.isKnown) return { of: 'unknown' };
    const similar = nearest(key, names);
    return similar ? { of: 'object', names, similar } : { of: 'object', names };
  }

  private writeFact(id: number, value: string): Fact {
    const { trace, objects } = this.graph;
    const given = trace.value(trace.b(id));
    // Typed arrays, `process.env` and the length of arrays convert what they get.
    const isConverted =
      given &&
      this.graph.node(id)?.type === 'AssignmentExpression' &&
      !objects.isSame(given, trace.value(id));
    const isEnvironment = objects.kindOf(this.objectOf(id)) === ObjectKind.Environment;
    const fact: Fact = { kind: 'write', target: this.targetText(id), value, isEnvironment };
    if (isConverted) fact.given = this.format.value(given, id, 30);
    return fact;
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
    const name = target ? this.textOf(id, target, 40) : plainKey(key);
    return `${name}${isComputed ? ` (key ${keyText(key)})` : ''}`;
  }

  private paramFact(id: number, value: string): Fact {
    const { trace } = this.graph;
    const call = trace.b(id);
    if (
      trace.a(id) === 0 &&
      trace.value(id)?.tag === Tag.Undefined &&
      trace.has(call) &&
      trace.kind(call) === EventKind.Call
    ) {
      const passed = this.graph.arguments(call).length;
      if (trace.c(id) >= passed) return { kind: 'not passed', name: targetName(trace.extra(id).t), passed };
    }
    return this.valueFact(id, value);
  }

  /** Whether a fact names something surprising, so that it must not be left out of a long list. */
  isTelling(fact: Fact): boolean {
    switch (fact.kind) {
      case 'missing':
      case 'inherited':
      case 'stale':
      case 'replaced':
      case 'same object':
      case 'other length':
      case 'used up':
      case 'shadowed':
      case 'later':
      case 'other elements':
      case 'other order':
      case 'filtered':
      case 'boolean order':
        return true;
      case 'value':
      case 'read':
        return fact.isNullKept;
      case 'native call':
        return fact.hint !== null && fact.hint.about !== 'text order';
      case 'attempt':
        return fact.effect === 'none';
      case 'write':
        return fact.given !== undefined;
      default:
        return false;
    }
  }

  /** The recorded value of an event, at the time of another one. */
  valueAt(id: number, moment: number): string {
    return this.format.value(this.graph.trace.value(id), moment);
  }

  /** Who called the function that began with `entry`, which is not a call in recorded code. */
  private callerOf(entry: number): string {
    const { trace } = this.graph;
    const call = trace.has(entry) ? trace.a(entry) : 0;
    if (call > 0) return this.code(call, 40);
    return trace.has(entry) && trace.b(entry) ? 'the language itself' : 'code that is not recorded';
  }

  /** A default value is only used for undefined, which surprises when the value is null. */
  private isNullKept(id: number): boolean {
    if (this.graph.trace.value(id)?.tag !== Tag.Null) return false;
    const node = this.graph.node(id);
    const source = this.graph.trace.fileOfSite(this.graph.trace.siteId(id));
    const parent = node && source && this.graph.source(source).parent(node);
    return (
      node?.type === 'AssignmentPattern' ||
      (node?.type === 'Property' && node.value.type === 'AssignmentPattern') ||
      (parent?.type === 'AssignmentPattern' && parent.left === node)
    );
  }

  /** What a call calls, as the source writes it: `f` also for `f.call(…)`. */
  private calleeOf(id: number): string {
    const { trace } = this.graph;
    const text = oneLine(trace.extra(id).t ?? '');
    const isUnwrapped = (trace.list(trace.c(id), 0) & CallFlag.Unwrapped) !== 0;
    return isUnwrapped ? text.replace(/\??\.(call|apply)$/, '') : text;
  }

  /** The callee as in the source where the engine would write `(intermediate value).values`. */
  private shownCallee(id: number): string {
    const callee = this.calleeOf(id);
    const node = this.graph.node(id);
    const isMethod = node?.type === 'CallExpression' && node.callee.type === 'MemberExpression';
    return isMethod && callee.startsWith('(intermediate value)') ? this.textOf(id, node.callee, 36) : callee;
  }

  /** Name of a function that a builtin calls, as far as it has one. */
  private functionName(id: number): string {
    const { trace } = this.graph;
    const origin = trace.a(id);
    if (origin < 0 && trace.siteKind(origin) === SiteKind.Global) return this.code(origin, 30);
    const text = this.format.origin(origin, momentBefore(id), 40);
    return /^(?:function|class) ([\w$.#]+)$/.exec(text)?.[1] ?? '';
  }

  /** The call with the values of its arguments, like `shipping("eu", 1.3)`. */
  callText(id: number, most = 60): string {
    const parts = this.graph.arguments(id).map((origin) => this.format.origin(origin, momentBefore(id), 28));
    const callee = this.graph.isCallback(id)
      ? this.functionName(id) || 'the function'
      : shorten(this.shownCallee(id), 36);
    return `${callee}(${shorten(parts.join(', '), most)})`;
  }

  private isNew(call: number): boolean {
    const { trace } = this.graph;
    return (trace.list(trace.c(call), 0) & CallFlag.Construct) !== 0;
  }

  /** For a function that ran: where and with what it was called. */
  startFact(id: number): Fact {
    const callee = this.calleeOf(id);
    if (this.graph.isCallback(id))
      return { kind: 'started by', name: shorten(callee, 36), args: this.givenTo(id) };
    // A function that is called where it is written has no name.
    const isInPlace = callee.startsWith('(intermediate value)') && !callee.includes(').');
    return { kind: 'started here', text: isInPlace ? '' : this.callText(id), isNew: this.isNew(id) };
  }

  /** What the call of a function by `filter` or `sort` has decided; null for other calls. */
  decisionFact(id: number): Fact | null {
    const { trace } = this.graph;
    const value = trace.value(id);
    if (!this.graph.isCallback(id) || !value || value.tag === Tag.Open) return null;
    const method = this.graph.builtin(trace.decision(id));
    const [first = 0, second = 0] = this.graph.arguments(id);
    const position = this.graph.element(id);
    if (method === 'filter' && position !== null)
      return {
        kind: 'filtered',
        isKept: this.graph.isTrue(id),
        element: this.format.origin(first, id, 40),
        position,
      };
    const isBoolean = value.tag === Tag.True || value.tag === Tag.False;
    if ((method !== 'sort' && method !== 'toSorted') || !isBoolean) return null;
    const [a, b] = [first, second].map((origin) => this.format.origin(origin, id, 28));
    return { kind: 'boolean order', value: value.tag === Tag.True, a: a!, b: b! };
  }

  /** What a builtin passed to a callback; it usually passes more than the function takes. */
  private givenTo(id: number): string[] {
    const takesTwo = /(reduce(Right)?|sort|toSorted)$/.test(this.calleeOf(id));
    const given = this.graph.arguments(id).slice(0, takesTwo ? 2 : 1);
    if (given.every((origin) => origin === 0)) return [];
    return given.map((origin) => this.format.origin(origin, momentBefore(id), 28));
  }

  private callFact(id: number, value: string): Fact {
    const { trace } = this.graph;
    const isOpen = trace.value(id)?.tag === Tag.Open;
    if (this.graph.isCallback(id) && !isOpen)
      return { kind: 'gave', name: 'the function', value, args: this.givenTo(id) };
    const outcome = !isOpen ? 'returned' : this.isLeftByError(id) ? 'threw' : 'open';
    return { kind: 'called', text: this.callText(id), value, isNew: this.isNew(id), outcome };
  }

  private leftByError: Set<number> | null = null;
  /** Whether an error came out of a call of a recorded function, instead of a result. */
  private isLeftByError(id: number): boolean {
    this.leftByError ??= this.callsLeftByErrors();
    return this.leftByError.has(id);
  }

  /** The calls around every `throw`, up to the function that caught the error. */
  private callsLeftByErrors(): Set<number> {
    const { trace } = this.graph;
    const catching = new Map<number, number>();
    for (let id = trace.first; id < trace.end; id++)
      if (trace.kind(id) === EventKind.Catch && !catching.has(trace.a(id)))
        catching.set(trace.a(id), this.functionOf(id));
    const left = new Set<number>();
    for (let id = trace.first; id < trace.end; id++) {
      if (trace.kind(id) !== EventKind.Throw) continue;
      const way = trace.c(id);
      if (way === ThrowWay.Rejected || way === ThrowWay.Rejects) continue;
      const end = catching.get(id) ?? 0;
      const from = trace.b(id) || trace.decision(id);
      // A class without `new`: its call was recorded before the engine refused it.
      const refused = engineOffset(trace, id) === null ? 0 : this.openCallBefore(id);
      if (refused && !left.has(refused)) left.add(refused);
      // A call ends only once, so what is around one that is known already is known, too.
      for (let at = from; at !== end && trace.has(at) && !left.has(at); at = trace.decision(at)) {
        const kind = trace.kind(at);
        if (kind !== EventKind.Call && kind !== EventKind.NativeCall) continue;
        // Asynchronous functions have returned a promise, and other code may have dealt with the error.
        if (trace.value(at)?.tag !== Tag.Open) break;
        left.add(at);
      }
    }
    return left;
  }

  /** The last call at the place of an event in the same function, when it did not return. */
  private openCallBefore(id: number): number {
    const { trace } = this.graph;
    const around = this.functionOf(id);
    const call = this.graph
      .eventsAt(trace.siteId(id))
      .findLast((at) => at < id && trace.kind(at) === EventKind.Call && this.functionOf(at) === around);
    return call !== undefined && trace.value(call)?.tag === Tag.Open ? call : 0;
  }

  /** The call or entry of the function in which an event happened; 0 at the top of a file. */
  private functionOf(id: number): number {
    const { trace } = this.graph;
    let at = trace.decision(id);
    while (trace.has(at) && trace.kind(at) !== EventKind.Call && trace.kind(at) !== EventKind.Entry)
      at = trace.decision(at);
    return trace.has(at) ? at : 0;
  }

  private nativeCallFact(id: number, value: string): Fact {
    const { trace } = this.graph;
    const callee = this.calleeOf(id);
    const flags = trace.list(trace.c(id), 0);
    const isNew = this.isNew(id);
    const isOpen = trace.value(id)?.tag === Tag.Open;
    const outcome = !isOpen ? 'returned' : this.graph.throwFrom(id) ? 'threw' : 'open';
    if (this.graph.isCallback(id)) {
      const name = this.functionName(id);
      if (!name && !isOpen) return { kind: 'gave', name: 'the function', value, args: this.givenTo(id) };
      return { kind: 'native call', text: this.callText(id), value, isNew, outcome, hint: null };
    }
    if (callee === 'require' && !isOpen)
      return { kind: 'loads', what: this.format.origin(this.graph.arguments(id)[0] ?? 0, id) };
    const method = /\.(\w+)$/.exec(callee)?.[1] ?? '';
    const isBuiltin = (flags & CallFlag.Builtin) !== 0;
    if (isBuiltin && !isOpen && SEARCHES.has(method) && this.isArray(id)) {
      const callbacks = this.graph.callbacks(id);
      if (callbacks.length > 0) return this.searchFact(method, callbacks, value);
    }
    if (!isOpen && value.startsWith(`${callee}: `)) return { kind: 'creates', value };
    const text = this.receiverText(id, method);
    const hint = isBuiltin && !isOpen ? this.hint(id, callee, method, isNew) : null;
    return { kind: 'native call', text, value, isNew, outcome, hint };
  }

  private isArray(id: number): boolean {
    const receiver = this.graph.objectId(this.graph.receiver(id));
    return receiver !== 0 && this.graph.objects.kindOf(receiver) === ObjectKind.Array;
  }

  private hint(id: number, callee: string, method: string, isNew: boolean): Hint | null {
    return (
      this.orderHint(id, method) ??
      this.monthHint(id, callee, isNew) ??
      this.localTimeHint(id, method) ??
      this.lastIndexHint(id, method) ??
      this.otherTypeHint(id) ??
      this.thenHint(id, method)
    );
  }

  /** The recorder has looked for the other type at the time of the call. */
  private otherTypeHint(id: number): Hint | null {
    const { trace } = this.graph;
    const key = this.graph.arguments(id)[0];
    if (!key || (trace.list(trace.c(id), 0) & CallFlag.OtherType) === 0) return null;
    const value = trace.value(key);
    const text = trace.stringOf(value);
    if (text !== null) return { about: 'other type', wanted: JSON.stringify(text), found: text };
    if (value?.tag !== Tag.Number) return null;
    return { about: 'other type', wanted: String(value.payload), found: `"${value.payload}"` };
  }

  /** Arrays of bytes and numbers are sorted as numbers. */
  private orderHint(id: number, method: string): Hint | null {
    if (!/^(sort|toSorted)$/.test(method) || this.graph.arguments(id).length > 0 || !this.isArray(id))
      return null;
    const receiver = this.graph.objectId(this.graph.receiver(id));
    const { className } = this.graph.objects.stateAt(receiver, momentBefore(id));
    return className === 'Array' ? { about: 'text order', method } : null;
  }

  /** `then` skips an argument that is no function without a word. */
  private thenHint(id: number, method: string): Hint | null {
    if (method !== 'then') return null;
    const { objects, trace } = this.graph;
    const receiver = this.graph.objectId(this.graph.receiver(id));
    if (!receiver || objects.kindOf(receiver) !== ObjectKind.Promise) return null;
    const [first] = this.graph.arguments(id);
    const value = first ? trace.value(first) : undefined;
    if (!value || value.tag === Tag.Undefined || value.tag === Tag.Null) return null;
    const isFunction = value.tag === Tag.Object && objects.kindOf(value.payload) === ObjectKind.Function;
    const isUnclear = value.tag === Tag.Object && objects.kindOf(value.payload) === ObjectKind.Proxy;
    return isFunction || isUnclear ? null : { about: 'then' };
  }

  private monthHint(id: number, callee: string, isNew: boolean): Hint | null {
    const month = this.graph.arguments(id)[1];
    if (!month || (callee !== 'Date.UTC' && !(isNew && callee === 'Date'))) return null;
    const value = this.graph.trace.value(month);
    if (value?.tag !== Tag.Number || !MONTHS[value.payload]) return null;
    return { about: 'month', month: value.payload };
  }

  private localTimeHint(id: number, method: string): Hint | null {
    // A second argument can name another time zone.
    if (!isLocalMethod(method) || this.graph.arguments(id).length > 1) return null;
    const { trace, objects } = this.graph;
    const receiver = this.graph.objectId(this.graph.receiver(id));
    if (!receiver || objects.kindOf(receiver) !== ObjectKind.Date) return null;
    this.timeZone ??= { name: timeZoneOf(trace.header) };
    const time = objects.stateAt(receiver, momentBefore(id)).named.get('time')?.value;
    if (this.timeZone.name === null || time?.tag !== Tag.Number || Number.isNaN(time.payload)) return null;
    const local = localTime(time.payload, this.timeZone.name);
    return local === null ? null : { about: 'local time', local };
  }

  /** Only a regular expression with the flag g or y starts at `lastIndex`. */
  private lastIndexHint(id: number, method: string): Hint | null {
    if (method !== 'test' && method !== 'exec') return null;
    const { trace, objects } = this.graph;
    const object = this.graph.objectId(this.graph.receiver(id));
    if (!object || objects.kindOf(object) !== ObjectKind.RegExp) return null;
    const { named } = objects.stateAt(object, momentBefore(id));
    const start = named.get('lastIndex');
    const source = named.get('source')?.value;
    if (start?.value?.tag !== Tag.Number || start.value.payload === 0) return null;
    if (source?.tag !== Tag.String || !/\/[a-z]*[gy][a-z]*$/.test(trace.strings[source.payload] ?? ''))
      return null;
    // The program can also set `lastIndex` itself.
    const { origin } = start;
    const match = trace.has(origin) ? trace.b(origin) : 0;
    const isAfterMatch = trace.has(match) && trace.siteId(match) === trace.siteId(origin);
    return { about: 'lastIndex', index: start.value.payload, isAfterMatch };
  }

  /** A builtin call with values: `"EU".toLowerCase()`, `Math.max(1, 2)`. */
  private receiverText(id: number, method: string): string {
    const full = this.callText(id);
    const receiver = this.graph.receiver(id);
    const value = receiver && this.graph.trace.value(receiver);
    if (!method || !value) return full;
    if (value.tag === Tag.Object) {
      const kind = this.graph.objects.stateAt(value.payload, id).kind;
      if (kind !== ObjectKind.Array && kind !== ObjectKind.Date) return full;
    }
    return `${this.format.value(value, momentBefore(id), 30)}.${method}${full.slice(shorten(this.shownCallee(id), 36).length)}`;
  }

  /** Why a search found what it found: the comparison inside the callback, for each element. */
  private searchFact(method: string, callbacks: number[], value: string): Fact {
    const { trace } = this.graph;
    const tests = callbacks.slice(0, 4).flatMap((call) => {
      const result = trace.b(call);
      const test = result > 0 && trace.kind(result) === EventKind.Return ? trace.a(result) : 0;
      if (test <= 0 || trace.kind(test) !== EventKind.Operation || trace.siteKind(test) !== SiteKind.Binary)
        return [];
      return `${this.format.origin(trace.a(test), test, 20)} ${trace.extra(test).t ?? ''} ${this.format.origin(trace.b(test), test, 20)}`;
    });
    const last = callbacks[callbacks.length - 1]!;
    return {
      kind: 'search',
      method,
      value,
      accepted: callbacks.filter((call) => this.graph.isTrue(call)).length,
      count: callbacks.length,
      last: { element: this.graph.element(last), isTrue: this.graph.isTrue(last), tests },
    };
  }

  private branchFact(id: number, value: string): Fact {
    const { trace } = this.graph;
    const how = BRANCHES[trace.siteKind(id)!] ?? 'if';
    return {
      kind: 'branch',
      how,
      value,
      isTrue: this.graph.isTrue(id),
      name: how === 'default' ? oneLine(trace.extra(id).t ?? '') : '',
      ...(how === 'logical' ? this.resultOf(id) : {}),
    };
  }

  /** What the right side of a logical operator gave after its left side. */
  private resultOf(decision: number): { result?: string } {
    const { trace } = this.graph;
    const events = this.graph.eventsAt(trace.siteId(decision));
    for (let i = lastBefore(events, decision + 1) + 1; i < events.length; i++) {
      const id = events[i]!;
      if (trace.kind(id) === EventKind.Pick && trace.b(id) === decision)
        return { result: this.format.origin(trace.a(id), id) };
    }
    return {};
  }

  private itemFact(id: number, value: string): Fact {
    const { trace } = this.graph;
    const node = this.graph.node(id);
    if (trace.siteKind(id) === SiteKind.ForIn) return { kind: 'key of loop', value };
    if (node?.type !== 'ForOfStatement') return { kind: 'item', name: null, value, position: trace.c(id) };
    const { left } = node;
    const target = left.type === 'VariableDeclaration' ? left.declarations[0]!.id : left;
    return { kind: 'item', name: this.textOf(id, target as Node), value, position: trace.c(id) };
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

  /** An assignment that did not simply store its value. */
  private attemptFact(id: number, value: string): Fact {
    const { trace } = this.graph;
    const effect = trace.list(trace.c(id), 3) as AssignmentEffect;
    return {
      kind: 'attempt',
      target: this.targetText(id),
      value,
      effect:
        effect === AssignmentEffect.Setter ? 'setter' : effect === AssignmentEffect.Proxy ? 'proxy' : 'none',
    };
  }

  private foreignFact(id: number, value: string): Fact {
    const { trace } = this.graph;
    const call = trace.a(id);
    const what = this.isEntry(id)
      ? `the entry for ${this.format.origin(this.keyOrigin(id), id, 30)}`
      : quote(this.keyOf(id));
    const reason = trace.list(trace.c(id), 3);
    const hasCall = call > 0 && trace.has(call);
    const text = hasCall ? this.code(call, 40) : '';
    let cause: ChangeCause = 'unknown';
    if (hasCall && reason === ChangeReason.Builtin) cause = 'builtin';
    else if (reason === ChangeReason.Memory) cause = 'memory';
    else if (hasCall && trace.extra(call).t === 'Proxy') cause = 'proxy';
    return { kind: 'changed', what, value, reason: cause, call: text };
  }
}
