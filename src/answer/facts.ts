import { isPrivateKey, isSymbolKey, plainKey } from '../instrument/sites.js';

/**
 * What an answer states, as data. `Notes` finds the facts in the trace, `say` puts them into words, and
 * `bench/truth` compares them with what the program does without howcome. Values are texts in the form of the answer.
 */
export type Fact =
  | { kind: 'nothing' }
  /** The first sentence of an answer about a line: the last of the `count` values that an expression had there. */
  | { kind: 'headline'; text: string; value: string; count: number; isKept: boolean }
  /** A variable, a parameter or a fixed name has a value. `isNullKept`: there is a default, and null does not use it. */
  | { kind: 'value'; name: string; value: string; isNullKept: boolean }
  | { kind: 'given'; name: string; value: string; by: string }
  | { kind: 'not passed'; name: string; passed: number }
  | { kind: 'declared'; name: string }
  | { kind: 'fixed'; value: string }
  /** What a template, a class or another expression gives. */
  | { kind: 'gives'; value: string }
  | { kind: 'function'; name: string }
  | { kind: 'binary'; operator: string; a: string; b: string; value: string; hasThrown: boolean }
  | { kind: 'unary'; operator: string; a: string; value: string; hasThrown: boolean }
  | { kind: 'update'; from: string; to: string }
  | { kind: 'converted'; from: string; to: string }
  | { kind: 'read'; text: string; value: string; key?: string; isNullKept: boolean }
  | { kind: 'deleted'; text: string; value: string; key: string }
  /** The object has no such property, neither itself nor from its prototypes. */
  | { kind: 'missing'; text: string; key: string; why: MissingReason }
  /** The object has no such property of its own; the value comes from the prototype that all objects have. */
  | { kind: 'inherited'; text: string; value: string; key: string; from: string; isArray: boolean }
  | { kind: 'write'; target: string; value: string; given?: string; isEnvironment: boolean }
  | { kind: 'entry'; key: string; value: string }
  | { kind: 'member added'; value: string }
  | { kind: 'attempt'; target: string; value: string; effect: 'setter' | 'proxy' | 'none' }
  | { kind: 'part'; key: string; value: string }
  | { kind: 'called'; text: string; value: string; isNew: boolean; outcome: Outcome }
  | { kind: 'gave'; name: string; value: string; args: string[] }
  | { kind: 'loads'; what: string }
  | {
      kind: 'native call';
      text: string;
      value: string;
      isNew: boolean;
      outcome: Outcome;
      hint: Hint | null;
    }
  | { kind: 'search'; method: string; value: string; accepted: number; count: number; last: LastTest }
  | { kind: 'creates'; value: string }
  | { kind: 'returns'; value: string | null }
  /** `result`: the value of the right side, when that became the value of `||`, `&&` or `??`. */
  | { kind: 'branch'; how: BranchKind; value: string; isTrue: boolean; name: string; result?: string }
  | { kind: 'throws'; value: string }
  | { kind: 'call threw'; text: string }
  /** The engine found no variable of this name. `similar`: one that can be used there. */
  | { kind: 'no variable'; name: string; similar: { name: string; line: number } | null }
  /** For the declaration that an error of the engine is about. */
  | { kind: 'constant'; name: string; role: BindingRole }
  | { kind: 'too early'; name: string }
  | { kind: 'is class'; name: string }
  | { kind: 'rejects'; text: string }
  | { kind: 'rejected' }
  | { kind: 'stack is full'; calls: number }
  /** A function was entered without a call in recorded code: what did it. */
  | { kind: 'started'; by: string }
  | { kind: 'item'; name: string | null; value: string; position: number }
  | { kind: 'key of loop'; value: string }
  | { kind: 'no more items'; count: number; isLoop: boolean }
  /** Null when the promise was rejected with an error that is told elsewhere, or did not settle. */
  | { kind: 'awaited'; value: string | null }
  | { kind: 'yields'; value: string }
  | { kind: 'sent'; value: string }
  | { kind: 'deletes'; key: string; isEntry: boolean }
  /** The assignment replaces a newer value than the one that it was calculated from. */
  | { kind: 'stale'; replaced: string; place: string; older: string }
  /** The assignment replaces a value that its code does not show. `isHere`: the same line had stored it. */
  | { kind: 'replaced'; value: string; place: string; isHere: boolean }
  /** The change went through `name`, and the value was read through `other`. `isElsewhere`: both have the same text. */
  | { kind: 'same object'; name: string; other: string; type: string; isElsewhere: boolean }
  /** An array changed its length while `by` went over it: `count` elements instead of `expected`. */
  | { kind: 'other length'; name: string; by: string; change: number; count: number; expected: number }
  | { kind: 'used up'; place: string }
  | { kind: 'shadowed'; name: string; place: string }
  /** The last change, by a call that was still running or waiting when the value was used. */
  /** `isOutside`: code that is not recorded has made the change, and got the object at that place. */
  | { kind: 'later'; name: string; value: string; place: string; isOutside: boolean }
  | { kind: 'changed'; what: string; value: string; reason: ChangeCause; call: string }
  | { kind: 'caught'; value: string }
  | { kind: 'case'; a: string; b: string; value: string }
  | { kind: 'array'; value: string }
  /** `clear()` of a Map or a Set. */
  | { kind: 'cleared'; type: string }
  | { kind: 'prints'; value: string }
  | { kind: 'started here'; text: string; isNew: boolean }
  | { kind: 'started by'; name: string; args: string[] }
  /** What two lists or Sets differ in that a test has compared. `path`: where they are inside of the compared values. */
  | {
      kind: 'other elements';
      type: 'list' | 'Set';
      path: string;
      first: OnlyIn | null;
      second: OnlyIn | null;
    }
  /** Two lists have the same elements, and the first difference is at `position`. */
  | { kind: 'other order'; path: string; position: number; first: string; second: string }
  /** The condition of `filter` for one element. */
  | { kind: 'filtered'; isKept: boolean; element: string; position: number }
  /** The function that compares two elements for `sort` gave a boolean instead of a number. */
  | { kind: 'boolean order'; value: boolean; a: string; b: string }
  /**
   * A decision that kept some code from running, with what that code would have changed when that is certain. `isAgain`:
   * the condition itself did change it, or the rounds of the loop before.
   */
  | { kind: 'skipped'; decision: Fact; what: string | null; isAgain: boolean };

/** The elements that only one of two lists has. */
export interface OnlyIn {
  /** The position is null in a Set. */
  elements: { value: string; position: number | null }[];
  /** Number of further ones that are not listed. */
  others: number;
  /** The other list has them as well, but less often. */
  isRepeated: boolean;
}

/** What makes it impossible to give a name another value. */
export type BindingRole = 'const' | 'using' | 'import' | 'function' | 'class';

/** Whether a call ended, as far as the recording tells. */
export type Outcome = 'returned' | 'threw' | 'open';
export type BranchKind = 'if' | 'switch' | 'default' | 'optional' | 'logical' | 'loop';
export type ChangeCause = 'unknown' | 'builtin' | 'memory' | 'proxy';

export type MissingReason =
  | { of: 'promise' }
  | { of: 'array'; index: number; size: number }
  /** The element is a hole, or the index is outside of the array. */
  | { of: 'hole'; index: number }
  | { of: 'environment' }
  /** A Map or something like it: `hasEntry` tells that the key is there as an entry. */
  | { of: 'collection'; className: string; isSet: boolean; hasEntry: boolean }
  | { of: 'key object'; given: string; names: string[] }
  | { of: 'object'; names: string[]; similar?: string }
  /** The contents of the object are not completely known. */
  | { of: 'unknown' };

export type Hint =
  | { about: 'text order'; method: string }
  | { about: 'then' }
  | { about: 'month'; month: number }
  /** The result depends on the time zone; `local` is what the clock showed there. */
  | { about: 'local time'; local: string }
  /** A search had no result, but the same key or element is there as a text instead of a number, or the reverse. */
  | { about: 'other type'; wanted: string; found: string }
  | { about: 'lastIndex'; index: number; isAfterMatch: boolean };

/** The last condition of a search: for which element, when that is known, and how it came out. */
export interface LastTest {
  element: number | null;
  isTrue: boolean;
  /** The comparisons inside the condition for the first elements. */
  tests: string[];
}

/** Stands for a `throw` where a skipped change has the name of a variable or property. */
export const SKIPPED_THROW = ' throw';

export const MONTHS = [
  ...['January', 'February', 'March', 'April', 'May', 'June', 'July'],
  ...['August', 'September', 'October', 'November', 'December'],
];
export const COMPARISONS = new Set(['===', '!==', '==', '!=', '<', '<=', '>', '>=', 'in', 'instanceof']);

const CONSTANT_ROLES: Record<BindingRole, string> = {
  const: 'a const',
  using: 'declared with using',
  import: 'imported, so only its own module can change it',
  function: 'the name of the function itself',
  class: 'the name of the class itself',
};

export const shorten = (text: string, most: number): string =>
  text.length > most ? `${text.slice(0, Math.max(1, most - 1))}…` : text;
/** `Symbol(name)`, also when that is too long. */
export function symbolText(key: string, most: number): string {
  const text = plainKey(key);
  return text.length > most ? `${shorten(text.slice(0, -1), most - 1)})` : text;
}
/** Keys can be whole texts, such as the JSON that a cache uses. */
export const MOST_OF_NAME = 60;
/** So much of what two names have in common is shown in front of the place where they part. */
const SHOWN_BEFORE = 20;
/** A key as code writes it. Private names and symbols are no texts, so they stand without quotes. */
export const keyText = (key: string): string =>
  isSymbolKey(key)
    ? symbolText(key, MOST_OF_NAME)
    : shorten(isPrivateKey(key) ? plainKey(key) : JSON.stringify(key), MOST_OF_NAME);
/** A key as an object literal has it. */
export const keyName = (key: string): string =>
  /^[\w$]+$/.test(key) ? shorten(key, MOST_OF_NAME) : keyText(key);
export const quote = (name: string): string =>
  isSymbolKey(name) || isPrivateKey(name) ? keyText(name) : `"${shorten(name, MOST_OF_NAME)}"`;

/** Two names that differ. When they are long, only the parts around the first difference. */
function quotedApart(a: string, b: string): [string, string] {
  if (Math.max(a.length, b.length) <= MOST_OF_NAME) return [quote(a), quote(b)];
  let same = 0;
  while (a[same] === b[same]) same++;
  const start = same + 1 < MOST_OF_NAME ? 0 : same - SHOWN_BEFORE;
  const part = (name: string): string =>
    `"${start > 0 ? '…' : ''}${shorten(name.slice(start), MOST_OF_NAME - Number(start > 0))}"`;
  return [part(a), part(b)];
}
const isPosition = (key: string): boolean => /^\d+$/.test(key);
/** A variable or a property in the middle of a sentence. */
const named = (key: string): string =>
  isPosition(key) ? `element ${key}` : /^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u.test(key) ? key : quote(key);
const counted = (count: number, name: string): string => `${count} ${name}${count === 1 ? '' : 's'}`;
/** As many names as there is place for; an object can have very many. */
function quoted(names: string[]): string {
  let text = '';
  for (let i = 0; i < names.length && text.length <= MOST_OF_NAME; i++)
    text += `${i > 0 ? ', ' : ''}${quote(names[i]!)}`;
  return shorten(text, MOST_OF_NAME);
}
const nullHint = (isNullKept: boolean): string => (isNullKept ? ', and null does not use the default' : '');

/** The words for a fact; empty when the source line says it all. */
export function say(fact: Fact): string {
  switch (fact.kind) {
    case 'nothing':
      return '';
    case 'headline': {
      const kept = fact.isKept ? '' : ' that were kept';
      const times = fact.count > 1 ? ` (the last of ${fact.count} values${kept})` : '';
      return `${fact.text} ${fact.value}${times}`;
    }
    case 'value':
      return `${fact.name} is ${fact.value}${nullHint(fact.isNullKept)}`;
    case 'given':
      return `${fact.name} is ${fact.value}, passed in by ${fact.by}`;
    case 'not passed':
      return `${fact.name} is undefined: the caller passed only ${counted(fact.passed, 'argument')}`;
    case 'declared':
      return `${fact.name} is declared without a value`;
    case 'fixed':
      return fact.value;
    case 'gives':
      return `gives ${fact.value}`;
    case 'function':
      return `function ${fact.name}`;
    case 'binary': {
      const text = `${fact.a} ${fact.operator} ${fact.b}`;
      if (fact.hasThrown) return `${text} threw`;
      return `${text} ${COMPARISONS.has(fact.operator) ? 'is' : '='} ${fact.value}`;
    }
    case 'unary':
      if (fact.hasThrown) return `${fact.operator} ${fact.a} threw`;
      return `${fact.operator}${/^\w/.test(fact.operator) ? ' ' : ''}${fact.a} is ${fact.value}`;
    case 'update':
      return `goes from ${fact.from} to ${fact.to}`;
    case 'converted':
      return `${fact.from} as a number is ${fact.to}`;
    case 'read': {
      const key = fact.key === undefined ? '' : ` (the key is ${fact.key})`;
      if (fact.text === fact.value) return '';
      return `${fact.text} is ${fact.value}${key}${nullHint(fact.isNullKept)}`;
    }
    case 'deleted':
      return `${fact.text} is ${fact.value}: ${quote(fact.key)} was deleted`;
    case 'missing':
      return `${fact.text} is undefined${sayMissing(fact.key, fact.why)}`;
    case 'inherited':
      return `${fact.text} is ${fact.value} from ${fact.from}: the ${fact.isArray ? 'array' : 'object'} has no ${quote(fact.key)} of its own`;
    case 'write': {
      if (fact.given === undefined) return `${fact.target} becomes ${fact.value}`;
      const reason = fact.isEnvironment ? 'process.env only holds texts' : `it cannot hold ${fact.given}`;
      return `${fact.target} becomes ${fact.value}, because ${reason}`;
    }
    case 'entry':
      return `the entry for ${fact.key} becomes ${fact.value}`;
    case 'member added':
      return `adds ${fact.value}`;
    case 'attempt':
      if (fact.effect === 'setter') return `the setter of ${fact.target} gets ${fact.value}`;
      if (fact.effect === 'proxy') return `the Proxy gets ${fact.value} for ${fact.target}`;
      return `the assignment of ${fact.value} to ${fact.target} has no effect: the property cannot be changed`;
    case 'part':
      // From an unknown place inside of the object: the step before tells more.
      if (fact.key === '') return '';
      return `${isPosition(fact.key) ? named(fact.key) : quote(fact.key)} is ${fact.value}`;
    case 'called':
      if (fact.isNew) return sayNew(fact.text);
      return fact.outcome === 'returned' ? `${fact.text} returned ${fact.value}` : ended(fact);
    case 'gave':
      return `${fact.name} gave ${fact.value}${fact.args.length ? ` for ${fact.args.join(', ')}` : ''}`;
    case 'loads':
      return `loads ${fact.what}`;
    case 'native call': {
      const text = `${fact.isNew ? 'new ' : ''}${fact.text}`;
      if (fact.outcome !== 'returned') return ended({ text, outcome: fact.outcome });
      if (fact.hint?.about === 'text order') return `gave ${fact.value}${sayHint(fact.hint)}`;
      return `${text} gave ${fact.value}${fact.hint ? sayHint(fact.hint) : ''}`;
    }
    case 'search':
      return saySearch(fact);
    case 'creates':
      return `creates ${fact.value}`;
    case 'returns':
      return fact.value === null
        ? 'the function ends here without returning a value'
        : `returns ${fact.value}`;
    case 'branch':
      return sayBranch(fact);
    case 'throws':
      return `throws ${fact.value}`;
    case 'call threw':
      return `${fact.text} threw`;
    case 'no variable': {
      const text = `there is no variable ${fact.name}`;
      return fact.similar ? `${text}; ${fact.similar.name} is declared in line ${fact.similar.line}` : text;
    }
    case 'constant':
      return `${fact.name} is ${CONSTANT_ROLES[fact.role]}`;
    case 'too early':
      return `${fact.name} gets its value only here`;
    case 'is class':
      return `${fact.name} is a class, which needs new`;
    case 'rejects':
      return `${fact.text} rejects the promise`;
    case 'rejected':
      return 'the promise was rejected';
    case 'stack is full':
      return `the stack is full: ${fact.calls} calls are running inside each other`;
    case 'started':
      return `called by ${fact.by}`;
    case 'item':
      if (fact.name !== null)
        return `${fact.name} is ${fact.value}${fact.position >= 0 ? ` (element ${fact.position})` : ''}`;
      return fact.position >= 0
        ? `element ${fact.position} is ${fact.value}`
        : `the element is ${fact.value}`;
    case 'key of loop':
      return `the key is ${fact.value}`;
    case 'no more items':
      return `${fact.isLoop ? 'the loop ends after' : fact.count === 1 ? 'there was only' : 'there were only'} ${counted(fact.count, 'element')}`;
    case 'awaited':
      return fact.value === null ? 'the promise gave no value' : `the promise gave ${fact.value}`;
    case 'yields':
      return `yields ${fact.value}`;
    case 'sent':
      return `next() sent ${fact.value}`;
    case 'deletes':
      return `deletes ${fact.isEntry ? fact.key : quote(fact.key)}`;
    case 'stale':
      return `replaces ${fact.replaced} from ${fact.place}, but was calculated from the older value ${fact.older}`;
    case 'replaced':
      return `replaces ${fact.value} ${fact.isHere ? 'that was stored here before' : `from ${fact.place}`}`;
    case 'same object':
      return `${fact.name} is the same ${fact.type} as ${fact.other}${fact.isElsewhere ? ' of another object' : ''}`;
    case 'other length': {
      const change = `${fact.change < 0 ? 'lost' : 'got'} ${counted(Math.abs(fact.change), 'element')}`;
      return `${fact.name} ${change} meanwhile, so ${fact.by} went over ${fact.count} instead of ${fact.expected}`;
    }
    case 'used up':
      return `it had given all its elements in ${fact.place}`;
    case 'shadowed':
      return `${fact.place} sets another variable that is also called ${fact.name}`;
    case 'later':
      return `later: ${fact.name} becomes ${fact.value} ${fact.isOutside ? 'through the call ' : ''}in ${fact.place}`;
    case 'changed':
      return sayChange(fact);
    case 'caught':
      return `caught ${fact.value}`;
    case 'case':
      return `${fact.a} === ${fact.b} is ${fact.value}`;
    case 'array':
      return `the array becomes ${fact.value}`;
    case 'cleared':
      return `the ${fact.type} becomes empty`;
    case 'prints':
      return `prints ${fact.value}`;
    case 'started here':
      if (fact.text === '') return 'called here';
      return `called here: ${fact.isNew ? sayNew(fact.text) : fact.text}`;
    case 'started by':
      return `called by ${fact.name}${fact.args.length ? ` for ${fact.args.join(', ')}` : ''}`;
    case 'other elements': {
      const parts = [sayOnly('first', fact.type, fact.first), sayOnly('second', fact.type, fact.second)];
      return sayPath(fact.path) + parts.filter(Boolean).join('; ');
    }
    case 'other order':
      return `${sayPath(fact.path)}the same elements in another order: element ${fact.position} is ${fact.first} in the first list and ${fact.second} in the second`;
    case 'filtered':
      return `filter() ${fact.isKept ? 'kept' : 'left out'} ${fact.element} (element ${fact.position})`;
    case 'boolean order':
      return `the function gave ${fact.value} for ${fact.a}, ${fact.b}; it counts as ${Number(fact.value)}, and only a number below 0 means that the first one comes first`;
    case 'skipped': {
      const text = say(fact.decision);
      if (fact.what === null) return text;
      return fact.what === SKIPPED_THROW
        ? `${text}, so nothing was thrown here`
        : `${text}, so ${fact.what ? named(fact.what) : 'the value'} was not changed ${fact.isAgain ? 'again' : 'here'}`;
    }
  }
}

const sayPath = (path: string): string => (path ? `in ${shorten(path, MOST_OF_NAME)}, ` : '');

function sayOnly(which: 'first' | 'second', type: string, only: OnlyIn | null): string {
  if (!only) return '';
  const elements = only.elements.map(({ value, position }) =>
    position === null ? value : `${value} (element ${position})`,
  );
  const more = only.others > 0 ? ` and ${only.others} more` : '';
  const text = `the ${which} ${type} has ${elements.join(', ')}${more}`;
  return only.isRepeated ? `${text} more often than the other one` : `only ${text}`;
}

const sayNew = (call: string): string => (/^super\b/.test(call) ? call : `new ${call}`);

const ended = ({ text, outcome }: { text: string; outcome: Outcome }): string =>
  outcome === 'threw' ? `${text} threw` : `${text} did not return`;

function sayMissing(key: string, why: MissingReason): string {
  switch (why.of) {
    case 'promise':
      return ': this is a Promise, maybe an await is missing';
    case 'array':
      return `: the index is ${why.index}, the array has ${counted(why.size, 'element')}`;
    case 'hole':
      return `: the array has a hole at ${why.index}`;
    case 'environment':
      return `: process.env has no ${quote(key)}`;
    case 'collection': {
      const start = `: this is ${/^[AEIOU]/.test(why.className) ? 'an' : 'a'} ${why.className}`;
      if (why.isSet) return `${start}, whose members are found with .has()`;
      return why.hasEntry
        ? `${start}, and the entry ${quote(key)} is read with .get(${quote(key)})`
        : `${start}, whose entries are read with .get()`;
    }
    case 'key object':
      return `: the key is ${why.given}, not a text${why.names.length ? `; the object has ${quoted(why.names)}` : ''}`;
    case 'object': {
      if (why.similar !== undefined) {
        const [wanted, similar] = quotedApart(key, why.similar);
        return `: the object has no ${wanted}, but it has ${similar}`;
      }
      return `: the object has no ${quote(key)}${why.names.length ? `, it has ${quoted(why.names)}` : ''}`;
    }
    case 'unknown':
      return `: the object has no ${quote(key)}`;
  }
}

function sayHint(hint: Hint): string {
  switch (hint.about) {
    case 'text order':
      return `; without a function, ${hint.method}() compares elements as text`;
    case 'then':
      return '; then() ignores this argument, because it is not a function';
    case 'month':
      return ` (months count from 0: ${hint.month} is ${MONTHS[hint.month]})`;
    case 'local time':
      return `: the local time is ${hint.local}`;
    case 'other type':
      return `: there is no ${hint.wanted}, but ${hint.found} (a ${hint.found.startsWith('"') ? 'text' : 'number'})`;
    case 'lastIndex':
      return ` (it started at lastIndex ${hint.index}${hint.isAfterMatch ? ', where the match before ended' : ''})`;
  }
}

function saySearch({ method, value, accepted, count, last }: Fact & { kind: 'search' }): string {
  const elements = counted(count, 'element');
  let text = `${method}() gave ${value}: the condition was `;
  if (accepted === 0) text += `false for ${count === 1 ? 'the only element' : `all ${elements}`}`;
  else if (method === 'filter') text += `true for ${accepted} of ${elements}`;
  else if (accepted === count && count > 1) text += `true for all ${elements}`;
  else
    text += `${String(last.isTrue)} for ${last.element === null ? 'the last element that it saw' : `element ${last.element}`}`;
  const { tests } = last;
  return tests.length ? `${text} (${tests.join(', ')}${count > tests.length ? ', …' : ''})` : text;
}

function sayBranch({ how, value, isTrue, name, result }: Fact & { kind: 'branch' }): string {
  switch (how) {
    case 'switch':
      return `the value is ${value}`;
    case 'default':
      return `there was no value for ${name}, so it gets its default`;
    case 'optional':
      return `${value} in front of ?. makes the result undefined`;
    case 'logical':
      return `the left side is ${value}${result === undefined ? '' : `, so the value is ${result}`}`;
    case 'loop':
      return isTrue ? `the loop goes on (${value})` : `the loop ends (${value})`;
    case 'if':
      return `the condition is ${value === String(isTrue) ? value : `${value}, which counts as ${String(isTrue)}`}`;
  }
}

function sayChange({ what, value, reason, call }: Fact & { kind: 'changed' }): string {
  switch (reason) {
    case 'builtin':
      return `${what} is ${value} after ${call}`;
    case 'memory':
      return `${what} is ${value}: it was changed through another array for the same memory`;
    case 'proxy':
      return `${what} is ${value}: it was changed through the Proxy`;
    case 'unknown': {
      const way = call ? `; such code can reach the object through ${call}` : '';
      return `${what} is ${value}: it was changed by code that is not recorded${way}`;
    }
  }
}
