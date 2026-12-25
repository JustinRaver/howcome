/** The expressions after which the engine throws an error without a place of its own; see docs/DESIGN.md. */
const EXPRESSIONS = {
  ClassDeclaration: ({ superClass }) => superClass,
  ClassExpression: ({ superClass }) => superClass,
  ForOfStatement: ({ right }) => right,
  VariableDeclarator: ({ id, init }) => (id.type === 'Identifier' ? null : init),
  AssignmentExpression: ({ left, right }) => (left.type.endsWith('Pattern') ? right : null),
  AssignmentPattern: ({ left, right }) => (left.type === 'Identifier' ? null : right),
};

/**
 * Whether `recorded` is a line of such an expression, and `plain` another one, or the start of the function around it:
 * there the engine has been last when nothing in the expression has a place.
 */
export function isInOneExpression(node, plain, recorded, functionLine = 1) {
  const { start, end } = EXPRESSIONS[node.type]?.(node)?.loc ?? {};
  const isInside = (line) => start.line <= line && line <= end.line;
  if (start && isInside(recorded) && (isInside(plain) || plain === functionLine)) return true;
  const own = /Function/.test(node.type) ? node.loc.start.line : functionLine;
  return Object.values(node)
    .flat()
    .some((part) => typeof part?.type === 'string' && isInOneExpression(part, plain, recorded, own));
}
