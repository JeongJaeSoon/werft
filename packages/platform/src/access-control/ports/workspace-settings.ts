import type {
  ChannelReadingSetting,
  SharedChannelsSetting,
  WebSearchDomains,
} from "@werft-ai/contracts";
import type { EmergencyStopCounts } from "../../surface/ports/surface-binding-store.ts";
import type { Principal } from "../policy.ts";

type WorkspaceStopInput = {
  workspaceId: string;
  actorUserId: string;
  reason: string;
  principal: Principal;
};

export type EmergencyStopWorkspaceResult =
  | { outcome: "stopped"; receiptId: string; stopped: EmergencyStopCounts }
  | { outcome: "already_stopped" }
  /** No such workspace, or the actor no longer manages it at the write. */
  | { outcome: "not_found" };

export type ReenableWorkspaceResult =
  /** receiptId is null when the workspace was not stopped: nothing was written. */
  { outcome: "reenabled"; receiptId: string | null } | { outcome: "not_found" };

export interface WorkspaceEmergencyStopStore {
  /**
   * In one transaction, with the acting person's role read again: the
   * workspace's `kill_switch` setting goes on, each of its open sessions is
   * stopped as an agent's emergency stop stops its own, the approvals and
   * questions they wait on are cancelled for good, its conversation turns
   * end, its unsent posts are cancelled, and an `emergency_stop_workspace`
   * receipt is written. While it is on the workspace starts no session,
   * takes no input and gets no answer from the egress authorizer.
   */
  stop(input: WorkspaceStopInput): Promise<EmergencyStopWorkspaceResult>;
  /**
   * The setting goes off, with a `reenable_workspace` receipt naming the
   * receipt of the stop it ended. Sessions the stop paused stay paused until
   * a person resumes them.
   */
  reenable(input: WorkspaceStopInput): Promise<ReenableWorkspaceResult>;
}

export interface AuditChatTextSettingStore {
  /**
   * Saves the setting with its `set_audit_slack_text` receipt and returns
   * the receipt's id. Null when the workspace does not exist or
   * `actorUserId` is no longer its primary owner when the write commits.
   */
  setAuditSlackTextHidden(input: {
    workspaceId: string;
    actorUserId: string;
    principal: Principal;
    hidden: boolean;
  }): Promise<string | null>;
}

export interface WebFetchPreflightSettingStore {
  /**
   * Saves the setting with its `set_web_fetch_preflight` receipt and returns
   * the receipt's id. Null when the workspace does not exist or
   * `actorUserId` is no longer an active owner of it when the write
   * commits.
   */
  setWebFetchPreflight(input: {
    workspaceId: string;
    actorUserId: string;
    principal: Principal;
    enabled: boolean;
  }): Promise<string | null>;
}

export interface WebSearchSettingStore {
  /**
   * Saves the switch and the domain list with their `set_web_search`
   * receipt and returns the receipt's id. Null when the workspace does not
   * exist or `actorUserId` is no longer an active owner of it when the write
   * commits.
   */
  setWebSearch(input: {
    workspaceId: string;
    actorUserId: string;
    principal: Principal;
    enabled: boolean;
    domains: WebSearchDomains | null;
  }): Promise<string | null>;
}

export interface PublicWebReadSettingStore {
  /**
   * Saves the workspace's public web read switch with its
   * `set_public_web_read` receipt and returns the receipt's id. Null when the
   * workspace does not exist or `actorUserId` is no longer an active owner of
   * it when the write commits.
   */
  setPublicWebRead(input: {
    workspaceId: string;
    actorUserId: string;
    principal: Principal;
    enabled: boolean;
  }): Promise<string | null>;
}

export interface NewAgentPackagesSettingStore {
  /**
   * Saves whether the workspace's new agents start with the public package
   * registries on, with its `set_new_agent_packages` receipt, and returns the
   * receipt's id. Null when the workspace does not exist or `actorUserId` is
   * no longer an active owner of it when the write commits.
   */
  setNewAgentPackages(input: {
    workspaceId: string;
    actorUserId: string;
    principal: Principal;
    enabled: boolean;
  }): Promise<string | null>;
}

export interface GitHubSetupSkipSettingStore {
  /**
   * Saves whether the workspace's first steps leave GitHub out, with its
   * `set_github_setup_skipped` receipt, and returns the receipt's id. Null
   * when the workspace does not exist or `actorUserId` is no longer an active
   * owner of it when the write commits.
   */
  setGitHubSetupSkipped(input: {
    workspaceId: string;
    actorUserId: string;
    principal: Principal;
    skipped: boolean;
  }): Promise<string | null>;
}

export interface ChannelReadingSettingStore {
  /**
   * Saves how the workspace's agents read Slack channels with its
   * `set_channel_reading` receipt and returns the receipt's id. Null when the
   * workspace does not exist or `actorUserId` is no longer an active owner of
   * it when the write commits.
   */
  setChannelReading(input: {
    workspaceId: string;
    actorUserId: string;
    principal: Principal;
    setting: ChannelReadingSetting;
  }): Promise<string | null>;
}

export interface SharedChannelsSettingStore {
  /**
   * Saves what the workspace's agents may do in Slack channels shared with
   * another organization with its `set_shared_channels` receipt and returns the
   * receipt's id. Null when the workspace does not exist or `actorUserId` is no
   * longer an active owner of it when the write commits.
   */
  setSharedChannels(input: {
    workspaceId: string;
    actorUserId: string;
    principal: Principal;
    setting: SharedChannelsSetting;
  }): Promise<string | null>;
}

export interface PersonalMcpReviewSettingStore {
  /** Off unless a `true` is stored, and for a workspace that does not exist. */
  reviewAll(workspaceId: string): Promise<boolean>;
  /**
   * Saves the setting with its `set_personal_mcp_review_all` receipt and
   * returns the receipt's id. Null when the workspace does not exist or
   * `actorUserId` is no longer an active owner of it when the write commits.
   */
  setReviewAll(input: {
    workspaceId: string;
    actorUserId: string;
    principal: Principal;
    enabled: boolean;
  }): Promise<string | null>;
}

export type RenameWorkspaceResult =
  /** receiptId is null when the workspace already had the name. */
  | { outcome: "renamed"; receiptId: string | null }
  /** The name is no longer `expectedName`; nothing was written. */
  | { outcome: "stale" }
  /** No such workspace, or the actor no longer manages it at the write. */
  | { outcome: "not_found" };

export interface WorkspaceNameStore {
  /**
   * Changes the name, never the slug or the id, together with its
   * `rename_workspace` receipt. Renames of one workspace take turns, so each
   * receipt's name before is the one the previous rename left.
   */
  rename(input: {
    workspaceId: string;
    actorUserId: string;
    principal: Principal;
    name: string;
    expectedName: string;
  }): Promise<RenameWorkspaceResult>;
}

export interface SlackGuestSettingStore {
  /**
   * False when the workspace does not exist or `actorUserId` is no longer an
   * active owner of it when the write commits. Off is not written where the
   * setting was never set: that it was is what says guests were once let in.
   */
  setSlackGuestEnabled(input: {
    workspaceId: string;
    actorUserId: string;
    enabled: boolean;
  }): Promise<boolean>;
}
