# JSON output

`--json` works with every question. The JSON goes to standard output. After a recorded run that fails, the same JSON
goes to standard error, because standard output belongs to the program.

Fields are only added within a major version, never renamed or removed.

## `why` and `why-not`

```jsonc
{
  "question": "why",
  "summary": "TypeError: Cannot read properties of undefined (reading 'price')",
  "error": { "name": "TypeError", "message": "Cannot read …" }, // only for a failure
  "steps": [
    {
      "event": 41, // ask about it with: howcome why '#41'. 0: a fixed value in the source
      "file": "shop.js", // relative to the current folder when it is inside
      "line": 16, // lines and columns count from 1
      "column": 24,
      "code": "console.log(findRate(region).price);",
      "notes": ["findRate(region) is undefined"], // what happened there, with values
      "rank": 1, // 1 for the most important line of the answer
      "relation": "start", // how this step belongs to the answer, see below
    },
  ],
  "remarks": ["The run had …"], // limits of this answer: dropped events, files that were not recorded
}
```

The first step is the place that was asked about. The other steps are its causes; the most important ones come first.

| `relation` | The step                                                                         |
| ---------- | -------------------------------------------------------------------------------- |
| `start`    | was asked about                                                                  |
| `move`     | gave the value unchanged (assignment, argument, return value)                    |
| `operand`  | is an input of the calculation                                                   |
| `access`   | gave the object or the key that was used to find the value                       |
| `content`  | changed something inside an object that was used as a whole                      |
| `decision` | is the condition, loop or call because of which the code ran                     |
| `omission` | is a condition that kept a value from being changed: its other branch would have |

## `values`

```jsonc
{
  "question": "values shop.js:8 step",
  "summary": "3 values",
  "count": 3, // all values; at most 50 are listed without --all
  "values": [{ "event": 52, "line": 8, "code": "for (const step of [1, 2, 3]) {", "value": "1" }],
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
