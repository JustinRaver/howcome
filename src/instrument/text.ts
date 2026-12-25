import type { Node } from './scope.js';

/**
 * Prints an expression the way V8 does in its error messages, for example `a.b[(c + 1)](...)`.
 * The recorder makes the call itself, so it has to name the callee as the program's own code would.
 */
export function printLikeV8(node: Node): string {
  switch (node.type) {
    case 'Identifier':
      return node.name;
    case 'ThisExpression':
      return 'this';
    case 'Super':
      return 'super';
    case 'Literal':
      return typeof node.value === 'string' ? `"${node.value}"` : String(node.raw ?? node.value);
    case 'ChainExpression':
      return printLikeV8(node.expression);
    case 'MemberExpression': {
      const object = node.object.type === 'Super' ? '(intermediate value)' : printLikeV8(node.object);
      const optional = node.optional ? '?.' : '';
      if (node.property.type === 'PrivateIdentifier')
        return `${object}${optional || '.'}#${node.property.name}`;
      if (!node.computed) return `${object}${optional || '.'}${(node.property as { name: string }).name}`;
      const key = node.property;
      const text =
        key.type === 'TemplateLiteral' && !key.expressions.length ? key.quasis[0]!.value.cooked : null;
      const name = key.type === 'Literal' && typeof key.value === 'string' ? key.value : text;
      if (name !== null) return `${object}${optional || '.'}${name}`;
      return `${object}${optional}[${printLikeV8(key)}]`;
    }
    case 'CallExpression':
      return node.callee.type === 'Super' ? 'super(...)' : `${printLikeV8(node.callee)}(...)`;
    case 'SequenceExpression':
      return `(${node.expressions.map(printLikeV8).join(' , ')})`;
    case 'BinaryExpression':
      return `(${printLikeV8(node.left as Node)} ${node.operator} ${printLikeV8(node.right)})`;
    case 'UnaryExpression':
      if (node.operator === '-' && node.argument.type === 'Literal') return `-${node.argument.raw}`;
      return `(${node.operator}${/^[a-z]/.test(node.operator) ? ' ' : ''}${printLikeV8(node.argument)})`;
    case 'ObjectExpression':
      return `{${'(intermediate value)'.repeat(node.properties.length)}}`;
    case 'ArrayExpression':
      return `[${node.elements
        .map((e) =>
          e?.type === 'Literal' || e?.type === 'Identifier' ? printLikeV8(e) : '(intermediate value)',
        )
        .join()}]`;
    case 'LogicalExpression':
      return `(${printLikeV8(node.left)} ${node.operator} ${printLikeV8(node.right)})`;
    case 'ConditionalExpression':
      return '(intermediate value)'.repeat(3);
    case 'TemplateLiteral':
      return node.expressions.length ? '(intermediate value)' : `"${node.quasis[0]!.value.cooked}"`;
    case 'AssignmentExpression':
      return node.left.type === 'MemberExpression' ? printLikeV8(node.left) : '(intermediate value)';
    case 'ParenthesizedExpression':
      return printLikeV8(node.expression);
    default:
      return '(intermediate value)';
  }
}

/** What the engine says in front of "is not iterable". It is empty where the engine only looks at the value. */
export function iterableText(node: Node): string {
  if (node.type === 'CallExpression' || node.type === 'NewExpression')
    return `${printLikeV8(node.callee as Node)} is not a function or its return value`;
  if (node.type === 'ChainExpression') return '';
  return printLikeV8(node);
}
