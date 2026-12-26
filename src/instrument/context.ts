import type * as acorn from 'acorn';
import { type Analysis, type Binding, type Node, children, isFunction } from './scope.js';
import {
  type LiteralValue,
  type Mark,
  MarkKind,
  privateKey,
  type SiteExtra,
  SiteKind,
  type SiteTable,
} from './sites.js';

const { isFinite } = Number;

const SPACE = /(?:\s|\/\*[^]*?\*\/|\/\/.*)*/y;
const SPACE_AND_PARENTHESES = /(?:[\s)]|\/\*[^]*?\*\/|\/\/.*)*/y;

/** Where `pattern`, which can be empty, ends when it starts at `offset`. */
function endOf(pattern: RegExp, source: string, offset: number): number {
  pattern.lastIndex = offset;
  pattern.exec(source);
  return pattern.lastIndex;
}

/**
 * Generated code of an expression. `c` is the code that yields the value. `o` is the code that yields the origin
 * of that value; it is valid right after `c` was evaluated and has no side effects.
 */
export interface Code {
  c: string;
  o: string;
}

/** The variable that holds a class for the code inside of it. */
export interface OwnClass {
  readonly name: string;
  isUsed: boolean;
}

export function nameOf(own: OwnClass): string {
  own.isUsed = true;
  return own.name;
}

/** Local helper variables of one function in the generated code. */
export class FunctionContext {
  readonly names: string[] = [];
  private temporaries = 0;
  private inUse = 0;
  private decisions = 0;
  usesThis = false;
  /** The first `this` in it. */
  thisNode: Node | null = null;
  /** Code outside of all functions, such as that of a field: what gives the origin of `this` there. */
  thisCode: string | null = null;
  /** For constructors that call `super`. */
  ownClass: OwnClass | null = null;
  /** Has a catch clause, which has to restore what the recorder knew about running calls. */
  usesCallState = false;
  /** A generator with a catch clause: other calls are running each time that it goes on. */
  refreshesCallState = false;
  /** Returns inside a `try` whose `finally` would overwrite the origin of the returned value. */
  finalizers = 0;
  usesReturnOrigin = false;

  constructor(
    readonly kind: 'program' | 'function' | 'initializer',
    readonly prefix: string,
    readonly isAsync = false,
    readonly isGenerator = false,
    /** The enclosing function whose `this` an arrow function shares. */
    readonly thisOwner: FunctionContext | null = null,
  ) {}

  temporary(): string {
    const name = `${this.prefix}t${this.inUse++}`;
    if (this.inUse > this.temporaries) {
      this.temporaries = this.inUse;
      this.names.push(name);
    }
    return name;
  }

  /** Names that the bodies of the loops around the current code declare anew for each round. */
  private readonly rounds: string[][] = [];

  /** Declares a variable that functions made here keep using, also when the same code runs once more in a loop. */
  keep(name: string): void {
    (this.rounds.at(-1) ?? this.names).push(name);
  }

  /** The body of a loop. */
  round(generate: () => string): string {
    const names: string[] = [];
    this.rounds.push(names);
    const body = generate();
    this.rounds.pop();
    return names.length ? `let ${names.join()};${body}` : body;
  }

  /** Runs `generate` and gives its temporaries free afterwards. */
  scoped<T>(generate: () => T): T {
    const before = this.inUse;
    try {
      return generate();
    } finally {
      this.inUse = before;
    }
  }

  decision(): string {
    const name = `${this.prefix}d${this.decisions++}`;
    this.names.push(name);
    return name;
  }
}

/** An origin that the source tells is written as a number. */
export const isStaticOrigin = (code: string): boolean => /^-\d+$/.test(code);

/** Everything that the generator functions share while they translate one file. */
export class Generator {
  fn!: FunctionContext;
  /** Variable that holds the decision under which the current statement runs. */
  decision = '0';
  strict: boolean;
  private counter = 0;
  /** Name of the recorder in the generated code. */
  readonly h: string;
  /** Places whose executions are counted; `$hn` in the generated code holds the counts. */
  readonly marks: Mark[] = [];
  /** Line of the last mark around the code that is generated now. */
  private markedLine = -1;

  constructor(
    readonly source: string,
    readonly analysis: Analysis,
    readonly table: SiteTable,
    readonly moduleIndex: number,
    readonly goal: 'module' | 'commonjs' | 'script',
    readonly prefix: string,
    /** Line that the programmer sees for an offset. */
    private readonly lineOf: (offset: number) => number,
    /** Functions that can run before the file does. */
    readonly hoisted: ReadonlySet<Node>,
  ) {
    this.h = prefix;
    this.strict = goal === 'module';
  }

  /** Origin of the default export when it is known without running the program. */
  defaultOrigin = '0';
  /** Name of the variable that collects the cells of a rest element. */
  readonly restNames = new Map<Node, string>();
  /** The variables that statements read first, with the place that V8 reports for them. */
  readonly firstReads = new Map<Node, number>();

  /** Invisible mark that puts what follows on the line of `node` in the output. */
  at(node: { start: number }): string {
    return `${MARK}${node.start};`;
  }

  /** Mark in front of a property name. A line break must not separate it from `async`. */
  keyMark(property: { key: Node; value?: Node | null }): string {
    const { key, value } = property;
    const isAsync = value?.type === 'FunctionExpression' && value.async && !value.generator;
    return isAsync ? this.mapTo(key.start) : this.at(key);
  }

  /** Like `at`, but only for the source map: the output stays on its line. */
  mapTo(offset: number): string {
    return `${MARK}~${offset};`;
  }

  /** Where the operator behind `left` starts. */
  operatorAt(left: { end: number }, operator: string): number | null {
    const at = endOf(SPACE_AND_PARENTHESES, this.source, left.end);
    return this.source.startsWith(operator, at) ? at : null;
  }

  /** Whether the next sign behind `node` closes a parenthesis. */
  isInParentheses(node: { end: number }): boolean {
    return this.source[endOf(SPACE, this.source, node.end)] === ')';
  }

  /** Like `mapTo`, for the operator between two parts of an expression, where the engine reports mistakes. */
  mapToOperator(left: { end: number }, operator: string): string {
    const at = this.operatorAt(left, operator);
    return at === null ? '' : this.mapTo(at);
  }

  unique(): string {
    return `${this.prefix}u${this.counter++}`;
  }

  /** The key of a private name in the recording. */
  privateKey(node: acorn.PrivateIdentifier): string {
    const owner = this.analysis.privateNames.get(node);
    return privateKey(node.name, this.table.base, owner?.start ?? 0);
  }

  site(kind: SiteKind, node: { start: number; end: number }, extra?: SiteExtra): number {
    return this.table.add(kind, node, extra);
  }

  get counts(): string {
    return `${this.prefix}n`;
  }

  /** Code that counts an execution of `node`. */
  mark(kind: MarkKind, node: { start: number; end: number }, decision?: number): string {
    this.markedLine = this.lineOf(node.start);
    const mark: Mark = [kind, node.start, node.end];
    if (decision !== undefined) mark.push(decision);
    return `${this.counts}[${this.marks.push(mark) - 1}]++`;
  }

  /** Counts `code` when it starts on another line than the code around it, because that may not get there. */
  part(node: { start: number; end: number }, code: string): string {
    if (this.lineOf(node.start) === this.markedLine) return code;
    return `(${this.mark(MarkKind.Part, node)},${code})`;
  }

  /** Generates code that only runs sometimes, together with the code that counts it. */
  arm<T>(
    node: { start: number; end: number },
    decision: number | undefined,
    generate: () => T,
  ): [count: string, T] {
    return this.nested(() => [this.mark(MarkKind.Arm, node, decision), generate()]);
  }

  /** What comes after nested code on the same line does not run together with it. */
  nested<T>(generate: () => T): T {
    const before = this.markedLine;
    try {
      return generate();
    } finally {
      this.markedLine = before;
    }
  }

  text(node: { start: number; end: number }): string {
    return this.source.slice(node.start, node.end);
  }

  shadow(name: string): string {
    return `${name}${this.prefix}`;
  }

  /** Where the origins of parameters are that share their values with `arguments`. */
  readonly shared = new Map<Binding, string>();

  /** The place for the origin of the variable that an identifier names. */
  shadowOf(id: acorn.Identifier): string {
    const binding = this.binding(id);
    return (binding && this.shared.get(binding)) ?? this.shadow(id.name);
  }

  /** Declares a variable, or gives it a value once more. */
  declarator(id: acorn.Identifier, origin: string): string {
    const place = this.shadowOf(id);
    return place === this.shadow(id.name) ? `${place}=${origin}` : `${this.unique()}=${place}=${origin}`;
  }

  /** Code for the origin of a variable's current value. */
  originOf(binding: Binding): string {
    return binding.isUntracked
      ? '0'
      : String(this.staticOrigin(binding) || (this.shared.get(binding) ?? this.shadow(binding.name)));
  }

  get register(): string {
    return `${this.h}.o`;
  }

  /** Code that yields the value and leaves its origin in the register. */
  registered(code: Code): string {
    return code.o === this.register ? code.c : `(${this.register}=${code.o},${code.c})`;
  }

  operands(code: Code): string {
    return `${code.c},${code.o}`;
  }

  /** Runs `generate` as if under another decision. */
  under<T>(decision: string, generate: () => T): T {
    const before = this.decision;
    this.decision = decision;
    try {
      return generate();
    } finally {
      this.decision = before;
    }
  }

  inFunction<T>(fn: FunctionContext, decision: string, generate: () => T): T {
    const before = this.fn;
    this.fn = fn;
    try {
      return this.under(decision, generate);
    } finally {
      this.fn = before;
    }
  }

  binding(node: acorn.Identifier): Binding | null {
    return this.analysis.references.get(node as Node) ?? null;
  }

  /** The variable never changes, so reading it twice yields the same value. */
  isStable(node: Node): boolean {
    if (node.type === 'ThisExpression') return true;
    if (node.type !== 'Identifier') return false;
    const binding = this.binding(node);
    return !!binding && !binding.assigned && binding.kind !== 'import';
  }

  /**
   * Origin of a variable that never changes and starts with a function, a class or a plain literal.
   * Such a variable needs no shadow: every read has the same origin.
   */
  staticOrigin(binding: Binding): number {
    if (binding.staticOrigin !== null) return binding.staticOrigin;
    let origin = 0;
    const { value, name } = binding;
    if (value && binding.declarations === 1 && !binding.assigned && binding.kind !== 'var') {
      if (value.type === 'Literal' && !value.regex) {
        origin = -this.site(SiteKind.Constant, value, { t: name, v: literalValue(value) });
      } else if (isFunction(value)) origin = -this.site(SiteKind.Function, value, { t: name });
      else if (value.type === 'ClassDeclaration' || value.type === 'ClassExpression') {
        origin = -this.site(SiteKind.Class, value, { t: name });
      }
    }
    return (binding.staticOrigin = origin);
  }

  /** The function that `this` belongs to. */
  get thisOwner(): FunctionContext {
    let { fn } = this;
    while (fn.thisOwner) fn = fn.thisOwner;
    return fn;
  }

  thisOrigin(node: Node | null = null): string {
    const owner = this.thisOwner;
    const { thisCode } = owner;
    if (thisCode && (owner === this.fn || isStaticOrigin(thisCode))) return thisCode;
    if (owner.kind === 'program') return '0';
    owner.usesThis = true;
    owner.thisNode ??= node;
    return `${this.prefix}this`;
  }

  /** Whether the body of a loop can end the loop, so that a later round depends on what the earlier ones decided. */
  canEndLoop(body: Node): boolean {
    return this.canJump(body) && escapes(body, false, false, [], true);
  }

  private readonly jumps = new Map<Node, boolean>();

  /** Whether running `node` can leave it other than by reaching its end (without counting exceptions). */
  canJump(node: Node): boolean {
    let known = this.jumps.get(node);
    if (known === undefined) {
      known = escapes(node, false, false, []);
      this.jumps.set(node, known);
    }
    return known;
  }
}

export function literalValue(node: acorn.Literal): LiteralValue {
  if (node.bigint != null) return { big: node.bigint };
  if (typeof node.value === 'bigint') return { big: String(node.value) };
  if (typeof node.value === 'number' && !isFinite(node.value)) return { n: String(node.value) };
  return node.value as LiteralValue;
}

/** A character of the private use area: it cannot be part of a token outside strings, and files with it are skipped. */
export const MARK = '\uE0F7';

function escapes(
  node: Node,
  inLoop: boolean,
  inSwitch: boolean,
  labels: readonly string[],
  exceptContinue = false,
): boolean {
  switch (node.type) {
    case 'ReturnStatement':
    case 'ThrowStatement':
      return true;
    case 'BreakStatement':
      return node.label ? !labels.includes(node.label.name) : !inLoop && !inSwitch;
    case 'ContinueStatement':
      return node.label ? !labels.includes(node.label.name) : !inLoop && !exceptContinue;
    case 'LabeledStatement':
      return escapes(node.body, inLoop, inSwitch, [...labels, node.label.name], exceptContinue);
    case 'ForStatement':
    case 'ForInStatement':
    case 'ForOfStatement':
    case 'WhileStatement':
    case 'DoWhileStatement':
      return escapes(node.body, true, inSwitch, labels, exceptContinue);
    case 'SwitchStatement':
      return node.cases.some((c) =>
        c.consequent.some((s) => escapes(s, inLoop, true, labels, exceptContinue)),
      );
    case 'ExpressionStatement':
    case 'VariableDeclaration':
    case 'ClassDeclaration':
      return false;
  }
  if (isFunction(node) || /Expression$/.test(node.type)) return false;
  for (const child of children(node))
    if (escapes(child, inLoop, inSwitch, labels, exceptContinue)) return true;
  return false;
}
