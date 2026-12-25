# How howcome works

howcome records a run and then answers questions from the recording alone. An answer never comes from guessing by name
or by distance in the source: every line of it is a recorded event, and every step follows an edge from an event to an
event that it used.

## Recording

**Rewriting.** A preload script registers `module.registerHooks`, for `import` and `require`. Each file of the
project is parsed with acorn and printed again with calls to the recorder. TypeScript goes through
`module.stripTypeScriptTypes`, or through the project's own `typescript` when it uses syntax that has to be
translated, such as enums. Tools that translate code themselves (tsx, Babel) work too: howcome keeps its hooks behind
theirs, rewrites their output and maps positions back with their source map. Packages in `node_modules` are recorded only with `--include`.

Every token stays on its line, so line numbers never change; columns are restored with an inline source map.
`Function.prototype.toString` returns the original text, and functions keep the name they would have had.

**Direct `eval` and `with`.** The innermost function around them, or the statement when there is none, runs as it was
written, and howcome says so. Variables outside of it that the code could change have an unknown origin from then on.

**Origins.** For each local variable `x` there is a shadow variable `x$h` with the _origin_ of its value: the number
of the event that produced it. Literals and constants have no event; their origin is a negative number that names the
place in the source. 0 means unknown. An operation turns the origins of its operands into an event and leaves the
origin of its result in a register:

```js
const total = price * count;
// becomes, simplified
const total = $h.mul(17, d, price, price$h, count, count$h),
  total$h = $h.o;
```

Properties have origins too. They are kept in a private field that the recorder stamps on each object, so neither the
program nor a debugger sees a difference, frozen objects work, and no lookup in a `WeakMap` is needed.

**Calls.** Arguments and results have origins, but the called function may be code that is not recorded. The recorder
recognises its own functions by a mark in their text. It hands them the origins on the side; any other function is one
"native call" event that depends on its receiver and arguments. When unrecorded code calls back into recorded code,
that is an _entry_, and it belongs to the native call that is active.

**Builtins that move values.** `slice`, `map`, `sort`, `Object.assign`, spread, destructuring, `Map`, `Promise.all`
and so on do not calculate anything; they put existing values somewhere else. Each of them has a model that moves the
origins the same way (`src/runtime/models`). The real builtin always does the work, with wrapped callbacks where it
takes some, and the model only follows it. A builtin without a model is still sound: its result depends on everything
that went in.

**Decisions.** Every branch, loop round, case and call is an event as well, and each function keeps the number of its
current decision. Every event stores the decision under which it ran. This is what answers "why did this line run".

**Storage.** An event is a row in a few typed arrays: kind and site, decision, three operands, and the value. Lists of
operands, strings and object ids live in pools next to them. When the limit (`--events`, 16 million by default) is
reached, the oldest events are overwritten, and answers say so.

**Unrecorded changes.** When a property has another value than the recorder knows, unrecorded code changed it. The
read then says "changed by code that is not recorded" and names the last such call that got the object.

## Answering

The trace is a graph: a **value** edge leads to each operand, an **access** edge to the object and key that were used to
find a value, a **decision** edge to the reason why the code ran. Two kinds of edges are found when a question is asked:

- **Content.** A builtin that gets a whole object may have looked at everything in it, so it depends on the writes to
  the object and to what it holds, up to that moment.
- **Omissions.** A condition can be the cause because it was false: `if (vip) rate = 0.1;` explains why `rate` is
  still 0. For a value that was read, howcome looks at the decisions between its definition and its use whose
  other branch would have changed that variable or property. (The literature calls this potential dependence.)

The transitive closure of these edges is the _full slice_. It is large, so an answer shows only a part of it:

1. A search walks from the question to its causes in the order of increasing price. Copies are almost free, operands
   cost more, decisions more still.
2. When a value is broken (`NaN`, `undefined`, a text with `[object Object]`), the operand that was already broken is
   followed before all others.
3. A failed comparison leads only to what differs. For two texts, howcome knows the position of the difference and
   follows it through concatenations, templates, `join` and `slice` to the piece that is wrong.
4. After 80 source lines the search stops. Each of its events adds to the weight of a line, and
   more when it is close to the question. The 16 heaviest lines are the answer. Lines that only pass a value on
   are left out.

`howcome why '#123'` continues from any step. The prices were tuned with the fault benchmark on seed 1; the numbers in
the README are from seed 2.

`why-not` looks for the innermost condition around the line that was evaluated and went the other way, then for an
exception that left the function first, then for a function that was never called.

## Limits

What is not recorded:

- **Other processes, sockets and files.** A value that leaves the process and comes back is a new value. Each Node
  process has its own recording.
- **Jest and Vitest.** They load files through a module system of their own in `vm`.
- **Unrecorded code** (packages, native modules) is a black box. Its result depends on everything that went in, which
  is a safe but wide answer. A value that it kept from an earlier call has no known origin.
- **Implicit conversions.** `a == b` with objects calls `valueOf` or `toString`; that these were found on the object is
  not part of the answer, although what they did is.
- **A missing statement.** Code that was forgotten leaves no trace. The answer leads to the code around it, often to a
  condition in front of it.

Where a program can notice the recorder:

- It runs slower, so tests that measure time can fail, and calls use more of the stack.
- `Error.stackTraceLimit` starts at 60 instead of 10, because frames of the recorder are removed from stack traces
  afterwards. Programs that read `CallSite` objects themselves see the frames.
- A program that defines setters for numeric keys on `Array.prototype` or `Object.prototype` affects the recorder.
