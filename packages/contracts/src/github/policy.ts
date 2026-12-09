import {
  type AgentGitHub,
  type AgentGitHubSettings,
  type AgentGitHubSettingsRow,
  GITHUB_POLICY_CLOSED,
  type GitHubPolicySource,
  githubPolicyStartSchema,
  meetGitHubSettings,
  meetPushAttached,
  type PushAttached,
  pushAttachedOf,
  retiredApprovalOf,
  storedAgentGitHubSchema,
  storedAgentGitHubSettingsSchema,
  withoutRetiredApproval,
} from "../agents/agents.ts";

export type EffectiveGitHubPolicy = {
  source: GitHubPolicySource;
  /**
   * Null only on a release from before GitHub settings: no list applies.
   * Closed is GITHUB_POLICY_CLOSED, never null.
   * Once a session has a start to compare with (its pin, or its snapshot)
   * this is the meet of that start and the agent's settings now.
   */
  settings: AgentGitHubSettings | "invalid" | null;
  /** Kept for compatibility, not read to start a session; a release's is `repository_id`. */
  startRepositoryId: string | null;
  agentSettingsRevision: number | null;
  /**
   * A `release` session with no pin whose agent has a person-saved row: the
   * row's list. `settings` stays null (no list applies, as before) but the
   * repositories the person took off stop being reachable.
   */
  currentRepositories: string[] | null;
  /**
   * The `actions_allow` the session started with. It cannot be intersected
   * with the current one, so a workflow must be allowed by both lists.
   */
  startActionsAllow: AgentGitHub["actions_allow"] | null;
  /** False when GitHub was off for the agent as the session started. */
  enabledAtStart: boolean;
  /**
   * Whether a push to any repository is allowed. Like the other fields it
   * only narrows after the session starts. A release pin has no value of its
   * own and allows; a row a person saved sets it. A stored `push_approval`
   * on, or the retired `ask`, anywhere the session reads makes it `deny`.
   */
  pushAttached: PushAttached;
};

/**
 * A release has no value and allows; the row a person saved sets it. A row a
 * migration wrote (no `updatedBy`) changes nothing.
 */
function releasePushAttached(row: AgentGitHubSettingsRow): PushAttached {
  return row.updatedBy === null ? "allow" : pushAttachedOf(row.pushAttached);
}

const UNSET = {
  pushAttached: "allow" as PushAttached,
  startRepositoryId: null,
  agentSettingsRevision: null,
  currentRepositories: null,
  startActionsAllow: null,
  enabledAtStart: true,
} as const;

/**
 * A release pin where no person saved the agent's switches. Its `actions` once
 * also read CI, so it turns on workflow edits and CI reads as the migration did
 * for saved rows; it never runs workflows directly, which only a saved row
 * turns on.
 */
export function pinUnderSwitches<T extends AgentGitHub>(pin: T): T {
  const { features } = pin;
  return {
    ...pin,
    features: {
      ...features,
      workflows: features.workflows || features.actions,
      checks: features.checks || features.actions,
      actions: false,
    },
    actions_allow: [],
  };
}

/**
 * The one answer to what GitHub work a session may do. Everything that judges a
 * session's GitHub work reads this. A value this image cannot read is
 * "invalid", which every reader refuses.
 *
 * - `release`: the pin it started on, under `pinUnderSwitches`. A row a
 *   person saved narrows it further (meet; with no pin only
 *   `currentRepositories`). A row a migration wrote (`updatedBy` null) and
 *   no row change nothing.
 * - `agent`: the agent's row now, met with the settings the session started
 *   under (`start`), except that a session with its own attached list
 *   (`attachedRepositoryIds` an array) reads the repository list from the row
 *   alone. A session with no snapshot reads the row alone.
 */
export function effectiveGitHubPolicy(input: {
  /** `sessions.github_policy_source`. */
  source: unknown;
  /** `policy_pins -> 'github'`. */
  releasePin: unknown;
  agentRow: AgentGitHubSettingsRow | null;
  /** `sessions.github_policy_start`; null when the session has none. */
  start?: unknown;
  /**
   * `sessions.attached_repository_ids`. An array (even an empty one) marks a
   * session whose attached list is its own, so a repository the agent turned
   * on after the session started can be attached; null or absent keeps the
   * session's start list as the ceiling.
   */
  attachedRepositoryIds?: readonly string[] | null;
}): EffectiveGitHubPolicy {
  const { agentRow } = input;
  const current =
    agentRow === null
      ? null
      : storedAgentGitHubSettingsSchema.safeParse({
          repositories: agentRow.repositories,
          push_approval: agentRow.pushApproval,
          features: agentRow.features,
          actions_allow: agentRow.actionsAllow,
        });
  // Unreadable settings never widen: every reader of these refuses.
  const invalid = (source: GitHubPolicySource): EffectiveGitHubPolicy => ({
    ...UNSET,
    pushAttached: "deny",
    source,
    settings: "invalid",
    agentSettingsRevision: agentRow?.revision ?? null,
  });
  if (input.source === "release") {
    const hasPin = input.releasePin !== null && input.releasePin !== undefined;
    const pin = hasPin
      ? storedAgentGitHubSchema.safeParse(input.releasePin)
      : null;
    if (pin !== null && !pin.success) return invalid("release");
    const pinned =
      pin === null
        ? null
        : {
            settings: pinUnderSwitches(withoutRetiredApproval(pin.data)),
            pushAttached: retiredApprovalOf(pin.data),
          };
    const pinOnly: EffectiveGitHubPolicy =
      pinned === null
        ? { ...UNSET, source: "release", settings: null }
        : { ...UNSET, source: "release", ...pinned };
    if (agentRow === null || current === null) return pinOnly;
    // A row this image cannot read closes the session whoever wrote it.
    if (
      !current.success ||
      (agentRow.updatedBy !== null && typeof agentRow.updatedBy !== "string")
    ) {
      return invalid("release");
    }
    // A migration's row must not narrow a session that started before it.
    if (agentRow.updatedBy === null) return pinOnly;
    const row = withoutRetiredApproval(current.data);
    const rowPush = meetPushAttached(
      releasePushAttached(agentRow),
      retiredApprovalOf(current.data),
    );
    if (pinned === null) {
      return {
        ...UNSET,
        source: "release",
        settings: null,
        agentSettingsRevision: agentRow.revision,
        currentRepositories: row.repositories,
        pushAttached: rowPush,
      };
    }
    return {
      ...UNSET,
      source: "release",
      settings: meetGitHubSettings(pinned.settings, row),
      agentSettingsRevision: agentRow.revision,
      startActionsAllow: pinned.settings.actions_allow,
      pushAttached: meetPushAttached(pinned.pushAttached, rowPush),
    };
  }
  if (input.source !== "agent") {
    return {
      ...UNSET,
      pushAttached: "deny",
      source: "agent",
      settings: "invalid",
    };
  }
  if (agentRow === null || current === null) {
    return { ...UNSET, source: "agent", settings: GITHUB_POLICY_CLOSED };
  }
  if (!current.success) return invalid("agent");
  const row = withoutRetiredApproval(current.data);
  const rowPush = meetPushAttached(
    pushAttachedOf(agentRow.pushAttached),
    retiredApprovalOf(current.data),
  );
  const base = {
    ...UNSET,
    source: "agent" as const,
    startRepositoryId: agentRow.startRepositoryId,
    agentSettingsRevision: agentRow.revision,
  };
  if (input.start === null || input.start === undefined) {
    // A session with no snapshot reads the row as it is now.
    return { ...base, settings: row, pushAttached: rowPush };
  }
  const start = githubPolicyStartSchema.safeParse(input.start);
  if (!start.success) return invalid("agent");
  const started = withoutRetiredApproval(start.data.settings);
  const met = meetGitHubSettings(started, row);
  return {
    ...base,
    // Only the repository list is released from the start snapshot, and only
    // for a session that keeps its own attached list. Features, the push
    // policy and the Actions allow-list stay capped at what the session
    // started with.
    settings: Array.isArray(input.attachedRepositoryIds)
      ? { ...met, repositories: row.repositories }
      : met,
    pushAttached: meetPushAttached(
      pushAttachedOf(start.data.push_attached),
      retiredApprovalOf(start.data.settings),
      rowPush,
    ),
    startActionsAllow: started.actions_allow,
    enabledAtStart: start.data.enabled,
  };
}

/** The policy a session started now would run on: the agent's row, if any. */
export function newSessionGitHubPolicy(
  agentRow: AgentGitHubSettingsRow | null,
  releasePin: unknown,
): EffectiveGitHubPolicy {
  return effectiveGitHubPolicy({
    source: agentRow === null ? "release" : "agent",
    releasePin,
    agentRow,
  });
}

/**
 * The repository a session starts on: the one the caller named, else none.
 * An agent with a settings row starts without a repository and attaches what
 * the task needs; `start_repository_id` stays on the row but no longer starts
 * anything. An agent with no row keeps its release's repository.
 */
export function startRepositoryOf(
  requested: string | null | undefined,
  policy: EffectiveGitHubPolicy,
  releaseRepositoryId: string | null | undefined,
): string | null {
  return (
    requested ??
    (policy.source === "release" ? releaseRepositoryId : null) ??
    null
  );
}
