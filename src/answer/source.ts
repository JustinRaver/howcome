import type * as acorn from 'acorn';
import { parse } from '../instrument/index.js';
import { analyze, type Binding, children, isFunction, type Node, patternNames } from '../instrument/scope.js';
import { SiteKind } from '../instrument/sites.js';
import type { TraceFile } from '../trace/format.js';

/** What a two-way decision controls: the code that runs when it is true, and when it is false. */
export interface Arms {
  yes: Node[];
  no: Node[];
}

/** Names that a piece of code may change. */
export interface Changes {
  bindings: Set<Binding>;
  /** Local functions that the code calls; what they change is included. */
  followed: Set<Node>;
  properties: Set<string>;
  /** Variables and properties that hold an object whose contents the code changes, as in `list.push(x)`. */
  contents: Set<Binding | string>;
  throws: boolean;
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

  /** The node of a site; `siteId` counts from the start of the program. */
  node(siteId: number): Node | undefined {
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
        if (jumps(node.consequent)) no.push(...this.following(node));
        if (node.alternate && jumps(node.alternate)) yes.push(...this.following(node));
        return { yes, no };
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

  /** The statements that run after `node` when it ends normally, up to the end of its function. */
  private following(node: Node): Node[] {
    const result: Node[] = [];
    for (let at = node; ;) {
      const parent = this.parents.get(at);
      if (!parent || isFunction(at) || at.type === 'Program') return result;
      const list = this.listOf(parent);
      if (list) result.push(...list.slice(list.indexOf(at) + 1));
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
        properties: new Set(),
        contents: new Set(),
        throws: false,
        followed: new Set(),
      };
      this.changesOf.set(node, changes);
      this.collectChanges(node, changes);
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

  private collectChanges(node: Node, into: Changes): void {
    const target = (pattern: Node): void => {
      if (pattern.type === 'MemberExpression') {
        const { property } = pattern;
        if (!pattern.computed && property.type === 'Identifier') into.properties.add(property.name);
        else if (property.type === 'PrivateIdentifier') into.properties.add(`#${property.name}`);
        else into.contents.add(this.holder(pattern.object) ?? '');
        return;
      }
      for (const name of patternNames(pattern)) {
        const binding = this.bindings.get(name);
        if (binding) into.bindings.add(binding);
      }
    };
    if (isFunction(node)) return;
    if (node.type === 'AssignmentExpression') target(node.left);
    else if (node.type === 'UpdateExpression') target(node.argument);
    else if (node.type === 'VariableDeclarator' && node.init) target(node.id);
    else if (node.type === 'UnaryExpression' && node.operator === 'delete') target(node.argument);
    else if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression') {
      const { object, property } = node.callee;
      if (property.type === 'Identifier' && MUTATORS.has(property.name))
        into.contents.add(this.holder(object) ?? '');
    } else if (node.type === 'CallExpression' && node.callee.type === 'Identifier') {
      const called = this.bindings.get(node.callee)?.value;
      if (called && isFunction(called) && !into.followed.has(called)) {
        into.followed.add(called);
        this.collectChanges(called.body, into);
      }
    } else if (node.type === 'ThrowStatement') into.throws = true;
    for (const child of children(node)) this.collectChanges(child, into);
  }
}

function jumps(node: Node): boolean {
  if (/^(Return|Throw|Break|Continue)Statement$/.test(node.type)) return true;
  if (isFunction(node) || /Expression$/.test(node.type)) return false;
  for (const child of children(node)) if (jumps(child)) return true;
  return false;
}
