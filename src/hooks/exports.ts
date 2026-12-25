const REEXPORT = /^(?:[\w$]+\.)?__export(?:Star)?\(require\((?:'[^'\n]*'|"[^"\n]*")\)(?:, ?exports)?\)/gm;

/**
 * Node finds the names that a CommonJS module exports by scanning its text for patterns like `exports.x =`, which the
 * rewritten code does not have any more. This is text for that scan: the original code in a function that never runs.
 */
export function exportHints(source: string): string {
  if (!/\bexports\b/.test(source)) return '';
  // The scan accepts this one pattern only outside of functions.
  const reexports = (source.match(REEXPORT) ?? []).map((call) => `0 && ${call};\n`).join('');
  return `\n${reexports}(function () {${source.replace(/^#!.*/, '')}\n});`;
}
