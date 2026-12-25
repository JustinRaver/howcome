import { relative } from 'node:path';
import type { Node } from '../instrument/scope.js';
import { SiteKind } from '../instrument/sites.js';
import type { TraceFile } from '../trace/format.js';
import { EventKind, ThrowWay } from '../trace/kinds.js';
import { type Cause, type Explainer, lineOf } from './explain.js';
import { type Fact, say } from './facts.js';
import { oneLine, shorten } from './format.js';
import type { EdgeKind, Graph } from './graph.js';
import type { Notes, Stated } from './notes.js';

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

const MOST_NOTES = 3;
const NOTHING: Fact = { kind: 'nothing' };

export class RowBuilder {
  constructor(
    private readonly graph: Graph,
    private readonly notes: Notes,
    private readonly explainer: Explainer,
    private readonly root = process.cwd(),
  ) {}

  /** The answer for a question about some events, with at most `most` source lines. */
  rows(events: number[], most: number): Row[] {
    const drafts: Draft[] = [];
    const byPlace = new Map<string, Draft>();
    const visit = (cause: Cause): void => {
      const key = lineOf(cause);
      let draft = byPlace.get(key);
      if (!draft) {
        draft = this.draft(cause);
        byPlace.set(key, draft);
        drafts.push(draft);
      }
      draft.events.push(cause);
      if (draft.event === 0 && cause.id > 0) draft.event = cause.id;
      for (const child of cause.children) visit(child);
    };
    const causes = this.explainer.explain(events);
    for (const cause of causes) visit(cause);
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
      return { ...row, notes: this.notesFor(row, list), from: from(draft) };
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

  private notesFor(row: Row, causes: Cause[]): string[] {
    const { trace } = this.graph;
    const here = new Set(causes.map((c) => c.id));
    const notes: string[] = [];
    const telling = new Set<string>();
    const facts: Stated[] = [];
    const rejecting = new Set(
      causes
        .filter((c) => c.id > 0 && trace.kind(c.id) === EventKind.Throw && trace.c(c.id) === ThrowWay.Rejects)
        .map((c) => trace.b(c.id)),
    );
    for (const cause of causes) {
      const { id } = cause;
      // `reject(error)` is told as the end of the promise; what the call itself returned does not matter.
      if (rejecting.has(id)) continue;
      if (cause.isAdded || this.isRedundant(id, here) || this.tellsMessage(id, causes)) continue;
      // A call that is on the line for its value and as the caller of another line is told once.
      if (
        cause.edge?.mode === 'run' &&
        causes.some((c) => c !== cause && c.id === id && c.edge?.mode !== 'run')
      )
        continue;
      const fact = this.factOf(cause);
      const note = say(fact);
      if (!note || notes.includes(note)) continue;
      if (id < 0 && (row.code.includes(note) || isQuotedIn(note, row.code))) continue;
      facts.push({ event: id, parent: cause.parent?.id ?? 0, fact, note });
      // "x is undefined" says less than "x is undefined: the object has no x".
      const same = notes.findIndex((other) => other.startsWith(note) || note.startsWith(other));
      if (same >= 0) {
        if (note.length > notes[same]!.length) notes[same] = note;
        continue;
      }
      notes.push(note);
      if (this.notes.isTelling(fact)) telling.add(note);
    }
    if (notes.length === 0 && causes.length > 0 && causes[0]!.edge) {
      const { id } = causes[0]!;
      if (id > 0 && trace.kind(id) !== EventKind.Create) {
        const fact = this.notes.fact(id);
        notes.push(say(fact));
        facts.push({ event: id, parent: causes[0]!.parent?.id ?? 0, fact, note: say(fact) });
      }
    }
    const kept = notes.filter(Boolean);
    while (kept.length > MOST_NOTES) {
      const plain = kept.findLastIndex((note) => !telling.has(note));
      kept.splice(plain > 0 ? plain : MOST_NOTES, 1);
    }
    if (this.notes.onFact)
      for (const stated of facts) if (kept.includes(stated.note)) this.notes.onFact(stated);
    return kept;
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
      default:
        return false;
    }
  }

  private factOf(cause: Cause): Fact {
    const { id, edge } = cause;
    const root = this.rootFact(cause);
    if (id < 0 || edge?.mode !== 'run') return root ?? this.notes.fact(id);
    if (this.graph.trace.kind(id) === EventKind.Call) return this.notes.startFact(id);
    const fact = root ?? this.notes.fact(id);
    if (edge.kind !== 'omission') return fact;
    return { kind: 'skipped', decision: fact, what: edge.skips ?? null };
  }

  /** For an exception, the first row names the value that broke the operation. */
  private rootFact(cause: Cause): Fact | null {
    const { id, edge } = cause;
    const { trace } = this.graph;
    if (id < 0 || trace.kind(id) !== EventKind.Throw || this.graph.isOverflow(id)) return null;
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
        : trace.extra(id).t;
    const value = this.notes.format.origin(operand, id);
    return name && name !== value ? { kind: 'value', name, value, isNullKept: false } : NOTHING;
  }
}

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

/** Literals are often written with other quotes than the ones in the note. */
function isQuotedIn(note: string, code: string): boolean {
  const text = /^"(.*)"$/.exec(note)?.[1];
  return text !== undefined && (code.includes(`'${text}'`) || code.includes(`\`${text}\``));
}
