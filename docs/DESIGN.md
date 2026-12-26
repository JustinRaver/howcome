# How howcome works

howcome records a run and then answers questions from the recording alone. Every value in an answer was observed while the
program ran. A step follows an edge from an event to an event that it used, or it names a condition that kept something
from happening.

## Recording

**Rewriting.** A preload script registers `module.registerHooks`, for `import` and `require`. Each file of the project
is parsed with acorn and printed again with calls to the recorder. TypeScript goes through
`module.stripTypeScriptTypes`, or through the project's own `typescript` when it uses syntax that has to be translated,
such as enums. Tools that translate code themselves (tsx, Babel) work too: howcome keeps its hooks behind theirs,
rewrites their output and maps positions back with their source map. Packages in `node_modules` are recorded only with
`--include`.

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

**Classes.** A field is an assignment to the new object, also when it has no value or is a function. A name such as
`[key]` is calculated once, when the class is defined, and kept in a variable next to the class, so that every round of
a loop has its own. `this` is the object of the `new` or `super(…)` that runs. Which class a `super(…)` belongs to is
asked from the class itself, because a mixin gives many classes with the same source. When the parent class is not
recorded, nothing tells which object it makes: the recorder takes the first one of the right class that a field or a
method shows, if nobody has seen it before.

**Parameters.** In a function that is not strict, `a` and `arguments[0]` can be one variable. When a function uses
`arguments` in a way that can change it, the origins of its parameters are kept with the elements of `arguments`, so
that a change through either name is seen through the other.

**Builtins that move values.** `slice`, `map`, `sort`, `Object.assign`, spread, destructuring, `Map`, `Promise.all`
and so on do not calculate anything; they put existing values somewhere else. Each of them has a model that moves the
origins the same way (`src/runtime/models`). The real builtin always does the work, with wrapped callbacks where it
takes some, and the model only follows it. A builtin without a model is still sound: its result depends on everything
that went in.

**Decisions.** Every branch, loop round, case and call is an event as well, and each function keeps the number of its
current decision. Every event stores the decision under which it ran. This is what answers "why did this line run".

**Errors of the engine.** `foo is not defined` or `Assignment to constant variable.` is thrown between two calls of the
recorder. When the recorder sees such an error for the first time, the innermost frame of its stack trace tells the place,
and `src/hooks/engine-errors.ts` writes the missing event. The call that the error ended has to fit to the whole stack.
When several do, as for tests that a runner started in a loop and reported later, the answer does not name one.

**Storage.** An event is a row in a few typed arrays: kind and site, decision, three operands, and the value. Lists of
operands, strings and object ids live in pools next to them. When the limit (`--events`, 16 million by default) is
reached, the oldest events are overwritten, and answers say so.

**Contents of objects.** The recorder describes an object before its first change, and from then on the events tell what
it holds. A description lists what `console.log` lists: the enumerable properties, then those with a symbol as their
key. Two different keys never become one. The second symbol with the same description is numbered (`2nd Symbol(id)`),
symbols and private names have a mark that no text has, and of a very long key a hash of the whole text is kept.

**Unrecorded changes.** When a property has another value than the recorder knows, unrecorded code changed it. The
read then says "changed by code that is not recorded" and names the last known call that gave such code the object, or
something that holds it. An object that a package exports belongs to that package, which can change it at any time.

Looking for such changes is what makes a program slow that calls packages with large objects, such as a web server with
its requests: after each call, the objects that it got are compared with what is recorded, two levels deep. Leaving out
the second level, or the objects in the properties of functions, makes this 10 to 20 % cheaper, but then a change is
noticed after a later call and blamed on that one.

Node changes the object that `setTimeout` gives with every other timer. The recorder does not follow that, because it
would make 100,000 timers five times as slow: such an object is shown as it was when it was made.

Several values of one expression are listed in the order in which the operations around them ended. In
`n * fact(n - 1)` the outermost call ends last, so its `n` is "the last value".

## Answering

The trace is a graph: a **value** edge leads to each operand, an **access** edge to the object and key that were used to
find a value, a **decision** edge to the reason why the code ran. Two kinds of edges are found when a question is asked:

- **Content.** A builtin that gets a whole object may have looked at everything in it, so it depends on the writes to
  the object and to what it holds, up to that moment.
- **Omissions.** A condition can be the cause because it was false: `if (vip) rate = 0.1;` explains why `rate` is
  still 0. For a value that was read, howcome looks at the decisions between its definition and its use whose
  other branch would have changed that variable or property. (The literature calls this potential dependence.)
  `if (extra[key]) result[key] = extra[key];` is about another property each time, so howcome looks up what `key` and
  `result` held when the condition ran (`src/answer/variables.ts`). When the skipped code calls a function of the same
  file, as in `if (isOpen) add(cart.items, book);`, its changes count too, under the names of the caller.

An answer states that a condition kept `x` from being changed only when the skipped code would have found the same `x`:

- It must not give the key or the object another value first, as in `if (isNew) { i++; list[i] = item; }`, and no other
  code may do so while it waits or calls something (`src/answer/kept.ts`).
- A variable must be the one of the same call or the same round of a loop. Two counters from one function have a `count`
  each. A function sees the variables of the code that made it, so howcome follows the called function back to the event
  that made it: through variables, parameters, properties, lists and `return` (`src/answer/closures.ts`).
- The value must have been read after the condition. `rows.push({ price }); if (isMember) price = 9;` is no reason for
  `rows[0].price`, so howcome looks for the literal or the call that put the value where it was found
  (`src/answer/readers.ts`).

When one of these is not known, the condition stays in the answer without that statement.

The transitive closure of these edges is the _full slice_. It is large, so an answer shows only a part of it:

1. A search walks from the question to its causes in the order of increasing price. Copies are almost free, operands
   cost more, decisions more still.
2. When a value is broken (`NaN`, `undefined`, a text with `[object Object]`), the operand that was already broken is
   followed before all others.
3. A failed comparison leads only to what differs. For two texts, howcome knows the position of the difference and
   follows it through concatenations, templates, `join` and `slice` to the piece that is wrong. Two lists are aligned
   first (`alignment.ts`), which gives the elements that only one of them has, and those that come in another order.
   - **Why an element is there** (`lineage.ts`): its place is followed back through `map`, `slice`, `concat`, spreads,
     `Object.keys` and the like to the `push` that added it, or to the callback of the `filter` that kept it. The
     positions are calculated, and a step counts only when the recorded values at both places agree.
   - **Why it is missing** (`absence.ts`): the same way is followed for the gap between its neighbours, to the callback
     that rejected it, the condition that skipped the `push`, the `break` that ended the loop, or the `slice` or
     `splice` that took it away.
   - **Why it comes in another order**: to the last sort, and in it to the call that compared the first two elements
     that are in the wrong order.

   Values count as equal (`fingerprints.ts`) as they do for the function that was called: `==` for the loose `deepEqual`
   of Node, without undefined properties for `toEqual`, and never with properties that are not enumerable. Only a call
   that threw, gave a boolean or gave a promise that was rejected has compared anything. The recorder describes the first
   100 elements of a list. Later ones are followed back through the changes that moved them to the call that made the
   list; when one stays unknown, the lists are not aligned, and no sentence tells what only one of them has.

   When one of these is certain, all other changes of the lists count as unlikely causes; otherwise all of them are
   followed. Differences of `Set`s and `Map`s are explained in the same way.

4. After 80 source lines the search stops. Each of its events adds to the weight of a line, and
   more when it is close to the question. The 16 heaviest lines are the answer. Lines that only pass a value on
   are left out.

Some causes are not to be seen in the line that is shown: the write went through another place that holds the same
object, a call that had started earlier overwrote the result of a later one, a second entry with the same key replaced
the first one, an array got shorter while a loop went over it, an iterator had already given its elements, an inner
variable has the same name, or a callback changed the value after it was used. `src/answer/overlooked.ts` finds these in
the recording and adds a note to the step.

Names play a part in two places, and only to choose among recorded events: an unrecorded function counts as a comparison
when it is called something like `equal`, `same` or `is`, and a skipped method call counts as a change of its object when
it is called `push`, `add`, `set` and so on. Only for arrays, maps and sets, whose methods are known, does the answer
also state that the object was not changed.

**Sentences.** The text next to a step is made in two stages: `src/answer/notes.ts` collects a _fact_, a kind with its
values, and `src/answer/facts.ts` turns it into words. This is what makes the sentences testable.
`bench/truth/sentences` generates programs with builtins, unrecorded packages, rejected promises, missing properties,
callbacks, classes, async tasks and skipped conditions. One copy runs under howcome. The other is rewritten by a small
separate instrumenter that shares no code with the recorder and notes what happened at each place. Then every fact is
compared with these notes. A second mode keeps so few events that the old ones are dropped.

A sentence about code that did not run cannot be compared with a run. For each "…, so x was not changed here", the plain
program runs once more, and only this one decision goes the other way (`turn.cjs`). Then the language itself shows
whether the skipped code changes `x`. Decisions inside of the skipped code may go either way.

`howcome why '#123'` continues from any step. The prices were tuned with the fault
benchmark on seed 1, and gaps in the data flow were found with seeds 1 and 2; the README has the numbers of other seeds.

`why-not` looks for the innermost condition around the line that was evaluated and went the other way, then for an
exception that left the function first, then for a function that was never called.

## Limits

What is not recorded:

- **Other processes, sockets and files.** A value that leaves the process and comes back is a new value. Each Node
  process has its own recording.
- **Jest and Vitest.** They load files through a module system of their own in `vm`.
- **Unrecorded code** (packages, native modules, `new Function`) is a black box. Its result depends on everything that
  went in, which is a safe but wide answer. A value that it kept from an earlier call has no known origin, and an error
  that it creates itself has no known cause.
- **Variables next to a direct `eval`.** The evaluated text could change any of them, so none has a known origin. An
  `eval` at the top of a test file hides the origin of everything that the file keeps in top-level variables.
- **Output that does not go through `console`.** `why --print` does not see `process.stdout.write`.

What an answer can miss:

- **A missing statement.** Code that was forgotten leaves no trace. The answer leads to the code around it, often to a
  condition in front of it.
- **Skipped effects behind a method or a callback.** For a condition that was false, howcome knows what the skipped code
  would have changed: directly, or in a local function that it calls by name. It does not look into methods
  (`this.update()`) or into callbacks that never ran, and it does not calculate a key such as `names[i + 1]`.
- **An exception that did not happen.** `assert.throws` is understood. The older pattern of a `throw` after the call that
  should have failed leads to that `throw` only.
- **Implicit conversions.** `a == b` with objects calls `valueOf` or `toString`; that these were found on the object is
  not part of the answer, although what they did is.
- **Very many texts.** After 4 million different texts, further ones are recorded without their characters, and answers
  say "not stored". Of a text longer than 4,000 characters, only the beginning is kept.
- **Copies of `process.env`.** The object itself is never listed, but a copy (`{ ...process.env }`) is a value like any
  other.
- **What other classes keep behind symbols.** Streams and requests of Node have their whole state there, and looking
  through it after every call made the recording of a web server 40 % slower. So of an object from such a class, only
  the symbols are listed that the program itself has stored.

Where a program can notice the recorder:

- It runs slower, so tests that measure time can fail.
- Calls use more of the stack: a simple recursion gets about 3,000 levels deep instead of 10,000. Through the callback of
  `map` it is about 650 instead of 2,400, because the recorder is around the builtin and around each call of the callback. A
  program that recurses deeper than that fails with "Maximum call stack size exceeded" only when it is recorded, and the
  answer then says so. howcome cannot raise the limit, because Node does not take `--stack-size` from `NODE_OPTIONS`;
  `howcome node --stack-size=3900 app.js` does, and gives the same depths as Node without howcome.
- `process.env` has `NODE_OPTIONS` and `HOWCOME_SETTINGS`, so that child processes are recorded as well.
- There are listeners for `SIGINT`, `SIGTERM` and `uncaughtExceptionMonitor`, `process.sourceMapsEnabled` is true, and
  `require.cache` has two more entries.
- Frames of stack traces can have another name when the function has none of its own: `Object.run` for `exports.run`, as
  in `exports.run = () => {}`, and `Timeout.<anonymous>` for `Timeout._onTimeout`. In code from `new Function` they name
  a file of howcome.
- An `import` of a name that a CommonJS file does not have fails with the shorter message of the engine, without the
  advice that Node adds.
- `Error.stackTraceLimit` starts at 60 instead of 10, because frames of the recorder are removed from stack traces
  afterwards. Programs that read `CallSite` objects themselves see the frames.
- Places in stack traces are the ones of Node, with a few exceptions inside the same expression. For example, Node marks
  the argument of `call(...none)` in the line that it prints when the program dies, and howcome marks the call. For
  `class A extends {}` Node reports the start of the function around it, and howcome the class. For `delete none[2]` in a
  field of a class Node can report line 1, and howcome the field.
- A `TypeError` that quotes the code can quote it in other words, for example `(intermediate value).id is not a function`
  instead of `nothing.id is not a function`. This happens in nested spreads and conditions, and for objects that are not
  iterable. The type of the error is always the same.
- When a program dies of an error from inside a builtin, such as `JSON.parse`, the lines in front of the error show the
  call in the program instead of a place inside Node. `bench/behaviour` compares random programs in these points,
  counts the differences that are named here as known, and fails for any other.
- The cases of test262 below.

## In the browser

`npm run web` writes `dist/howcome-web.mjs`, one file that records and answers in a module worker. The recorder, the trace
and the answers are the same code as in Node. Replaced are the parts that need something of Node (`src/web`):

| In Node                                 | In the browser                                                                            |
| --------------------------------------- | ----------------------------------------------------------------------------------------- |
| Hooks load and instrument the files     | One program, given as text, is instrumented and run as a module.                          |
| `util.inspect` and `util.format`        | `src/web/inspect.ts` with the rules of Node 26. `test/inspect.test.mjs` compares the two. |
| `util.types`                            | The builtins themselves are asked, for example the getter of `Map.prototype.size`.        |
| The engine tells the state of a promise | `Promise.prototype.then` notes it once the promise is used.                               |
| `prepareStackTrace` and the source maps | The text of the stack is read, and the places are written as `program.js:line:column`.    |
| The trace is a file                     | The trace stays in memory.                                                                |

What a program can notice there that is not so in Node:

- There is no `process`, `require`, `Buffer` or `setImmediate`, and it cannot import packages. Timers are numbers.
- Stack traces have no frames of Node. Firefox and Safari write some messages of the engine in their own words, and only
  in Chrome does an answer say that a recursion was too deep.
- `log`, `info`, `debug`, `warn` and `error` are recorded. `console.table`, `dir`, `group`, `count`, `assert` and `trace`
  are not.
- Printed values differ in a few cases: a promise of an `async` function that threw is shown as pending until something
  uses it, the iterators of maps and sets show no entries, a `SharedArrayBuffer` shows no bytes, a map whose prototype
  was set to `null` is shown as an object, and `%o` prints like `%O`, without the hidden properties. The options
  `colors`, `sorted` and `showHidden` are ignored.
- A top-level `await` that never settles never ends. Node notices that nothing is left to do, and stops with exit code 13.

## What changes in test262

`node bench/test262/run.mjs --verbose` lists every run whose result is not the same with howcome. Some of them fail
without howcome and pass with it. One (`Array/fromAsync/mapfn-throws-close-rejection-not-masked`)
never ends in this version of Node, with or without howcome. The others are:

| Group                                                                                                             | Reason                                                                       |
| ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Getters, setters or read-only values for numeric keys on `Array.prototype` or `Object.prototype`                  | The arrays and lists of the recorder inherit them. By far the largest group. |
| `filter`, `map`, `slice`, `splice` on an array of another realm (`create-proto-from-ctor-realm`)                  | The model reads `constructor` once more to know which array was made.        |
| `splice/property-traps-order-with-species`, `fromEntries/uses-keys-not-iterator`, `Array/from/iter-cstm-ctor-err` | The models read or wrap the input in a different order.                      |
| `Promise.any` and `allSettled` with a poisoned iterator                                                           | The error is thrown at once instead of rejecting the promise.                |
| `yield*` results without a `value`                                                                                | `value` is read although `done` is false or true, to record it.              |
| `super[key]` before `super()` was called                                                                          | The key is evaluated before the missing `this` is noticed.                   |
| A destructuring assignment to `target()[key()]`                                                                   | The key of the target is converted to a string later.                        |
| `for (using x of [x])`                                                                                            | The error for using `x` too early is missing.                                |
| A sloppy generator that assigns to `arguments[0]` before its first `yield`                                        | The parameter does not follow.                                               |
| `toString` of a method whose computed key contains a method                                                       | The text of the inner method is returned.                                    |
| A module that writes to its own namespace while it is loading                                                     | The recorder looks at the binding too early.                                 |
