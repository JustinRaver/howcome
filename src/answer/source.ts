import type * as acorn from 'acorn';
import { parse } from '../instrument/index.js';
import { analyze, type Binding, children, isFunction, type Node, patternNames } from '../instrument/scope.js';
import { SiteKind } from '../instrument/sites.js';
import type { TraceFile } from '../trace/format.js';
import { addAll } from './lists.js';

/** What a two-way decision controls: the code that runs when it is true, and when it is false. */
export interface Arms {
  yes: Node[];
  no: Node[];
  /** Parts that only some of the ways through the other arm skip. */
  unsure?: Set<Node>;
}

/** Names that a piece of code may change. */
export interface Changes {
  bindings: Set<Binding>;
  sets: (Change & { binding: Binding })[];
  /** Local functions that the code calls; what they change is included. */
  followed: Set<Node>;
  properties: Set<string>;
  /** Variables and properties that hold an object whose contents the code changes, as in `list.push(x)`. */
  contents: Set<Binding | string>;
  members: Member[];
  throws: boolean;
}

/** Where some code changes something. */
export interface Change {
  /** The assignment, the loop or the call that makes the change. */
  at: Node;
  /** The calls that lead from the code to the function with the change; none when it is in the code itself. */
  calls: Node[];
}

/** A change of an object: of the property `key`, or of its contents when that is null. */
export interface Member extends Change {
  key: string | null;
  /** The expression for the object. */
  object: Node;
  /** The expression for the name of the property, as in `list[i] = x`. */
  computed: Node | null;
}

const MUTATORS = new Set(
  'push unshift pop shift splice sort reverse fill set add delete clear append'.split(' '),
);
const LOOPS = new Set([
  ...['WhileStatement', 'DoWhileStatement', 'ForStatement'],
  ...['ForOfStatement', 'ForInStatement'],
]);
const FUNCTIONS = ['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'];
/** The syntax that a site of each kind stands for, used to find the node again. */
const NODE_TYPES: Partial<Record<SiteKind, string[]>> = {
  [SiteKind.Function]: FUNCTIONS,
  [SiteKind.Param]: ['Identifier', 'AssignmentPattern', 'RestElement', 'ObjectPattern', 'ArrayPattern'],
  [SiteKind.Assign]: ['AssignmentExpression', 'Identifier', 'VariableDeclarator'],
  [SiteKind.Return]: ['ReturnStatement'],
  [SiteKind.If]: ['IfStatement'],
  [SiteKind.Loop]: ['WhileStatement', 'DoWhileStatement', 'ForStatement'],
  [SiteKind.Call]: ['CallExpression', 'TaggedTemplateExpression'],
};

/** The syntax tree of a recorded file, with the questions that the answers ask about it. */
export class SourceFile {
  readonly program: acorn.Program;
  readonly bindings: Map<Node, Binding | null>;
  private readonly nodes = new Map<string, Node[]>();
  private readonly parents = new Map<Node, Node>();

  constructor(readonly file: TraceFile) {
    this.program = parse(file.source, file.goal);
    this.bindings = analyze(this.program).references;
    this.index(this.program);
  }

  private index(root: Node): void {
    const stack: Node[] = [root];
    for (let node = stack.pop(); node; node = stack.pop()) {
      const key = `${node.start}:${node.end}`;
      const same = this.nodes.get(key);
      if (same) same.push(node);
      else this.nodes.set(key, [node]);
      for (const child of children(node)) {
        // Shorthand properties use one node twice.
        if (!this.parents.has(child)) this.parents.set(child, node);
        stack.push(child);
      }
    }
  }

  private readonly nodesOfSites: (Node | null | undefined)[] = [];

  /** The node of a site; `siteId` counts from the start of the program. */
  node(siteId: number): Node | undefined {
    const position = siteId - this.file.siteBase;
    let node = this.nodesOfSites[position];
    if (node === undefined) this.nodesOfSites[position] = node = this.findNode(siteId) ?? null;
    return node ?? undefined;
  }

  private findNode(siteId: number): Node | undefined {
    const [kind, start, end] = this.file.sites[siteId - this.file.siteBase]!;
    const same = this.nodes.get(`${start}:${end}`);
    const wanted = NODE_TYPES[kind];
    return (wanted && same?.find((n) => wanted.includes(n.type))) ?? same?.[same.length - 1];
  }

  /** The outermost node with exactly this range. */
  nodeAt(start: number, end: number): Node | undefined {
    return this.nodes.get(`${start}:${end}`)?.find((node) => node.type !== 'Program');
  }

  /** The statements that run one after the other in a node. */
  listOf(node: Node): Node[] | null {
    if (node.type === 'SwitchCase') return node.consequent;
    if (node.type === 'BlockStatement' || node.type === 'Program' || node.type === 'StaticBlock')
      return node.body as Node[];
    return null;
  }

  /** The function in which the code of a range runs; for a function, that is the one around it. */
  functionAt(range: { start: number; end: number }): Node {
    const node = this.nodeAt(range.start, range.end);
    return node ? this.enclosingFunction(node) : this.program;
  }

  /** Whether a jump inside `outer` leads out of it. */
  leaves(jump: Node, outer: { start: number; end: number }): boolean {
    if (jump.type === 'ReturnStatement' || jump.type === 'ThrowStatement') return true;
    if (jump.type !== 'BreakStatement' && jump.type !== 'ContinueStatement') return false;
    for (let at = this.parents.get(jump); at; at = this.parents.get(at)) {
      const isTarget = jump.label
        ? at.type === 'LabeledStatement' && at.label.name === jump.label.name
        : LOOPS.has(at.type) || (jump.type === 'BreakStatement' && at.type === 'SwitchStatement');
      if (isTarget) return at.start < outer.start || at.end > outer.end;
    }
    return false;
  }

  /** Whether some code can jump out of `outer`, which is around it. */
  jumpsOut(node: Node, outer: { start: number; end: number }): boolean {
    for (const jump of jumpsIn(node)) if (this.leaves(jump, outer)) return true;
    return false;
  }

  parent(node: Node): Node | undefined {
    return this.parents.get(node);
  }

  text(node: { start: number; end: number }): string {
    return this.file.source.slice(node.start, node.end);
  }

  enclosingFunction(node: Node): Node {
    let at: Node | undefined = this.parents.get(node);
    while (at && !isFunction(at) && at.type !== 'StaticBlock') at = this.parents.get(at);
    return at ?? this.program;
  }

  /**
   * The function whose call runs the code of a node, or the program. Null for the value of a class field: a constructor
   * runs it, but the code around the class made its variables.
   */
  runnerOf(node: Node): Node | null {
    let at = node;
    for (let up = this.parents.get(at); up; at = up, up = this.parents.get(at)) {
      if (isFunction(up)) return up;
      if (up.type === 'PropertyDefinition' && up.value === at) return null;
    }
    return this.program;
  }

  /** The variable that a site gives a value to. */
  boundName(siteId: number): acorn.Identifier | null {
    const node = this.node(siteId);
    if (!node) return null;
    switch (node.type) {
      case 'Identifier':
        return node;
      case 'AssignmentExpression':
        return node.left.type === 'Identifier' ? node.left : null;
      case 'UpdateExpression':
        return node.argument.type === 'Identifier' ? node.argument : null;
      case 'AssignmentPattern':
        return node.left.type === 'Identifier' ? node.left : null;
      case 'RestElement':
        return node.argument.type === 'Identifier' ? node.argument : null;
      case 'ForOfStatement':
      case 'ForInStatement': {
        const left = node.left.type === 'VariableDeclaration' ? node.left.declarations[0]!.id : node.left;
        return left.type === 'Identifier' ? left : null;
      }
      default: {
        // The literal that a variable starts with.
        const parent = this.parents.get(node);
        const isInitial = parent?.type === 'VariableDeclarator' && parent.init === node;
        return isInitial && parent.id.type === 'Identifier' ? parent.id : null;
      }
    }
  }

  private readonly armsOf = new Map<Node, Arms | null>();

  /** What depends on the decision at a node. A branch that jumps away also decides about the code after it. */
  arms(node: Node): Arms | null {
    let arms = this.armsOf.get(node);
    if (arms === undefined) {
      arms = this.findArms(node);
      this.armsOf.set(node, arms);
    }
    return arms;
  }

  private findArms(node: Node): Arms | null {
    switch (node.type) {
      case 'IfStatement': {
        const yes: Node[] = [node.consequent];
        const no: Node[] = node.alternate ? [node.alternate] : [];
        const unsure = new Set<Node>();
        const skippedBy = (arm: Node): Node[] => {
          const skipped = this.skippedByJumps(node, arm);
          if (!alwaysJumps(arm)) for (const part of skipped) unsure.add(part);
          return skipped;
        };
        addAll(no, skippedBy(node.consequent));
        if (node.alternate) addAll(yes, skippedBy(node.alternate));
        return { yes, no, unsure };
      }
      case 'WhileStatement':
        return { yes: [node.body], no: [] };
      case 'ForStatement':
        return { yes: node.update ? [node.body, node.update] : [node.body], no: [] };
      case 'ForOfStatement':
      case 'ForInStatement':
        return { yes: [node.body, node.left], no: [] };
      case 'ConditionalExpression':
        return { yes: [node.consequent], no: [node.alternate] };
      case 'LogicalExpression':
        return node.operator === '&&' ? { yes: [node.right], no: [] } : { yes: [], no: [node.right] };
      case 'SwitchCase':
        return { yes: node.consequent, no: [] };
      default:
        return null;
    }
  }

  /** The statements after `node` that do not run when `arm`, a part of it, jumps over them. */
  private skippedByJumps(node: Node, arm: Node): Node[] {
    const skipped = new Set<Node>();
    for (const jump of jumpsIn(arm)) {
      const end = this.endOfJump(jump);
      if (end.start <= node.start && end !== node)
        for (const part of this.following(node, end)) skipped.add(part);
    }
    return [...skipped];
  }

  /** The loop, function or other node behind which (or in whose next round) the program goes on after a jump. */
  private endOfJump(jump: Node): Node {
    const label = 'label' in jump && jump.label ? jump.label.name : null;
    for (let at = jump; ;) {
      const parent = this.parents.get(at);
      if (!parent || isFunction(at)) return at;
      if (jump.type === 'ThrowStatement') {
        if (parent.type === 'TryStatement' && parent.handler && parent.block === at) return parent;
      } else if (jump.type !== 'ReturnStatement') {
        if (label) {
          if (parent.type === 'LabeledStatement' && parent.label.name === label) return parent;
        } else if (LOOPS.has(parent.type)) return parent;
        else if (jump.type === 'BreakStatement' && parent.type === 'SwitchStatement') return parent;
      }
      at = parent;
    }
  }

  /** The statements that run after `node` when it ends normally, up to the end of a node around it. */
  private following(node: Node, end: Node): Node[] {
    const result: Node[] = [];
    for (let at = node; ;) {
      const parent = this.parents.get(at);
      if (!parent || at === end) return result;
      const list = this.listOf(parent);
      if (list) addAll(result, list.slice(list.indexOf(at) + 1));
      at = parent;
    }
  }

  private readonly changesOf = new Map<Node, Changes>();

  /** The variables and properties that a node writes, without those inside functions that it only defines. */
  changes(node: Node): Changes {
    let changes = this.changesOf.get(node);
    if (!changes) {
      changes = {
        bindings: new Set(),
        sets: [],
        properties: new Set(),
        contents: new Set(),
        members: [],
        throws: false,
        followed: new Set(),
      };
      this.changesOf.set(node, changes);
      const loop = this.parents.get(node);
      const isHead =
        (loop?.type === 'ForOfStatement' || loop?.type === 'ForInStatement') && loop.left === node;
      if (isHead) this.addTarget(setIn(loop)!, changes, loop, []);
      this.collectChanges(node, changes, []);
    }
    return changes;
  }

  /** The variable or the name of the property that an expression reads. */
  holder(node: Node): Binding | string | null {
    if (node.type === 'Identifier') return this.bindings.get(node) ?? null;
    if (node.type !== 'MemberExpression' || node.computed) return null;
    return node.property.type === 'Identifier' ? node.property.name : null;
  }

  /** The variable or property that an object literal or the result of a call is stored in. */
  holderOfValue(node: Node): Binding | string | null {
    const parent = this.parents.get(node);
    if (parent?.type === 'VariableDeclarator') return this.holder(parent.id);
    if (parent?.type === 'AssignmentExpression') return this.holder(parent.left);
    if (parent?.type === 'Property' && !parent.computed && parent.key.type === 'Identifier')
      return parent.key.name;
    return null;
  }

  private settersByBinding: Map<Binding, Node[]> | null = null;
  /** The functions whose code gives another value to a variable. */
  settersOf(binding: Binding): Node[] {
    if (!this.settersByBinding) {
      this.settersByBinding = new Map();
      for (const node of this.parents.keys()) {
        const target = setIn(node);
        if (!target) continue;
        const setter = this.runnerOf(node) ?? this.program;
        for (const name of patternNames(target)) {
          const set = this.bindings.get(name);
          const known = set && this.settersByBinding.get(set);
          if (known) known.push(setter);
          else if (set) this.settersByBinding.set(set, [setter]);
        }
      }
    }
    return this.settersByBinding.get(binding) ?? [];
  }

  private hidden: boolean | null = null;
  /** Whether reading a property or using an operator can run code of this file. */
  get hasHiddenCalls(): boolean {
    if (this.hidden === null) {
      this.hidden = false;
      for (const node of this.parents.keys()) if (hidesCalls(node)) this.hidden = true;
    }
    return this.hidden;
  }

  /** `pattern`: what gets another value at a node. */
  private addTarget(pattern: Node, into: Changes, at: Node, calls: Node[]): void {
    if (pattern.type === 'MemberExpression') {
      const { computed, object, property } = pattern;
      const key =
        !computed && property.type === 'Identifier'
          ? property.name
          : property.type === 'PrivateIdentifier'
            ? `#${property.name}`
            : null;
      if (key === null) into.contents.add(this.holder(object) ?? '');
      else into.properties.add(key);
      into.members.push({ key, object, computed: key === null ? property : null, at, calls });
      return;
    }
    for (const name of patternNames(pattern)) {
      const binding = this.bindings.get(name);
      if (!binding) continue;
      into.bindings.add(binding);
      into.sets.push({ binding, at, calls });
    }
  }

  private collectChanges(node: Node, into: Changes, calls: Node[]): void {
    if (isFunction(node)) return;
    const set = setIn(node);
    if (set) this.addTarget(set, into, node, calls);
    else if (node.type === 'UnaryExpression' && node.operator === 'delete')
      this.addTarget(node.argument, into, node, calls);
    else if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression') {
      const { object, property } = node.callee;
      if (property.type === 'Identifier' && MUTATORS.has(property.name)) {
        into.contents.add(this.holder(object) ?? '');
        into.members.push({ key: null, object, computed: null, at: node, calls });
      }
    } else if (node.type === 'CallExpression' && node.callee.type === 'Identifier') {
      const called = this.bindings.get(node.callee)?.value;
      if (called && isFunction(called) && !into.followed.has(called)) {
        into.followed.add(called);
        this.collectChanges(called.body, into, [...calls, node]);
      }
    } else if (node.type === 'ThrowStatement') into.throws = true;
    for (const child of children(node)) this.collectChanges(child, into, calls);
  }
}

/** The variables or the property that a node itself gives a value to. */
function setIn(node: Node): Node | null {
  switch (node.type) {
    case 'AssignmentExpression':
      return node.left;
    case 'UpdateExpression':
      return node.argument;
    case 'VariableDeclarator':
      return node.init ? node.id : null;
    case 'ForOfStatement':
    case 'ForInStatement':
      return node.left.type === 'VariableDeclaration' ? node.left.declarations[0]!.id : node.left;
    default:
      return null;
  }
}

const HIDES_CALLS = /^(Proxy|defineProperty|defineProperties|__define[GS]etter__|toPrimitive)$/;
/** The language calls methods of these names by itself. */
const CONVERTS = /^(valueOf|toString|toJSON)$/;

/** Whether a node makes a getter, a setter, a proxy or a conversion. */
function hidesCalls(node: Node): boolean {
  if (node.type === 'Identifier') return HIDES_CALLS.test(node.name);
  const isMethod = node.type === 'Property' || node.type === 'MethodDefinition';
  if (isMethod && (node.kind === 'get' || node.kind === 'set')) return true;
  const key = isMethod
    ? node.key
    : node.type === 'AssignmentExpression' && node.left.type === 'MemberExpression'
      ? node.left.property
      : null;
  return key?.type === 'Identifier' && CONVERTS.test(key.name);
}

const JUMP = /^(Return|Throw|Break|Continue)Statement$/;

function* jumpsIn(node: Node): Generator<Node> {
  if (JUMP.test(node.type)) yield node;
  else if (!isFunction(node) && !/Expression$/.test(node.type))
    for (const child of children(node)) yield* jumpsIn(child);
}

function alwaysJumps(node: Node): boolean {
  if (JUMP.test(node.type)) return true;
  if (node.type === 'BlockStatement') return node.body.some(alwaysJumps);
  return (
    node.type === 'IfStatement' && !!node.alternate && [node.consequent, node.alternate].every(alwaysJumps)
  );
}
