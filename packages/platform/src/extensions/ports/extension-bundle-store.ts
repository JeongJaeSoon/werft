import type { SkillAvailability, UsingAgent } from "@werft-ai/contracts";
import type { Principal } from "../../access-control/index.ts";
import {
  refusals,
  type UnrecordedAllow,
} from "../../access-control/ports/decision-log.ts";
import type { Seen } from "../../list-change.ts";
import type { BundleManifest } from "../bundles/bundle-validator.ts";
import type { ExtensionMode } from "../bundles/resolve.ts";
import type {
  SkillGitLocation,
  SkillSyncTrigger,
} from "./skill-git-source-store.ts";
import type {
  SkillGateFindingRecord,
  SkillRepositoryTrigger,
} from "./skill-repository-store.ts";

/**
 * What a version of a registered repository's skill is written waiting on:
 * the switch offers this skill and the gate passed these bytes. The write
 * re-reads all of it under the skill's name lock and writes nothing when any
 * of it changed since the check read it: the repository removed, restored or
 * pointed at another ref (its generation), its check taken over (the lease),
 * the switch turned off or on again (the grant). A manager's approval is
 * what makes the version current.
 */
export type RepositoryApprovalInput = {
  skillRepositoryId: string;
  /** The listed directory (`skill_repository_skills` row). */
  skillId: string;
  generation: number;
  leaseToken: string;
  grantId: string;
  /** What started the repository's check; kept with the skill's last check. */
  trigger: SkillRepositoryTrigger;
  /** The directory's git tree at the commit, recorded as passed with the version. */
  treeSha: string;
  /**
   * The gate's pass of this content against `baselineId`, the approved
   * version before it when the gate ran (null: none). Null when the gate did
   * not run, because the content already is a version it need not judge
   * again (`repositoryVersionUsable`, rejected or archived).
   */
  gate: {
    baselineId: string | null;
    warnings: SkillGateFindingRecord[];
    notices: SkillGateFindingRecord[];
  } | null;
};

/**
 * A GitHub version: one of a registered repository's skill, which that
 * repository's check writes waiting for a manager, or not at all.
 */
export type GitVersionInput = {
  location: SkillGitLocation;
  trigger: SkillSyncTrigger;
  checkedAt: Date;
  repository: RepositoryApprovalInput;
};

/**
 * The gate's pass a registered repository's version was written waiting on,
 * kept with it: an approval checks it against the repository and the
 * version before it now, and the approval screen shows what it found.
 */
export type RepositoryGateRecord = {
  digest: string;
  /** The approved version before it the gate measured from; null: none. */
  baselineId: string | null;
  generation: number;
  grantId: string;
  treeSha: string;
  commit: string;
  at: Date;
  warnings: SkillGateFindingRecord[];
  /** What changed from the baseline, and the gate's notices. */
  notices: SkillGateFindingRecord[];
};

export const EXTENSION_BUNDLE_REVIEWS = [
  "pending",
  "approved",
  "rejected",
  // Closed while awaiting review: a newer version was approved or made current.
  "superseded",
] as const;
export type ExtensionBundleReview = (typeof EXTENSION_BUNDLE_REVIEWS)[number];

export const EXTENSION_BUNDLE_SOURCES = ["upload", "github"] as const;
export type ExtensionBundleSource = (typeof EXTENSION_BUNDLE_SOURCES)[number];

/**
 * One registration of a bundle. The digest names the content; everything else
 * here (label, source, who registered it, its review) is bookkeeping that can
 * change without changing the digest.
 */
export type ExtensionBundle = {
  id: string;
  workspaceId: string;
  /** The plugin slug the validator checked; it is also in plugin.json. */
  name: string;
  digest: string;
  label: string;
  source: ExtensionBundleSource;
  sizeBytes: number;
  manifest: BundleManifest;
  review: ExtensionBundleReview;
  /** Null on a version the Git sync made. */
  registeredBy: string | null;
  /** Where a GitHub version was read and what started the check. */
  git: (SkillGitLocation & { trigger: SkillSyncTrigger }) | null;
  registeredAt: Date;
  reviewedBy: string | null;
  reviewedAt: Date | null;
  /**
   * The registration order of a skill's name (1, 2, …). Null on a bundle
   * from before skills: it keeps its slug and no new version joins it.
   */
  version: number | null;
  /** Set once the version is archived: nothing may attach it again. */
  archivedAt: Date | null;
  /** The skill's current version, which following attachments resolve to. */
  current: boolean;
  /** A registered repository's version: the gate's pass it was written on. */
  gate: RepositoryGateRecord | null;
  /** Approved by a gate alone, before a manager's approval was asked. */
  gateAutoApproved: boolean;
};

export type RegisterExtensionBundleResult =
  | { outcome: "registered"; bundle: ExtensionBundle; receiptId: string }
  /** The same content was registered before: nothing changes, no receipt. */
  | { outcome: "already_registered"; bundle: ExtensionBundle }
  /** A bundle from before skills holds the name as its slug. */
  | { outcome: "actor_inactive" | "outranked" | "name_taken" }
  /**
   * The name is a GitHub skill's (a registered repository's skill, or the
   * name the engine calls one by), or the content is another name's version.
   */
  | { outcome: "source_mismatch" }
  /**
   * An upload of a name whose GitHub skill registered by path was removed:
   * its versions stay archived and the name is not taken again.
   */
  | { outcome: "name_retired" }
  /** The repository check's lease another check took over. */
  | { outcome: "lease_lost" }
  /**
   * A repository skill's version whose repository or switch is no longer
   * what its check read (`RepositoryApprovalInput`): nothing is written.
   */
  | { outcome: "stale" }
  /**
   * A repository skill whose name another skill of the workspace holds:
   * nothing is written but the switch, which is turned off.
   */
  | { outcome: "name_conflict" }
  /**
   * A repository skill's content that is a version an owner rejected or
   * archived: it stays out, whatever the gate says.
   */
  | { outcome: "withheld"; bundle: ExtensionBundle }
  /**
   * A repository skill's version whose approved version before it is not the
   * one the gate compared it with: nothing is written, the next check judges
   * it again.
   */
  | { outcome: "baseline_changed" };

export type ReviewExtensionBundleResult =
  | {
      outcome: "reviewed";
      bundle: ExtensionBundle;
      receiptId: string;
      /** The one manager of the workspace reviewed what they registered. */
      selfReview: boolean;
    }
  | { outcome: "unchanged"; bundle: ExtensionBundle }
  | { outcome: "not_found" | "actor_inactive" | "outranked" }
  /** The registrant, while another manager could review it. */
  | { outcome: "self_review" | "archived" }
  /**
   * An approval of a registered repository's version that does not hold
   * now: the approved version before it is not the one its gate measured
   * from (`baseline_changed`; the next check judges it again), it is not
   * the one version waiting (`not_latest`), the repository or the switch
   * moved since the gate passed it (`repository_changed`), or GitHub no
   * longer answers for the repository (`repository_unreadable`).
   */
  | {
      outcome:
        | "baseline_changed"
        | "not_latest"
        | "repository_changed"
        | "repository_unreadable";
    };

export const reviewRefusal = refusals<ReviewExtensionBundleResult["outcome"]>({
  actor_inactive: "role",
  outranked: "role",
  self_review: "self_review",
});

export type RevertSkillResult =
  | {
      outcome: "reverted";
      from: ExtensionBundle;
      to: ExtensionBundle;
      receiptId: string;
    }
  | { outcome: "not_found" | "actor_inactive" | "outranked" }
  /** The version asked for is not approved, or is archived. */
  | { outcome: "not_approved" | "archived" }
  /** The current version is not the one the sender read, or already is the one asked for. */
  | { outcome: "moved" }
  /** A registered repository's skill follows its repository; the next check would undo the step. */
  | { outcome: "repository_skill" };

export type AttachmentReceiptResult =
  | { outcome: "recorded"; receiptId: string }
  | { outcome: "bundle_not_found" | "agent_not_found" | "actor_inactive" }
  | { outcome: "outranked" }
  /** Only an approved version is offered, and never an archived one. */
  | { outcome: "not_approved" | "archived" }
  /** A detach with nothing of that version attached there: no receipt. */
  | { outcome: "not_attached" }
  /**
   * A skill of a registered repository whose switch is off or whose
   * repository is removed; only forbidding it is recorded.
   */
  | { outcome: "unavailable"; availability: Exclude<SkillAvailability, "ok"> }
  /** A skill of a registered repository is attached to an agent only. */
  | { outcome: "repository_skill_workspace" };

export type ArchiveExtensionBundleResult =
  | { outcome: "archived"; bundle: ExtensionBundle; receiptId: string }
  | { outcome: "unchanged"; bundle: ExtensionBundle }
  | { outcome: "not_found" | "actor_inactive" | "outranked" | "self_review" }
  /**
   * A scope still attaches it or follows it as the current version, or a
   * live session runs it.
   */
  | { outcome: "attached" | "current" }
  | { outcome: "in_use"; sessions: number };

export const archiveRefusal = refusals<ArchiveExtensionBundleResult["outcome"]>(
  {
    actor_inactive: "role",
    outranked: "role",
    self_review: "self_review",
  },
);

/** An agent that attaches a skill; the version is null when it follows. */
export type SkillAgent = UsingAgent & { pinnedVersionId: string | null };

/**
 * Stored bundles, one workspace's at a time. A bundle row is only ever written
 * for content the validator rebuilt; the files themselves are in the object
 * store under the digest.
 */
export interface ExtensionBundleStore {
  find(workspaceId: string, id: string): Promise<ExtensionBundle | null>;
  findByDigest(
    workspaceId: string,
    digest: string,
  ): Promise<ExtensionBundle | null>;
  list(workspaceId: string): Promise<ExtensionBundle[]>;
  /**
   * Whether the principal may manage bundles here. A fast refusal before an
   * object is written; every write below still checks again under its lock.
   */
  mayManage(input: {
    workspaceId: string;
    principal: Principal;
  }): Promise<"ok" | "actor_inactive" | "outranked">;
  /**
   * A failed `register_extension` or `approve_extension` receipt for what
   * the gate refused of an upload or of its approval: the rules and the files
   * they matched, never a value. Nothing else is written.
   */
  recordRefusal(input: {
    receiptId: string;
    workspaceId: string;
    operation: "register_extension" | "approve_extension";
    name: string;
    /** The waiting version an approval was for; null for an upload. */
    bundleId: string | null;
    blocks: readonly { rule: string; paths: readonly string[] }[];
    principal: Principal;
  }): Promise<void>;
  /**
   * Inserts the row and its `register_extension` receipt in one transaction.
   * A second registration of the same digest in the workspace leaves the
   * first row as it is, whatever label or source it brings. With `skill`,
   * the row takes the next version of its name, and a name a bundle from
   * before skills holds is refused.
   */
  register(input: {
    skill?: boolean;
    git?: GitVersionInput;
    id: string;
    receiptId: string;
    workspaceId: string;
    name: string;
    digest: string;
    label: string;
    source: ExtensionBundleSource;
    sizeBytes: number;
    manifest: BundleManifest;
    principal: Principal;
  }): Promise<RegisterExtensionBundleResult>;
  /**
   * Sets the review state and writes the `approve_extension` receipt. The
   * registrant may review their own version only while no other member holds
   * a manager role; the receipt says so. A registered repository's version is
   * approved by any manager, once, and only while its gate's pass holds: it
   * becomes the current version.
   */
  review(input: {
    receiptId: string;
    workspaceId: string;
    bundleId: string;
    review: "approved" | "rejected";
    /** When the check the approver saw ran: a later one refuses the approval. */
    checkedAt?: string;
    principal: Principal;
    /** Kept with the outcome as the request's one decision. */
    decision?: UnrecordedAllow;
  }): Promise<ReviewExtensionBundleResult>;
  /** Keeps the allow of a request that ended before its write was asked for. */
  keepDecision(decision: UnrecordedAllow): Promise<void>;
  /**
   * Makes an approved, not archived version the skill's current one, in the
   * place of `seenBundleId`. Writes `revert_extension`.
   */
  revert(input: {
    receiptId: string;
    workspaceId: string;
    name: string;
    bundleId: string;
    /** The current version as the sender read it. */
    seenBundleId: string;
    principal: Principal;
  }): Promise<RevertSkillResult>;
  /**
   * Offers a bundle version to a workspace or to one agent (or takes it
   * back) and writes the `attach_extension` or `detach_extension` receipt in
   * the same transaction. A scope holds one version per bundle name:
   * attaching another version of a name replaces the earlier row.
   * `scope` defaults to `agent`, which needs `agentId`; a `workspace`
   * attachment names no agent. `mode` defaults to `optional`. On an agent,
   * the agent's own managers pass too. With `follow`, the row names the skill
   * `bundleId` belongs to and follows its current version (never
   * `forbidden`); a detach then takes back the following row.
   */
  recordAttachment(input: {
    receiptId: string;
    workspaceId: string;
    bundleId: string;
    follow?: boolean;
    scope?: "agent" | "workspace";
    agentId?: string;
    mode?: ExtensionMode;
    kind: "attach" | "detach";
    principal: Principal;
    /**
     * Of an attach: the row it replaces, as its sender read it. An attach on
     * another is refused (`requireSeen`), but one that does not say may fill
     * an empty place. Left out, nothing is compared.
     */
    seen?: Seen<AttachedVersion | null>;
  }): Promise<AttachmentReceiptResult>;
  /**
   * Marks a version archived and writes the `archive_extension` receipt. A
   * version a scope attaches or a session that has not ended runs is
   * refused; the object stays for the checkpoints that name its digest.
   */
  archive(input: {
    receiptId: string;
    workspaceId: string;
    bundleId: string;
    principal: Principal;
    /** Kept with the outcome as the request's one decision. */
    decision?: UnrecordedAllow;
  }): Promise<ArchiveExtensionBundleResult>;
  /**
   * The bundles the workspace offers, and with `agentId` those its agent
   * offers, each with the version it names; a following row with the
   * skill's current version, or null while it has none.
   */
  listAttachments(input: {
    workspaceId: string;
    agentId?: string;
  }): Promise<ExtensionAttachment[]>;
  /**
   * The skills of the workspace's registered repositories, by name, and
   * whether a new session takes each. A name absent is no repository's skill.
   */
  repositorySkills(
    workspaceId: string,
  ): Promise<Map<string, SkillAvailability>>;
  /**
   * By skill name, the agents that attach it themselves and whose names
   * `userId` may see.
   */
  agentsUsing(
    workspaceId: string,
    userId: string,
  ): Promise<ReadonlyMap<string, SkillAgent[]>>;
}

/** What one row attaches; `bundleId` null for one that follows. */
export type AttachedVersion = {
  bundleId: string | null;
  follows: boolean;
  mode: ExtensionMode;
};

export type ExtensionAttachment = {
  scope: "workspace" | "agent";
  mode: ExtensionMode;
  name: string;
  follows: boolean;
  bundle: ExtensionBundle | null;
  availability: SkillAvailability;
  /** The name is a registered repository's skill. */
  ofRepository: boolean;
  /** A pin made before owners approved repository versions (`repositoryVersionUsable`). */
  pinnedBeforeApproval: boolean;
};
