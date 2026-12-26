import type { SurfaceAppActor } from "./surface-app-store.ts";
import type { SurfaceInstallState } from "./surface-install-store.ts";

/** `by` is null once the person's account is gone. */
export type SurfaceAppApprovalStep = {
  at: Date;
  by: { userId: string; displayName: string } | null;
};

/** One installed agent app, as far as its approval goes. */
export type SurfaceAppApproval = {
  slackAppId: string;
  agent: { id: string; name: string };
  /** The agent's managing team. */
  teamName: string | null;
  /** Null when not known, as on the app's record. */
  botScopes: readonly string[] | null;
  /** As on the app's record. */
  featureSettings: readonly string[];
  /** When someone last talked to the agent; null before anyone has. */
  lastUsedAt: Date | null;
  lastStarted: SurfaceAppApprovalStep | null;
  lastApproved: SurfaceAppApprovalStep | null;
};

/** The approvals of a workspace's agent apps in Slack. */
export interface SurfaceAppApprovalStore {
  /**
   * The workspace's installed agent apps; with `administeredBy`, only those of
   * agents that person administers as a live member, and null when they
   * administer no agent at all.
   */
  listApprovals(
    workspaceId: string,
    administeredBy: string | null,
  ): Promise<SurfaceAppApproval[] | null>;
  /**
   * In one transaction: reads the actor's right again under lock, stores the
   * link's state, marks the app's approval started and writes its
   * `start_slack_app_approval` receipt. Any other outcome writes nothing;
   * `not_created`: the app is no longer one Slack has made.
   */
  startApproval(input: {
    actor: SurfaceAppActor;
    stateHash: Uint8Array;
    state: SurfaceInstallState;
    now: Date;
    /** The scopes the person is asked for, for the receipt. */
    scopes: readonly string[];
  }): Promise<"started" | "not_created" | "actor_inactive" | "outranked">;
}
