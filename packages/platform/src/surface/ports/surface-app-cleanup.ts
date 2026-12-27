import type { SlackAppCleanup } from "@werft-ai/contracts";

/** One try at taking a closed app out of Slack, held until its lease ends. */
export type SurfaceAppCleanupTry = {
  workspaceId: string;
  slackAppId: string;
  /** Slack's id for the app. */
  appId: string;
  /** The Slack user whose token made the app; null when not known. */
  maker: string | null;
  /** The bot token still to revoke; null once it is, or if there was none. */
  botToken: string | null;
  /** The stored bot token did not open under this key, and was dropped. */
  botTokenUnreadable: boolean;
  /** Slack refused an earlier try's delete: only the revoke is tried again. */
  deleteRefused: boolean;
  /** 1 for the first try. An outcome is kept only while this try is the last. */
  attempt: number;
};

/** What a try came to, and what follows it. */
export type SurfaceAppCleanupOutcome = {
  cleanup: SlackAppCleanup;
  /** Slack no longer takes the bot token, so it need not be stored. */
  tokenGone: boolean;
  /** The next try is not to ask for the delete again. */
  deleteRefused: boolean;
  /**
   * `done`: Slack has neither, and the cleanup is forgotten. `admin`:
   * nothing more is tried until an admin asks. Else the wait before the next
   * try.
   */
  next: "done" | "admin" | { inMs: number };
};

/**
 * The Slack side of apps Werft has closed. What is left to do is stored, so
 * a restart anywhere in a try is followed by another one.
 */
export interface SurfaceAppCleanupStore {
  /**
   * Begins the next try of the cleanup due longest, any workspace's; null
   * when none is due. No other process is given it until its lease is over.
   */
  claimCleanup(): Promise<SurfaceAppCleanupTry | null>;
  /**
   * Keeps what a try came to, on the receipt too. False when a later try
   * began meanwhile, whose outcome counts.
   */
  settleCleanup(
    tried: Pick<SurfaceAppCleanupTry, "workspaceId" | "slackAppId" | "attempt">,
    outcome: SurfaceAppCleanupOutcome,
  ): Promise<boolean>;
}
