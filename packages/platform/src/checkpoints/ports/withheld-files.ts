import type { FilesWithheld } from "@werft-ai/contracts";

/**
 * What of one session's files nobody is given, for a request that was deleted
 * in Slack. The one judgment of it: whatever lists, opens, names or sends a
 * session's file asks here.
 */
export interface WithheldFiles {
  /** Of the files its messages brought and its answers handed over; null: none. */
  readonly ofTurns: FilesWithheld | null;
  /** Whether the files that came with the turn, or that it handed over, are. */
  turn(sequence: number): boolean;
  /**
   * Why the out/ file is, null when it is not. `key` is its object's, which
   * tells the revision that wrote it; `turn`, of a copy the turn handed over:
   * what was done to the path later is not in it.
   */
  output(
    path: string,
    of?: { key?: string; turn?: number },
  ): FilesWithheld | null;
}

export interface WithheldFilesReader {
  withheldFiles(sessionId: string): Promise<WithheldFiles>;
}
