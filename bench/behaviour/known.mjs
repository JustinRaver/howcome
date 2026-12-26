/** What docs/DESIGN.md says about places and names in stack traces, for the comparison of random programs. */

const FRAME = /^( *at (?:async )?)(\S.*) (\(.*\))$/;

/**
 * Whether two lines are the same frame, but the function has no name of its own and the engine calls it after the
 * assignment of the source, such as `exports.run = () => {}`.
 */
export function isNamedAfterAssignment(source, plain, recorded) {
  const [one, other] = [FRAME.exec(plain), FRAME.exec(recorded)];
  if (!one || !other || one[1] !== other[1] || one[3] !== other[3]) return false;
  const property = one[2].split('.').at(-1);
  return source.includes(`${one[2]} = `) && [property, '<anonymous>'].includes(other[2].split('.').at(-1));
}

/** The expressions after which the engine throws an error without a place of its own. */
const EXPRESSIONS = {
  ClassDeclaration: ({ superClass }) => superClass,
  ClassExpression: ({ superClass }) => superClass,
  ForOfStatement: ({ right }) => right,
  VariableDeclarator: ({ id, init }) => (id.type === 'Identifier' ? null : init),
  AssignmentExpression: ({ left, right }) => (left.type.endsWith('Pattern') ? right : null),
  AssignmentPattern: ({ left, right }) => (left.type === 'Identifier' ? null : right),
  UnaryExpression: ({ operator, argument }) => (operator === 'delete' ? argument : null),
};

/**
 * Whether `recorded` is a line of such an expression, and `plain` another one, or the start of the function around it:
 * there the engine has been last when nothing in the expression has a place. In a field of a class that is line 1.
 */
export function isInOneExpression(node, plain, recorded, functionLine = 1) {
  const { start, end } = EXPRESSIONS[node.type]?.(node)?.loc ?? {};
  const isInside = (line) => start.line <= line && line <= end.line;
  if (start && isInside(recorded) && (isInside(plain) || plain === functionLine)) return true;
  const isField = node.type === 'PropertyDefinition';
  const own = isField ? 1 : /Function/.test(node.type) ? node.loc.start.line : functionLine;
  return Object.values(node)
    .flat()
    .some((part) => typeof part?.type === 'string' && isInOneExpression(part, plain, recorded, own));
}
