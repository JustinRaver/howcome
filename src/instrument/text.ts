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
      if (key.type === 'Literal' && typeof key.value === 'string')
        return `${object}${optional || '.'}${key.value}`;
      return `${object}${optional}[${printLikeV8(key)}]`;
    }
    case 'CallExpression':
      return node.callee.type === 'Super' ? 'super(...)' : `${printLikeV8(node.callee)}(...)`;
    case 'SequenceExpression':
      return `(${node.expressions.map(printLikeV8).join(' , ')})`;
    case 'BinaryExpression':
      return `(${printLikeV8(node.left as Node)} ${node.operator} ${printLikeV8(node.right)})`;
    case 'UnaryExpression':
      return `(${node.operator}${/^[a-z]/.test(node.operator) ? ' ' : ''}${printLikeV8(node.argument)})`;
    default:
      return '(intermediate value)';
  }
}
