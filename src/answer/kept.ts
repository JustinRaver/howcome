import { type Binding, children, type FunctionNode, isFunction, type Node } from '../instrument/scope.js';
import type { Change, Changes, Member, SourceFile } from './source.js';

/** Code that did not run because of a decision. */
export interface Skipped {
  source: SourceFile;
  /** The node that decided. */
  by: Node;
  /** In the order in which they would have run. */
  parts: Node[];
}

/** What skipped code would have found under a name, compared with the moment of the decision. */
export type Finds = 'the same' | 'something else' | 'unknown';

/** These run code that stands somewhere else, or let it run in the meantime. */
const RUNS_OTHERS = new Set<Node['type']>([
  ...(['CallExpression', 'NewExpression', 'TaggedTemplateExpression', 'ImportExpression'] as const),
  ...(['AwaitExpression', 'YieldExpression', 'ForOfStatement', 'SpreadElement', 'ArrayPattern'] as const),
]);
/** These do so in a file that has getters, setters, proxies or conversions of its own. */
const CAN_RUN_OTHERS = new Set<Node['type']>([
  ...(['MemberExpression', 'ObjectPattern', 'BinaryExpression', 'UnaryExpression'] as const),
  ...(['UpdateExpression', 'TemplateLiteral', 'AssignmentExpression', 'ForInStatement', 'Property'] as const),
]);

/**
 * Tells whether skipped code would have changed the same thing that it names at the moment of the decision. In
 * `if (isNew) { next(); list[i] = x; }`, the call of `next` can give `i` another value before the assignment.
 */
export class Kept {
  /** For `node`, the object or the key of a change in skipped code. */
  finds(node: Node, change: Member, skipped: Skipped): Finds {
    const { source, by } = skipped;
    switch (node.type) {
      case 'Literal':
        return 'the same';
      case 'ThisExpression':
        return change.calls.length === 0 ? 'the same' : 'unknown';
      case 'Identifier': {
        const binding = source.bindings.get(node);
        if (!binding || !isVisible(binding, by)) return 'unknown';
        // Every call makes the variables of its function anew, also when the function calls itself.
        if (change.calls.some((call) => isInside(binding.scope.node, calledBy(call, source))))
          return 'unknown';
        if (this.before(change, skipped, 'sets').some((set) => set.binding === binding))
          return 'something else';
        const isKept = !binding.assigned || isPrivate(binding, by, source);
        return isKept || !this.runsOthers(change, skipped) ? 'the same' : 'unknown';
      }
      case 'MemberExpression': {
        if (node.computed || node.property.type !== 'Identifier') return 'unknown';
        const { name } = node.property;
        const changes = this.before(change, skipped, 'members');
        if (changes.some(({ key }) => key === name)) return 'something else';
        const isUnknown = changes.some(({ computed }) => computed) || this.runsOthers(change, skipped);
        return isUnknown ? 'unknown' : this.finds(node.object, change, skipped);
      }
      default:
        return 'unknown';
    }
  }

  /** What the skipped code itself changes before `change`. */
  private before<K extends 'sets' | 'members'>(change: Change, skipped: Skipped, what: K): Changes[K] {
    const { source } = skipped;
    const code = this.code(skipped);
    const all = code.flatMap((part): Change[] => source.changes(part)[what]);
    return all.filter((one) => isBefore(one, change, code, source)) as Changes[K];
  }

  private readonly sides = new Map<Node, Node[]>();
  /** The skipped parts, and before them what the condition may have left out itself: `b` in `a && b`. */
  private code({ by, parts }: Skipped): Node[] {
    let sides = this.sides.get(by);
    if (!sides) this.sides.set(by, (sides = sidesIn(testOf(by))));
    return sides.length ? [...sides, ...parts] : parts;
  }

  /** Whether other code can run between the decision and a change. */
  private runsOthers({ at, calls }: Member, skipped: Skipped): boolean {
    const { source } = skipped;
    let code = this.code(skipped);
    for (const call of calls) {
      if (runsBefore(code, call, source) || runsBefore([...children(call)], null, source)) return true;
      const called = calledBy(call, source);
      if (!called) return true;
      code = [...called.params, called.body];
    }
    return runsBefore(code, at, source);
  }
}

/** Whether one change comes before another one when some code runs for the first time. */
function isBefore(one: Change, other: Change, code: Node[], source: SourceFile): boolean {
  const [a, b] = [one.calls[0] ?? one.at, other.calls[0] ?? other.at];
  if (a === b) {
    const called = one.calls[0] && other.calls[0] ? calledBy(a, source) : null;
    if (!called) return false;
    const [inner, end] = [one, other].map(({ at, calls }) => ({ at, calls: calls.slice(1) }));
    return isBefore(inner!, end!, [called.body], source);
  }
  const [first, second] = [a, b].map((node) => code.findIndex((part) => isInside(node, part)));
  if (first !== second) return first! < second!;
  // A loop sets its variable before its body, and arguments come before the call, but the target of an
  // assignment is found before its value.
  if (isInside(b, a)) return a.type === 'ForOfStatement' || a.type === 'ForInStatement';
  if (isInside(a, b)) return other.calls.length > 0;
  return a.start < b.start;
}

/** The function that a call names. */
function calledBy(call: Node, source: SourceFile): FunctionNode | null {
  const called = call.type === 'CallExpression' && source.bindings.get(call.callee)?.value;
  return called && isFunction(called) ? called : null;
}

const isInside = (node: Node, outer: Node | null): boolean =>
  !!outer && node.start >= outer.start && node.end <= outer.end;

/** Whether a part of some code that comes before `end` can run other code. */
function runsBefore(code: Node[], end: Node | null, source: SourceFile): boolean {
  const isHidden = source.hasHiddenCalls;
  for (const part of code) {
    const isLast = !!end && part.start <= end.start && part.end >= end.end;
    const open = [part];
    for (let at = open.pop(); at; at = open.pop()) {
      if (isLast && at.start >= end.start) continue;
      const canRun = RUNS_OTHERS.has(at.type) || (isHidden && CAN_RUN_OTHERS.has(at.type));
      // A call around the end comes after it, but a loop around it has got its element before.
      const isBefore = !isLast || at.end <= end.start || at.type === 'ForOfStatement';
      if (canRun && isBefore) return true;
      if (!isFunction(at)) open.push(...children(at));
    }
    if (isLast) return false;
  }
  return false;
}

/** The part of a decision that ran before it, at least partly. */
function testOf(node: Node): Node | null | undefined {
  if (node.type === 'LogicalExpression') return node.left;
  return 'test' in node ? (node.test as Node | null) : null;
}

/** The parts of a condition that run only sometimes. */
function sidesIn(node: Node | null | undefined): Node[] {
  if (!node || isFunction(node)) return [];
  if (node.type === 'LogicalExpression') return [...sidesIn(node.left), node.right];
  if (node.type === 'ConditionalExpression') return [...sidesIn(node.test), node.consequent, node.alternate];
  if (node.type === 'ChainExpression') return [node];
  return [...children(node)].flatMap(sidesIn);
}

/** Whether the code at a decision sees a variable. The next round of `for (const x of list)` has another `x`. */
function isVisible(binding: Binding, by: Node): boolean {
  const { node } = binding.scope;
  if (node === by) return by.type === 'ForStatement';
  return isInside(by, node);
}

/** Whether only the code that comes to a decision sets a variable, and no function that could run in between. */
function isPrivate(binding: Binding, by: Node, source: SourceFile): boolean {
  const own = source.runnerOf(by);
  const { node } = binding.scope;
  const owner = isFunction(node) || node.type === 'Program' ? node : source.runnerOf(node);
  return !!own && owner === own && source.settersOf(binding).every((setter) => setter === own);
}
