import type * as acorn from 'acorn';
import {
  type Analysis,
  analyze,
  type Binding,
  children,
  firstRead,
  isFunction,
  type Node,
  patternNames,
} from '../instrument/scope.js';
import type { TraceFile } from '../trace/format.js';
import { EventKind, ThrowWay } from '../trace/kinds.js';
import type { Trace } from '../trace/read.js';
import type { BindingRole, Fact } from './facts.js';
import { areNearlySame } from './format.js';
import type { Graph } from './graph.js';
import { addAll } from './lists.js';

/** What errors that the language itself throws say in V8, and then in Firefox and Safari. */
const NOT_DEFINED = /^(\S+) is not defined$|^Can't find variable: (\S+)$/;
const CONSTANT =
  /^Assignment to constant variable\.$|^invalid assignment to const |^Attempted to assign to readonly property\.$/;
const TOO_EARLY =
  /^Cannot access '\S+' before initialization$|^can't access lexical declaration |^Cannot access uninitialized variable\.$/;
/** Only Safari leaves the name out. */
const EARLY_NAME = / '(\S+)' before initialization/;
const WITHOUT_NEW =
  /^Class constructor .* cannot be invoked without 'new'$|^class constructors must be invoked with 'new'$|^Cannot call a class constructor /;

/** What an error of the engine is about. */
interface Reason {
  /** For the line that threw; null when the message of the error says it all. */
  fact: Fact | null;
  /** The place that explains the error, for example the declaration of a constant. */
  declaration: { site: number; offset: number; fact: Fact } | null;
}
const NO_REASON: Reason = { fact: null, declaration: null };

/** The offset in the source at which the engine threw an error by itself; null for every other event. */
export function engineOffset(trace: Trace, id: number): number | null {
  if (id <= 0 || trace.kind(id) !== EventKind.Throw || trace.c(id) < ThrowWay.Engine) return null;
  return trace.c(id) - ThrowWay.Engine;
}

/** Explains the errors that the language itself throws in the middle of an expression, from the syntax around them. */
export class EngineReasons {
  private readonly analyses = new Map<TraceFile, Analysis>();
  private readonly known = new Map<number, Reason>();

  constructor(private readonly graph: Graph) {}

  of(id: number): Reason {
    const { trace } = this.graph;
    const offset = engineOffset(trace, id);
    if (offset === null) return NO_REASON;
    let reason = this.known.get(id);
    if (!reason) {
      const file = trace.fileOfSite(trace.siteId(id));
      reason = file ? this.find(file, offset, this.messageOf(id)) : NO_REASON;
      this.known.set(id, reason);
    }
    return reason;
  }

  private messageOf(id: number): string {
    const { trace, objects } = this.graph;
    const { named } = objects.stateAt(this.graph.objectId(id), id);
    return trace.stringOf(named.get('message')?.value) ?? '';
  }

  private find(file: TraceFile, offset: number, message: string): Reason {
    const path = this.pathTo(file, offset);
    const missing = NOT_DEFINED.exec(message);
    if (missing) {
      const name = missing[1] ?? missing[2]!;
      return {
        fact: { kind: 'no variable', name, similar: this.similar(file, path, name) },
        declaration: null,
      };
    }
    const isConstant = CONSTANT.test(message);
    const early = EARLY_NAME.exec(message);
    const names = early ? [{ name: early[1]! }] : isConstant ? changedNames(path) : usedNames(path);
    for (const { name } of names) {
      const binding = this.lookup(file, path, name);
      if (!binding) continue;
      const role = roleOf(binding);
      if (isConstant && role) return this.declared(file, binding, { kind: 'constant', name, role });
      if (TOO_EARLY.test(message)) return this.declared(file, binding, { kind: 'too early', name });
      if (WITHOUT_NEW.test(message) && binding.value?.type.startsWith('Class'))
        return this.declared(file, binding, { kind: 'is class', name });
    }
    return NO_REASON;
  }

  private declared(file: TraceFile, binding: Binding, fact: Fact): Reason {
    const id = this.declarationOf(file, binding);
    if (!id) return NO_REASON;
    return { fact: null, declaration: { site: siteNear(file, id.start), offset: id.start, fact } };
  }

  /** The nodes around an offset, from the program to the innermost one. */
  private pathTo(file: TraceFile, offset: number): Node[] {
    const path: Node[] = [];
    for (let node: Node | undefined = this.graph.source(file).program; node;) {
      path.push(node);
      node = [...children(node)].find(({ start, end }) => start <= offset && offset < end);
    }
    return path;
  }

  private scopes(file: TraceFile): Analysis['scopes'] {
    let analysis = this.analyses.get(file);
    if (!analysis) {
      analysis = analyze(this.graph.source(file).program);
      this.analyses.set(file, analysis);
    }
    return analysis.scopes;
  }

  private lookup(file: TraceFile, path: Node[], name: string): Binding | null {
    const scopes = this.scopes(file);
    return scopes.get(path.findLast((node) => scopes.has(node))!)?.lookup(name) ?? null;
  }

  /** A variable that can be used at the place and has nearly the same name. */
  private similar(file: TraceFile, path: Node[], name: string): { name: string; line: number } | null {
    const scopes = this.scopes(file);
    for (let scope = scopes.get(path.findLast((node) => scopes.has(node))!); scope; scope = scope.parent!) {
      for (const binding of scope.names.values()) {
        const id = areNearlySame(name, binding.name) ? this.declarationOf(file, binding) : null;
        const line = id ? this.graph.trace.placeAt(file, id.start).line : 0;
        if (line > 0) return { name: binding.name, line };
      }
    }
    return null;
  }

  /** The name in the first declaration of a variable. */
  private declarationOf(file: TraceFile, { name, scope }: Binding): acorn.Identifier | null {
    const scopes = this.scopes(file);
    const open: Node[] = [scope.node];
    for (let node = open.pop(); node; node = open.pop()) {
      const inner = scopes.get(node);
      const isHidden = inner !== undefined && inner !== scope && inner.names.has(name);
      const found = namesDeclaredBy(node, isHidden).find((id) => id.name === name);
      if (found) return found;
      if (!isHidden) addAll(open, [...children(node)].reverse());
    }
    return null;
  }
}

/** `isHidden`: only the name that a function or class gives to what is around it counts. */
function namesDeclaredBy(node: Node, isHidden: boolean): acorn.Identifier[] {
  const own =
    (isFunction(node) || node.type.startsWith('Class')) && 'id' in node && node.id
      ? [node.id as acorn.Identifier]
      : [];
  if (isHidden) return own;
  switch (node.type) {
    case 'VariableDeclarator':
      return [...patternNames(node.id)];
    case 'CatchClause':
      return node.param ? [...patternNames(node.param)] : [];
    case 'ImportSpecifier':
    case 'ImportDefaultSpecifier':
    case 'ImportNamespaceSpecifier':
      return [node.local];
    default:
      return isFunction(node) ? [...own, ...node.params.flatMap((param) => [...patternNames(param)])] : own;
  }
}

/** The same for all expressions around a place: in a pattern, the engine names the place of the value. */
function* changedNames(path: Node[]): Iterable<acorn.Identifier> {
  for (let length = path.length; length > 0 && !isFunction(path[length - 1]!); length--)
    yield* usedNames(path.slice(0, length));
}

/** The variables that the innermost expression reads, changes or calls. */
function usedNames(path: Node[]): Iterable<acorn.Identifier> {
  const node = path.at(-1)!;
  switch (node.type) {
    case 'Identifier':
      return [node];
    case 'AssignmentExpression':
    case 'ForOfStatement':
    case 'ForInStatement':
      return patternNames(node.left as Node);
    case 'ArrayPattern':
    case 'ObjectPattern':
      return patternNames(node);
    case 'UpdateExpression':
      return patternNames(node.argument as Node);
    case 'CallExpression':
      return patternNames(node.callee as Node);
    case 'ReturnStatement':
    case 'ThrowStatement':
    case 'IfStatement': {
      const first = firstRead((node.type === 'IfStatement' ? node.test : node.argument) ?? node);
      return first ? [first] : [];
    }
    default:
      return [];
  }
}

function roleOf({ kind, value }: Binding): BindingRole | null {
  switch (kind) {
    case 'const':
    case 'using':
    case 'import':
      return kind;
    case 'self':
      return value?.type.startsWith('Class') ? 'class' : 'function';
    case 'class':
      return 'class';
    default:
      return null;
  }
}

/** The number of the site that begins next to an offset, as an origin that does not change. */
function siteNear({ sites, siteBase }: TraceFile, offset: number): number {
  let best = 0;
  sites.forEach(([, start], i) => {
    if (Math.abs(start - offset) < Math.abs(sites[best]![1] - offset)) best = i;
  });
  return -(siteBase + best);
}
