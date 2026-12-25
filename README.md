# howcome

Ask a JavaScript or TypeScript program why a value is what it is.

Run the program under `howcome`. It records where every value came from. When the program fails, howcome prints the
chain of causes, and you can ask about any other line afterwards without running it again.

```
@@DEMO@@
```

Every line of an answer is something that was recorded in this run. Nothing is guessed from names, and no language
model is involved.

## Install

Node 24 or later.

```
npm install --save-dev github:JustinRaver/howcome
```

or without installing: `npx github:JustinRaver/howcome node app.js`

## Use

| Command                              | Answers                                                     |
| ------------------------------------ | ----------------------------------------------------------- |
| `howcome node app.js`                | records the run and explains the error, if there is one     |
| `howcome node --test`                | the same for a failed test; also `npx mocha`, `npx tsx x.ts` |
| `howcome why`                        | why did the last run fail                                   |
| `howcome why cart.js:12 total`       | why did `total` have its value on line 12                   |
| `howcome why --print "NaN"`          | why was this text printed                                   |
| `howcome why '#123'`                 | goes deeper at one step of an answer                        |
| `howcome why-not cart.js:20`         | why did line 20 not run                                     |
| `howcome values cart.js:12 total`    | every value that `total` had there                          |

The exit code of a recorded run is the one of the program. `--json` prints any answer for tools and coding agents; see
[docs/JSON.md](docs/JSON.md). Recordings are kept in `.howcome/`, which ignores itself in git. A recording contains
the values of your program, so treat it like a log file.

Packages in `node_modules` are treated as black boxes: a result depends on everything that went in. Record one as well
with `--include <package>`.

## How well it works

@@NUMBERS@@

## Limits

- Values are followed inside one process. A value that travels through a socket, a file or a child process starts anew.
- Test runners that load code through their own module system in `vm` (Jest, Vitest) run, but are not recorded.
- Functions that use direct `eval` or `with` are not recorded; answers name them.
- A statement that is missing from the source cannot be shown. The answer leads to the code around it.
- Recording is expensive. It is meant for a failing test or a script, not for production.

More in [docs/DESIGN.md](docs/DESIGN.md), which also explains how it works.

## Licence

MIT
