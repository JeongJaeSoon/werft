import type { AdmissionState, SessionStatus } from "@werft-ai/contracts";

/** One session's state, read for its thread status. */
export type SurfaceThreadStatusFacts = {
  admissionState: AdmissionState;
  /** As the API reads it, `needs_input` included. */
  status: SessionStatus;
  executionRevoked: boolean;
  /** A turn whose outcome is unknown: the session waits on recovery. */
  unknownTurn: boolean;
  /** Push intents still waiting and pull request stages still open. */
  actionStages: {
    kind: "push_intent" | "pull_request";
    id: string;
    state: string;
  }[];
};

export type SurfaceThreadStatusTarget = {
  sessionLinkId: string;
  sessionId: string;
  workspaceId: string;
  slackAppId: string;
  channelId: string;
  threadTs: string;
};

export type SurfaceThreadStatusFence = {
  sessionLinkId: string;
  claimToken: string;
};

export type SurfaceThreadStatusClaim = SurfaceThreadStatusTarget &
  SurfaceThreadStatusFence & {
    /** dirty_rev when claimed: what a send or a skip settles, no further. */
    dirtyRev: number;
    uncertainRev: number;
    uncertain: boolean;
    /** Taken over from a writer whose lease ran out: it sends regardless. */
    inherited: boolean;
    sentStatus: string | null;
    sentAt: Date | null;
    /** The thread is its session's no longer: it is set idle once. */
    detached?: boolean;
  };

export type SurfaceThreadStatusReconcile = SurfaceThreadStatusTarget & {
  sentStatus: string | null;
  sentAt: Date | null;
  facts: SurfaceThreadStatusFacts;
};

/**
 * The `slack` role's thread status rows. Every write after
 * `claim` is fenced by its token except `uncertain`, which must land even
 * when the lease is lost.
 */
export interface SurfaceThreadStatusStore {
  /**
   * Rows whose send outlived the lease and its grace become uncertain from
   * the send's start, so they wait out the window first.
   */
  expireInflight(input: { graceMs: number; windowMs: number }): Promise<number>;
  /**
   * Live links' rows that changed since their last send, or whose uncertain
   * window passed, with no lease left (after its grace) and no `next_at`
   * ahead and not disabled.
   */
  claim(input: {
    limit: number;
    leaseMs: number;
    graceMs: number;
  }): Promise<SurfaceThreadStatusClaim[]>;
  /** Null when the session is gone. */
  facts(sessionId: string): Promise<SurfaceThreadStatusFacts | null>;
  /**
   * The send's start, or null when the token is no longer this writer's or
   * less than `minLeaseLeftMs` of the lease is left.
   */
  beginSend(
    fence: SurfaceThreadStatusFence,
    minLeaseLeftMs: number,
  ): Promise<Date | null>;
  /**
   * A send that succeeded. The uncertainty clears only when this send began
   * a window after the latest uncertain one and none was recorded since.
   */
  finish(
    fence: SurfaceThreadStatusFence,
    sent: {
      dirtyRev: number;
      status: string;
      startedAt: Date;
      uncertainRev: number;
      windowMs: number;
    },
  ): Promise<boolean>;
  /** The computed status is the one Slack shows: nothing to send. */
  skip(fence: SurfaceThreadStatusFence, dirtyRev: number): Promise<boolean>;
  /** A send whose outcome is unknown; lands without the lease. */
  uncertain(
    fence: SurfaceThreadStatusFence,
    startedAt: Date,
    windowMs: number,
  ): Promise<void>;
  /** Try again no sooner than `retryInMs` from now, nor any boundary set. */
  defer(fence: SurfaceThreadStatusFence, retryInMs: number): Promise<boolean>;
  /** Slack will not show a status there; skipped until re-enabled. */
  disable(fence: SurfaceThreadStatusFence, reason: string): Promise<boolean>;
  /**
   * Re-enables rows disabled `disabledForMs` ago or before their
   * installation was verified again, then up to `limit` live links whose
   * row is missing or not yet closed and not disabled, longest unreconciled
   * first.
   */
  reconcileBatch(input: {
    limit: number;
    disabledForMs: number;
  }): Promise<SurfaceThreadStatusReconcile[]>;
  /** Stamps the links reconciled, raising dirty_rev where marked dirty. */
  reconciled(rows: { sessionLinkId: string; dirty: boolean }[]): Promise<void>;
}
