import { CellState, shadowOf } from '../runtime/heap.js';
import { types } from './types.js';

export interface PromiseResult {
  value: unknown;
  isError: boolean;
}

/**
 * The result of a promise, as far as the recorder has seen it; null when it is pending. The language itself only tells
 * it later. An async function that threw an error counts as pending until its promise is used.
 */
export function promiseState(promise: Promise<unknown>): PromiseResult | null {
  const cell = shadowOf(promise)?.cell;
  if (!cell || cell.state === CellState.Open) return null;
  const { value } = cell;
  if (cell.state === CellState.Rejected) return { value, isError: true };
  if (types.isPromise(value)) return value === promise ? null : promiseState(value);
  return { value, isError: false };
}
