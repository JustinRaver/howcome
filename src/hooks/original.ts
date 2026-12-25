import { tokenizer, tokTypes } from 'acorn';
import { FUNCTION_MARK } from '../instrument/sites.js';

const { braceL, braceR, dollarBraceL, parenL, parenR } = tokTypes;
/** The start of a function up to its mark, for example `async function name(` or `class`. */
const HEAD =
  /(?:class|(?:(?:async|get|set|static)\s+)*(?:function\s*\*?\s*[\w$]*|\*?\s*(?:[\w$#]+|\[[^\]]*\]|"[^"]*"|'[^']*'))?\s*\(?)$/;

/** The engine shortens functions in messages. */
const OMITTED = '...<omitted>...';
const MOST_CHARACTERS = 128;
const FIRST_CHARACTERS = 111;
const LAST_CHARACTERS = 2;

/** Puts the source code of the program back into an error message that quotes a function. */
export function withOriginalCode(message: string, codeAt: (site: number) => string): string {
  let text = message;
  for (let search = 0; ;) {
    const mark = text.indexOf(FUNCTION_MARK, search);
    if (mark < 0) return text;
    const site = parseInt(text.slice(mark + FUNCTION_MARK.length), 10);
    const code = site ? codeAt(site) : '';
    const start = mark - headOf(text.slice(0, mark), code).length;
    const omitted = text.indexOf(OMITTED, mark);
    const isCut = omitted >= 0 && omitted - start <= MOST_CHARACTERS;
    const end = isCut
      ? omitted + OMITTED.length + LAST_CHARACTERS
      : endOf(text, mark, text[mark - 1] === '(' ? 1 : 0);
    if (!site || end < 0) search = mark + 1;
    else {
      const shown = shortened(code);
      text = text.slice(0, start) + shown + text.slice(end);
      search = start + shown.length;
    }
  }
}

const shortened = (code: string): string =>
  code.length > MOST_CHARACTERS
    ? code.slice(0, FIRST_CHARACTERS) + OMITTED + code.slice(-LAST_CHARACTERS)
    : code;

function headOf(before: string, code: string): string {
  if (/^(?:async\s*|get\s|set\s|\*\s*)*\[/.test(code)) return before;
  const named = (HEAD.exec(before)?.[0] ?? '').trimStart();
  const withoutSpace = (text: string): string => text.replace(/\s+/g, '');
  if (withoutSpace(code).startsWith(withoutSpace(named).replace(/\($/, ''))) return named;
  return /(?:\basync\s*)?\($/.exec(before)?.[0] ?? '';
}

/** End of the function body that starts behind `from`, where `parentheses` are open. */
function endOf(text: string, from: number, parentheses: number): number {
  let braces = 0;
  let isBody = false;
  try {
    for (const token of tokenizer(text.slice(from), { ecmaVersion: 'latest' })) {
      if (token.type === parenL) parentheses++;
      else if (token.type === parenR) parentheses--;
      else if (token.type === braceL || token.type === dollarBraceL) {
        isBody ||= parentheses === 0;
        braces++;
      } else if (token.type === braceR && --braces === 0 && isBody) return from + token.end;
    }
  } catch {
    // The rest of the message is no code, but it comes after the function.
  }
  return -1;
}
