# JSON output

`--json` works with every question. The JSON goes to standard output.

When a command is recorded, both outputs belong to the program. `howcome --json=why.json node app.js` writes the
explanation of a failure to the file `why.json` instead of printing it. The file is not written when the program ends
well, so remove an old one first. `--json` without a file is a usage error there.

Fields are only added within a major version, never renamed or removed.

## `why` and `why-not`

```jsonc
{
  "question": "why did it fail", // the question in words, for example "why shop.js:16"
  "summary": "TypeError: Cannot read properties of undefined (reading 'price')",
  "error": { "name": "TypeError", "message": "Cannot read …" }, // only for a failure
  "steps": [
    {
      "event": 41, // ask about it with: howcome why '#41'. 0: a fixed value in the source
      "file": "shop.js", // relative to the current folder when it is inside
      "line": 16, // lines and columns count from 1
      "column": 24,
      "code": "console.log(findRate(region).price);",
      "codeStart": 23, // where in `code` the part begins that the step is about, counted from 0
      "notes": ["findRate(region) is undefined"], // what happened there, with values
      "rank": 1, // 1 for the most important line of the answer
      "relation": "start", // how this step belongs to the answer, see below
      "from": null, // position in `steps`, counted from 0, of the step that led here; null for what was asked about
    },
  ],
  "process": 1, // only when several processes were recorded: which one the answer is about, from 1
  "remarks": ["The run had …"], // limits of this answer: dropped events, files that were not recorded
}
```

The first step is the place that was asked about. The other steps are its causes, and each of them comes after the
step that led to it. To see the most important ones first, sort by `rank`.

`notes` begin with what explains the most. A line often ran several times. The first notes belong to the run that the answer
needs. A note that begins with `earlier: ` or `later: ` is about another run of the line, and so are the notes after it,
unless they name an element such as `(element 2)`.

Long texts, keys and names are cut in `notes`, `summary` and `value`, and end with `…` there, also in the JSON. When a note
compares two long keys, it shows the part around the first difference.

The answer is a tree, and `from` is its structure: `steps[step.from]` is the effect, `step` its cause, and `relation` says
how they belong together. `from` is always smaller than the position of the step itself. When a step between the two is
not listed, `from` names the next one that is. A line that has several effects is listed once, with the first of them.

Each process numbers its events on its own. When an answer has a `process`, name it in the next question:
`howcome why '#41' --process 1`.

| `relation` | The step                                                                         |
| ---------- | -------------------------------------------------------------------------------- |
| `start`    | was asked about                                                                  |
| `move`     | gave the value unchanged (assignment, argument, return value)                    |
| `operand`  | is an input of the calculation, or the declaration that an error is about        |
| `access`   | gave the object or the key that was used to find the value                       |
| `content`  | changed something inside an object that was used as a whole, or decided about it |
| `decision` | is the condition, loop or call because of which the code ran                     |
| `omission` | is a condition that kept a value from being changed: its other branch would have |

## `values`

```jsonc
{
  "question": "values shop.js:8 step",
  "summary": "3 values",
  "count": 3, // all values; at most 50 are listed without --all
  "process": 1, // as above
  "values": [
    { "event": 52, "line": 8, "code": "for (const step of [1, 2, 3]) {", "expression": "step", "value": "1" },
  ],
  "remarks": [],
}
```

## Exit codes

| Code | Meaning                                             |
| ---- | --------------------------------------------------- |
| 0    | the question was answered                           |
| 2    | the command line was wrong                          |
| 3    | there is no answer; the reason is on standard error |

`howcome <command>` ends with the exit code of the command, or 128 + the number of the signal that ended it.
