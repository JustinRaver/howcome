# howcome

Ask a JavaScript or TypeScript program why a value is what it is.

Run the program under `howcome`. It records where values came from. When the program fails, howcome prints the chain of
causes below Node's own error message, and you can ask about any other line afterwards without running it again.

```js
const isNumber = /\d+/g;

function countNumbers(words) {
  let count = 0;
  for (const word of words) {
    if (isNumber.test(word)) count++;
  }
  return count;
}

const count = countNumbers(['12', '34', 'x', '56']);
if (count !== 3) throw new Error(`Found ${count} numbers`);
```

Four words, three of them numbers, but the program counts two:

```
$ npx howcome node last-index.js

Error: Found 2 numbers

#31  last-index.js:12  if (count !== 3) throw new Error(`Found ${count} numbers`);
                         2 !== 3 is true
#26  last-index.js:11  const count = countNumbers(['12', '34', 'x', '56']);
                         countNumbers(["12", "34", "x", "56"]) returned 2
#23  last-index.js:6   if (isNumber.test(word)) count++;
                         goes from 1 to 2; the condition is true; isNumber.test("34") gave false (it started at
                         lastIndex 2, where the match before ended)
#2   last-index.js:1   const isNumber = /\d+/g;                          ← isNumber is /\d+/g
#19  last-index.js:5   for (const word of words) {
                         word is "56" (element 3); word is "12" (element 0); word is "34" (element 1)
#6   last-index.js:4   let count = 0;                                    ← count is 0

Ask about one step: npx howcome why '#23'
```

The answer points to the cause: the search in "34" did not start at the beginning, but at `lastIndex` 2, which the match
before had left behind. A pattern with the `g` flag does that.

Every value in an answer was observed in this run. A step follows a recorded use of a value, or it names a condition that
kept something from happening. No language model is involved.

## Install

Node 24 or later; it is tested with Node 26 on macOS.

```
curl -LO https://github.com/JustinRaver/howcome/releases/latest/download/howcome.tgz
npm install --save-dev ./howcome.tgz
npx howcome node app.js
```

## Use

| Command                           | Answers                                                      |
| --------------------------------- | ------------------------------------------------------------ |
| `howcome node app.js`             | records the run and explains the error, if there is one      |
| `howcome node --test`             | the same for a failed test; also `npx mocha`, `npx tsx x.ts` |
| `howcome why`                     | why did the last run fail                                    |
| `howcome why cart.js:12 total`    | why did `total` have its value on line 12                    |
| `howcome why --print "NaN"`       | why was this text printed                                    |
| `howcome why '#123'`              | goes deeper at one step of an answer                         |
| `howcome why-not cart.js:20`      | why did line 20 not run                                      |
| `howcome values cart.js:12 total` | every value that was assigned to `total` there               |

Put `npx` in front when howcome is installed in the project only. The exit code of a recorded run is the one of the
program. `--json` prints any answer for tools and coding agents; see [docs/JSON.md](docs/JSON.md). Recordings are kept in `.howcome/`, which ignores itself in git. A recording contains
the values of your program, so treat it like a log file. `process.env` itself is never listed, only the variables that
the program reads; a copy or a text that the program makes of it is a value like any other.

Packages in `node_modules` are treated as black boxes: a result depends on everything that went in. Record one as well
with `--include <package>`.

## How well it works

Measured on an Apple-silicon Mac with Node 26. The scripts in [bench](bench) download what they need into
`bench/.cache`.

**Is the true cause in the answer?** One small fault at a time is put into a library (280 faults in seven libraries, 40
each), and its own tests fail. Is the line with the fault in the answer to `howcome why`?

| Where                                            | All 280 faults | Without dropped statements (229) |
| ------------------------------------------------ | -------------: | -------------------------------: |
| All causes that howcome knows (median 152 lines) |         88.6 % |                           95.2 % |
| The printed answer (at most 16 lines)            |         52.9 % |                           59.0 % |
| For comparison: the stack trace                  |         10.7 % |                           13.1 % |

A median of 326 lines had run. When the printed answer does not show the fault, `howcome why '#123'` goes on from any
step. In 51 faults a whole statement was removed; such a line did not run, so it can only be found through a condition
in front of it. The search was tuned with other faults (`--seed 1` and `2`).
`node bench/faults/run.mjs --count 40 --seed 3`

**Is what it says true?** 500 generated programs report all their variables themselves. howcome gives 107,409 answers about
them; none is wrong, and 94 questions get no answer. `node bench/truth/run.mjs 300001 500`

In the test suites of nine libraries, howcome and the coverage of V8 agree for all but 6 of 39,047 lines whether the line
ran. In those 6, V8 counts a line after a call that threw. `node bench/coverage/run.mjs`

**Does a program still do the same?** The test suites of braces, cookie, ejs, express, fraction.js, js-yaml, koa,
picomatch and punycode have 5257 tests; none has another result with howcome. `node bench/packages/run.mjs`

Of 65,682 runs of test262, 343 change their result (48 of them pass only with howcome, and 247 put
getters or setters for numeric keys on built-in prototypes); [docs/DESIGN.md](docs/DESIGN.md) lists the reasons.
`node bench/test262/run.mjs`

**What does it cost?** CPU time including the start of Node, and the largest memory use. `node bench/cost/run.mjs`

| Program                                | Without |   With | Slowdown |       Memory |        Trace |
| -------------------------------------- | ------: | -----: | -------: | -----------: | -----------: |
| Web server, 1,000 requests to express  |  0.66 s | 1.33 s |    2.0 × | 140 → 229 MB |        46 MB |
| Interpreter for 4,000 expressions      |  0.08 s | 0.49 s |    6.1 × |  51 → 133 MB |        61 MB |
| Grouping and sorting 20,000 orders     |  0.12 s | 0.79 s |    6.6 × |  79 → 282 MB |        95 MB |
| Tight numeric loops (Game of Life)     |  0.09 s | 1.89 s |     21 × |  47 → 605 MB | 491 MB, full |
| js-yaml writes and reads 3,000 entries |  0.17 s | 4.63 s |     27 × |  66 → 719 MB | 517 MB, full |

A full trace keeps the last 16 million events, and answers say what was dropped.

## Limits

- Values are followed inside one process. A value that travels through a socket, a file or a child process starts anew.
- Test runners that load code through their own module system in `vm` (Jest, Vitest) run, but are not recorded.
- Functions that use direct `eval` or `with` are not recorded; answers name them.
- A statement that is missing from the source cannot be shown. The answer leads to the code around it.
- Recording is expensive. It is meant for a failing test or a script, not for production.

More in [docs/DESIGN.md](docs/DESIGN.md), which also explains how it works.

## Licence

MIT
