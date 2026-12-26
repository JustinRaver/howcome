import type * as acorn from 'acorn';

const { isArray } = Array;

export type Node = acorn.AnyNode;
export type FunctionNode =
  | acorn.FunctionDeclaration
  | acorn.AnonymousFunctionDeclaration
  | acorn.FunctionExpression
  | acorn.ArrowFunctionExpression;
export type BindingKind =
  'var' | 'let' | 'const' | 'using' | 'param' | 'function' | 'class' | 'import' | 'catch' | 'self';

export interface Binding {
  readonly name: string;
  readonly kind: BindingKind;
  readonly scope: Scope;
  /** Written after its declaration. A binding that is not needs no shadow when its first value is static. */
  assigned: boolean;
  declarations: number;
  /** The function or class declaration, or the initial value of a single `let` or `const`. */
  value: Node | null;
  /** Origin that is known without running the program; 0 when a shadow variable carries it. Set by the generator. */
  staticOrigin: number | null;
  /** Code that is left alone may change it, so nothing can be said about where its value came from. */
  isUntracked: boolean;
}

export class Scope {
  readonly names = new Map<string, Binding>();
  constructor(
    readonly parent: Scope | null,
    /** Whether `var` declarations stop here. */
    readonly isFunction: boolean,
    readonly node: Node,
  ) {}

  lookup(name: string): Binding | undefined {
    for (let scope: Scope | null = this; scope; scope = scope.parent) {
      const found = scope.names.get(name);
      if (found) return found;
    }
    return undefined;
  }
}

export interface Analysis {
  /** Scope that a node opens: programs, functions (body), blocks, loops, catch clauses, classes, switches. */
  scopes: Map<Node, Scope>;
  /** What each identifier refers to; null for a global. */
  references: Map<Node, Binding | null>;
  /** The class that has the private name of a node. */
  privateNames: Map<Node, Node>;
  /** Functions, and statements outside of functions, that stay as they are, with the reason. */
  leftAlone: Map<Node, 'a direct eval' | 'a with statement'>;
  /** Functions and programs that read their own `arguments` object. */
  usesArguments: Set<Node>;
  /** Those of them where a parameter or an element of `arguments` can change. */
  changesArguments: Set<Node>;
}

const isNode = (value: unknown): value is Node =>
  typeof value === 'object' && value !== null && typeof (value as Node).type === 'string';

/** Child nodes in source order. */
export function* children(node: Node): Generator<Node> {
  for (const key in node) {
    if (key === 'type' || key === 'start' || key === 'end') continue;
    const value = (node as unknown as Record<string, unknown>)[key];
    if (isArray(value)) {
      for (const item of value) if (isNode(item)) yield item;
    } else if (isNode(value)) yield value;
  }
}

export const isFunction = (node: Node): node is FunctionNode =>
  node.type === 'FunctionDeclaration' ||
  node.type === 'FunctionExpression' ||
  node.type === 'ArrowFunctionExpression';

/** The identifiers that a pattern binds. */
export function* patternNames(pattern: Node): Generator<acorn.Identifier> {
  switch (pattern.type) {
    case 'Identifier':
      yield pattern;
      break;
    case 'ObjectPattern':
      for (const p of pattern.properties) yield* patternNames(p.type === 'Property' ? p.value : p.argument);
      break;
    case 'ArrayPattern':
      for (const e of pattern.elements) if (e) yield* patternNames(e);
      break;
    case 'AssignmentPattern':
      yield* patternNames(pattern.left);
      break;
    case 'RestElement':
      yield* patternNames(pattern.argument);
      break;
  }
}

/** The variable that an expression reads before it does anything else. */
export function firstRead(node: Node): acorn.Identifier | null {
  switch (node.type) {
    case 'Identifier':
      return node;
    case 'MemberExpression':
      return firstRead(node.object);
    case 'CallExpression':
    case 'NewExpression':
      return firstRead(node.callee);
    case 'TaggedTemplateExpression':
      return firstRead(node.tag);
    case 'TemplateLiteral':
      return node.quasis[0]!.value.raw === '' && node.expressions[0] ? firstRead(node.expressions[0]) : null;
    case 'BinaryExpression':
    case 'LogicalExpression':
      return firstRead(node.left);
    case 'AssignmentExpression':
      return node.operator === '=' && node.left.type === 'Identifier'
        ? firstRead(node.right)
        : firstRead(node.left);
    case 'ConditionalExpression':
      return firstRead(node.test);
    case 'UnaryExpression':
    case 'UpdateExpression':
    case 'AwaitExpression':
      return firstRead(node.argument);
    case 'YieldExpression':
      return node.argument ? firstRead(node.argument) : null;
    case 'SequenceExpression':
      return firstRead(node.expressions[0]!);
    case 'ArrayExpression': {
      const first = node.elements[0];
      return first?.type === 'SpreadElement' ? firstRead(first.argument) : null;
    }
    case 'ChainExpression':
      return firstRead(node.expression);
    default:
      return null;
  }
}

/** Only plain names, perhaps with a rest parameter at the end. */
export const hasSimpleParams = (node: FunctionNode): boolean =>
  node.params.every(
    (p) => p.type === 'Identifier' || (p.type === 'RestElement' && p.argument.type === 'Identifier'),
  );

export function hasUseStrict(body: Node[]): boolean {
  for (const statement of body) {
    if (statement.type !== 'ExpressionStatement' || statement.directive === undefined) return false;
    if (statement.directive === 'use strict') return true;
  }
  return false;
}

const CHANGEABLE = new Set<BindingKind>(['var', 'let', 'param', 'function']);

const isArguments = (node: Node, scope: Scope): boolean =>
  node.type === 'Identifier' && node.name === 'arguments' && !scope.lookup('arguments');

class Analyzer {
  readonly result: Analysis = {
    scopes: new Map(),
    references: new Map(),
    privateNames: new Map(),
    leftAlone: new Map(),
    usesArguments: new Set(),
    changesArguments: new Set(),
  };
  private readonly pending: { node: acorn.Identifier; scope: Scope; write: boolean }[] = [];
  private readonly declared: { id: acorn.Identifier; binding: Binding }[] = [];
  private readonly functions: Node[] = [];
  /** All functions around the current node, also arrow functions. */
  private readonly around: Node[] = [];
  private readonly methods = new Set<Node>();
  /** The classes around the current node with their private names. */
  private readonly classes: { node: Node; names: Set<string> }[] = [];
  /** The statement of the program that is being visited. */
  private topLevel: Node | null = null;

  run(program: acorn.Program): Analysis {
    const scope = this.open(null, true, program);
    this.functions.push(program);
    this.hoist(program.body, scope);
    for (const statement of program.body) this.hoistVars(statement, scope);
    for (const statement of program.body) {
      this.topLevel = statement;
      this.visit(statement, scope);
    }
    for (const { node, scope: from, write } of this.pending) {
      const binding = from.lookup(node.name) ?? null;
      this.result.references.set(node, binding);
      if (write && binding) binding.assigned = true;
    }
    for (const [node, reason] of this.result.leftAlone) this.untrack(node, reason === 'a direct eval', scope);
    return this.result;
  }

  /** Direct eval and `with` make it impossible to know which variables the code around them uses. */
  private leaveAlone(reason: 'a direct eval' | 'a with statement'): void {
    // Methods cannot stand alone, so what is around them has to stay as it is as well.
    const fn = this.around.findLast((node) => !this.methods.has(node));
    this.result.leftAlone.set(fn ?? this.topLevel!, reason);
  }

  /** Finds the variables that code which is left alone may change, although other code uses them too. */
  private untrack(alone: Node, isEval: boolean, program: Scope): void {
    const isInside = (node: Node): boolean => node.start >= alone.start && node.end <= alone.end;
    const untrack = (binding: Binding): void => {
      binding.isUntracked = binding.assigned = true;
    };
    for (const { node, scope, write } of this.pending) {
      const binding = write && isInside(node) ? scope.lookup(node.name) : undefined;
      if (binding && !isInside(binding.scope.node)) untrack(binding);
    }
    for (const { id, binding } of this.declared)
      if (isInside(id) && !isInside(binding.scope.node) && binding.value !== alone) untrack(binding);
    if (!isEval) return;
    for (
      let scope: Scope | null = this.result.scopes.get(alone)?.parent ?? program;
      scope;
      scope = scope.parent
    )
      for (const binding of scope.names.values()) if (CHANGEABLE.has(binding.kind)) untrack(binding);
  }

  private open(parent: Scope | null, isFunctionScope: boolean, node: Node): Scope {
    const scope = new Scope(parent, isFunctionScope, node);
    this.result.scopes.set(node, scope);
    return scope;
  }

  private declare(scope: Scope, id: acorn.Identifier, kind: BindingKind, value: Node | null = null): void {
    let binding = scope.names.get(id.name);
    if (binding) {
      binding.declarations++;
      binding.assigned = true;
    } else {
      binding = {
        name: id.name,
        kind,
        scope,
        assigned: false,
        declarations: 1,
        value,
        staticOrigin: null,
        isUntracked: false,
      };
      scope.names.set(id.name, binding);
    }
    this.declared.push({ id, binding });
    this.result.references.set(id, binding);
  }

  /** Declares the lexical names and the functions of one statement list. */
  private hoist(body: readonly Node[], scope: Scope): void {
    for (let statement of body) {
      if (
        (statement.type === 'ExportNamedDeclaration' || statement.type === 'ExportDefaultDeclaration') &&
        statement.declaration
      )
        statement = statement.declaration;
      while (statement.type === 'LabeledStatement') statement = statement.body;
      if (statement.type === 'FunctionDeclaration' && statement.id)
        this.declare(scope, statement.id, 'function', statement);
      else if (statement.type === 'ClassDeclaration' && statement.id)
        this.declare(scope, statement.id, 'class', statement);
      else if (statement.type === 'VariableDeclaration' && statement.kind !== 'var')
        this.declareVariables(statement, scope);
      else if (statement.type === 'ImportDeclaration')
        for (const specifier of statement.specifiers) this.declare(scope, specifier.local, 'import');
    }
  }

  private declareVariables(node: acorn.VariableDeclaration, scope: Scope): void {
    const kind = node.kind === 'await using' ? 'using' : node.kind;
    for (const { id, init } of node.declarations) {
      const value = id.type === 'Identifier' && init ? init : null;
      for (const name of patternNames(id)) this.declare(scope, name, kind, value);
    }
  }

  private hoistVars(node: Node, scope: Scope): void {
    if (node.type === 'VariableDeclaration' && node.kind === 'var') this.declareVariables(node, scope);
    if (isFunction(node) || node.type === 'ClassDeclaration' || node.type === 'ClassExpression') return;
    for (const child of children(node)) if (!/Expression$/.test(child.type)) this.hoistVars(child, scope);
  }

  private visitAll(nodes: Iterable<Node | null | undefined>, scope: Scope): void {
    for (const node of nodes) if (node) this.visit(node, scope);
  }

  private block(owner: Node, body: readonly Node[], scope: Scope): void {
    const inner = this.open(scope, false, owner);
    this.hoist(body, inner);
    this.visitAll(body, inner);
  }

  private visitPattern(pattern: Node, scope: Scope, write: boolean): void {
    switch (pattern.type) {
      case 'Identifier':
        if (write) this.pending.push({ node: pattern, scope, write: true });
        break;
      case 'ObjectPattern':
        for (const p of pattern.properties) {
          if (p.type === 'Property') {
            if (p.computed) this.visit(p.key, scope);
            this.visitPattern(p.value, scope, write);
          } else this.visitPattern(p.argument, scope, write);
        }
        break;
      case 'ArrayPattern':
        for (const e of pattern.elements) if (e) this.visitPattern(e, scope, write);
        break;
      case 'AssignmentPattern':
        this.visitPattern(pattern.left, scope, write);
        this.visit(pattern.right, scope);
        break;
      case 'RestElement':
        this.visitPattern(pattern.argument, scope, write);
        break;
      case 'MemberExpression':
        if (isArguments(pattern.object, scope)) this.noteArguments(true);
        this.visit(pattern, scope);
        break;
      default:
        this.visit(pattern, scope);
    }
  }

  private noteArguments(canChange: boolean): void {
    const owner = this.functions[this.functions.length - 1]!;
    this.result.usesArguments.add(owner);
    if (canChange) this.result.changesArguments.add(owner);
  }

  private visitFunction(node: FunctionNode, scope: Scope): void {
    let outer = scope;
    if (node.type === 'FunctionExpression' && node.id) {
      outer = new Scope(scope, false, node);
      this.declare(outer, node.id, 'self', node);
    }
    // Parameters with expressions have a scope of their own around the scope of the body.
    const paramScope = hasSimpleParams(node) ? null : new Scope(outer, false, node);
    const inner = this.open(paramScope ?? outer, true, node);
    if (node.type !== 'ArrowFunctionExpression') this.functions.push(node);
    this.around.push(node);
    for (const param of node.params)
      for (const name of patternNames(param)) this.declare(paramScope ?? inner, name, 'param');
    for (const param of node.params) this.visitPattern(param, paramScope ?? inner, false);
    if (node.body.type === 'BlockStatement') {
      this.hoist(node.body.body, inner);
      for (const statement of node.body.body) this.hoistVars(statement, inner);
      this.visitAll(node.body.body, inner);
    } else this.visit(node.body, inner);
    if (node.type !== 'ArrowFunctionExpression') this.functions.pop();
    this.around.pop();
  }

  private visitClass(node: acorn.Class, scope: Scope): void {
    const inner = this.open(scope, false, node as Node);
    if (node.id) this.declare(inner, node.id, 'self', node as Node);
    if (node.superClass) this.visit(node.superClass, inner);
    const names = new Set<string>();
    for (const member of node.body.body)
      if ('key' in member && member.key.type === 'PrivateIdentifier') names.add(member.key.name);
    this.classes.push({ node: node as Node, names });
    this.visitMembers(node, inner);
    this.classes.pop();
  }

  private visitMembers(node: acorn.Class, inner: Scope): void {
    for (const member of node.body.body) {
      if (member.type === 'StaticBlock') {
        const block = this.open(inner, true, member);
        this.hoist(member.body, block);
        for (const statement of member.body) this.hoistVars(statement, block);
        this.visitAll(member.body, block);
        continue;
      }
      if (member.computed || member.key.type === 'PrivateIdentifier') this.visit(member.key as Node, inner);
      if (member.type === 'MethodDefinition') this.methods.add(member.value as Node);
      if (member.value) this.visit(member.value, inner);
    }
  }

  private visit(node: Node, scope: Scope): void {
    switch (node.type) {
      case 'Identifier':
        if (isArguments(node, scope)) this.noteArguments(true);
        this.pending.push({ node, scope, write: false });
        return;
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
        return this.visitFunction(node, scope);
      case 'ClassDeclaration':
      case 'ClassExpression':
        return this.visitClass(node as acorn.Class, scope);
      case 'BlockStatement':
        return this.block(node, node.body, scope);
      case 'SwitchStatement':
        this.visit(node.discriminant, scope);
        return this.block(
          node,
          node.cases.flatMap((c) => (c.test ? [c.test as Node, ...c.consequent] : c.consequent)),
          scope,
        );
      case 'ForStatement':
      case 'ForInStatement':
      case 'ForOfStatement':
        return this.visitLoop(node, scope);
      case 'CatchClause': {
        const inner = this.open(scope, false, node);
        if (node.param) {
          for (const name of patternNames(node.param)) this.declare(inner, name, 'catch');
          this.visitPattern(node.param, inner, false);
        }
        return this.visit(node.body, inner);
      }
      case 'VariableDeclaration':
        for (const { id, init } of node.declarations) {
          this.visitPattern(id, scope, false);
          // A `var` inside a catch clause with the same name writes to the caught variable.
          if (node.kind === 'var' && init)
            for (const name of patternNames(id)) this.pending.push({ node: name, scope, write: true });
          if (init) this.visit(init, scope);
        }
        return;
      case 'AssignmentExpression':
        this.visitPattern(node.left, scope, true);
        return this.visit(node.right, scope);
      case 'UpdateExpression':
        return this.visitPattern(node.argument, scope, true);
      case 'MemberExpression':
        if (isArguments(node.object, scope)) this.noteArguments(false);
        else this.visit(node.object, scope);
        if (node.computed || node.property.type === 'PrivateIdentifier') this.visit(node.property, scope);
        return;
      case 'PrivateIdentifier': {
        const owner = this.classes.findLast(({ names }) => names.has(node.name));
        if (owner) this.result.privateNames.set(node, owner.node);
        return;
      }
      case 'Property':
        if (node.computed) this.visit(node.key, scope);
        if (node.method || node.kind !== 'init') this.methods.add(node.value);
        return this.visit(node.value, scope);
      case 'LabeledStatement':
        return this.visit(node.body, scope);
      case 'BreakStatement':
      case 'ContinueStatement':
      case 'MetaProperty':
      case 'ImportDeclaration':
      case 'ExportAllDeclaration':
        return;
      case 'ExportNamedDeclaration':
        if (node.declaration) this.visit(node.declaration, scope);
        else if (!node.source)
          for (const { local } of node.specifiers) if (local.type === 'Identifier') this.visit(local, scope);
        return;
      case 'WithStatement':
        this.leaveAlone('a with statement');
        break;
      case 'CallExpression': {
        const { callee } = node;
        if (callee.type === 'Identifier' && callee.name === 'eval') this.leaveAlone('a direct eval');
        // The called function has `arguments` as its `this`.
        if (callee.type === 'MemberExpression' && isArguments(callee.object, scope)) this.noteArguments(true);
        break;
      }
    }
    this.visitAll(children(node), scope);
  }

  private visitLoop(
    node: acorn.ForStatement | acorn.ForInStatement | acorn.ForOfStatement,
    scope: Scope,
  ): void {
    const inner = this.open(scope, false, node);
    const head = node.type === 'ForStatement' ? node.init : node.left;
    if (head?.type === 'VariableDeclaration' && head.kind !== 'var') this.declareVariables(head, inner);
    if (node.type === 'ForStatement') {
      this.visitAll([node.init, node.test, node.update, node.body], inner);
      return;
    }
    if (node.left.type === 'VariableDeclaration') {
      this.visit(node.left, inner);
      // Each round of the loop writes the variable, but for let and const it is a new one each time.
      for (const { id } of node.left.declarations)
        for (const name of patternNames(id))
          this.pending.push({ node: name, scope: inner, write: node.left.kind === 'var' });
    } else this.visitPattern(node.left, inner, true);
    this.visit(node.right, inner);
    this.visit(node.body, inner);
  }
}

/** Finds every variable of a program and what each identifier refers to. */
export function analyze(program: acorn.Program): Analysis {
  return new Analyzer().run(program);
}
