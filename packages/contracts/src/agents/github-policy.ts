import { z } from "zod";
import {
  AGENT_GITHUB_ACTIONS_ALLOW_MAX,
  AGENT_GITHUB_REF_MAX_LENGTH,
  AGENT_GITHUB_WORKFLOW_FILE,
  GITHUB_AGENT_REF_PREFIX,
  githubRefNamesAgentBranch,
} from "../github/github-rules.ts";
import {
  agentGitHubFeaturesSchema,
  githubFeaturesSchema,
  storedAgentGitHubFeaturesSchema,
  storedGitHubFeaturesSchema,
} from "../github/github-settings.ts";

/** Enforced on every path that turns a repository on, settings and pins alike. */
export const AGENT_GITHUB_REPOSITORIES_MAX = 32;

/**
 * What an agent's GitHub work may reach, pinned on its release. A release
 * without it runs as before: every repository the workspace ceiling allows and
 * no optional permission.
 */
const agentGitHubFields = {
  /** Catalog repository ids. */
  repositories: z
    .array(z.string().min(1).max(128))
    .min(1)
    .max(AGENT_GITHUB_REPOSITORIES_MAX),
  features: githubFeaturesSchema,
  actions_allow: z
    .array(
      z
        .object({
          workflow: z.string().regex(AGENT_GITHUB_WORKFLOW_FILE),
          /** A branch, or a glob with `*` that stops at `/`; absent: the default branch. */
          ref: z.string().min(1).max(AGENT_GITHUB_REF_MAX_LENGTH).optional(),
        })
        .strict(),
    )
    .max(AGENT_GITHUB_ACTIONS_ALLOW_MAX),
};

export const agentGitHubSchema = z.object(agentGitHubFields).strict();

/**
 * The retired "approve before push" switch. Clients can no longer set it; a
 * stored `true` refuses every push (`retiredApprovalOf`). Writers still put
 * `false` into pins, snapshots and the NOT NULL column, so an image from
 * before the switch went, which requires the key, reads them as allowing only
 * what this image allows.
 */
const retiredPushApproval = { push_approval: z.boolean().optional() };

/**
 * A stored pin as it is read: `features` leaves out what this build does not
 * know (`storedGitHubFeaturesSchema`). Anything else unknown still fails the
 * read, since a key there may narrow (an allow-list entry's condition) and
 * dropping it would widen.
 */
export const storedAgentGitHubSchema = z
  .object({
    ...agentGitHubFields,
    ...retiredPushApproval,
    features: storedGitHubFeaturesSchema,
  })
  .strict();

/**
 * A release's pin as its row holds it. The release id hashes the pin as
 * stored, so a boolean switch this build does not know is kept here; every
 * policy reader drops it (`storedAgentGitHubSchema`).
 */
export const releasePinGitHubSchema = z
  .object({
    ...agentGitHubFields,
    ...retiredPushApproval,
    features: storedGitHubFeaturesSchema.catchall(z.boolean()),
  })
  .strict();

const settingsRepositories = z.array(z.string().min(1).max(128));

/**
 * The agent's own GitHub settings, not pinned on any release. Unlike a pin
 * the list may be empty (switched on, with no repository yet), and its
 * `features` may turn `merge` on.
 */
export const agentGitHubSettingsSchema = agentGitHubSchema.extend({
  repositories: settingsRepositories,
  features: agentGitHubFeaturesSchema,
});

/** A stored settings row or start snapshot as it is read, as for a pin. */
export const storedAgentGitHubSettingsSchema = storedAgentGitHubSchema.extend({
  repositories: settingsRepositories,
  features: storedAgentGitHubFeaturesSchema,
});

/**
 * What a client may save into `actions_allow`: no entry twice, and no `ref`
 * that can match an `agent/` branch, which a dispatch never runs. A stored
 * list reads without these, so one saved earlier still applies.
 */
function checkActionsAllow(
  allow: AgentGitHub["actions_allow"],
  ctx: z.RefinementCtx,
) {
  const seen = new Set<string>();
  for (const [index, entry] of allow.entries()) {
    if (entry.ref !== undefined && githubRefNamesAgentBranch(entry.ref)) {
      ctx.addIssue({
        code: "custom",
        path: ["actions_allow", index, "ref"],
        message: `must not match a ${GITHUB_AGENT_REF_PREFIX} branch`,
      });
    }
    const key = JSON.stringify([entry.workflow, entry.ref ?? null]);
    if (seen.has(key)) {
      ctx.addIssue({
        code: "custom",
        path: ["actions_allow", index],
        message: "lists this workflow and ref twice",
      });
    }
    seen.add(key);
  }
}

/** A release pin a client sends. */
export const agentGitHubInputSchema = agentGitHubSchema.superRefine(
  (github, ctx) => checkActionsAllow(github.actions_allow, ctx),
);
/** Settings a client saves. */
export const agentGitHubSettingsInputSchema =
  agentGitHubSettingsSchema.superRefine((settings, ctx) =>
    checkActionsAllow(settings.actions_allow, ctx),
  );

/**
 * The push policy for any repository: `allow` pushes, `deny` refuses; no
 * person is asked. Stored on `agent_github_settings.push_attached`, never on a
 * release pin. Where no person chose one (a pin, no row, a null column) it is
 * `allow`.
 */
export const PUSH_ATTACHED_VALUES = ["allow", "deny"] as const;
export const pushAttachedSchema = z.enum(PUSH_ATTACHED_VALUES);
export type PushAttached = z.infer<typeof pushAttachedSchema>;

/** The stricter of the values: `deny` if any is. */
export function meetPushAttached(...values: PushAttached[]): PushAttached {
  return values.includes("deny") ? "deny" : "allow";
}

/**
 * A stored value as it applies. A row saved before the column has none, so
 * it allows. Anything else this image does not know is refused, never
 * guessed at: the retired `ask` too, since no person decides a push now.
 */
export function pushAttachedOf(stored: unknown): PushAttached {
  if (stored === null || stored === undefined) return "allow";
  const parsed = pushAttachedSchema.safeParse(stored);
  return parsed.success ? parsed.data : "deny";
}

/** What a stored `push_approval` means now: on refuses, off or absent allows. */
export function retiredApprovalOf(stored: {
  push_approval?: boolean | undefined;
}): PushAttached {
  return stored.push_approval === true ? "deny" : "allow";
}

/** A stored pin or settings value without the retired switch. */
export function withoutRetiredApproval<
  T extends { push_approval?: boolean | undefined },
>(stored: T): Omit<T, "push_approval"> {
  const { push_approval: _retired, ...rest } = stored;
  return rest;
}

/**
 * What a push to any repository gets: `allow` pushes, `deny` refuses. One
 * rule for every repository. `settings` that cannot be read refuse. A caller
 * reads this at run time, so a push intent made under an older rule (its
 * stored class is audit only) is judged again by this one.
 */
export function pushDecisionOf(policy: {
  settings: AgentGitHub | "invalid" | null;
  pushAttached: PushAttached;
}): PushAttached {
  return policy.settings === "invalid" ? "deny" : policy.pushAttached;
}

/**
 * The agent's settings as a session read them when it started, or at the
 * turn boundary that last read them again (`sessions.github_policy_start`).
 * The envelope is not strict so a later
 * image may add a field; `settings` is but for its `features`
 * (`storedAgentGitHubSettingsSchema`), so a list this image cannot read
 * closes the session instead of being guessed at.
 */
export const githubPolicyStartSchema = z.object({
  /** `agents.github_enabled` at start: off then stays off until the next turn. */
  enabled: z.boolean(),
  /** `agent_github_settings.revision` the snapshot was taken from. */
  revision: z.number().int(),
  settings: storedAgentGitHubSettingsSchema,
  /**
   * `push_attached` at start. On the envelope, not in `settings`, so an image
   * from before it still reads the snapshot. Read with `pushAttachedOf`:
   * absent allows, as a null column reads, and a value this image does not
   * know (the retired `ask`) refuses pushes without closing the session.
   */
  push_attached: z.unknown().optional(),
});
export type GitHubPolicyStart = z.infer<typeof githubPolicyStartSchema>;

/**
 * What a session may do when it started under `start` and the settings are
 * `current` now. Only narrows, per field: the repository lists intersect, a
 * feature needs both (`merge` too, which a pin never has: a session on a
 * release's pin does not merge). `actions_allow` holds globs and branch
 * meanings, so it is not intersected: the result keeps the current list and
 * the caller also checks the start's.
 */
export function meetGitHubSettings(
  start: AgentGitHubSettings,
  current: AgentGitHubSettings,
): AgentGitHubSettings {
  const kept = new Set(current.repositories);
  return {
    repositories: start.repositories.filter((id) => kept.has(id)),
    features: {
      workflows: start.features.workflows && current.features.workflows,
      actions: start.features.actions && current.features.actions,
      checks: start.features.checks && current.features.checks,
      issues: start.features.issues && current.features.issues,
      review: start.features.review && current.features.review,
      ...(start.features.merge && current.features.merge
        ? { merge: true }
        : {}),
    },
    actions_allow: current.actions_allow,
  };
}

/** Whose GitHub policy a session runs on, fixed when it starts. */
export const GITHUB_POLICY_SOURCE_VALUES = ["release", "agent"] as const;
export type GitHubPolicySource = (typeof GITHUB_POLICY_SOURCE_VALUES)[number];

/** A stored source. One this image does not know reads as `agent`, closed. */
export function githubPolicySourceOf(stored: unknown): GitHubPolicySource {
  return stored === "release" ? "release" : "agent";
}

/** An `agent_github_settings` row; the jsonb columns as read, unparsed. */
export type AgentGitHubSettingsRow = {
  repositories: unknown;
  pushApproval: boolean;
  features: unknown;
  actionsAllow: unknown;
  startRepositoryId: string | null;
  /** Null on a row saved before the column; reads as `allow`. */
  pushAttached: string | null;
  revision: number;
  /**
   * Who saved the row; null for a row a migration wrote. Required so a read
   * path that forgets to project it fails the type check.
   */
  updatedBy: string | null;
};

/** What an agent session reads when it has no row: nothing reachable. */
export const GITHUB_POLICY_CLOSED: AgentGitHub = {
  repositories: [],
  features: {
    workflows: false,
    actions: false,
    checks: false,
    issues: false,
    review: false,
  },
  actions_allow: [],
};

export type AgentGitHub = z.infer<typeof agentGitHubSchema>;
export type AgentGitHubSettings = z.infer<typeof agentGitHubSettingsSchema>;
