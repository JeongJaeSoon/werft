import type { FilesWithheld } from "@werft-ai/contracts";

/**
 * What of one session's files nobody is given, for a request that was deleted
 * in Slack, or from an earlier thread that is hidden or deleted. The one
 * judgment of it: whatever lists, opens, names or sends a
 * session's file asks here.
 */
export interface WithheldFiles {
  /**
   * Why files its messages brought, its answers handed over or its
   * checkpoints name are left out; empty when none is.
   */
  readonly unnamed: readonly FilesWithheld[];
  /**
   * Why the files that came with the turn's message are, or the one of them;
   * null when not.
   */
  message(sequence: number, fileId?: string): FilesWithheld | null;
  /**
   * Why the files the turn handed over are, and what its tools were called
   * with; null when they are not.
   */
  turn(sequence: number): FilesWithheld | null;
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
