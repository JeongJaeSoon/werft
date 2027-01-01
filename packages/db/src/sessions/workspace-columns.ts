import { jsonb, text, timestamp } from "drizzle-orm/pg-core";

/** The `sessions` columns about the volume its workspace is on. */
export const sessionWorkspaceColumns = {
  // The stopped session's workspace is gone; a resume comes back on a new
  // one restored from the checkpoint. Cleared by that resume.
  workspaceReclaimedAt: timestamp("workspace_reclaimed_at", {
    withTimezone: true,
  }),
  // Set by a worker on its way out: its workspace volume, which holds
  // `nonce`, is what `revision` restores. Good for one claim, and cleared by
  // whatever moves the pointer, removes the volume or ends the session.
  workspaceStamp: jsonb("workspace_stamp").$type<{
    nonce: string;
    revision: number;
    manifestSha256: string;
    /** `workspaceFingerprint` of the volume as it was sealed. */
    fingerprint: string;
    instructionsCommit?: string;
    /** The worker image that sealed it; another one restores. */
    image: string;
    /**
     * `revision` of the session as it was sealed. Every stop, revocation and
     * recovery moves it, an older control-host's too, which knows no stamp to
     * clear.
     */
    sessionRevision: number;
    /** The attempt that sealed it; a claim in between leaves it behind. */
    attemptId: string;
  }>(),
  // Set while the session's own volume is behind its workspace, which was
  // last on a warm launch's: that launch's attempt, then each attempt opened
  // since that has not started (workspace-volume.ts). With `docker:` before
  // the attempt, it was last on the volume of the session's launches with
  // Docker. With `unsaved:`, the volume holds work that could not be saved
  // and a person gave up as they started over.
  workspaceAwayAttemptId: text("workspace_away_attempt_id"),
};
