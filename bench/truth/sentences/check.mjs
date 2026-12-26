// Runs generated programs plain and recorded, and compares every sentence that howcome can say about the recorded run
// with what the plain run did at the same place at the same time.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as acorn from 'acorn';
import { say } from '../../../dist/answer/facts.js';
import { Run } from '../../../dist/answer/run.js';
import { plainKey } from '../../../dist/instrument/sites.js';
import { lastRun, readRecording } from '../../../dist/trace/folder.js';
import { EventKind, ThrowWay } from '../../../dist/trace/kinds.js';
import { showsPrivate } from '../check.mjs';
import { CAUGHT_BY_OTHER, CAUSE, OTHER, sentences } from './generate.mjs';
import { instrument, skippedPlaces } from './instrument.mjs';

const CLI = fileURLToPath(new URL('../../../dist/cli/main.js', import.meta.url));
const PLAIN = fileURLToPath(new URL('./plain.cjs', import.meta.url));
const TURN = fileURLToPath(new URL('./turn.cjs', import.meta.url));

/** Numbers of the notes of the plain run that belong to each kind of event. */
const PLACES = {
  [EventKind.Assign]: ['assign'],
  [EventKind.Param]: ['parameter'],
  [EventKind.ForeignParam]: ['parameter'],
  [EventKind.Operation]: ['binary', 'unary', 'update'],
  [EventKind.Read]: ['get'],
  [EventKind.ReadComputed]: ['get'],
  [EventKind.Write]: ['set', 'call'],
  [EventKind.Attempt]: ['set'],
  [EventKind.Call]: ['call', 'new'],
  [EventKind.NativeCall]: ['call', 'new'],
  [EventKind.Return]: ['return'],
  [EventKind.Branch]: ['test', 'logical', 'switch', 'optional'],
  [EventKind.Text]: ['text'],
  [EventKind.Throw]: ['throw'],
  [EventKind.Item]: ['item'],
  [EventKind.ItemsEnd]: ['end'],
  [EventKind.Await]: ['await'],
  [EventKind.Delete]: ['delete'],
  [EventKind.Catch]: ['catch'],
  [EventKind.Case]: ['case'],
};
/** The events that store a value in a variable. */
const STORES = new Set([EventKind.Assign, EventKind.Operation]);
const isCall = (kind) => kind === EventKind.Call || kind === EventKind.NativeCall;
const isParameter = (kind) => kind === EventKind.Param || kind === EventKind.ForeignParam;

/** Finds the note of the plain run for an event: the n-th at a place, counted from the last one. */
class Matcher {
  indexes = new Map();
  noted = new Map();
  constructor(investigation, file, records, lines) {
    Object.assign(this, { investigation, file, records, lines, trace: investigation.trace });
  }

  /** Whether `++` or `--` had to make a number of its operand first, which is an event of its own. */
  isConversion(id) {
    return this.trace.kind(id) === EventKind.Operation && this.trace.c(id) === 1;
  }

  recordOf(id, places = this.isConversion(id) ? ['converted'] : (PLACES[this.trace.kind(id)] ?? [])) {
    const { trace } = this;
    const [, start, end] = trace.site(trace.siteId(id));
    const kind = trace.kind(id);
    for (const what of places) {
      const all = this.notesAt(`${start}:${end} ${what}`);
      if (!all) continue;
      const position = this.positionOf(id, kind);
      const record = position === null ? undefined : all.at(position);
      const at = { place: `${start}:${end}`, time: all.length + position };
      return record && { ...record, count: record.count ?? all.length, at };
    }
    return undefined;
  }

  notesAt(place) {
    let notes = this.noted.get(place);
    if (notes === undefined) {
      notes = this.records.at[place]?.filter(({ isQuiet }) => !isQuiet);
      this.noted.set(place, notes?.length ? notes : null);
    }
    return notes;
  }

  textOf(id) {
    const { trace } = this;
    const siteId = trace.siteId(id);
    const file = trace.fileOfSite(siteId);
    return file ? file.source.slice(...trace.site(siteId).slice(1, 3)) : '';
  }

  /** The record of the callback that a builtin called at this event. */
  callbackOf(id) {
    const caller = this.trace.decision(id);
    if (!this.trace.has(caller)) return undefined;
    const all = this.investigation.graph.callbacks(caller).filter((one) => isCall(this.trace.kind(one)));
    return this.recordOf(caller)?.callbacks?.[all.indexOf(id)];
  }

  positionOf(id, kind) {
    const { trace } = this;
    const { graph } = this.investigation;
    const site = trace.siteId(id);
    const isConversion = this.isConversion(id);
    const what = isCall(kind) ? 'call' : isParameter(kind) ? 'parameter' : isConversion ? 'converted' : kind;
    const name = `${site} ${what}`;
    let index = this.indexes.get(name);
    if (!index) {
      const isSame = (one) => {
        if (isCall(kind)) return isCall(trace.kind(one)) && !graph.isCallback(one);
        if (isParameter(kind)) return isParameter(trace.kind(one));
        return trace.kind(one) === kind && this.isConversion(one) === isConversion;
      };
      const same = graph.eventsAt(site).filter(isSame);
      index = new Map(same.map((one, i) => [one, i - same.length]));
      this.indexes.set(name, index);
    }
    return index.get(id) ?? null;
  }
}

/** How answers say that a value was dropped; it can be shortened. */
const NOT_KEPT = /a value th|\ba (v[alue]*)?…/;

/** Contents that miss writes are printed as `{…}` or `[…]`. */
function leavesOpen(said, truth) {
  if (NOT_KEPT.test(String(said))) return true;
  if (!/\{…\}|\[…\]/.test(said)) return false;
  const pattern = said
    .split(/\{…\}|\[…\]/)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${pattern}$`).test(truth);
}

const NOISE = ';let noise';
const lineIn = (place) => Number(/^line (\d+)$/.exec(place)?.[1]);

const shorten = (text, most) => (text.length > most ? `${text.slice(0, most - 1)}…` : text);
const argumentsText = (args, most) => `(${shorten(args.join(', '), most)})`;

/** Every text that stands for a call. */
function callTexts({ callee, args, self, isValueSelf }, most) {
  const plain = argumentsText(args, most);
  const method = /\.(\w+)$/.exec(callee)?.[1];
  const texts = [`${shorten(callee.replace(/\s+/g, ' '), 36)}${plain}`];
  if (method && isValueSelf) texts.push(`${self}.${method}${plain}`);
  // Callees with calls inside are printed as the engine does.
  if (/[([]/.test(callee)) texts.push(null, plain);
  return texts;
}

/** A list of [what the fact says, what is true], or null when the plain run has nothing to compare with. */
function claims(fact, id, matcher, stated) {
  const { trace, investigation } = matcher;
  const { graph } = investigation;
  const kind = id > 0 ? trace.kind(id) : null;
  const isCallback = id > 0 && isCall(kind) && graph.isCallback(id);
  const record = id < 0 ? undefined : isCallback ? matcher.callbackOf(id) : matcher.recordOf(id);
  const isThere = record !== undefined;
  const callFor = (call) =>
    trace.has(call) && isCall(trace.kind(call)) ? matcher.recordOf(call) : undefined;
  const textOfCall = (text, call, most) => {
    const texts = callTexts(call, most);
    if (texts.includes(text)) return [text, text];
    if (texts.includes(null)) return [text.endsWith(texts.at(-1)), true];
    return [text, texts.join(' or ')];
  };
  switch (fact.kind) {
    case 'nothing':
    case 'fixed':
    case 'function':
    case 'declared':
    case 'loads':
      return null;
    case 'headline': {
      if (!isThere || !('value' in record)) return null;
      // A name can have more values on its line than this place gave.
      const isName = /^[\w.]+(\[[\w().]+\])? (is|returns)$/.test(fact.text);
      return [
        [fact.value, record.value],
        [
          fact.count,
          trace.first > 1 ? fact.count : isName ? Math.max(fact.count, record.count) : record.count,
        ],
      ];
    }
    case 'value':
      if (!isThere || kind === EventKind.Throw) return null;
      return [
        [fact.value, kind === EventKind.Param && fact.value !== record.value ? record.now : record.value],
      ];
    case 'given':
      if (!isThere) return null;
      return [
        [fact.value, record.value],
        [fact.by, callerOf(fact.by, record.by)],
      ];
    case 'not passed':
      if (!isThere || record.passed === null) return null;
      return [
        [true, record.isMissing],
        [fact.passed, record.passed],
      ];
    case 'gives':
    case 'returns':
    case 'throws':
    case 'caught':
      if (!isThere || fact.value === null) return null;
      return [[fact.value, record.value]];
    case 'binary':
    case 'unary':
      if (!isThere) return null;
      return [
        [fact.a, record.a],
        ['b' in fact ? fact.b : undefined, record.b],
        [fact.hasThrown, record.hasThrown],
        [fact.hasThrown || fact.value, fact.hasThrown || record.value],
      ];
    case 'update':
    case 'converted':
      return isThere
        ? [
            [fact.from, record.a],
            [fact.to, record.value],
          ]
        : null;
    case 'case':
      return isThere
        ? [fact.a, fact.b, fact.value].map((x, i) => [x, [record.a, record.b, record.value][i]])
        : null;
    case 'branch':
      if (!isThere || fact.how === 'default') return null;
      return [
        [fact.value, record.value],
        [fact.result, record.result],
        [fact.isTrue, !/^(if|loop)$/.test(fact.how) ? fact.isTrue : record.truth],
      ];
    case 'item':
      if (!isThere || !('position' in record)) return null;
      return [
        [fact.value, record.value],
        [fact.position < 0 ? record.position : fact.position, record.position],
      ];
    case 'no more items':
      return isThere ? [[fact.count, record.count]] : null;
    case 'awaited':
      if (!isThere) return null;
      return fact.value === null ? [[record.state === 'gave', false]] : [[fact.value, record.value]];
    case 'rejected': {
      if (kind !== EventKind.Throw) return isThere ? [[record.state, 'rejected']] : null;
      const cause = trace.b(id);
      if (trace.has(cause) && trace.kind(cause) === EventKind.Await)
        return [[matcher.recordOf(cause)?.state ?? 'rejected', 'rejected']];
      const call = callFor(cause);
      return call ? [[call.outcome, 'returned']] : null;
    }
    case 'rejects': {
      const call = callFor(trace.b(id));
      return call ? [[call.outcome, 'returned'], textOfCall(fact.text, call, 80)] : null;
    }
    case 'call threw': {
      const call = callFor(trace.b(id));
      return call ? [[call.outcome, 'threw'], textOfCall(fact.text, call, 80)] : null;
    }
    case 'read':
      if (!isThere) return null;
      return [
        [fact.value, record.value],
        [fact.text, record.text],
        [fact.key ?? record.shownKey, record.shownKey],
        // Of an object that was dropped, the answer does not know what it has of its own.
        [trace.first > 1 ? null : record.inheritedFrom, null],
        // When the deletion was dropped, the answer cannot know that there was one.
        [
          trace.first > 1 ||
            record.has ||
            record.value !== 'undefined' ||
            record.object === 0 ||
            record.kind === 'proxy',
          true,
        ],
      ];
    case 'inherited':
      if (!isThere) return null;
      return [
        [fact.value, record.value],
        [fact.text, record.text],
        [fact.key, record.key],
        [fact.from, record.inheritedFrom],
        [fact.isArray, record.size >= 0],
      ];
    case 'stale':
      return [
        [
          `${fact.replaced} from ${fact.place} instead of ${fact.older}`,
          matcher.recordOf(id, ['store'])?.stale,
        ],
      ];
    case 'entry': {
      const { entry } = callFor(trace.decision(id)) ?? {};
      return entry
        ? [
            [fact.key, entry.key],
            [fact.value, entry.value],
          ]
        : null;
    }
    case 'replaced': {
      const store = matcher.recordOf(id, ['store']);
      if (store) return [[`${fact.value} from ${fact.place}`, store.replaced]];
      const changed = kind === EventKind.EntryWrite ? callFor(trace.decision(id))?.entry : record;
      if (changed?.replaced !== undefined) {
        const { value, place } = changed.replaced ?? {};
        const { line } = place ? trace.placeAt(matcher.file, parseInt(place)) : {};
        return place ? [[`${fact.value} from ${fact.place}`, `${value} from line ${line}`]] : null;
      }
      const code = matcher.lines[lineIn(fact.place) - 1];
      return [[fact.value, /this\.size = (\d+);/.exec(code)?.[1]]];
    }
    case 'same object': {
      // The reference cannot see private names.
      if (/\.#/.test(fact.name + fact.other)) return null;
      const named = Object.entries(matcher.records.at).flatMap(([place, all]) =>
        / [gs]et$/.test(place) ? all : [],
      );
      // An answer writes `list["a"]` for `list[key]`.
      const withKey = ({ text, key }) => text.replace(/\[[^\]]*\]$/, `[${JSON.stringify(key)}]`);
      const ofText = (text) =>
        named.filter((one) => one.id !== 0 && [one.text.replaceAll("'", '"'), withKey(one)].includes(text));
      const isTrue = ofText(fact.name).some((one) =>
        ofText(fact.other).some(
          (other) => one.id === other.id && (one.object !== other.object || one.key !== other.key),
        ),
      );
      return [[isTrue, true]];
    }
    case 'other length': {
      const isTrue = matcher.records.walks.some(
        ({ name, count, before, after }) =>
          name === (fact.by === 'the loop' ? fact.name : `${fact.name}.${fact.by}`) &&
          count === fact.count &&
          before === fact.expected &&
          after - before === fact.change,
      );
      return [[isTrue, true]];
    }
    case 'used up': {
      const ends = Object.entries(matcher.records.at).flatMap(([place, all]) => {
        const { line } = trace.placeAt(matcher.file, parseInt(place));
        return place.endsWith(' end') ? all.map((end) => ({ ...end, line })) : [];
      });
      const isTrue = ends.some(
        ({ line, objects }) => line === lineIn(fact.place) && objects[0] === record?.objects[0],
      );
      return isThere
        ? [
            [isTrue, true],
            [record.count, 0],
          ]
        : null;
    }
    case 'shadowed': {
      const line = lineIn(fact.place);
      return [
        [matcher.lines[line - 1].trim().split(' ')[0], fact.name],
        [matcher.lines[line - 2].includes(`let ${fact.name} = `), true],
      ];
    }
    case 'later': {
      const isTrue = matcher.records.versions.some(
        ({ value, line }) =>
          line === lineIn(fact.place) && (value === fact.value || `{ n: ${value} }` === fact.value),
      );
      // Only what is called `shared…` has versions.
      return /^shared/.test(fact.name) ? [[isTrue, true]] : null;
    }
    case 'deleted':
      return isThere
        ? [
            [record.hasOwn, false],
            [fact.value, record.value],
          ]
        : null;
    case 'missing':
      return isThere ? [[record.has, false], [record.value, 'undefined'], ...reasons(fact, record)] : null;
    case 'write':
      if (!isThere || !('effect' in record)) return null;
      return [
        [record.effect, 'stored'],
        [fact.value, record.value],
        [fact.given ?? record.given, record.given],
        [fact.isEnvironment, record.isEnvironment],
      ];
    case 'attempt':
      return isThere
        ? [
            [fact.effect, record.effect],
            [fact.value, record.shown],
          ]
        : null;
    case 'deletes':
      return isThere && !fact.isEntry
        ? [
            [fact.key, record.key],
            [record.isGone, true],
          ]
        : null;
    case 'called':
    case 'native call':
      if (!isThere) return null;
      if (isCallback)
        return [
          [fact.text, `${record.name}${argumentsText(record.args, 60)}`],
          [fact.value, record.value],
        ];
      return [
        textOfCall(fact.text, record, 60),
        // It did not return, but the recording does not tell which of several calls an error of the language ended.
        [
          fact.outcome === 'open' && (isUncertain(id, matcher) || isOfOther(record.code))
            ? 'threw'
            : fact.outcome,
          record.outcome,
        ],
        [fact.outcome === 'returned' && fact.value, fact.outcome === 'returned' && record.value],
        ...hintClaims(fact.hint, record, trace),
      ];
    case 'gave':
      if (!isThere || !isCallback) return null;
      return [[fact.value, record.value], ...fact.args.map((arg, i) => [arg, record.args[i]])];
    case 'search': {
      if (!isThere) return null;
      const last = record.callbacks.at(-1);
      return [
        [fact.value, record.value],
        [record.isSearch, true],
        [fact.count, record.callbacks.length],
        [fact.accepted, record.callbacks.filter(({ truth }) => truth).length],
        [fact.last.element ?? last.element, last.element],
        [fact.last.isTrue, last.truth],
      ];
    }
    case 'filtered':
      if (!isThere || !isCallback) return null;
      return [
        [record.method, 'filter'],
        [fact.isKept, record.truth],
        [fact.element, record.given],
        [fact.position, record.element],
      ];
    case 'boolean order':
      if (!isThere || !isCallback) return null;
      return [
        [/^(sort|toSorted)$/.test(record.method), true],
        [String(fact.value), record.value],
        [fact.a, record.args[0]],
        [fact.b, record.args[1]],
      ];
    case 'other elements':
    case 'other order':
      return isThere ? listClaims(fact, record.compared?.[fact.path]) : null;
    case 'creates':
    case 'prints':
      return isThere ? [[fact.value, record.value ?? fact.value]] : null;
    case 'array':
      return callFor(trace.decision(id))?.after ? [[fact.value, callFor(trace.decision(id)).after]] : null;
    case 'started here':
      return isThere && fact.text
        ? [textOfCall(fact.text, record, 60), [fact.isNew, record.code.startsWith('new ')]]
        : null;
    case 'started by':
      return isThere ? fact.args.map((arg, i) => [arg, record.args[i]]) : null;
    case 'changed': {
      if (fact.reason !== 'unknown') return null;
      const same = matcher.records.changes.filter(
        ({ key, value }) => fact.what === JSON.stringify(key) && value === fact.value,
      );
      // The call can be among the events that were dropped.
      if (!fact.call && trace.first > 1) return [[same.length > 0, true]];
      const isTrue = same.some(({ maker, ways }) => {
        if (maker.startsWith('other.advance')) return [...ways, "require('other')"].includes(fact.call);
        return maker.startsWith('other.late(') ? ways.includes(fact.call) : maker === fact.call;
      });
      return [[isTrue ? 'made there' : `${fact.what} is ${fact.value} through ${fact.call}`, 'made there']];
    }
    case 'skipped': {
      const isComparison = kind === EventKind.Branch && /^(binary|unary)$/.test(fact.decision.kind);
      const own = claims(fact.decision, isComparison ? trace.a(id) : id, matcher, stated) ?? [];
      const goal = fact.what === null ? null : goalOf(fact.what, stated, matcher);
      if (record?.made && goal) {
        const isChanged = record.made.some((change) => isGoal(change, goal));
        own.push([fact.isAgain ? 'again' : 'here', isChanged ? 'again' : 'here']);
      }
      return own.length || fact.what === null ? own : null;
    }
    default:
      return null;
  }
}

/**
 * What "so x was not changed" can be about, for the event that needs x: the number of the variable that it has read
 * after the decision, and the numbers of the objects. Null when that is not known.
 */
function goalOf(name, { event, parent }, matcher) {
  const { trace, records } = matcher;
  if (!trace.has(parent)) return null;
  const record = matcher.recordOf(parent);
  if (!record) return null;
  // The value of a parameter was read by the code with the call.
  const reader = trace.kind(parent) === EventKind.Param ? matcher.recordOf(trace.b(parent)) : record;
  const decision = matcher.recordOf(event);
  const usesBefore = ({ time }) => records.uses.filter((one) => one.name === name && one.time < time);
  const lastUse = (at) => usesBefore(at).filter(({ frame }) => frame === at.frame);
  // Values that were found in an object depend on the variable as it was when the object got them.
  const isOwn = new RegExp(`(?<![\\w$]|(?<!\\.\\.)\\.)${name}(?![\\w$:])`).test(matcher.textOf(parent));
  const isSimple = !record.object && !record.objects?.length;
  const literal = records.made[record.object];
  const uses = !reader
    ? []
    : isOwn && isSimple
      ? lastUse(reader).slice(-1)
      : literal?.keys.includes(record.key) && !isOwn
        ? lastUse(literal).slice(-1)
        : usesBefore(reader);
  // A comparison of lists also depends on those that they were made of.
  const isAny = !!record.compared;
  return {
    name,
    /** The names that the code around the decision has for something do not count. */
    frame: decision?.frame ?? 0,
    slots: reader ? uses.filter(({ time }) => time > decision?.time).map(({ slot }) => slot) : null,
    objects: isAny ? null : [record.object],
    contents: isAny ? null : [record.id, record.object, ...(record.objects ?? [])],
  };
}

/** `turn.cjs` has the same rule. */
function isGoal({ name, slot, object, contents, names }, goal) {
  if (contents) {
    const isNamed =
      [null, goal.name].includes(name) ||
      names.some((one) => one.name === goal.name && one.frame >= goal.frame);
    return isNamed && (goal.contents === null || goal.contents.includes(contents));
  }
  if (name !== goal.name) return false;
  if (object) return goal.objects === null || goal.objects.includes(object);
  return goal.slots === null || goal.slots.includes(slot);
}

/** `compared`: how often the elements of both lists are in them. */
function listClaims(fact, compared) {
  if (!compared) return [['lists', 'no lists at this place']];
  const { lists, isPermutation, moved, type } = compared;
  if (fact.kind === 'other order')
    return [
      [isPermutation, true],
      [fact.position, moved],
      [fact.first, lists[0][moved]?.shown],
      [fact.second, lists[1][moved]?.shown],
    ];
  return [
    [fact.type, type],
    [Boolean(fact.first ?? fact.second), true],
    // Both sentences would seem to be false.
    [
      fact.first?.elements.some(({ value }) => fact.second?.elements.some((one) => one.value === value)) ??
        false,
      false,
    ],
    ...[fact.first, fact.second].flatMap((only, i) => {
      if (!only) return [];
      const isOnly = ({ own, other }) => own > other && other > 0 === only.isRepeated;
      const told = only.elements.map(({ value, position }) => [
        lists[i].some((one, at) => one.shown === value && isOnly(one) && (position ?? at) === at),
        true,
      ]);
      const count = lists[i].filter(isOnly).length;
      return [...told, [only.elements.length + only.others <= count, true]];
    }),
  ];
}

/** Whether an error that the language threw at the place of a call is not known to belong to a function. */
const isUncertain = (id, { trace, investigation }) =>
  investigation.graph
    .eventsAt(trace.siteId(id))
    .some((at) => isEngineError(trace, at) && trace.decision(at) === 0);
const isEngineError = (trace, id) => trace.kind(id) === EventKind.Throw && trace.c(id) >= ThrowWay.Engine;

/** Notes about errors that the language throws itself: the generated programs tell what is true. */
function engineClaims(fact, id, matcher, lines) {
  const { trace, file } = matcher;
  if (fact.kind === 'no variable') {
    const declared = new RegExp(`\\b(const|let|var|function|class) ${fact.name}\\b`);
    const right = `total${/\d+$/.exec(fact.name)?.[0]}`;
    const index = lines.findIndex((line) => line.startsWith(`const ${right} `));
    const truth = index < 0 ? 'nothing' : `${right} in line ${index + 1}`;
    const { similar } = fact;
    return [
      [lines.some((line) => declared.test(line)), false],
      [similar ? `${similar.name} in line ${similar.line}` : 'nothing', truth],
    ];
  }
  const { line } = trace.placeAt(file, trace.site(trace.siteId(id))[1]);
  const code = lines[line - 1];
  const words = { constant: `${fact.role} `, 'too early': 'let ', 'is class': 'class ' }[fact.kind];
  return words ? [[code.includes(words + fact.name), true]] : null;
}

/** An error of the language belongs to a call with an argument that led to it, or no call is told. */
function checkEngineErrors(matcher, ids, seed, lines, found) {
  const { trace, file } = matcher;
  for (const id of ids) {
    if (!isEngineError(trace, id)) continue;
    const { line } = trace.placeAt(file, trace.c(id) - ThrowWay.Engine);
    let call = trace.decision(id);
    while (trace.has(call) && trace.kind(call) !== EventKind.Call) call = trace.decision(call);
    const what = trace.has(call) ? 'the call of an error' : 'an error without a call';
    found.sentences[what] = (found.sentences[what] ?? 0) + 1;
    const least = Number(/p > (\d)/.exec(lines[line - 2])?.[1]);
    const args = trace.has(call) ? matcher.recordOf(call)?.args : undefined;
    if (args && !(Number(args[0]) > least))
      found.wrong.push({ seed, line, code: lines[line - 1], note: what, said: args[0], truth: `> ${least}` });
  }
}

function reasons({ key, why }, record) {
  switch (why.of) {
    case 'promise':
    case 'environment':
      return [[why.of, record.kind]];
    case 'array':
      return [
        [why.size, record.size],
        [String(why.index), record.key],
        [why.index >= 0 && why.index < record.size, false],
      ];
    case 'hole':
      return [
        [String(why.index), record.key],
        [why.index < record.size && !record.hasOwn, true],
      ];
    case 'collection':
      return [
        [why.className, record.className],
        [why.isSet, /Set$/.test(record.kind)],
        [why.hasEntry && !why.isSet, record.hasEntry && !why.isSet],
      ];
    case 'key object':
      return [[why.given, record.shownKey]];
    case 'object': {
      // The reference cannot see private names.
      const wrong = [...why.names, ...(why.similar === undefined ? [] : [why.similar])].filter(
        (name) => !record.names.includes(plainKey(name)) && !name.startsWith('#'),
      );
      return [
        [wrong.join(), ''],
        [[...why.names, why.similar].includes(key), false],
      ];
    }
    default:
      return [];
  }
}

/** Whether a call makes an object whose parent class belongs to the package. */
const isOfOther = (call) => /^new Child\d/.test(call);

/** An answer can leave open who has called a function, but not when that was an ordinary call of the program. */
function callerOf(said, running) {
  if (!running) return /language itself|not recorded/.test(said) ? said : 'no call';
  return running.startsWith('super(') && /not recorded/.test(said) ? said : running;
}

function hintClaims(hint, { isArray, callee, other, clock }) {
  if (clock || hint?.about === 'local time') return [[hint?.local, clock]];
  if (other || hint?.about === 'other type')
    return [[hint?.about === 'other type' && `${hint.wanted}, ${hint.found}`, other?.join(', ')]];
  if (hint?.about === 'text order') return [[isArray && /sort/i.test(callee), true]];
  if (hint?.about === 'month') return [[/Date/.test(callee), true]];
  return [];
}

/** Checks the programs of some seeds. `events` limits how many events are kept, so that old ones are dropped. */
export function checkSentences(folder, seeds, events = null) {
  rmSync(folder, { recursive: true, force: true });
  const programs = seeds.map((seed) => ({ seed, name: `s${seed}.js`, source: sentences(seed) }));
  // With a small limit, a loop fills the log at the start of the last part of each program.
  const noise = events ? `${NOISE} = 0; for (let i = 0; i < 25000; i++) noise = (noise + i) % 7;\n` : '';
  for (const program of programs) if (events) program.source = withNoise(program.source, noise);
  const start = programs
    .map(
      ({ name }) =>
        `delete require.cache[require.resolve('other')];\n` +
        `try { require('./${name}'); } catch (error) { console.log('${name}', error.message); }\n`,
    )
    .join('');
  for (const part of ['plain', 'recorded']) {
    mkdirSync(join(folder, part, 'node_modules', 'other'), { recursive: true });
    writeFileSync(join(folder, part, 'node_modules', 'other', 'index.js'), OTHER);
    for (const { name, source } of programs)
      writeFileSync(join(folder, part, name), part === 'plain' ? instrument(source, name) : source);
    writeFileSync(join(folder, part, 'main.js'), start);
  }
  const run = (part, ...args) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, args, {
      cwd: join(folder, part),
      encoding: 'utf8',
    });
    if (status !== 0) throw new Error(`the ${part} programs ended with ${status}: ${stderr}`);
    return stdout;
  };
  const plain = run('plain', '--require', PLAIN, 'main.js');
  const limit = events ? ['--events', String(events)] : [];
  const recorded = run('recorded', CLI, '--quiet', ...limit, 'node', 'main.js');
  if (plain !== recorded) throw new Error(`the programs behave differently:\n${plain}\n${recorded}`);
  const reports = JSON.parse(readFileSync(join(folder, 'plain', 'sentences.json'), 'utf8'));
  const [investigation] = new Run(readRecording(lastRun(join(folder, 'recorded')))).all;
  const found = {
    sentences: {},
    unchecked: {},
    samples: [],
    /** Steps with the one that led to them, and assignments to what several calls change. */
    steps: 0,
    updates: 0,
    /** Decisions that were turned round, by what that showed. */
    turned: { right: 0, open: 0 },
    wrong: [],
    hasDropped: investigation.trace.first > 1,
  };
  // Every program deals with all of its errors, except for those that only the package has caught.
  for (const failure of investigation.trace.header.failures)
    if (failure.message !== CAUGHT_BY_OTHER)
      found.wrong.push({ seed: seeds.join(), note: 'a failure', said: failure.message, truth: 'no failure' });
  const turns = programs.flatMap((program) =>
    checkProgram(investigation, program, reports[program.name], found),
  );
  checkTurns(folder, run, programs, turns, found);
  return found;
}

/** Runs the programs again with single decisions turned round: the skipped code has to change what was named. */
function checkTurns(folder, run, programs, turns, found) {
  const decisions = Object.fromEntries(programs.map(({ name }) => [name, new Map()]));
  for (const { program, decision, goal, claim } of turns) {
    const known = decisions[program.name];
    const key = `${decision.place} ${decision.time}`;
    if (!known.has(key)) known.set(key, { ...decision, goals: [], claims: [] });
    known.get(key).goals.push(goal);
    known.get(key).claims.push(claim);
  }
  const lists = Object.fromEntries(Object.entries(decisions).map(([name, all]) => [name, [...all.values()]]));
  writeFileSync(join(folder, 'plain', 'turns.json'), JSON.stringify(lists));
  run('plain', TURN);
  const turned = JSON.parse(readFileSync(join(folder, 'plain', 'turned.json'), 'utf8'));
  for (const [name, all] of Object.entries(lists))
    all.forEach(({ claims }, i) =>
      claims.forEach((claim, k) => {
        const isChanged = turned[name][i][k];
        if (isChanged === false) found.wrong.push({ ...claim, truth: 'the skipped code does not change it' });
        else found.turned[isChanged ? 'right' : 'open']++;
      }),
    );
}

/** Every step names an earlier one as the step that led to it. */
function checkSteps({ steps }, seed, line, found) {
  steps.forEach(({ from }, i) => {
    found.steps++;
    if (from !== null && !(from >= 0 && from < i))
      found.wrong.push({ seed, line, code: '', note: 'the step before', said: from, truth: `below ${i}` });
  });
}

/** Notes without a mark are about one run of their line: no name has two values in them, and they are of one callback. */
function checkRuns({ trace, investigation }, rows, stated, seed, lines, found) {
  const { graph } = investigation;
  const callbackOf = (id) => {
    if (!trace.has(id)) return 0;
    const call = trace.kind(id) === EventKind.Param ? trace.b(id) : id;
    return trace.has(call) && isCall(trace.kind(call)) && graph.isCallback(call) ? call : 0;
  };
  let next = 0;
  for (const row of rows) {
    const facts = stated.slice(next, (next += row.notes.length));
    const end = row.notes.findIndex((note) => /^(earlier|later): /.test(note));
    const own = facts
      .slice(0, end < 0 ? undefined : end)
      .filter(({ fact }) => fact.kind !== 'item' && fact.kind !== 'later');
    found.sentences['one run'] = (found.sentences['one run'] ?? 0) + 1;
    const values = new Map();
    const callbacks = new Set();
    let truth = '';
    for (const { event, note } of own) {
      const [, name, value] = /^([\w$]+) is ("(?:[^"\\]|\\.)*"|[^\s:,]+)/.exec(note) ?? [];
      if (name === undefined) continue;
      if (values.has(name) && values.get(name) !== value) truth = `${name} is ${values.get(name)}`;
      values.set(name, value);
      callbacks.add(callbackOf(event));
    }
    callbacks.delete(0);
    const siblings = Map.groupBy(callbacks, (call) => trace.decision(call));
    if ([...siblings.values()].some((calls) => calls.length > 1)) truth ||= 'one run of the callback';
    if (truth)
      found.wrong.push({
        seed,
        line: row.line,
        code: lines[row.line - 1],
        note: row.notes.join('; '),
        said: 'two runs of the line',
        truth,
      });
  }
}

/** Every lost update has to be told, too. */
function checkUpdates(matcher, ids, seed, source, found) {
  const { trace, investigation, file } = matcher;
  const { notes, rows } = investigation;
  if (trace.first > 1) return;
  const { onFact } = notes;
  for (const id of ids) {
    const [, start] = trace.site(trace.siteId(id));
    // The calculation of `shared1.n += 2` is an event of its own.
    const isProperty = /^shared\d+\.n/.test(file.source.slice(start));
    const isStore = isProperty ? trace.kind(id) === EventKind.Write : STORES.has(trace.kind(id));
    const record = isStore && matcher.recordOf(id, ['store']);
    if (!record) continue;
    let isTold = false;
    notes.onFact = (stated) => {
      if (stated.event === id && stated.fact.kind === 'stale') isTold = true;
      onFact(stated);
    };
    rows.rows([id], 4);
    found.updates++;
    if (isTold === (record.stale !== null)) continue;
    const { line } = trace.placeAt(file, trace.site(trace.siteId(id))[1]);
    const code = source.split('\n')[line - 1];
    found.wrong.push({ seed, line, code, note: 'a lost update', said: isTold, truth: record.stale });
  }
  notes.onFact = onFact;
}

/** The functions of a race wait for a number of turns, so the source tells which one has to win. */
function checkRaces({ trace, investigation, file }, seed, source, found) {
  source.split('\n').forEach((code, i) => {
    const [, first, second] = /Promise\.(?:race|any)\(\[f\d+\((\d)\), f\d+\((\d)\)\]\)/.exec(code) ?? [];
    if (first === undefined) return;
    for (const [index, [, start, end]] of file.sites.entries())
      for (const id of investigation.graph.eventsAt(file.siteBase + index)) {
        if (trace.kind(id) !== EventKind.Await || !/^await Promise/.test(source.slice(start, end))) continue;
        if (trace.placeAt(file, start).line !== i + 1 || !trace.has(trace.b(id))) continue;
        let call = trace.b(id);
        while (trace.has(call) && trace.kind(call) !== EventKind.Call) call = trace.decision(call);
        if (!trace.has(call)) continue;
        const said = investigation.notes.callText(call).replace(/^\w+/, '');
        const truth = `(${Math.min(first, second)})`;
        found.sentences.winner = (found.sentences.winner ?? 0) + 1;
        if (said !== truth) found.wrong.push({ seed, line: i + 1, code, note: 'the winner', said, truth });
      }
  });
}

/** The first sentence about a line that is only a call is about the result of this call, and not of a part of it. */
function checkCalls({ trace, investigation, file, records }, seed, source, found) {
  if (trace.first > 1) return;
  for (const { type, start, end, expression } of statementsOf(
    acorn.parse(source, { ecmaVersion: 'latest' }),
  )) {
    if (type !== 'ExpressionStatement' || expression.type !== 'CallExpression') continue;
    const { line } = trace.placeAt(file, start);
    const code = source.split('\n')[line - 1];
    const calls = records.at[`${expression.start}:${expression.end} call`];
    if (!calls || code.trim() !== source.slice(start, end)) continue;
    const { value, outcome } = calls.at(-1);
    if (outcome !== 'returned') continue;
    const said = investigation.at(file, { path: file.path, line, column: null }, null).summary;
    // What a callback on the line stores is a subject of its own.
    if (/=>|\bfunction\b/.test(code) && /^[\w.]+(\[[\w().]+\])? is /.test(said)) continue;
    const times = calls.length > 1 ? ` (the last of ${calls.length} values)` : '';
    const isPrint = /^console\./.test(code.trim());
    found.sentences['headline of a call'] = (found.sentences['headline of a call'] ?? 0) + 1;
    const isRight = isPrint
      ? / prints "/.test(said)
      : said.endsWith(` is ${value}${times}`) ||
        showsPrivate(said, said.replace(/ is .*/s, ` is ${value}${times}`));
    if (!isRight)
      found.wrong.push({ seed, line, code, note: 'the headline', said, truth: `is ${value}${times}` });
  }
}

/** When only one line makes two long lists different, the answer has to contain it. */
function checkCauses({ trace, investigation, file }, ids, seed, lines, found) {
  if (trace.first > 1) return;
  const lineOf = (id) => trace.placeAt(file, trace.site(trace.siteId(id))[1]).line;
  for (const id of ids) {
    if (trace.kind(id) !== EventKind.Throw) continue;
    const line = lineOf(id);
    if (!lines[line - 2]?.endsWith(CAUSE)) continue;
    found.sentences['the cause'] = (found.sentences['the cause'] ?? 0) + 1;
    const told = investigation.rows.rows([id], 16).map((row) => row.line);
    if (!told.includes(line - 1))
      found.wrong.push({
        seed,
        line,
        code: lines[line - 1],
        note: 'the cause',
        said: told.join(),
        truth: line - 1,
      });
  }
}

/** All statements of a program, also those in functions. */
function statementsOf(node) {
  const found = [];
  const visit = (one) => {
    if (!one || typeof one !== 'object') return;
    if (/Statement$/.test(one.type)) found.push(one);
    for (const child of Object.values(one)) if (child && typeof child === 'object') visit(child);
  };
  visit(node);
  return found;
}

function withNoise(source, noise) {
  const lines = source.split('\n');
  // In front of a statement that begins a line, about in the middle.
  let middle = Math.floor(lines.length / 2);
  while (middle < lines.length && !/^(const|let) [a-z]+\d+ = /.test(lines[middle])) middle++;
  lines[middle] = noise + lines[middle];
  return lines.join('\n');
}

function checkProgram(investigation, { seed, name, source }, records, found) {
  const { trace, notes, rows, graph } = investigation;
  const [file] = investigation.files(name);
  const lines = source.split('\n');
  const matcher = new Matcher(investigation, file, records, lines);
  const seen = new Set();
  const places = skippedPlaces(source);
  const turns = [];
  const turn = ({ event: id, fact, note, parent }) => {
    const record = matcher.recordOf(id);
    const goal = goalOf(fact.what, { event: id, parent }, matcher);
    const { [record?.way ? 'whenTrue' : 'whenFalse']: skipped, test } = places[record?.at.place] ?? {};
    if (!goal || !skipped) return;
    // `if (user) names.push(user.name)`: for the other way, the condition needs another value, too.
    const text = test && source.slice(...test);
    const isUsed = /^(undefined|null)$/.test(record.value) && /[a-z]\w*$/i.test(text ?? '');
    const usesTest = isUsed && skipped.some((place) => source.slice(...place).includes(text));
    const { line } = trace.placeAt(file, trace.site(trace.siteId(id))[1]);
    turns.push({
      program: { name },
      decision: { ...record.at, isTrue: record.way, skipped, usesTest },
      goal,
      claim: { seed, line, code: lines[line - 1], note, said: fact.what },
    });
  };
  const check = (stated) => {
    const { event: id, fact, note, parent } = stated;
    if (!note || trace.fileOfSite(trace.siteId(id)) !== file || seen.has(`${id} ${parent} ${note}`)) return;
    seen.add(`${id} ${parent} ${note}`);
    const list =
      engineClaims(fact, id, matcher, lines) ??
      (id > 0 || fact.kind === 'shadowed' ? claims(fact, id, matcher, stated) : null);
    if (fact.kind === 'skipped' && fact.what !== null) turn(stated);
    if (fact.kind === 'skipped' && /^tooLate/.test(fact.what)) {
      const { line } = trace.placeAt(file, trace.site(trace.siteId(id))[1]);
      found.wrong.push({ seed, line, code: lines[line - 1], note, said: 'not changed', truth: 'too late' });
    }
    const count = list === null ? found.unchecked : found.sentences;
    count[fact.kind] = (count[fact.kind] ?? 0) + 1;
    if (list === null) found.samples.push(`${fact.kind}: ${note} | ${id} ${trace.kind(id)}`);
    const false_ = list?.find(
      ([said, truth]) =>
        said !== truth &&
        !(typeof said === 'string' && typeof truth === 'string' && showsPrivate(said, truth)) &&
        !(found.hasDropped && leavesOpen(said, truth)),
    );
    if (false_) {
      const { line } = trace.placeAt(file, trace.site(trace.siteId(id))[1]);
      found.wrong.push({
        seed,
        line,
        code: source.split('\n')[line - 1],
        note,
        said: false_[0],
        truth: false_[1],
      });
    }
  };
  // The loop that fills the log is not worth counting.
  const isNoise = (line) => lines[line - 1].startsWith(NOISE);
  const ids = [];
  file.sites.forEach(([, start], i) => {
    if (!isNoise(trace.placeAt(file, start).line)) ids.push(...graph.eventsAt(file.siteBase + i));
  });
  for (const id of ids) check({ event: id, parent: 0, fact: notes.fact(id), note: notes.note(id) });
  for (const id of ids) {
    const fact = notes.decisionFact(id);
    if (fact) check({ event: id, parent: 0, fact, note: say(fact) });
  }
  checkEngineErrors(matcher, ids, seed, lines, found);
  checkRaces(matcher, seed, source, found);
  checkCauses(matcher, ids, seed, lines, found);
  notes.onFact = check;
  const { rows: rowsOf } = rows;
  rows.rows = (...asked) => {
    const stated = [];
    const { onFact } = notes;
    notes.onFact = (one) => {
      stated.push(one);
      onFact(one);
    };
    const list = rowsOf.apply(rows, asked);
    notes.onFact = onFact;
    checkRuns(matcher, list, stated, seed, lines, found);
    return list;
  };
  checkUpdates(matcher, ids, seed, source, found);
  checkCalls(matcher, seed, source, found);
  for (const id of ids) if (trace.kind(id) === EventKind.Throw) rows.rows([id], 16);
  lines.forEach((_, i) => {
    if (isNoise(i + 1)) return;
    const location = { path: name, line: i + 1, column: null };
    for (const question of [
      () => investigation.at(file, location, null),
      () => investigation.whyNot(file, location),
    ])
      try {
        checkSteps(question(), seed, i + 1, found);
      } catch (error) {
        if (error.constructor.name !== 'NoAnswer') throw error;
      }
  });
  notes.onFact = null;
  delete rows.rows;
  return turns;
}
