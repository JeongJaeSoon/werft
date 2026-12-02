import type {
  SkillAutoApprovalReason,
  SkillCheckFinding,
  SkillGitAccess,
  SkillSyncResult,
  SkillSyncTriggerKind,
} from "@werft-ai/contracts";

/** What started a check of a GitHub skill. */
export type SkillSyncTrigger = {
  kind: SkillSyncTriggerKind;
  /** `X-GitHub-Delivery` of a webhook; null for the other kinds. */
  deliveryId: string | null;
  /** The person who registered, pressed "지금 확인", resumed or turned auto-approve on. */
  userId: string | null;
};

export type SkillSyncIssue = { path: string; code: string; message: string };

export type SkillSyncCheck = {
  at: Date;
  trigger: SkillSyncTrigger;
  commit: string | null;
  result: SkillSyncResult;
  versionId: string | null;
  issues: SkillSyncIssue[];
  /** How auto-approve judged the version; null when it did not. */
  autoApproval: SkillAutoApproval | null;
};

export type SkillAutoApproval = {
  result: "approved" | "pending";
  reason: SkillAutoApprovalReason | null;
  /** The fixed-rule checks the version failed; empty when none. */
  checks: SkillCheckFinding[];
};

/** Where a GitHub version was read, kept on the version. */
export type SkillGitLocation = {
  repositoryId: number;
  path: string;
  ref: string;
  commit: string;
};

export type SkillGitSource = {
  workspaceId: string;
  name: string;
  /** The author App connection that reads it; once removed, checks fail. */
  connectionId: string;
  installationId: number;
  /** `public`: the App is not installed there; `installationId` is another of its installations. */
  access: SkillGitAccess;
  repositoryId: number;
  /** `owner/name` when it was registered. */
  repository: string;
  path: string;
  ref: string;
  /**
   * The registered repository the skill was switched on in. Its versions
   * come only from that repository's checks.
   */
  repositorySourceId: string;
  lastCheck: SkillSyncCheck | null;
};

/** The GitHub skills of a workspace: each one a registered repository's directory. */
export interface SkillGitSourceStore {
  list(workspaceId: string): Promise<SkillGitSource[]>;
}
