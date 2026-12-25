import { Modules } from './modules.js';
import { installModels } from './models/index.js';

/** The complete recorder, as the generated code sees it. */
export class Recorder extends Modules {
  /** A property that no object has; see `asPattern` in the instrumenter. */
  readonly never = Symbol('never');

  constructor(maxChunks: number) {
    super(maxChunks);
    installModels(this);
  }

  /** Tag function that gives the strings object of a tagged template. */
  readonly strings = (strings: TemplateStringsArray): TemplateStringsArray => strings;
}
