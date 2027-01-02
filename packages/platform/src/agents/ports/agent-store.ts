import type {
  Agent,
  AgentCard,
  AgentCharacter,
  AgentDetail,
  AgentRelease,
  AgentStatus,
  AgentSummary,
  AgentVersion,
  BudgetZeroReader,
  CardToolPolicy,
  CountAgentsResponse,
  DockerPolicy,
  ListAgentsQuery,
  MemoryAccess,
  RepositoryConfigStatus,
  SecurityLevel,
  UnreadableRelease,
} from "@werft-ai/contracts";
import type { Principal } from "../../access-control/index.ts";
import type { SessionViewer } from "../../sessions/ports/session-share-store.ts";
import type { ReleaseSpecRecord } from "../release-spec.ts";

/** Who lists agents: they see only the agents they are inside. */
export interface AgentReader {
  userId: string;
}

/** A release as the service builds it; the store stamps the times. */
export type NewAgentRelease = Omit<
  AgentRelease,
  | "created_by"
  | "created_at"
  | "approved_by"
  | "approved_at"
  | "label"
  | "activated_at"
  | "deactivated_at"
> & {
  created_by: string;
  /** What its sessions run, stored beside it (agents/release-spec.ts). */
  spec: ReleaseSpecRecord;
};

// Every write re-checks the acting person's membership under a share lock in
// its own transaction; `actor_inactive` is an offboarding that won that race.
// A change to an existing agent also re-checks, under the agent row's lock,
// the right to make it: `outranked` is a demotion or a managing-team change
// that won it.
type Inactive = { outcome: "actor_inactive" };
type Outranked = { outcome: "outranked" };

/**
 * An agent as the store reads it. `effective_behavior` needs the catalog, so
 * the service adds it.
 */
export type AgentRecord = Omit<AgentDetail, "effective_behavior" | "agent"> & {
  agent: StoredAgent;
};

/** An agent, or the workspace's assistant, which no team manages. */
export type StoredAgent = Omit<
  Agent,
  "managing_team_id" | "managing_team_name"
> & {
  managing_team_id: string | null;
  managing_team_name: string | null;
};

export type CreateAgentResult =
  | { outcome: "created"; detail: AgentRecord }
  | { outcome: "slug_taken" }
  | {
      outcome:
        | "team_not_found"
        | "team_not_allowed"
        /** A budget was given by someone who may set none. */
        | "outranked"
        /** The team has no active member: the agent would have no manager through it. */
        | "team_empty";
    }
  | Inactive;

/**
 * What a behavioral save was judged to be, under the agent's lock.
 * `pending`: the request differs from what the agent runs; it is stored as
 * the draft and waits for its release. `unchanged`: it equals what the agent
 * runs; any draft is cleared.
 */
export type SavedBehavior = {
  status: "pending" | "unchanged";
  versionId: string;
  /** The `behavior_revision` this save took; its release must carry it. */
  behaviorRevision: number;
};

/** What moves whenever what the agent does, or was asked to do, changes. */
export type AgentRevisions = {
  behaviorRevision: number;
  activationRevision: number;
};

export type UpdateAgentResult =
  | { outcome: "updated"; detail: AgentRecord; saved: SavedBehavior | null }
  // The agent moved since what the request was based on.
  | { outcome: "stale" }
  | { outcome: "not_found" }
  | Inactive
  | Outranked;

export type ArchiveAgentResult =
  | { outcome: "archived"; receiptId: string }
  | { outcome: "not_found" }
  | Inactive
  | Outranked;

export type InsertReleaseResult =
  | { outcome: "created" | "exists"; release: AgentRelease }
  | { outcome: "not_found" }
  | { outcome: "github_settings_exist" }
  | Inactive
  | Outranked;

/** Why a release is made, kept on its receipts. */
export type ReleaseReason = "card_saved" | "connection_changed" | "direct";

/**
 * Who asks for an activation. A `save` carries the revision of the save it
 * finishes and clears that save's draft. A `direct` activation is a person's
 * new intent: it takes a new `behavior_revision` and leaves the draft.
 */
export type ActivationIntent =
  | {
      kind: "save";
      behaviorRevision: number;
      draftVersionId: string;
    }
  | { kind: "direct" };

export type ActivateResult =
  | {
      outcome: "activated";
      revision: number;
      previousReleaseId: string | null;
      receiptId: string;
    }
  | { outcome: "unchanged"; revision: number; previousReleaseId: null }
  | { outcome: "conflict"; activeReleaseId: string | null; revision: number }
  // The save was replaced by a newer intent before it could activate.
  | { outcome: "superseded" }
  // The release's stored runtime is none of `runtimeKinds`.
  | { outcome: "runtime_unsupported" }
  | { outcome: "not_found" }
  | Inactive
  | Outranked;

export interface AgentStore {
  /**
   * One page, newest first, of the agents `reader` may read (agent.read),
   * narrowed by `q` and `ids`; a malformed cursor throws
   * InvalidCursorError. `include` is the service's.
   */
  list(
    workspaceId: string,
    query: ListAgentsQuery,
    reader: AgentReader,
  ): Promise<{ items: Agent[]; next_cursor: string | null }>;
  /**
   * The list summary of each agent named whose settings `viewer` may read
   * (agent.settings_read), keyed by id, read for the whole page at once; any
   * other id is left out.
   */
  summaries(
    workspaceId: string,
    agentIds: readonly string[],
    viewer: SessionViewer,
  ): Promise<Map<string, AgentSummary>>;
  /**
   * The active agents `who` could start a session with, as of this read: the
   * store's `agentUsable`, the one the start decision's
   * re-read agrees with, among the agents `who` is inside. A key bound to an
   * agent lists that agent alone. The release's connection and spec checks
   * and the credential bindings are the service's. Oldest `created_at`
   * first (ties by `id`), `size` rows past the one `after` names, each with
   * its own position to pass as a later `after`; a malformed `after` throws
   * InvalidCursorError.
   */
  listUsable(
    workspaceId: string,
    who: {
      userId: string | null;
      keyAgentId: string | null;
    },
    page: { after: string | null; size: number },
  ): Promise<{ agent: Agent; cursor: string }[]>;
  /** What `list` holds for `reader` read to the end, and how many of it they administer. */
  count(
    workspaceId: string,
    reader: AgentReader,
  ): Promise<CountAgentsResponse["counts"]>;
  /**
   * With the newest page of its versions and settings, and the older ones its
   * active settings and its draft are on.
   */
  get(workspaceId: string, agentId: string): Promise<AgentRecord | null>;
  repositoryConfigs?(
    workspaceId: string,
    agentId: string,
    releasePin: unknown,
  ): Promise<RepositoryConfigStatus[]>;
  /**
   * The agent's tool permissions now, as its card says them, without those
   * only its manager is told of unless the reader `manages` it.
   */
  toolPolicy?(of: {
    workspaceId: string;
    agentId: string;
    manages: boolean;
  }): Promise<CardToolPolicy | null>;
  findVersion(
    workspaceId: string,
    agentId: string,
    versionId: string,
  ): Promise<AgentVersion | null>;
  /** `unreadable`: the row is there and this build cannot read it. */
  findRelease(
    workspaceId: string,
    releaseId: string,
  ): Promise<
    AgentRelease | { unreadable: UnreadableRelease; agent_id: string } | null
  >;
  /** The same for one read, dropped with it: many go together. */
  forOneRead?(): Pick<AgentStore, "findRelease">;
  /** The agent's status alone, for a check that must not read its releases. */
  agentStatus(
    workspaceId: string,
    agentId: string,
  ): Promise<AgentStatus | null>;
  /**
   * What `userId` is to an agent with no budget and whom to ask for one; null
   * when they are no live member of the workspace.
   */
  budgetZeroReader(
    workspaceId: string,
    agentId: string,
    userId: string,
  ): Promise<BudgetZeroReader | null>;
  /**
   * Whether a release of the agent made after this one has ever been
   * activated: going back to this one is then a rollback.
   */
  releaseSuperseded(
    workspaceId: string,
    agentId: string,
    releaseId: string,
  ): Promise<boolean>;
  /** The agent, version 1 and their receipt in one transaction. */
  create(input: {
    principal: Principal;
    workspaceId: string;
    slug: string;
    name: string;
    description?: string;
    /** Left out, the store gives one the workspace's agents use least. */
    character?: AgentCharacter;
    /**
     * Who manages agent managers names any live team; anyone else only a team
     * they are in, re-read under share locks.
     */
    managingTeam: { id: string };
    /** Left out, the agent starts at 0. Who manages budgets alone may set one. */
    monthlyBudget?: { costUsd: number };
    /**
     * Left out, it reads and writes, even above the workspace's ceiling: a
     * turn takes the lower of the two.
     */
    memoryAccess?: MemoryAccess;
    card: AgentCard;
    contentSha256: string;
    /** As `update` takes it. */
    toolPolicy?: CardToolPolicy;
    createdBy: string;
  }): Promise<CreateAgentResult>;
  /**
   * Renames, describes and/or adds a version. A card whose hash matches an
   * existing version of the agent adds nothing.
   */
  update(input: {
    principal: Principal;
    workspaceId: string;
    agentId: string;
    name?: string;
    /** `null` clears it. */
    description?: string | null;
    character?: AgentCharacter;
    packagesEnabled?: boolean;
    /** Row only, like `packagesEnabled`: no release, no revision. */
    securityLevel?: SecurityLevel;
    /**
     * With `securityLevel`: called with the level of the locked row before
     * any write, and throws to refuse the whole save.
     */
    checkSecurityLevel?: (current: SecurityLevel) => void;
    /** Row only, like `packagesEnabled`: no release, no revision. */
    dockerPolicy?: DockerPolicy;
    /** Row only, like `packagesEnabled`: no release, no revision. */
    agentAccountPublicChannels?: boolean;
    /**
     * The agent's own, so no version or revision: what it sets is saved as
     * the tools' own screens save it. One it may not hold throws, and refuses
     * the whole save.
     */
    toolPolicy?: CardToolPolicy;
    card?: { card: AgentCard; contentSha256: string };
    /**
     * Makes the save a change of behavior (needs `card`): it takes a
     * `behavior_revision` and is judged against the active release.
     */
    behavior?: { connectionId: string };
    /**
     * The agent as whoever asked saw it, or as what the request left out was
     * read from it: `stale`, with nothing written, when it has moved since.
     */
    basedOn?: AgentRevisions;
    updatedBy: string;
  }): Promise<UpdateAgentResult>;
  /**
   * Deletes the agent: the row is kept as `archived` with who deleted it, and
   * every read treats it as missing. Its identities, surface bindings and
   * agent keys are revoked, its extension attachments removed, and a
   * `delete_agent` receipt written in the same transaction. A deleted agent
   * is `not_found`.
   */
  archive(input: {
    principal: Principal;
    workspaceId: string;
    agentId: string;
    deletedBy: string;
  }): Promise<ArchiveAgentResult>;
  /**
   * Writes `failure` on the agent's draft, only while the agent's
   * `behavior_revision` and draft are the save's own. False: a newer save
   * took over and nothing was written.
   */
  recordDraftFailure(input: {
    workspaceId: string;
    agentId: string;
    behaviorRevision: number;
    draftVersionId: string;
    failure: string;
  }): Promise<boolean>;
  /**
   * Whether the agent's `behavior_revision` and draft are still the save's
   * own, read under the agent row's lock as activation judges a save. False:
   * a newer save took over.
   */
  holdsSave(input: {
    workspaceId: string;
    agentId: string;
    behaviorRevision: number;
    draftVersionId: string;
  }): Promise<boolean>;
  /**
   * Inserts the release, a `release_created` event and a receipt in one
   * transaction, or returns the row already stored under that id.
   * `not_found` when the version is not the agent's.
   */
  insertRelease(input: {
    principal: Principal;
    workspaceId: string;
    release: NewAgentRelease;
    /**
     * What the release keeps was read while the agent had no GitHub settings
     * row: `github_settings_exist` instead of a release when it has one now,
     * judged under the lock.
     */
    refuseGitHubWhenSettings?: boolean;
    reason?: ReleaseReason;
  }): Promise<InsertReleaseResult>;
  /** Whether the agent has an `agent_github_settings` row. */
  hasGitHubSettings(agentId: string): Promise<boolean>;
  /**
   * `UPDATE agents … WHERE activation_revision = expected`, the release's
   * first approval, an `activated` event and a receipt in one transaction.
   */
  activate(input: {
    principal: Principal;
    workspaceId: string;
    agentId: string;
    releaseId: string;
    expectedRevision: number;
    approvedBy: string;
    intent?: ActivationIntent;
    reason?: ReleaseReason;
    /**
     * The runtime kinds this build installs: a release whose stored
     * runtime is none of them is not activated, judged under the agent's
     * lock. Absent, any is.
     */
    runtimeKinds?: readonly string[];
  }): Promise<ActivateResult>;
}
