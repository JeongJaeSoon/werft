import type {
  Agent,
  AgentOwnConnections,
  ManagingTeamChangePreview,
  ManagingTeamKeep,
  ManagingTeamReview,
  ManagingTeamReviewPart,
} from "@werft-ai/contracts";
import type { Doors } from "../channel-doors.ts";
import type { TeamActor } from "./team-store.ts";

/**
 * What a change of managing team cut and stopped, as it is kept. `null` for a
 * change made before any of it was: that one cut nothing, API keys included.
 */
export type AgentTeamChangeRecord = {
  cut: AgentOwnConnections;
  removed_admins: { user_ids: string[]; team_ids: string[] };
  revoked_api_key_count: number;
  cancelled_request_count: number;
};

/**
 * `team_not_found`: no live team by that id (for a manager).
 * `team_not_allowed`: anyone else naming a team they are not in.
 */
type ManagingTeamRefusal = {
  outcome:
    | "not_found"
    | "team_not_found"
    | "team_not_allowed"
    | "actor_inactive";
};

/**
 * `team_empty`: nobody active manages the team, so the agent would have no
 * manager through it.
 */
export type SetManagingTeamResult =
  | { outcome: "set" | "unchanged"; agent: Agent }
  | { outcome: "team_empty"; agentIds: string[] }
  /** What the change cuts is no longer what whoever asked was shown. */
  | { outcome: "preview_changed" }
  | ManagingTeamRefusal;

export type PreviewManagingTeamResult =
  | { outcome: "preview"; preview: ManagingTeamChangePreview }
  /** The team has the agent already: there is no change to show. */
  | { outcome: "unchanged" }
  | { outcome: "team_empty"; agentIds: string[] }
  | ManagingTeamRefusal;

export interface ManagingTeamStore {
  /**
   * Never to null: a managing team is replaced, not cleared. What `keep` does
   * not name is cut in the same transaction (`ManagingTeamKeep`). Nothing is
   * written when `expectedRevision` is not the preview's now, or when `keep`
   * comes without one and leaves out something the agent has.
   */
  set(input: {
    actor: TeamActor;
    receiptId: string;
    agentId: string;
    teamId: string;
    /** Naming no list is cutting all there is by then, whatever that is. */
    keep: ManagingTeamKeep;
    expectedRevision?: string | undefined;
  }): Promise<SetManagingTeamResult>;
  /** What a change to `teamId` would do now, judged as `set` judges it. */
  preview(input: {
    actor: TeamActor;
    agentId: string;
    teamId: string;
    /** What of the agent's conversations the actor sees now; absent, none. */
    sees?: Pick<Doors, "guest"> & {
      agentIds: readonly string[];
      privateChannels: readonly string[];
    };
  }): Promise<PreviewManagingTeamResult>;
  /**
   * The agent's last change of managing team; null when it had none. A
   * `guest` is told of no routine kept from them.
   */
  review(
    workspaceId: string,
    agentId: string,
    guest?: boolean,
  ): Promise<ManagingTeamReview | null>;
  /**
   * Marks a part of the change made at `changedAt` as gone through; one that
   * a later change replaced is left as it is. `api_keys` is someone saying
   * that the keys stay, with its receipt.
   */
  markReviewed(input: {
    actor: TeamActor;
    agentId: string;
    part: ManagingTeamReviewPart;
    changedAt: string;
    guest?: boolean;
  }): Promise<
    | { outcome: "reviewed"; review: ManagingTeamReview | null }
    | { outcome: "not_found" | "actor_inactive" }
  >;
}
