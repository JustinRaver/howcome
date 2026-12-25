/** `push` for any number of values: a call can only have so many arguments, and the program decides how many there are. */
export function addAll<T>(list: T[], more: Iterable<T>): void {
  for (const value of more) list.push(value);
}
