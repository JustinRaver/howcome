import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Log } from '../runtime/log.js';
import type { TraceHeader } from '../trace/format.js';
import { STOP } from '../trace/folder.js';
import { firstFrame } from './stack.js';

const SIGNALS = ['SIGINT', 'SIGTERM'] as const;
type Signal = (typeof SIGNALS)[number];
/** A program that does not let its event loop turn for so many milliseconds cannot handle signals in time. */
const BUSY = 1000;

/**
 * Saves the recording when a signal ends the program. A listener for a signal only runs between two pieces of
 * the program, so a program in an endless loop would not end any more. While it is busy, it looks for a file that
 * howcome leaves for it, and a SIGTERM from somebody else ends it at once, without a recording.
 */
export class Stop {
  private busySince = 0;
  private isTurned = true;
  private readonly listeners = new Map<Signal, () => void>();

  constructor(
    private readonly folder: string,
    private readonly log: Log,
    private readonly save: (stopped: TraceHeader['stopped']) => void,
  ) {}

  watch(): void {
    for (const signal of SIGNALS) this.listen(signal);
    this.log.onProgress = () => this.look();
  }

  private listen(signal: Signal): void {
    const listener = (): void => this.receive(signal, null);
    this.listeners.set(signal, listener);
    process.on(signal, listener);
  }

  private ignore(signal: Signal): void {
    const listener = this.listeners.get(signal);
    if (listener) process.removeListener(signal, listener);
    this.listeners.delete(signal);
  }

  private look(): void {
    const now = performance.now();
    if (this.isTurned) {
      this.isTurned = false;
      this.busySince = now;
      setImmediate(() => {
        this.isTurned = true;
        if (!this.listeners.has('SIGTERM')) this.listen('SIGTERM');
      }).unref();
    } else if (now - this.busySince > BUSY) this.ignore('SIGTERM');
    const path = join(this.folder, STOP);
    if (!existsSync(path)) return;
    const signal = readFileSync(path, 'utf8') as Signal;
    if (SIGNALS.includes(signal)) this.receive(signal, firstFrame(new Error().stack ?? ''));
  }

  private receive(signal: Signal, at: string | null): void {
    // With listeners of its own the program decides itself whether it ends.
    if (process.listenerCount(signal) > Number(this.listeners.has(signal))) return;
    this.save({ signal, event: this.log.nextId - 1, at });
    this.ignore(signal);
    process.kill(process.pid, signal);
  }
}
