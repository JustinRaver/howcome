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
  properties: Set<string>;
}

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
      default:
        return null;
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
      const list =
        parent.type === 'BlockStatement' || parent.type === 'Program' || parent.type === 'StaticBlock'
          ? (parent.body as Node[])
          : parent.type === 'SwitchCase'
            ? parent.consequent
            : null;
      if (list) result.push(...list.slice(list.indexOf(at as acorn.Statement) + 1));
      at = parent;
    }
  }

  private readonly changesOf = new Map<Node, Changes>();

  /** The variables and properties that a node writes, without those inside functions that it only defines. */
  changes(node: Node): Changes {
    let changes = this.changesOf.get(node);
    if (!changes) {
      changes = { bindings: new Set(), properties: new Set() };
      this.changesOf.set(node, changes);
      this.collectChanges(node, changes);
    }
    return changes;
  }

  private collectChanges(node: Node, into: Changes): void {
    const target = (pattern: Node): void => {
      if (pattern.type === 'MemberExpression') {
        const { property } = pattern;
        if (!pattern.computed && property.type === 'Identifier') into.properties.add(property.name);
        else if (property.type === 'PrivateIdentifier') into.properties.add(`#${property.name}`);
        else into.properties.add('*');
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
    else if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression')
      into.properties.add('*call');
    for (const child of children(node)) this.collectChanges(child, into);
  }

  /** The innermost nodes that start on a line, for questions about a place. `offset` is a position on the line. */
  statementsOn(start: number, end: number): Node[] {
    const found: Node[] = [];
    const visit = (node: Node): void => {
      if (node.end <= start || node.start >= end) return;
      if (/Statement$|Declaration$/.test(node.type) && node.type !== 'BlockStatement' && node.start >= start)
        found.push(node);
      for (const child of children(node)) visit(child);
    };
    visit(this.program);
    return found;
  }
}

function jumps(node: Node): boolean {
  if (/^(Return|Throw|Break|Continue)Statement$/.test(node.type)) return true;
  if (isFunction(node) || /Expression$/.test(node.type)) return false;
  for (const child of children(node)) if (jumps(child)) return true;
  return false;
}
