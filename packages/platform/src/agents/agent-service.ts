import type {
  CountAgentsResponse,
  CreateAgentReleaseRequest,
  CreateAgentReleaseResponse,
  CreateAgentRequest,
  DeleteAgentResponse,
  ListAgentsQuery,
  ListAgentsResponse,
  ListConnectionOptionsResponse,
  ReleaseInstructions,
  UpdateAgentRequest,
} from "@werft-ai/contracts";
import {
  type ActivateAgentRequest,
  type ActivateAgentResponse,
  type ActivationCredentialUnboundDetails,
  type Agent,
  type AgentCard,
  type AgentDetail,
  type AgentGitHub,
  type AgentRelease,
  type AgentVersion,
  agentActivationOf,
  agentsMdWarnings,
  type BehaviorValues,
  GITHUB_CEILING_NONE,
  type GitHubRefusal,
  githubFeaturesOverCeiling,
  type ListUsableAgentsQuery,
  type ListUsableAgentsResponse,
  RETIRED_CATALOG_MCP_MESSAGE,
  type RepositoryCeiling,
  RUNTIME_KIND_VALUES,
  releaseModel,
  type SaveAgentResponse,
  type SaveRelease,
  type SecurityLevel,
  storedAgentGitHubSchema,
  TEAM_LIST_LIMIT,
  type UnreadableRelease,
  type UsableAgent,
} from "@werft-ai/contracts";
import {
  ACTOR_INACTIVE,
  type AuthorizationPolicy,
  type Caller,
  MANAGEMENT_ROLES,
  MANAGING_TEAM_EMPTIED,
  NOT_FOUND,
  OUTRANKED,
  type Principal,
  receiptActorOf,
  requirePermitted,
  SessionServiceError,
  TEAM_HOLDING,
  TEAM_NOT_ALLOWED,
  TEAM_NOT_FOUND,
} from "../access-control/index.ts";
import type { WorkspaceKeyStore } from "../access-control/ports/api-key-store.ts";
import type { CredentialBindingStore } from "../access-control/ports/credential-binding-store.ts";
import {
  connectionModels,
  connectionOf,
  repositoryInCeiling,
  type SessionCatalog,
  type SessionCatalogView,
  storedRuntimeRuns,
} from "../catalog/index.ts";
import {
  checkAgentExtensions,
  type ExtensionRefusal,
  type SessionExtensionsDeps,
} from "../extensions/index.ts";
import type { GitHubSettingsStore } from "../github/ports/github-settings.ts";
import {
  pendingField,
  type SessionFleetReader,
  viewerFor,
  withFleet,
} from "../sessions/index.ts";
import type { AgentWelcomable } from "../surface/ports/agent-welcomable.ts";
import type {
  ActivationIntent,
  AgentReader,
  AgentRecord,
  AgentStore,
  ReleaseReason,
} from "./ports/agent-store.ts";
import {
  assertReleaseIdentity,
  cardContentSha256,
  deriveReleaseId,
  type ReleaseRun,
  resolveReleaseContent,
} from "./release-ids.ts";
import {
  type ReleaseInstructionsSource,
  snapshotReleaseInstructions,
} from "./release-instructions.ts";
import { type InstalledRuntimes, releaseRunOf } from "./release-run.ts";
import { buildSpecSource, releaseSpecRecord } from "./release-spec.ts";
import {
  assertLevelAvailable,
  type InstalledLevels,
  securityLevelFields,
} from "./security-level.ts";

/**
 * The release a session pins, refused when its connection no longer runs its
 * model here. Reads no credential value.
 */
export async function resolveAgentRelease(
  deps: {
    store: Pick<AgentStore, "findRelease">;
    catalog: Pick<SessionCatalogView, "connections">;
  },
  workspaceId: string,
  releaseId: string,
  /** The agent the caller acts on: another agent's row answers as missing. */
  agentId?: string,
): Promise<AgentRelease> {
  const found = await deps.store.findRelease(workspaceId, releaseId);
  if (!found) throw NOT_FOUND();
  // Before any check that names what the release runs, its connection above
  // all: another agent's release says nothing of itself.
  if (agentId !== undefined && found.agent_id !== agentId.toLowerCase()) {
    throw NOT_FOUND();
  }
  if ("unreadable" in found) throw releaseUnreadable(found.unreadable);
  const release = found;
  assertReleaseIdentity(release);
  const connectionId = release.connection_id;
  const connection = connectionOf(deps.catalog, connectionId);
  if (!connection) {
    // A Codex release's connection kind is gone with the engine, so the host
    // never lists it; say why instead of blaming the settings alone.
    const ranCodex =
      (release.runtime_config_snapshot.runtime as { kind?: unknown } | null)
        ?.kind === "codex_app_server";
    throw new SessionServiceError(
      "RELEASE_SPEC_UNAVAILABLE",
      `Connection ${connectionId} of this release is disabled or not in this host's settings${ranCodex ? " (it ran the Codex engine, which has been removed)" : ""}; release the version again on an enabled connection`,
      undefined,
      { reason_code: "connection_missing", connection_id: connectionId },
    );
  }
  if (
    !storedRuntimeRuns(release.runtime_config_snapshot, RUNTIME_KIND_VALUES)
  ) {
    throw removedRuntime(connectionId);
  }
  const model = releaseModel(release);
  if (model !== undefined && !connectionModels(connection).includes(model)) {
    throw new SessionServiceError(
      "RELEASE_SPEC_UNAVAILABLE",
      `Model ${model} of this release was taken off the model list of connection ${connectionId}; release the version again on a model the connection offers`,
      undefined,
      { reason_code: "model_removed", connection_id: connectionId },
    );
  }
  return release;
}

/**
 * A release a runtime this build does not run made: its connection is gone as
 * it was, even when another of a current kind took the id since.
 */
function removedRuntime(connectionId: string): SessionServiceError {
  return new SessionServiceError(
    "RELEASE_SPEC_UNAVAILABLE",
    `Connection ${connectionId} of this release ran a runtime this build does not run; release the version again on an enabled connection`,
    undefined,
    { reason_code: "connection_missing", connection_id: connectionId },
  );
}

/**
 * A release row this build cannot read: no session starts on it and it is
 * not activated, since what it pinned is unknown here. Lasting until the
 * build changes or another release is used, so it is a 409, not a retry.
 */
export function releaseUnreadable(
  unreadable: UnreadableRelease,
): SessionServiceError {
  return new SessionServiceError(
    "RELEASE_SPEC_UNAVAILABLE",
    `Release ${unreadable.id} was stored by a newer build and this build cannot read it; upgrade to a newer build, or activate another release`,
    undefined,
    {
      reason_code: "release_unreadable",
      release_id: unreadable.id,
      unreadable: unreadable.reason_code,
    },
  );
}

export type NotRunnableReason = "agent_inactive" | "release_unapproved";

/**
 * Why a new session cannot run this release, or null. Approval is the
 * release's own `approved_at`, not whether it is the active one, so an older
 * approved release still runs while the agent is active.
 */
export async function releaseNotRunnableReason(
  store: Pick<AgentStore, "agentStatus">,
  workspaceId: string,
  release: Pick<AgentRelease, "agent_id" | "approved_at">,
): Promise<NotRunnableReason | null> {
  if ((await store.agentStatus(workspaceId, release.agent_id)) !== "active") {
    return "agent_inactive";
  }
  return release.approved_at === null ? "release_unapproved" : null;
}

/** A save's answer, with what the card it was sent warns about. */
function warnedOf(
  card: AgentCard | undefined,
  saved: SaveAgentResponse,
): SaveAgentResponse {
  const warnings = agentsMdWarnings(card?.agents_md);
  return warnings.length === 0 ? saved : { ...saved, warnings };
}

/**
 * A card a save may store: it names no installation catalog MCP server
 * (migration 0304 refuses such a version).
 */
function assertCardWritable(card: AgentCard): void {
  if (card.capabilities.mcp !== undefined && card.capabilities.mcp !== null) {
    throw new SessionServiceError(
      "UNSUPPORTED_CAPABILITY",
      `card.capabilities.mcp: ${RETIRED_CATALOG_MCP_MESSAGE}`,
    );
  }
}

/** The agent's active release when it is a row this build cannot read. */
function unreadableActiveOf(
  record: Pick<AgentRecord, "agent" | "unreadable_releases">,
): UnreadableRelease | null {
  return (
    record.unreadable_releases.find(
      (release) => release.id === record.agent.active_release_id,
    ) ?? null
  );
}

/** The release readers a session service takes, over one agent store. */
export function agentReleaseReaders(
  store: Pick<
    AgentStore,
    "findRelease" | "findVersion" | "agentStatus" | "get"
  >,
  catalog: Pick<SessionCatalogView, "connections">,
) {
  return {
    resolveRelease: (
      workspaceId: string,
      releaseId: string,
      agentId?: string,
    ) =>
      resolveAgentRelease({ store, catalog }, workspaceId, releaseId, agentId),
    // Read raw: the release named only identifies its agent, so its own
    // connection or readability must not refuse a start on the active one.
    async activeReleaseOf(
      workspaceId: string,
      releaseId: string,
    ): Promise<string | null> {
      const named = await store.findRelease(workspaceId, releaseId);
      if (named === null) return null;
      const record = await store.get(workspaceId, named.agent_id);
      return record?.agent.active_release_id ?? null;
    },
    async activeReleaseOfAgent(
      workspaceId: string,
      agentId: string,
    ): Promise<string | null> {
      const record = await store.get(workspaceId, agentId);
      return record?.agent.active_release_id ?? null;
    },
    notRunnableReason: (
      workspaceId: string,
      release: Pick<AgentRelease, "agent_id" | "approved_at">,
    ) => releaseNotRunnableReason(store, workspaceId, release),
  };
}

/**
 * The active release's pin as a new release carries it: without a switch
 * this build does not know, which the ceiling check would refuse and an
 * earlier build could not read. Such a switch only grants, so this narrows.
 */
function carriedPin(
  pin: AgentRelease["policy_pins"]["github"],
): (AgentGitHub & { push_approval?: boolean | undefined }) | undefined {
  return pin === undefined ? undefined : storedAgentGitHubSchema.parse(pin);
}

/**
 * A pin as a release stores it. The retired `push_approval` is kept as
 * stored on a carried pin (on, it still refuses pushes) and written `false`
 * otherwise, so an image from before it was retired, which requires the key,
 * reads the pin as this one does.
 */
function storedPin(pin: AgentGitHub & { push_approval?: boolean | undefined }) {
  return { push_approval: false, ...pin };
}

// What each refusal an agent store answers becomes, whichever write answered it.
const REFUSALS = {
  not_found: NOT_FOUND,
  actor_inactive: ACTOR_INACTIVE,
  outranked: OUTRANKED,
  team_not_found: TEAM_NOT_FOUND,
  team_not_allowed: TEAM_NOT_ALLOWED,
  team_holding: TEAM_HOLDING,
  team_empty: () => MANAGING_TEAM_EMPTIED([]),
};
type Refusal = keyof typeof REFUSALS;

/** Throws a refusal's error; any other outcome comes back, narrowed. */
function accepted<R extends { outcome: string }>(
  result: R,
): Exclude<R, { outcome: Refusal }> {
  if (Object.hasOwn(REFUSALS, result.outcome)) {
    throw REFUSALS[result.outcome as Refusal]();
  }
  return result as Exclude<R, { outcome: Refusal }>;
}

export function createAgentService(deps: {
  authorization: AuthorizationPolicy;
  store: AgentStore;
  catalog: SessionCatalog;
  credentials: Pick<CredentialBindingStore, "unboundRefs">;
  /** The home channel's welcome; absent where Slack is not wired. */
  welcome?: Pick<AgentWelcomable, "activated">;
  /** Where an agent key's agent is read; absent, every key is refused. */
  keys?: Pick<WorkspaceKeyStore, "find">;
  /** The ceiling a release's `github` is checked against; absent: all off. */
  githubSettings?: Pick<GitHubSettingsStore, "get">;
  /** The repository ceiling a sent `github` pin is held to; absent: none allowed. */
  repositoryCeiling?: (
    workspaceId: string,
  ) => Promise<RepositoryCeiling | null>;
  /**
   * Which levels above `reduced` the installation prepared a runtime for;
   * absent, none. A level it has not is refused when an agent is saved at it.
   */
  installedIsolation?: () => InstalledLevels;
  /** The runtime version a new release of each kind runs. */
  runtimes: InstalledRuntimes;
  /** Where a new release's instruction file is read; absent, none is. */
  releaseInstructions?: ReleaseInstructionsSource;
  extensions?: SessionExtensionsDeps;
  /** Where a summary's fleet fields are read; absent, it has none. */
  fleet?: SessionFleetReader;
}) {
  const { authorization, store, catalog, credentials } = deps;
  const installedKinds = Object.keys(deps.runtimes);
  async function extensionRefusal(
    workspaceId: string,
    agentId: string,
    run: Pick<ReleaseRun, "runtime" | "tools">,
  ): Promise<ExtensionRefusal | null> {
    if (!deps.extensions) return null;
    const checked = await checkAgentExtensions(deps.extensions, {
      workspaceId,
      agentId,
      runtimeKind: run.runtime.kind,
      tools: [...run.tools],
    });
    return checked.ok ? null : checked.refusal;
  }
  // A release whose sessions never read the file has none to snapshot.
  const instructionsSnapshot = (
    caller: Principal,
    agentId: string,
    repositoryId: string | null,
    run: ReleaseRun,
  ): Promise<{
    snapshot: ReleaseInstructions | null;
    length: number | null;
  }> =>
    deps.releaseInstructions === undefined || !run.project_settings.claude_md
      ? Promise.resolve({ snapshot: null, length: null })
      : snapshotReleaseInstructions(
          deps.releaseInstructions,
          repositoryId,
          run.runtime.kind,
          {
            ownerId: caller.ownerId,
            agentId,
            actor: receiptActorOf(caller),
          },
        );
  const AGENT_MANAGERS = MANAGEMENT_ROLES["agent.manage"] ?? [];
  // Who names any live team as an agent's managing team, as setManagingTeam.
  const TEAM_ASSIGNERS = MANAGEMENT_ROLES["agent.admin.manage"] ?? [];

  // An agent with a settings row takes its GitHub settings from `PUT
  // …/github/settings`; a release no longer carries them.
  const githubSettingsOwned = () =>
    new SessionServiceError(
      "ALREADY_EXISTS",
      "github: this agent's GitHub settings are saved with PUT /v1/agents/{id}/github/settings, not in a release",
      undefined,
      { field: "github", reason_code: "github_settings_exist" },
    );

  const githubInvalid = (
    field: string,
    reason: GitHubRefusal | "release_repository_outside",
  ) =>
    new SessionServiceError("BAD_REQUEST", `${field}: ${reason}`, undefined, {
      field,
      reason_code: reason,
    });

  /**
   * A release's GitHub settings as asked: App
   * repositories of the catalog, the release's own among them, no
   * allow-list without Actions, nothing over the workspace's ceiling. The
   * gate cuts the release down again at every token issue.
   */
  async function checkGitHub(
    ownerId: string,
    repositoryId: string | null,
    github: AgentGitHub,
    /**
     * Whether the caller sent `github`. Only a sent one is held to the
     * repository ceiling, as a settings save holds only the repositories it
     * adds: a kept pin from before a narrowed ceiling still saves, and the
     * gate cuts it at each token issue.
     */
    sent: boolean,
  ): Promise<void> {
    const repositoryCeiling =
      sent && deps.repositoryCeiling
        ? await deps.repositoryCeiling(ownerId)
        : null;
    for (const [index, id] of github.repositories.entries()) {
      const field = `github.repositories.${index}`;
      const repository = Object.hasOwn(catalog.repositories, id)
        ? catalog.repositories[id]
        : undefined;
      if (repository === undefined) {
        throw githubInvalid(field, "repository_not_allowed");
      }
      // A PAT cannot be narrowed to a permission set.
      if (repository.auth?.kind !== "github_app") {
        throw githubInvalid(field, "app_required");
      }
      if (sent && !repositoryInCeiling(catalog, repositoryCeiling, id)) {
        throw githubInvalid(field, "repository_not_allowed");
      }
    }
    if (repositoryId !== null && !github.repositories.includes(repositoryId)) {
      throw githubInvalid("github.repositories", "release_repository_outside");
    }
    if (github.actions_allow.length > 0 && !github.features.actions) {
      throw githubInvalid("github.actions_allow", "actions_off");
    }
    const ceiling =
      (await deps.githubSettings?.get(ownerId))?.ceiling ?? GITHUB_CEILING_NONE;
    // A kept pin's `actions` runs nothing, so a ceiling that turned direct runs
    // off does not refuse the edit that keeps it; every other feature is judged
    // as it was when the pin was made.
    const [over] = githubFeaturesOverCeiling(
      sent ? github.features : { ...github.features, actions: false },
      ceiling,
    );
    if (over !== undefined) {
      throw githubInvalid(`github.features.${over}`, "over_workspace_ceiling");
    }
  }

  // A release is refused here for what its sessions would be refused for,
  // so Slack, which names no repository, gets one that can start.
  function releaseRepositoryRefusal(
    repositoryId: string | null,
  ): string | null {
    if (
      repositoryId === null ||
      Object.hasOwn(catalog.repositories, repositoryId)
    ) {
      return null;
    }
    return `Repository ${repositoryId} is not in the catalog`;
  }

  /** What a release on the connection runs; refused when it cannot run here. */
  function usableRun(connectionId: string): ReleaseRun {
    const found = releaseRunOf(catalog, deps.runtimes, connectionId);
    if (!found.ok) {
      throw new SessionServiceError(
        "UNSUPPORTED_CAPABILITY",
        found.message,
        undefined,
        { reason_code: found.reason_code },
      );
    }
    return found.run;
  }

  /** The spec a release of `identity` on `run`'s connection pins. */
  function specOf(
    id: string,
    identity: Pick<AgentRelease, "connection_id" | "runtime_config_snapshot">,
    run: ReleaseRun,
  ) {
    const built = buildSpecSource({
      release: { id, ...identity },
      connection: run.connection,
    });
    if (!built.ok) {
      throw new SessionServiceError(
        "UNSUPPORTED_CAPABILITY",
        `The release's spec cannot be made: ${built.message}`,
        undefined,
        { reason_code: "spec_invalid" },
      );
    }
    return releaseSpecRecord(built.source);
  }

  function personOf(caller: Caller): string {
    const userId = caller.actor?.userId;
    if (!userId) {
      throw new SessionServiceError(
        "FORBIDDEN",
        "This principal does not hold agent.manage",
      );
    }
    return userId;
  }

  async function onWorkspace(
    caller: Caller,
    action: "agent.read" | "agent.create",
  ): Promise<string> {
    await requirePermitted(authorization, caller, action, {
      kind: "workspace",
      id: caller.ownerId,
    });
    return personOf(caller);
  }

  // The rows are judged in the store, by the same rule as agent.read on one
  // agent.
  async function agentReader(caller: Caller): Promise<AgentReader> {
    return { userId: await onWorkspace(caller, "agent.read") };
  }

  async function manageAgent(caller: Caller, agentId: string) {
    await requirePermitted(authorization, caller, "agent.manage", {
      kind: "agent",
      id: agentId,
    });
    return personOf(caller);
  }

  // A key that may start sessions on its agent has to find the release to
  // name; it reads that one agent and nothing its admins manage.
  async function keysOwnAgent(
    caller: Caller,
    query: ListAgentsQuery,
  ): Promise<ListAgentsResponse> {
    // Read by the principal the policy re-reads below, so the agent asked
    // about is the one bound to the key that decision judges.
    const principal = caller.subject.principal;
    const key =
      principal?.kind === "api_key" && principal.workspace_id !== null
        ? await deps.keys?.find(principal.workspace_id, principal.id)
        : null;
    const agentId = key?.kind === "agent" ? key.agentId : null;
    if (!agentId || query.include === "summary") {
      throw new SessionServiceError(
        "FORBIDDEN",
        "Only an agent key lists agents, and only its own agent without include=summary",
      );
    }
    await requirePermitted(authorization, caller, "session.submit", {
      kind: "session",
      id: null,
      agent_id: agentId,
    });
    const detail = await store.get(caller.ownerId, agentId);
    const own = detail?.agent;
    // The same narrowing the workspace list does, so a filter never names
    // an agent it does not match.
    const needle = query.q?.toLowerCase();
    const kept =
      own &&
      (needle === undefined ||
        own.name.toLowerCase().includes(needle) ||
        own.slug.includes(needle)) &&
      (query.ids === undefined ||
        query.ids.some((id) => id.toLowerCase() === own.id.toLowerCase())) &&
      (query.connection_id === undefined ||
        detail.active_release?.connection_id === query.connection_id) &&
      (query.ownerless === undefined || own.ownerless) &&
      (query.managing_team_id === undefined ||
        own.managing_team_id === query.managing_team_id.toLowerCase());
    if (!kept) return { items: [], next_cursor: null };
    // A key is no person: it reads that its agent stopped, when and why,
    // not who stopped it.
    const stop = own.emergency_stop;
    const shown = stop
      ? { ...own, emergency_stop: { ...stop, stopped_by: null } }
      : own;
    return { items: [listed(shown)], next_cursor: null };
  }

  function listed(agent: Agent) {
    return { ...agent, activation: agentActivationOf(agent) };
  }

  function refusalCode(error: unknown): string | null {
    if (!(error instanceof SessionServiceError)) return null;
    const reason = (error.details as { reason_code?: unknown } | null)
      ?.reason_code;
    return (
      typeof reason === "string" ? reason : error.code.toLowerCase()
    ).slice(0, 128);
  }

  type ReleaseOutcome =
    | { status: "applied"; releaseId: string }
    | { status: "saved"; releaseId: string }
    | { status: "superseded" }
    | { status: "failed"; reason: string }
    | { status: "retry" };

  /**
   * The one way a release is made and activated for an agent: the checks of
   * `createRelease`, then `activate` under the revisions the save was based on.
   * Refusals are an outcome, not a throw, so the caller can keep them on the
   * draft.
   */
  async function releaseAgent(
    caller: Principal,
    userId: string,
    input: {
      agentId: string;
      version: AgentVersion;
      connectionId: string;
      /** The active release the save was read from. */
      active: AgentRelease | null;
      expectedActivationRevision: number;
      intent: Exclude<ActivationIntent, { kind: "direct" }>;
      reason: ReleaseReason;
      /** False: the release is made and left for its admin to try. */
      activate?: boolean;
    },
  ): Promise<ReleaseOutcome> {
    const { version, connectionId, active } = input;
    const failed = (reason: string): ReleaseOutcome => ({
      status: "failed",
      reason,
    });
    let run: ReleaseRun;
    try {
      run = usableRun(connectionId);
    } catch (error) {
      const reason = refusalCode(error);
      if (reason === null) throw error;
      return failed(reason);
    }
    if ((await extensionRefusal(caller.ownerId, input.agentId, run)) !== null) {
      return failed("release_refused");
    }
    // An agent with a settings row has the row decide, and its release has no
    // GitHub pin or repository. One without keeps the active release's.
    const hasRow = await store.hasGitHubSettings(input.agentId);
    const carry = !hasRow;
    // Carrying nothing from an active release this build cannot read would
    // drop its pin and repository unseen.
    if (
      carry &&
      active === null &&
      (await activeUnreadable(caller.ownerId, input.agentId)) !== null
    ) {
      return failed("release_unreadable");
    }
    const repositoryId = carry ? (active?.repository_id ?? null) : null;
    const github = carry ? carriedPin(active?.policy_pins.github) : undefined;
    if (releaseRepositoryRefusal(repositoryId) !== null) {
      return failed("release_refused");
    }
    if (github !== undefined) {
      try {
        await checkGitHub(caller.ownerId, repositoryId, github, false);
      } catch (error) {
        const reason = refusalCode(error);
        if (reason === null) throw error;
        return failed(reason);
      }
    }
    const resolved = resolveReleaseContent(version.card, run);
    if (!resolved.ok) {
      return failed(
        resolved.error.field === "card.model"
          ? "model_not_in_connection"
          : resolved.error.field === "card.judgment_model"
            ? "judgment_model_not_in_connection"
            : "release_refused",
      );
    }
    const instructions = await instructionsSnapshot(
      caller,
      input.agentId,
      repositoryId,
      run,
    );
    const identity = {
      agent_id: version.agent_id,
      card_sha256: version.content_sha256,
      repository_id: repositoryId,
      ...resolved.content,
      policy_pins: {
        ...resolved.content.policy_pins,
        ...(github === undefined ? {} : { github: storedPin(github) }),
      },
      instructions_snapshot: instructions.snapshot,
    };
    const releaseId = deriveReleaseId(identity);
    const inserted = accepted(
      await store.insertRelease({
        principal: caller,
        workspaceId: caller.ownerId,
        managerRoles: AGENT_MANAGERS,
        // Judged under the agent's lock: a first settings row saved since the
        // read above makes what was carried wrong.
        refuseGitHubWhenSettings: carry,
        reason: input.reason,
        release: {
          id: releaseId,
          version_id: version.id,
          created_by: userId,
          ...identity,
          instructions_length: instructions.length,
          spec: specOf(releaseId, identity, run),
        },
      }),
    );
    if (inserted.outcome === "github_settings_exist")
      return { status: "retry" };
    assertReleaseIdentity(inserted.release);
    if (input.activate === false && input.intent.kind === "save") {
      // As activation judges a save: a newer save that landed while this
      // release was made takes over, and the release stays unactivated.
      const held = await store.holdsSave({
        workspaceId: caller.ownerId,
        agentId: input.agentId,
        behaviorRevision: input.intent.behaviorRevision,
        draftVersionId: input.intent.draftVersionId,
      });
      return held ? { status: "saved", releaseId } : { status: "superseded" };
    }
    // The id it was inserted under, the one derived above.
    const missing = await credentials.unboundRefs(caller.ownerId, releaseId);
    if (missing.length > 0) return failed("credential_unbound");
    const activated = accepted(
      await store.activate({
        principal: caller,
        workspaceId: caller.ownerId,
        agentId: input.agentId,
        releaseId,
        expectedRevision: input.expectedActivationRevision,
        approvedBy: userId,
        managerRoles: AGENT_MANAGERS,
        intent: input.intent,
        reason: input.reason,
        runtimeKinds: installedKinds,
      }),
    );
    switch (activated.outcome) {
      case "runtime_unsupported":
        return failed("runtime_unsupported");
      case "conflict":
        return { status: "retry" };
      case "superseded":
        return { status: "superseded" };
      case "unchanged":
        return { status: "applied", releaseId };
      default:
        await deps.welcome?.activated(caller.ownerId, input.agentId, releaseId);
        return { status: "applied", releaseId };
    }
  }

  function behaviorValues(connectionId: string, model: string): BehaviorValues {
    return { connection_id: connectionId, model };
  }

  async function activeUnreadable(workspaceId: string, agentId: string) {
    const record = await store.get(workspaceId, agentId);
    return record ? unreadableActiveOf(record) : null;
  }

  function withBehavior(record: AgentRecord): AgentDetail {
    const cardOf = (versionId: string) =>
      record.versions.find((version) => version.id === versionId)?.card;
    const active = record.active_release;
    const activeCard = active ? cardOf(active.version_id) : undefined;
    const { draft } = record;
    const draftCard = draft ? cardOf(draft.version_id) : undefined;
    return {
      ...record,
      effective_behavior: {
        applied:
          active && activeCard
            ? behaviorValues(
                active.connection_id,
                releaseModel(active) ?? activeCard.model,
              )
            : null,
        draft:
          draft && draftCard
            ? behaviorValues(draft.connection_id, draftCard.model)
            : null,
      },
    };
  }

  const MAX_SAVE_ATTEMPTS = 3;

  /**
   * A card save. Saves what was sent, then, when it changes what the agent
   * runs, asks `releaseAgent` for it. The card version is kept whatever the
   * release does. What the request left out is read from the agent and checked
   * again under its lock; if the agent moved, or the ground the release was
   * judged on did, the save is judged again.
   */
  async function saveAgent(
    caller: Caller,
    userId: string,
    agentId: string,
    fields: {
      name?: string;
      description?: string | null;
      packages_enabled?: boolean;
      security_level?: SecurityLevel;
      card?: AgentCard;
      connection_id?: string;
      activate?: boolean;
    },
  ): Promise<SaveAgentResponse> {
    if (fields.card !== undefined) assertCardWritable(fields.card);
    const done = (record: AgentRecord, release: SaveRelease) => ({
      ...withBehavior(record),
      release,
    });
    const nothing: SaveRelease = {
      status: "unchanged",
      reason: null,
      release_id: null,
      version_id: null,
    };
    const identity = {
      ...(fields.name === undefined ? {} : { name: fields.name }),
      ...(fields.description === undefined
        ? {}
        : { description: fields.description }),
      ...(fields.packages_enabled === undefined
        ? {}
        : { packagesEnabled: fields.packages_enabled }),
      ...securityLevelFields(deps.installedIsolation, fields.security_level),
    } as const;
    const versionOfCard = (
      record: AgentRecord,
      sent: AgentCard | undefined,
    ) => {
      if (sent === undefined) return null;
      const sha = cardContentSha256(sent);
      return (
        record.versions.find((version) => version.content_sha256 === sha)?.id ??
        null
      );
    };
    const asked =
      fields.card !== undefined || fields.connection_id !== undefined;
    let staleOn: string | undefined;
    for (let attempt = 1; ; attempt++) {
      const record = await store.get(caller.ownerId, agentId);
      if (!record) throw NOT_FOUND();
      // Before any write.
      if (fields.security_level !== undefined) {
        assertLevelAvailable(
          deps.installedIsolation?.(),
          fields.security_level,
          record.agent.security_level,
        );
      }
      const active = record.active_release;
      const { draft } = record;
      const cardOf = (versionId: string | undefined) =>
        record.versions.find((version) => version.id === versionId)?.card;
      const newest = record.versions.at(-1)?.card;
      // A draft is a saved change not activated yet: a save that leaves the
      // card or connection out goes on from it, not from the active release.
      const base =
        fields.card ??
        cardOf(draft?.version_id) ??
        cardOf(active?.version_id) ??
        newest;
      // The card that would be released, sent or not: a save that names only
      // a connection re-releases the stored one.
      if (asked && base !== undefined) assertCardWritable(base);
      const connectionId =
        fields.connection_id ??
        draft?.connection_id ??
        active?.connection_id ??
        null;
      if (!asked || connectionId === null || base === undefined) {
        const result = accepted(
          await store.update({
            principal: caller,
            workspaceId: caller.ownerId,
            agentId,
            ...identity,
            ...(fields.card === undefined
              ? {}
              : {
                  card: {
                    card: fields.card,
                    contentSha256: cardContentSha256(fields.card),
                  },
                }),
            updatedBy: userId,
            managerRoles: AGENT_MANAGERS,
          }),
        );
        if (result.outcome === "updated")
          return done(result.detail, {
            ...nothing,
            version_id: versionOfCard(result.detail, fields.card),
          });
        if (result.outcome === "stale") {
          // The two revisions are what the store judges a save stale by: read
          // again unchanged, asking again gets the same answer.
          const revisions = `${record.behavior_revision}:${record.agent.activation_revision}`;
          if (revisions === staleOn)
            throw new SessionServiceError(
              "REVISION_CONFLICT",
              "The save is out of date and the agent has not changed since; try the save again",
            );
          staleOn = revisions;
          continue;
        }
        // An outcome the store does not name is taken as a lost right.
        throw OUTRANKED();
      }
      const card = base;
      const explicit =
        fields.card !== undefined && fields.connection_id !== undefined;
      const result = accepted(
        await store.update({
          principal: caller,
          workspaceId: caller.ownerId,
          agentId,
          ...identity,
          card: { card, contentSha256: cardContentSha256(card) },
          behavior: {
            connectionId,
            ...(explicit
              ? {}
              : {
                  basedOn: {
                    behaviorRevision: record.behavior_revision,
                    activationRevision: record.agent.activation_revision,
                  },
                }),
          },
          updatedBy: userId,
          managerRoles: AGENT_MANAGERS,
        }),
      );
      if (result.outcome === "stale") {
        if (attempt < MAX_SAVE_ATTEMPTS) continue;
        throw new SessionServiceError(
          "REVISION_CONFLICT",
          "The agent keeps changing; try the save again",
        );
      }
      if (result.outcome !== "updated") throw OUTRANKED();
      const { saved } = result;
      const version = result.detail.versions.find(
        (v) => v.id === saved?.versionId,
      );
      if (!saved || !version)
        throw new Error("a behavioral save has a version");
      if (saved.status === "unchanged")
        return done(result.detail, { ...nothing, version_id: saved.versionId });
      // Only the release is asked again when the ground moved under it. The
      // save keeps the revision it was given, so a later save that landed in
      // between wins and this one ends superseded instead of being re-issued.
      let outcome: Awaited<ReturnType<typeof releaseAgent>>;
      let running = active;
      let expectedRevision = record.agent.activation_revision;
      for (let tries = 1; ; tries++) {
        outcome = await releaseAgent(caller, userId, {
          agentId,
          version,
          connectionId,
          active: running,
          expectedActivationRevision: expectedRevision,
          intent: {
            kind: "save",
            behaviorRevision: saved.behaviorRevision,
            draftVersionId: saved.versionId,
          },
          reason:
            active && connectionId !== active.connection_id
              ? "connection_changed"
              : "card_saved",
          ...(fields.activate === false ? { activate: false } : {}),
        });
        if (outcome.status !== "retry") break;
        if (tries >= MAX_SAVE_ATTEMPTS) {
          outcome = { status: "failed", reason: "revision_conflict" };
          break;
        }
        const moved = await store.get(caller.ownerId, agentId);
        if (!moved) throw NOT_FOUND();
        running = moved.active_release;
        expectedRevision = moved.agent.activation_revision;
      }
      let release: SaveRelease;
      if (outcome.status === "failed") {
        const kept = await store.recordDraftFailure({
          workspaceId: caller.ownerId,
          agentId,
          behaviorRevision: saved.behaviorRevision,
          draftVersionId: saved.versionId,
          failure: outcome.reason,
        });
        release = kept
          ? {
              status: "failed",
              reason: outcome.reason,
              release_id: null,
              version_id: saved.versionId,
            }
          : {
              status: "superseded",
              reason: null,
              release_id: null,
              version_id: saved.versionId,
            };
      } else if (outcome.status === "applied" || outcome.status === "saved") {
        release = {
          status: outcome.status,
          reason: null,
          release_id: outcome.releaseId,
          version_id: saved.versionId,
        };
      } else {
        release = {
          status: "superseded",
          reason: null,
          release_id: null,
          version_id: saved.versionId,
        };
      }
      const fresh = await store.get(caller.ownerId, agentId);
      if (!fresh) throw NOT_FOUND();
      return done(fresh, release);
    }
  }

  const releaseReaders = agentReleaseReaders(store, catalog);
  const { resolveRelease } = releaseReaders;

  return {
    ...releaseReaders,

    async listAgents(
      caller: Caller,
      query: ListAgentsQuery,
    ): Promise<ListAgentsResponse> {
      if (caller.actor?.principal.kind === "api_key") {
        return keysOwnAgent(caller, query);
      }
      const reader = await agentReader(caller);
      const page = await store.list(caller.ownerId, query, reader);
      if (query.include !== "summary")
        return { ...page, items: page.items.map(listed) };
      // The store leaves out each agent whose settings the caller may not
      // read; that row goes without a summary. Sessions are counted only
      // where the caller could list them.
      const { viewer, pending } = await viewerFor(authorization, caller);
      const summaries = await withFleet(
        authorization,
        deps.fleet,
        caller,
        await store.summaries(
          caller.ownerId,
          page.items.map((agent) => agent.id),
          viewer,
        ),
        viewer,
      );
      return {
        ...page,
        ...pendingField(pending),
        items: page.items.map((agent) => {
          const summary = summaries.get(agent.id);
          return summary ? { ...listed(agent), summary } : listed(agent);
        }),
      };
    },

    /** The enabled connections a release may name, with their models. */
    async listConnections(
      caller: Caller,
    ): Promise<ListConnectionOptionsResponse> {
      await agentReader(caller);
      return {
        items: Object.entries(catalog.connections)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([id, connection]) => ({
            id,
            kind: connection.provider.kind,
            billing:
              connection.provider.billing === "none" ? "none" : "metered",
            models: connectionModels(connection),
            model_successors: {},
          })),
      };
    },

    /**
     * The agents the caller could start a session with now: the
     * scope check of a start, then the store's usage predicate, then the
     * checks a start makes on the release itself (its connection still in
     * the catalog and its spec verified, every credential bound). A start refused for
     * any of them is not listed. The page is cut after those checks, so an
     * agent they drop never pushes a usable one off the page: the store is
     * read on past it until a page and one more are found or none is left.
     */
    async listUsableAgents(
      caller: Caller,
      query: ListUsableAgentsQuery,
    ): Promise<ListUsableAgentsResponse> {
      const keyAgentId = caller.actor?.agentId ?? null;
      await requirePermitted(authorization, caller, "session.submit", {
        kind: "session",
        id: null,
        ...(keyAgentId === null ? {} : { agent_id: keyAgentId }),
      });
      const who = { userId: caller.actor?.userId ?? null, keyAgentId };
      const pageSize = TEAM_LIST_LIMIT;
      const usable = async (agent: Agent): Promise<UsableAgent | null> => {
        const releaseId = agent.active_release_id;
        if (releaseId === null) return null;
        try {
          await resolveAgentRelease(
            { store, catalog },
            caller.ownerId,
            releaseId,
          );
        } catch (error) {
          if (error instanceof SessionServiceError) return null;
          throw error;
        }
        if ((await credentials.unboundRefs(caller.ownerId, releaseId)).length) {
          return null;
        }
        return {
          id: agent.id,
          slug: agent.slug,
          name: agent.name,
          description: agent.description,
          managing_team_name: agent.managing_team_name,
          active_release_id: releaseId,
        };
      };
      const found: { item: UsableAgent; cursor: string }[] = [];
      let after = query.cursor ?? null;
      while (found.length <= pageSize) {
        const rows = await store.listUsable(caller.ownerId, who, {
          after,
          size: pageSize + 1,
        });
        for (const row of rows) {
          const item = await usable(row.agent);
          if (item) found.push({ item, cursor: row.cursor });
          if (found.length > pageSize) break;
        }
        const last = rows.at(-1);
        if (last === undefined || rows.length <= pageSize) break;
        after = last.cursor;
      }
      const page = found.slice(0, pageSize);
      const end = page.at(-1);
      return {
        items: page.map((entry) => entry.item),
        ...(found.length > pageSize && end ? { next_cursor: end.cursor } : {}),
      };
    },

    async countAgents(caller: Caller): Promise<CountAgentsResponse> {
      return {
        counts: await store.count(caller.ownerId, await agentReader(caller)),
      };
    },

    async getAgent(caller: Caller, agentId: string): Promise<AgentDetail> {
      await requirePermitted(authorization, caller, "agent.settings_read", {
        kind: "agent",
        id: agentId,
      });
      const detail = await store.get(caller.ownerId, agentId);
      if (!detail) throw NOT_FOUND();
      return withBehavior(detail);
    },

    async createAgent(
      caller: Caller,
      request: CreateAgentRequest,
    ): Promise<SaveAgentResponse> {
      // Any member may; the store makes them the agent's admin.
      const userId = await onWorkspace(caller, "agent.create");
      assertCardWritable(request.card);
      const card = request.card;
      const result = await store.create({
        principal: caller,
        workspaceId: caller.ownerId,
        slug: request.slug,
        name: request.name,
        ...(request.description === undefined
          ? {}
          : { description: request.description }),
        managingTeam: {
          id: request.managing_team_id,
          managerRoles: TEAM_ASSIGNERS,
        },
        card,
        contentSha256: cardContentSha256(card),
        createdBy: userId,
      });
      if (result.outcome === "slug_taken") {
        throw new SessionServiceError(
          "ALREADY_EXISTS",
          `An agent with slug ${request.slug} already exists`,
        );
      }
      const { detail } = accepted(result);
      if (request.connection_id === undefined) {
        return warnedOf(card, {
          ...withBehavior(detail),
          release: {
            status: "unchanged",
            reason: null,
            release_id: null,
            version_id: detail.versions.at(-1)?.id ?? null,
          },
        });
      }
      return warnedOf(
        card,
        await saveAgent(caller, userId, detail.agent.id, {
          card,
          connection_id: request.connection_id,
          ...(request.activate === undefined
            ? {}
            : { activate: request.activate }),
        }),
      );
    },

    async updateAgent(
      caller: Caller,
      agentId: string,
      request: UpdateAgentRequest,
    ): Promise<SaveAgentResponse> {
      const userId = await manageAgent(caller, agentId);
      return warnedOf(
        request.card,
        await saveAgent(caller, userId, agentId, {
          ...(request.name === undefined ? {} : { name: request.name }),
          ...(request.description === undefined
            ? {}
            : { description: request.description }),
          ...(request.packages_enabled === undefined
            ? {}
            : { packages_enabled: request.packages_enabled }),
          ...(request.security_level === undefined
            ? {}
            : { security_level: request.security_level }),
          ...(request.card === undefined ? {} : { card: request.card }),
          ...(request.connection_id === undefined
            ? {}
            : { connection_id: request.connection_id }),
          ...(request.activate === undefined
            ? {}
            : { activate: request.activate }),
        }),
      );
    },

    async deleteAgent(
      caller: Caller,
      agentId: string,
    ): Promise<DeleteAgentResponse> {
      const userId = await manageAgent(caller, agentId);
      const result = accepted(
        await store.archive({
          principal: caller,
          workspaceId: caller.ownerId,
          agentId,
          managerRoles: AGENT_MANAGERS,
          deletedBy: userId,
        }),
      );
      // An outcome the store does not name is taken as a lost right.
      if (result.outcome !== "archived") throw OUTRANKED();
      return { receipt_id: result.receiptId };
    },

    async createRelease(
      caller: Caller,
      agentId: string,
      request: CreateAgentReleaseRequest,
    ): Promise<CreateAgentReleaseResponse> {
      const userId = await manageAgent(caller, agentId);
      const version = await store.findVersion(
        caller.ownerId,
        agentId,
        request.version_id,
      );
      if (!version) throw NOT_FOUND();
      // Checked ahead of the other refusals so it is the answer; the store
      // checks again under the agent's lock against a concurrent first save.
      if (
        request.github !== undefined &&
        (await store.hasGitHubSettings(agentId))
      ) {
        throw githubSettingsOwned();
      }
      const run = usableRun(request.connection_id);
      const repositoryId = request.repository_id ?? null;
      const refused = releaseRepositoryRefusal(repositoryId);
      if (refused !== null) {
        throw new SessionServiceError(
          "UNSUPPORTED_CAPABILITY",
          `repository_id: ${refused}`,
        );
      }
      const resolved = resolveReleaseContent(version.card, run);
      if (!resolved.ok) {
        throw new SessionServiceError(
          "UNSUPPORTED_CAPABILITY",
          `${resolved.error.field}: ${resolved.error.message}`,
        );
      }
      // A release made from a card edit keeps the GitHub settings of the
      // active one, so the edit cannot drop them. An agent with its own
      // settings row has no release pins to keep: the row decides. Kept
      // settings are checked as sent ones are: the edit may move the release
      // to another repository.
      const carried =
        request.github === undefined &&
        !(await store.hasGitHubSettings(agentId))
          ? await store.get(caller.ownerId, agentId)
          : null;
      const unreadableActive = carried ? unreadableActiveOf(carried) : null;
      if (unreadableActive) throw releaseUnreadable(unreadableActive);
      const github =
        request.github ??
        carriedPin(carried?.active_release?.policy_pins.github);
      if (github !== undefined) {
        await checkGitHub(
          caller.ownerId,
          repositoryId,
          github,
          request.github !== undefined,
        );
      }
      const instructions = await instructionsSnapshot(
        caller,
        agentId,
        repositoryId,
        run,
      );
      const identity = {
        // As stored: PostgreSQL returns a uuid in lower case.
        agent_id: version.agent_id,
        card_sha256: version.content_sha256,
        repository_id: repositoryId,
        ...resolved.content,
        policy_pins: {
          ...resolved.content.policy_pins,
          ...(github === undefined ? {} : { github: storedPin(github) }),
        },
        instructions_snapshot: instructions.snapshot,
      };
      const result = accepted(
        await store.insertRelease({
          principal: caller,
          workspaceId: caller.ownerId,
          managerRoles: AGENT_MANAGERS,
          refuseGitHubWhenSettings: request.github !== undefined,
          reason: "direct",
          release: {
            id: deriveReleaseId(identity),
            version_id: version.id,
            created_by: userId,
            ...identity,
            instructions_length: instructions.length,
            spec: specOf(deriveReleaseId(identity), identity, run),
          },
        }),
      );
      if (result.outcome === "github_settings_exist") {
        throw githubSettingsOwned();
      }
      assertReleaseIdentity(result.release);
      return { release: result.release, created: result.outcome === "created" };
    },

    async activateAgent(
      caller: Caller,
      agentId: string,
      request: ActivateAgentRequest,
    ): Promise<ActivateAgentResponse> {
      const userId = await manageAgent(caller, agentId);
      const release = await resolveRelease(
        caller.ownerId,
        request.release_id,
        agentId,
      );
      if (release.agent_id !== agentId.toLowerCase()) throw NOT_FOUND();
      // Checked again when each session starts, so a binding revoked after
      // this point stops the next session rather than this activation.
      const missing = await credentials.unboundRefs(caller.ownerId, release.id);
      if (missing.length > 0) {
        const details: ActivationCredentialUnboundDetails = {
          reason_code: "credential_unbound",
          missing,
        };
        throw new SessionServiceError(
          "CREDENTIAL_UNBOUND",
          `Release ${release.id} uses credentials not bound to this agent: ${missing.join(", ")}`,
          undefined,
          details,
        );
      }
      const snapshotRuntime = release.runtime_config_snapshot.runtime as
        | ReleaseRun["runtime"]
        | undefined;
      const extensions = snapshotRuntime
        ? await extensionRefusal(caller.ownerId, release.agent_id, {
            runtime: snapshotRuntime,
            tools: release.effective_tools.tools,
          })
        : null;
      if (extensions !== null) {
        throw new SessionServiceError(
          "UNSUPPORTED_CAPABILITY",
          extensions.message,
          undefined,
          { reason_code: extensions.code, bundle: extensions.name },
        );
      }
      const result = accepted(
        await store.activate({
          principal: caller,
          workspaceId: caller.ownerId,
          agentId,
          releaseId: release.id,
          expectedRevision: request.expected_revision,
          approvedBy: userId,
          managerRoles: AGENT_MANAGERS,
          // A person's own activation, a rollback included: it takes a new
          // behavior revision.
          intent: { kind: "direct" },
          reason: "direct",
          runtimeKinds: installedKinds,
        }),
      );
      switch (result.outcome) {
        case "superseded":
          throw new Error("a direct activation was superseded");
        case "runtime_unsupported":
          throw removedRuntime(release.connection_id);
        case "conflict":
          throw new SessionServiceError(
            "REVISION_CONFLICT",
            `Activation revision is ${result.revision}, not ${request.expected_revision}`,
          );
        case "unchanged":
          return {
            active_release_id: release.id,
            previous_release_id: null,
            activation_revision: result.revision,
            receipt_id: null,
          };
        default:
          await deps.welcome?.activated(caller.ownerId, agentId, release.id);
          return {
            active_release_id: release.id,
            previous_release_id: result.previousReleaseId,
            activation_revision: result.revision,
            receipt_id: result.receiptId,
          };
      }
    },
  };
}

export type AgentService = ReturnType<typeof createAgentService>;
