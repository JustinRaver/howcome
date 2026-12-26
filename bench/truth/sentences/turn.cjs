// Answers say "…, so x was not changed here" about code that did not run. This runs the programs again with only that
// decision turned round, and looks whether the skipped code changes x then: the language itself is the judge.
// usage: node turn.cjs, in the folder of the plain run. It reads `turns.json` and writes `turned.json`.
const { readFileSync, writeFileSync } = require('node:fs');
const { compileFunction } = require('node:vm');
const { forget, watch } = require('./watch.cjs');

/** Decisions inside of the skipped code can have to go the other way, too: so many ways are tried. */
const MOST_RUNS = 300;
/** A loop that does not end any more is stopped after so many decisions. */
const MOST_STEPS = 200_000;

/** One run in which a decision goes the other way, at its n-th time. */
class Turn {
  changes = [];
  /** How many decisions the skipped code came to. */
  decisions = 0;
  frame = null;
  count = 0;
  steps = 0;

  /** `inside`: the numbers of the decisions in the skipped code that go the other way as well. */
  constructor({ place, time, isTrue, skipped, usesTest }, inside) {
    Object.assign(this, { place, time, isTrue, skipped, usesTest, inside });
  }

  outcome(frame, place, isTrue) {
    if (++this.steps > MOST_STEPS) throw new Error('too many steps');
    if (place === this.place) {
      if (this.frame === null) {
        if (this.count++ < this.time) return isTrue;
        if (isTrue !== this.isTrue) throw new Error(`${place} went the other way than before`);
        this.frame = frame;
        this.isOpen = true;
        return !isTrue;
      }
      // The next round of a loop is not the code that was skipped.
      if (frame === this.frame) this.isOpen = false;
    }
    if (!this.isSkipped(frame, place)) return isTrue;
    return this.inside.has(this.decisions++) ? !isTrue : isTrue;
  }

  /** Whether some code runs only because the decision went the other way. */
  isSkipped(frame, place) {
    if (frame.isSkipped || frame !== this.frame || !this.isOpen) return frame.isSkipped === true;
    const [start, end] = place.split(':').map(Number);
    return this.skipped.some(([from, to]) => start >= from && end <= to);
  }

  entered(frame, from) {
    frame.isSkipped = from !== null && this.isSkipped(from.frame, from.place);
  }

  changed(frame, place, change) {
    if (this.isSkipped(frame, place)) this.changes.push(change);
  }

  /** Some code reads a property of `undefined` or `null`. */
  stopped(frame, place) {
    if (this.usesTest && this.isSkipped(frame, place)) this.isStopped = true;
  }
}

const makeOther = compileFunction(readFileSync('node_modules/other/index.js', 'utf8'), ['exports']);

async function run(program, turn) {
  const other = {};
  makeOther(other);
  for (const name of Object.keys(process.env)) if (name.startsWith('HOWCOME_')) delete process.env[name];
  globalThis.__watch = () => watch(turn);
  forget();
  try {
    program((name) => (name === 'other' ? other : require(name)));
  } catch {
    // The code that was skipped can be wrong for the values that it finds.
  }
  // Until all promises are settled.
  await new Promise((resolve) => setImmediate(resolve));
}

/** `check.mjs` has the same rule. */
const isIt = (change, { name, frame, slots, objects, contents }) => {
  if (change.contents) {
    // A function can have changed what it was given under another name.
    const isNamed =
      [null, name].includes(change.name) ||
      change.names.some((one) => one.name === name && one.frame >= frame);
    return isNamed && (contents === null || contents.includes(change.contents));
  }
  if (change.name !== name) return false;
  if (change.object) return objects === null || objects.includes(change.object);
  return slots === null || slots.includes(change.slot);
};

/**
 * Whether the skipped code can change each of the things: true, false, or null when there are too many ways or when it
 * needs what the condition did not find.
 */
async function judge(program, { goals, ...decision }) {
  const isChanged = goals.map(() => false);
  const ways = [[]];
  let isStopped = false;
  let i = 0;
  for (; i < ways.length && i < MOST_RUNS && isChanged.includes(false); i++) {
    const turn = new Turn(decision, new Set(ways[i]));
    await run(program, turn);
    if (turn.frame === null) throw new Error(`${decision.place} was not decided ${decision.time + 1} times`);
    isStopped ||= !!turn.isStopped;
    goals.forEach((goal, k) => (isChanged[k] ||= turn.changes.some((change) => isIt(change, goal))));
    for (let next = (ways[i].at(-1) ?? -1) + 1; next < turn.decisions && ways.length < MOST_RUNS; next++)
      ways.push([...ways[i], next]);
  }
  return isChanged.map((is) => is || (i < MOST_RUNS && !isStopped ? false : null));
}

process.on('unhandledRejection', () => {});
(async () => {
  const turned = {};
  for (const [name, decisions] of Object.entries(JSON.parse(readFileSync('turns.json', 'utf8')))) {
    const program = compileFunction(readFileSync(name, 'utf8'), ['require']);
    turned[name] = [];
    for (const decision of decisions) turned[name].push(await judge(program, decision));
  }
  writeFileSync('turned.json', JSON.stringify(turned));
})();
