/** Settings that the command line passes to every process of the program. */
export interface RecordSettings {
  root: string;
  /** Folder for the traces of this run. */
  folder: string;
  include: string[];
  /** Number of events that are kept in memory. */
  events: number;
}

export const SETTINGS_VARIABLE = 'HOWCOME_SETTINGS';
