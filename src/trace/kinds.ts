/** What happened. The numbers are part of the trace format. `a`, `b`, `c` are the operands of the event. */
export const EventKind = {
  /** A variable got a value. a = origin of the value. */
  Assign: 1,
  /** An operator. a, b = operands, c = 1 when it only made a number of the operand of `++` or `--`. */
  Operation: 2,
  /** A property with a name in the source was read. a = object, b = origin of the stored value, c = object id. */
  Read: 3,
  /** A property with a computed name was read. a, b as above, c = list [object id, key, origin of the key]. */
  ReadComputed: 4,
  /** A property was written. a = object, b = value, c = list [object id, key, origin of the key]. */
  Write: 5,
  /** Recorded code was called. a = function, b = origin of the result, c = list [flags, receiver, n, arguments…], and
   *  behind the arguments the position of the element when the flag `Element` is set. */
  Call: 6,
  /** Code that is not recorded was called. a, c as above, b = origin of the result when it was only moved. */
  NativeCall: 7,
  /** A recorded function gave a result. a = value, b = the call or entry that it ends. */
  Return: 8,
  /** A parameter got its value. a = argument, b = the call, c = position. */
  Param: 9,
  /** A two-way decision. a = the test. */
  Branch: 10,
  /** One of two alternatives became the result. a = the value, b = the decision. */
  Pick: 11,
  /** An object or array literal. c = list [object id, n, (key, origin)…]; n = -1 when the source tells it all. */
  Create: 12,
  /** A template string. c = list [n, origins…]. */
  Text: 13,
  /** An exception started. a = the value or the operand that caused it, b = the call that threw it, c = `ThrowWay`. */
  Throw: 14,
  /** Recorded code was entered by code that is not recorded. a = the unrecorded call that did it, 0 when unknown,
   *  b = 1 when an operator or a property access of recorded code did it. */
  Entry: 15,
  /** An argument from code that is not recorded. a = the entry, c = position. */
  ForeignParam: 16,
  /** An element handed out by a loop or a pattern. a = the collection, b = the stored element, c = position. */
  Item: 17,
  /** A loop or a pattern found no further element. a = the collection, c = number of elements handed out. */
  ItemsEnd: 18,
  /** An await. a = the promise, b = origin of its result. */
  Await: 19,
  /** A generator handed out a value (a), or got one from `next` (b). */
  Yield: 20,
  /** A property was deleted. a = object, c = list [object id, key, origin of the key]. */
  Delete: 21,
  /** Code that is not recorded gave a property or an entry another value. a = the last call that got the object,
   *  b = the last recorded value, c = list [object id, key, origin of the key of an entry, reason]. */
  Foreign: 22,
  /** An exception was caught. a = the throw. */
  Catch: 23,
  /** A case of a switch was compared. a = subject, b = case. */
  Case: 24,
  /** An array was changed in place. c = list [object id, start, removed, n, origins…]. */
  Splice: 25,
  /** An array was reordered or refilled. c = list [object id, n, origins…]. */
  Refill: 26,
  /** An entry of a Map or Set was written. a = collection, b = value, c = list [object id, 0, key]. The origin
   *  of the key tells the key itself. */
  EntryWrite: 27,
  /** The program printed something. a = the call that did it. */
  Print: 28,
  /** A value was taken out of an object that unrecorded code made, or it is not certain where in an object it came
   *  from. a = origin of that object, c = list [object id, key, 0], or 0. */
  Part: 29,
  /** An assignment that did not simply store its value. a = object, b = value, c = list [object id, key, origin of
   *  the key, effect]. */
  Attempt: 30,
} as const;
export type EventKind = (typeof EventKind)[keyof typeof EventKind];

/** The moment just before an event. What it uses has been looked at by then. */
export const momentBefore = (id: number): number => id - 0.5;
/**
 * The moment at which an object still was as a change has found it. A builtin has changed the object before the event
 * is written, so a description from in between already shows the new contents.
 */
export const momentBeforeChange = (change: number): number => change - 1;

export const Tag = {
  Undefined: 0,
  Null: 1,
  False: 2,
  True: 3,
  Number: 4,
  String: 5,
  Object: 6,
  Symbol: 7,
  BigInt: 8,
  /** The operation did not finish: it threw, or the program ended first. */
  Open: 9,
  /** The property is a getter; its value is only known when recorded code read it. */
  Getter: 10,
} as const;
export type Tag = (typeof Tag)[keyof typeof Tag];

export const AssignmentEffect = {
  Stored: 0,
  /** The property keeps its value, for example because the object is frozen. */
  Ignored: 1,
  Setter: 2,
  Proxy: 3,
  /** Another value than the assigned one is stored, as in typed arrays. */
  Converted: 4,
} as const;
export type AssignmentEffect = (typeof AssignmentEffect)[keyof typeof AssignmentEffect];

/** Who changed an object without an event of its own. */
export const ChangeReason = {
  /** Code that is not recorded. */
  Unknown: 0,
  /** The builtin of the language that is the last one that got the object. */
  Builtin: 1,
  /** An assignment to another array of bytes that looks at the same memory. */
  Memory: 2,
} as const;

export const CallFlag = {
  Construct: 1,
  Callback: 2,
  /** A callback for one element of an array, whose position is stored. */
  Element: 4,
  /** A builtin of the language was called. */
  Builtin: 8,
  /** The source calls the function with its `call` or `apply`. */
  Unwrapped: 16,
  /** A search for a number or a text had no result, but it would have had one for the other type. */
  OtherType: 32,
  /** A class was called without `new`, which the engine always refuses. */
  Refused: 64,
} as const;

/** How an error came up in a call. */
export const ThrowWay = {
  Thrown: 0,
  /** The call rejected a promise, like `reject(error)`. */
  Rejects: 1,
  /** The call waits for a promise that was rejected, like `promise.then(…)`. */
  Rejected: 2,
  /** The engine threw it in the middle of recorded code. The offset of the place in the source is added to this. */
  Engine: 3,
} as const;
export type ThrowWay = (typeof ThrowWay)[keyof typeof ThrowWay];

/** The class names of generators. They have a space, because classes of a program cannot have one. */
export const GENERATOR = 'a generator';
export const ASYNC_GENERATOR = 'an async generator';

export const ObjectKind = {
  Object: 0,
  Array: 1,
  Function: 2,
  Map: 3,
  Set: 4,
  Date: 5,
  RegExp: 6,
  Error: 7,
  Promise: 8,
  Proxy: 9,
  Other: 10,
  /** `process.env`: private, so neither its names nor its values are recorded. */
  Environment: 11,
  /** All exports of a module: they change without an assignment to this object, so they are not listed. */
  Module: 12,
} as const;
export type ObjectKind = (typeof ObjectKind)[keyof typeof ObjectKind];
