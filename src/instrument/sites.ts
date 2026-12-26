/** What a place in the source does when it runs. Stored in the trace, so the numbers are part of the format. */
export const SiteKind = {
  Literal: 1,
  Constant: 2,
  Function: 3,
  Class: 4,
  Global: 5,
  This: 6,
  Declaration: 7,
  Param: 8,
  Assign: 9,
  Binary: 10,
  Unary: 11,
  Update: 12,
  Member: 13,
  MemberWrite: 14,
  Delete: 15,
  Call: 16,
  New: 17,
  Object: 18,
  Array: 19,
  Template: 20,
  Logical: 21,
  Conditional: 22,
  If: 23,
  Loop: 24,
  ForOf: 25,
  ForIn: 26,
  Switch: 27,
  Case: 28,
  Return: 29,
  FunctionEnd: 30,
  Throw: 31,
  Catch: 32,
  Await: 33,
  Yield: 34,
  Default: 35,
  Optional: 36,
  Destructure: 37,
  Spread: 38,
  DynamicImport: 39,
  Module: 40,
  Import: 41,
} as const;
export type SiteKind = (typeof SiteKind)[keyof typeof SiteKind];

/** The value of a literal, encoded so that it survives JSON. */
export type LiteralValue = string | number | boolean | null | { u: 1 } | { n: string } | { big: string };

export interface SiteExtra {
  /** Operator, property name, variable name or callee text, depending on the kind. */
  t?: string;
  /** Value of a literal or of a constant that is initialised with one. */
  v?: LiteralValue;
  /** Object literal, per property: [key, static origin], [key] (dynamic), [null] (computed key), [null, 0] (spread). */
  p?: (readonly [string | null, number] | readonly [string | null])[];
  /** Array literal: static origin of each element, 0 for a dynamic one, null for a hole. */
  e?: (number | null)[];
  /** Object pattern: the engine complains about a missing value like about a property access. */
  r?: true;
  /** Function: the kind of construct ability. Class: whether it has its own constructor and a heritage. */
  f?: FunctionFacts;
}

export interface FunctionFacts {
  name: string;
  params: number;
  arrow?: boolean;
  async?: boolean;
  generator?: boolean;
  /** Class without its own constructor: calls go to the constructor of the parent. */
  defaultConstructor?: boolean;
  /** For a class with a constructor: the site of that function. */
  constructorSite?: number;
  isClass?: boolean;
}

export type Site = [kind: SiteKind, start: number, end: number, extra?: SiteExtra];

export const MarkKind = {
  Statement: 0,
  /** A call of a function. */
  Function: 1,
  /** An expression that only runs when the decision at a site allows it. */
  Arm: 2,
  /** The first part of a longer expression on a further line. */
  Part: 3,
} as const;
export type MarkKind = (typeof MarkKind)[keyof typeof MarkKind];

/** A place whose executions are counted. Unlike events, the counts are complete however long a program runs. */
export type Mark = [kind: MarkKind, start: number, end: number, decision?: number];

/** Collects the sites of one file. Ids are global for the process, so every file gets its own range. */
export class SiteTable {
  readonly sites: Site[] = [];
  constructor(readonly base: number) {}

  add(kind: SiteKind, node: { start: number; end: number }, extra?: SiteExtra): number {
    this.sites.push(extra ? [kind, node.start, node.end, extra] : [kind, node.start, node.end]);
    return this.base + this.sites.length - 1;
  }
}

/** Stands behind a private name or a symbol in a recording, which are other keys than the texts '#a' or 'Symbol(a)'. */
export const NO_TEXT = '\0';
/** Two classes can have the same private name for different fields of one object. */
export const privateKey = (name: string, siteBase: number, start: number): string =>
  `#${name}${NO_TEXT}${siteBase}.${start}`;
export const isPrivateKey = (key: string): boolean => key.startsWith('#') && key.includes(NO_TEXT);
export const isSymbolKey = (key: string): boolean => key.endsWith(NO_TEXT) && !key.startsWith('#');
/** A key as a person writes it. */
export const plainKey = (key: string): string =>
  isPrivateKey(key) ? key.slice(0, key.indexOf(NO_TEXT)) : isSymbolKey(key) ? key.slice(0, -1) : key;

/** Marks the text of an instrumented function, so that the recorder can recognise it later. */
export const FUNCTION_MARK = '/*howcome#';
/** The name of a function around the value of a class field that needs variables. Stack traces leave it out. */
export const FIELD_WRAPPER = 'howcome field';
/** Functions with more parameters are not followed when `arguments` changes one of them. */
export const MOST_SHARED = 32;
