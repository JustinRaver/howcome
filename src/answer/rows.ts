import { relative } from 'node:path';
import type { Node } from '../instrument/scope.js';
import { plainKey, SiteKind } from '../instrument/sites.js';
import type { TraceFile } from '../trace/format.js';
import { EventKind, momentBefore, Tag, ThrowWay } from '../trace/kinds.js';
import { engineOffset, type EngineReasons } from './engine.js';
import { type Cause, type Explainer, inOrder, lineOf } from './explain.js';
import { type Fact, say, shorten, SKIPPED_THROW } from './facts.js';
import { oneLine } from './format.js';
import type { EdgeKind, Graph } from './graph.js';
import type { Notes, Stated } from './notes.js';
import { Overlooked } from './overlooked.js';
import { Rounds } from './rounds.js';
import { Strands } from './strands.js';
import { Updates } from './updates.js';

/** One line of the answer: a source line and what happened there. */
export interface Row {
  /** Event to ask about next; 0 when the line only holds a fixed value. */
  event: number;
  file: string;
  line: number;
  column: number;
  code: string;
  /** Position in `code` of the part that the step is about. */
  codeStart: number;
  notes: string[];
  /** 1 for the most important line of the answer. */
  rank: number;
  /** How the row before leads here. */
  relation: EdgeKind | 'start';
  /** Position in the answer of the row that led here; null when the question was about this one. */
  from: number | null;
}

interface Draft extends Row {
  events: Cause[];
}

interface Note extends Omit<Stated, 'note'> {
  text: string;
  /** Tells that the note is about another run of the line than the first one. */
  before: string;
}

const MOST_NOTES = 3;
/** Lost updates are searched for the first causes of a line only, because a line can have thousands. */
const MOST_COMPARED = 20;
const CALLS = new Set<EventKind>([EventKind.Call, EventKind.NativeCall]);
const NOTHING: Fact = { kind: 'nothing' };

export class RowBuilder {
  private readonly strands: Strands;
  private readonly updates: Updates;
  private readonly rounds: Rounds;
  private readonly overlooked: Overlooked;

  constructor(
    private readonly graph: Graph,
    private readonly notes: Notes,
    private readonly explainer: Explainer,
    private readonly engineReasons: EngineReasons,
    private readonly root = process.cwd(),
  ) {
    this.strands = new Strands(graph);
    this.updates = new Updates(graph);
    this.rounds = new Rounds(graph, notes);
    this.overlooked = new Overlooked(graph, notes, this.updates, (id, from) => this.where(id, from));
    explainer.isRemarkable = (id, file) => this.overlooked.replaced({ id, file }) !== null;
  }

  /**
   * The answer for a question about what some events gave, as it was at `moment`, with at most `most` source lines.
   */
  rows(events: number[], most: number, moment = 0): Row[] {
    const drafts: Draft[] = [];
    const byPlace = new Map<string, Draft>();
    const causes = this.explainer.explain(events, undefined, moment);
    for (const cause of inOrder(causes)) {
      const key = lineOf(cause);
      let draft = byPlace.get(key);
      if (!draft) {
        draft = this.draft(cause);
        byPlace.set(key, draft);
        drafts.push(draft);
      }
      draft.events.push(cause);
      if (draft.event === 0 && cause.id > 0) draft.event = cause.id;
    }
    this.explainer.importantLines(causes, most).forEach((line, i) => (byPlace.get(line)!.rank = i + 1));
    const listed = drafts.filter(({ rank }) => rank > 0);
    const position = new Map(listed.map((draft, i) => [draft, i]));
    const from = (draft: Draft): number | null => {
      for (let cause = draft.events[0]!.parent; cause; cause = cause.parent) {
        const row = byPlace.get(lineOf(cause))!;
        if (row !== draft && row.rank > 0) return position.get(row)!;
      }
      return null;
    };
    return listed.map((draft) => {
      const { events: list, ...row } = draft;
      return { ...row, notes: this.notesFor(row, list, moment), from: from(draft) };
    });
  }

  path(file: TraceFile): string {
    return this.relative(file.path);
  }

  relative(full: string): string {
    const path = relative(this.root, full);
    return path.startsWith('..') ? full : path;
  }

  private draft(cause: Cause): Draft {
    const text = this.graph.trace.lineText(cause.file, cause.line);
    return {
      event: Math.max(cause.id, 0),
      file: this.path(cause.file),
      line: cause.line,
      column: cause.column,
      code: oneLine(text),
      codeStart: text
        .slice(0, cause.column - 1)
        .trimStart()
        .replace(/\s+/g, ' ').length,
      notes: [],
      rank: 0,
      relation: cause.edge?.kind ?? 'start',
      from: null,
      events: [],
    };
  }

  /** The text of the error is already in the headline, so its making is not told again. */
  private tellsMessage(id: number, causes: Cause[]): boolean {
    const { trace } = this.graph;
    if (id < 0 || !causes.some((c) => !c.edge && c.id > 0 && trace.siteKind(c.id) === SiteKind.Throw))
      return false;
    const kind = trace.kind(id);
    if (kind === EventKind.Text) return true;
    return kind === EventKind.NativeCall && trace.siteKind(id) === SiteKind.New;
  }

  private notesFor(row: Row, causes: Cause[], moment: number): string[] {
    const { trace } = this.graph;
    const here = new Set(causes.map((c) => c.id));
    const notes: Note[] = [];
    const rejecting = new Set(
      causes
        .filter((c) => c.id > 0 && trace.kind(c.id) === EventKind.Throw && trace.c(c.id) === ThrowWay.Rejects)
        .map((c) => trace.b(c.id)),
    );
    const main = causes[0]?.id ?? 0;
    const tell = (cause: Cause, fact: Fact): void => {
      const { id } = cause;
      const text = say(fact);
      if (!text) return;
      const equal = notes.find((other) => other.text === text);
      if (equal) {
        if (this.isApart(main, equal.event) && !this.isApart(main, id)) equal.event = id;
        return;
      }
      if (id < 0 && (row.code.includes(text) || isQuotedIn(text, row.code))) return;
      const note: Note = { event: id, parent: cause.parent?.id ?? 0, fact, text, before: '' };
      const isSame = (other: Note): boolean =>
        (continues(other.text, text) || continues(text, other.text)) && !this.isApart(other.event, id);
      const same = notes.findIndex(isSame);
      if (same < 0) notes.push(note);
      else if (text.length > notes[same]!.text.length) notes[same] = note;
    };
    for (const [i, cause] of causes.entries()) {
      const { id } = cause;
      const stale = i < MOST_COMPARED ? this.staleFact(id) : null;
      if (stale) tell(cause, stale);
      const difference = this.explainer.differences.fact(id);
      if (difference) tell(cause, difference);
      if (this.isFailedComparison(id)) continue;
      if (i < MOST_COMPARED) for (const fact of this.overlooked.facts(cause, moment)) tell(cause, fact);
      // `reject(error)` is told as the end of the promise; what the call itself returned does not matter.
      if (rejecting.has(id)) continue;
      if (this.isWrittenTo(id, here)) continue;
      const isAboutOutcome = cause.edge?.skips !== undefined || this.decisionOf(cause) !== null;
      const isRedundant = !isAboutOutcome && this.isRedundant(id, here);
      if (cause.isAdded || isRedundant || this.tellsMessage(id, causes)) continue;
      // A call that is on the line for its value and as the caller of another line is told once.
      if (
        cause.edge?.mode === 'run' &&
        causes.some((c) => c !== cause && c.id === id && c.edge?.mode !== 'run')
      )
        continue;
      if (this.isConsoleResult(id)) continue;
      tell(cause, this.factOf(cause));
    }
    if (notes.length === 0 && causes.length > 0 && causes[0]!.edge) {
      const { id, parent } = causes[0]!;
      if (id > 0 && trace.kind(id) !== EventKind.Create && !this.isConsoleResult(id)) {
        const fact = this.notes.fact(id);
        const text = say(fact);
        if (text) notes.push({ event: id, parent: parent?.id ?? 0, fact, text, before: '' });
      }
    }
    const kept = this.select(notes, main);
    if (this.notes.onFact)
      for (const { event, parent, fact, text } of kept)
        this.notes.onFact({ event, parent, fact, note: text });
    return kept.map(({ before, text }) => before + text);
  }

  /**
   * At most `MOST_NOTES` notes. The first ones are about the run of the line that the answer needs, and of those the
   * telling ones, because the end of a long row is cut. Notes of another run of the line say so, and older or newer
   * values of the same variable.
   */
  private select(notes: Note[], first: number): Note[] {
    if (notes.length < 2) return notes;
    const main = this.innermost(
      notes.some(({ event }) => !this.isApart(first, event)) ? first : notes[0]!.event,
      notes,
    );
    const contradicted = contradictions(notes.filter(({ event }) => !this.isApart(main, event)));
    const isMain = (note: Note): boolean => !contradicted.has(note) && !this.isApart(main, note.event);
    const isTelling = ({ fact }: Note): boolean => this.notes.isTelling(fact);
    const own = notes.filter(isMain);
    const others = notes.filter((note) => !isMain(note));
    const [telling, plain] = [own.filter(isTelling), own.filter((note) => !isTelling(note))];
    const [otherTelling, otherPlain] = [others.filter(isTelling), others.filter((note) => !isTelling(note))];
    const byWeight = [...telling, ...otherTelling, ...notes.filter((note) => !isTelling(note))];
    // A telling note about another run must not come so late that it is cut.
    const most =
      otherTelling.length > 0 && telling.length > 0
        ? Math.min(MOST_NOTES, telling.length + otherTelling.length)
        : MOST_NOTES;
    const chosen = new Set(byWeight.slice(0, most));
    // These say something about a change, which has to be told with them.
    for (const { event, fact } of [...chosen])
      if (fact.kind === 'same object' || fact.kind === 'replaced')
        for (const note of notes) if (note.event === event) chosen.add(note);
    const isAfter = ({ fact }: Note): boolean => fact.kind === 'later';
    const isLater = (note: Note): boolean => {
      const other = contradicted.get(note);
      if (other) return note.event > other.event;
      return this.strands.of(note.event)[0]! > this.strands.of(main)[0]!;
    };
    let last = '';
    let sameMark: Note[] = [];
    for (const note of [...otherTelling, ...otherPlain]) {
      if (!chosen.has(note) || namesTime(note.fact)) continue;
      const way = isLater(note) ? 'later: ' : 'earlier: ';
      sameMark.push(note);
      if (way === last && contradictions(sameMark).size === 0) continue;
      note.before = way;
      last = way;
      sameMark = [note];
    }
    const inOrder = [...telling, ...plain, ...otherTelling, ...otherPlain].filter((note) => chosen.has(note));
    return [...inOrder.filter((note) => !isAfter(note)), ...inOrder.filter(isAfter)];
  }

  /**
   * A call such as `Array.from(…)` belongs to all runs of the function that it calls, so the first note about one of
   * them decides which run the others are compared with.
   */
  private innermost(id: number, notes: Note[]): number {
    const depth = (event: number): number => (event > 0 ? this.strands.of(event).length : 0);
    for (const { event } of notes) if (depth(event) > depth(id) && !this.isApart(id, event)) id = event;
    return id;
  }

  /** Whether an event belongs to another run of the line. */
  private isApart(main: number, id: number): boolean {
    return id !== main && id > 0 && main > 0 && this.strands.areApart(main, id);
  }

  /** The difference between two lists is told, and the headline has said that the comparison failed. */
  private isFailedComparison(id: number): boolean {
    const { trace } = this.graph;
    const call = id > 0 && trace.kind(id) === EventKind.Throw ? trace.b(id) : id;
    return trace.value(call)?.tag === Tag.Open && this.explainer.differences.fact(call) !== null;
  }

  /** What an assignment lost when it was calculated from a value that is not the latest one. */
  private staleFact(id: number): Fact | null {
    const stale = this.updates.stale(id);
    if (!stale) return null;
    const { trace } = this.graph;
    const moment = momentBefore(id);
    const replaced = this.notes.valueAt(stale.replaced, moment);
    const older = this.notes.valueAt(stale.older, moment);
    const place = this.where(stale.replaced, trace.fileOfSite(trace.siteId(id))!);
    return replaced === older || !place ? null : { kind: 'stale', replaced, older, place };
  }

  /** The line of an event, with the file when that is another one. */
  private where(id: number, from: TraceFile): string | null {
    const place = this.explainer.place(id);
    if (!place) return null;
    return place.file === from ? `line ${place.line}` : `${this.path(place.file)}:${place.line}`;
  }

  /** `console.log(…)` is on a line for what it prints, and what it returns is always undefined. */
  private isConsoleResult(id: number): boolean {
    const { trace } = this.graph;
    if (id <= 0 || trace.kind(id) !== EventKind.NativeCall || trace.value(id)?.tag === Tag.Open) return false;
    return !this.graph.isCallback(id) && /^console\.\w+$/.test(trace.extra(id).t ?? '');
  }

  /** The object of `user.prefs.theme = 'dark'` was read before the change, and its old contents would contradict it. */
  private isWrittenTo(id: number, here: Set<number>): boolean {
    const { trace } = this.graph;
    if (id <= 0 || (trace.kind(id) !== EventKind.Read && trace.kind(id) !== EventKind.ReadComputed))
      return false;
    return [...here].some((other) => trace.kind(other) === EventKind.Write && trace.a(other) === id);
  }

  /** Whether another event on the same line already tells the same. */
  private isRedundant(id: number, here: Set<number>): boolean {
    const { trace } = this.graph;
    if (id < 0) return false;
    const from = trace.a(id);
    switch (trace.kind(id)) {
      case EventKind.Pick:
        return true;
      case EventKind.Assign:
      case EventKind.Return:
        return from > 0 && here.has(from) && trace.kind(from) !== EventKind.Create;
      case EventKind.Call: {
        // `(x) => x.price * 2` as a callback: the calculation tells what the function gave.
        const result = trace.b(id);
        return this.graph.isCallback(id) && result > 0 && here.has(trace.a(result)) && trace.a(result) > 0;
      }
      case EventKind.Branch:
        return from > 0 && here.has(from) && trace.kind(from) === EventKind.Operation;
      case EventKind.Operation:
        // `count++` tells what it started from, whether that was a number or not.
        return this.notes.isConversion(id) && here.has(id + 1);
      default:
        return false;
    }
  }

  private factOf(cause: Cause): Fact {
    const { id, edge, parent } = cause;
    const { declaration } = this.engineReasons.of(parent?.id ?? 0);
    if (declaration?.site === id) return declaration.fact;
    const decision = this.decisionOf(cause);
    if (decision) return decision;
    const root = this.rootFact(cause);
    if (id < 0 || edge?.mode !== 'run') return root ?? this.notes.fact(id);
    if (this.graph.trace.kind(id) === EventKind.Call) return this.notes.startFact(id);
    const fact = root ?? this.notes.fact(id);
    if (edge.kind !== 'omission') return fact;
    const { skips } = edge;
    const reason = this.comparisonOf(id) ?? fact;
    if (skips === undefined || skips === SKIPPED_THROW)
      return { kind: 'skipped', decision: skips ? reason : fact, what: skips ?? null, isAgain: false };
    const isAgain = this.rounds.changed(id, skips, parent?.id ?? 0);
    return { kind: 'skipped', decision: reason, what: isAgain === null ? null : skips, isAgain: !!isAgain };
  }

  /** "3 > 5 is false" tells more than "the condition is false". */
  private comparisonOf(branch: number): Fact | null {
    const { trace } = this.graph;
    const from = trace.kind(branch) === EventKind.Branch ? trace.a(branch) : 0;
    if (from <= 0 || !trace.has(from) || trace.kind(from) !== EventKind.Operation) return null;
    const fact = this.notes.fact(from);
    const tag = trace.value(from)?.tag;
    const isComparison = tag === Tag.True || tag === Tag.False;
    return isComparison && (fact.kind === 'binary' || fact.kind === 'unary') ? fact : null;
  }

  /** For the call of a condition or a comparison that has decided which elements a list has, or their order. */
  private decisionOf({ id, edge }: Cause): Fact | null {
    return id > 0 && edge?.kind === 'content' && edge.mode === 'value' && CALLS.has(this.graph.trace.kind(id))
      ? this.notes.decisionFact(id)
      : null;
  }

  /** For an exception, the first row names the value that broke the operation. */
  private rootFact(cause: Cause): Fact | null {
    const { id, edge } = cause;
    const { trace } = this.graph;
    if (id < 0 || trace.kind(id) !== EventKind.Throw || this.graph.isOverflow(id)) return null;
    if (engineOffset(trace, id) !== null)
      return this.engineReasons.of(id).fact ?? (edge ? this.notes.fact(id) : NOTHING);
    const call = trace.b(id);
    if (call) {
      if (!trace.has(call)) return null;
      const fact = this.notes.fact(id);
      return fact.kind === 'throws' ? { kind: 'call threw', text: this.notes.callText(call, 80) } : fact;
    }
    const operand = trace.a(id);
    // On the same line, the note of the operand itself tells more.
    if (cause.children.some((c) => c.id === operand && c.line === cause.line) && operand > 0) return NOTHING;
    const siteKind = trace.siteKind(id);
    if (siteKind === SiteKind.Throw) return edge ? this.notes.fact(id) : NOTHING;
    if (operand === 0) return null;
    const node = this.graph.node(id);
    const file = trace.fileOfSite(trace.siteId(id));
    const culprit = node && file ? operandOf(node) : null;
    const name =
      culprit && file
        ? shorten(oneLine(file.source.slice(culprit.start, culprit.end)), 50)
        : plainKey(trace.extra(id).t ?? '');
    const value = this.notes.format.origin(operand, id);
    return name && name !== value ? { kind: 'value', name, value, isNullKept: false } : NOTHING;
  }
}

/** "x is 1" says less than "x is 1 (element 3)", but something else than "x is 10". */
const continues = (note: string, start: string): boolean =>
  note.startsWith(start) && /^(: |, | \(| from | after )/.test(note.slice(start.length));

/** Notes such as "word is "tea" (element 3)" already tell which round of a loop they are about, or are about all. */
const namesTime = (fact: Fact): boolean =>
  (fact.kind === 'item' && fact.position >= 0) || fact.kind === 'other length' || fact.kind === 'later';

function operandOf(node: Node): Node | null {
  switch (node.type) {
    case 'MemberExpression':
      return node.object;
    case 'CallExpression':
    case 'NewExpression':
      return node.callee as Node;
    case 'AssignmentExpression':
      return node.left.type === 'MemberExpression' ? node.left.object : null;
    case 'ForOfStatement':
      return node.right;
    default:
      return null;
  }
}

/** Notes that give a name another value than a note before them does, with that note. */
function contradictions(notes: Note[]): Map<Note, Note> {
  const valueOf = ({ fact }: Note): { name: string; value: string } | null => {
    if (fact.kind === 'value') return { name: fact.name, value: fact.value };
    return fact.kind === 'read' ? { name: fact.text, value: fact.value } : null;
  };
  const told = new Map<string, { note: Note; value: string }>();
  const found = new Map<Note, Note>();
  for (const note of notes) {
    const { name, value } = valueOf(note) ?? {};
    if (name === undefined || value === undefined) continue;
    const before = told.get(name);
    if (!before) told.set(name, { note, value });
    else if (before.value !== value) found.set(note, before.note);
  }
  return found;
}

/** Literals are often written with other quotes than the ones in the note. */
function isQuotedIn(note: string, code: string): boolean {
  // Only between double quotes, a double quote needs a backslash.
  const text = /^"(.*)"$/.exec(note)?.[1]?.replaceAll('\\"', '"');
  return text !== undefined && (code.includes(`'${text}'`) || code.includes(`\`${text}\``));
}
