import { randomUUID } from "node:crypto";
import {
  type AgentOwnConnections,
  GITHUB_FEATURES_DEFAULT,
  GITHUB_GATE_RECEIPT_OPERATION_VALUES,
  githubEffectiveFeatures,
  meetPushAttached,
  pinUnderSwitches,
  pushAttachedOf,
  retiredApprovalOf,
  storedAgentGitHubSchema,
} from "@werft-ai/contracts";
import type {
  AgentGitHubStore,
  Principal,
  SetAgentGitHubRepositoryResult,
} from "@werft-ai/platform";
import { receiptActorOf } from "@werft-ai/platform";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { sessionVisibleTo } from "../access-control/index.ts";
import { lockAgentToChange } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import {
  agentGitHubSettings,
  agentReleases,
  agents,
  catalogRepositories,
  receipts,
  sessions,
} from "../schema.ts";
import {
  insertPrincipalReceipt,
  receiptFromRow,
  sessionCleanedUp,
} from "../sessions/index.ts";
import { TxSignal } from "../tx-abort.ts";
import {
  createPostgresCatalogRepositoryStore,
  lockCatalogWrites,
} from "./catalog-repositories.ts";
import { lockGitHubApps } from "./github-apps.ts";
import { createPostgresGitHubPinStore } from "./github-pins.ts";
import {
  agentGitHubSettingsOf,
  ensureRepositoryCeilingWhenUnset,
  workspaceFeatureCeiling,
  workspaceRepositoryCeiling,
} from "./github-settings.ts";

const AGENT_OPERATIONS = [
  "set_agent_github",
  "set_agent_mcp",
  "create_agent_release",
  "activate_agent",
] as const;
/**
 * The gate's and the work service's receipts, which name a session. A merge
 * receipt is not part of the agent's activity.
 */
const SESSION_OPERATIONS = GITHUB_GATE_RECEIPT_OPERATION_VALUES.filter(
  (operation) => operation !== "merge_pull_request",
);

type SettingsValues = {
  repositories: unknown;
  pushApproval: boolean;
  features: unknown;
  actionsAllow: unknown;
  startRepositoryId: string | null;
  pushAttached: string | null;
};

/** The columns a person edits, as the receipt records them. */
const valuesOf = (row: SettingsValues) => ({
  repositories: row.repositories,
  push_approval: row.pushApproval,
  features: row.features,
  actions_allow: row.actionsAllow,
  start_repository_id: row.startRepositoryId,
  push_attached: row.pushAttached,
});

// jsonb returns keys in its own order, so the comparison sorts them.
const sorted = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(sorted)
    : value !== null && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, entry]) => [key, sorted(entry)]),
        )
      : value;

const canonical = (row: SettingsValues) =>
  JSON.stringify(sorted(valuesOf(row)));

/**
 * The push policy a row applies now: its retired approval switch on, or the
 * retired `ask`, refuses.
 */
const pushPolicyOfRow = (row: {
  pushApproval: boolean;
  pushAttached: string | null;
}) =>
  meetPushAttached(
    pushAttachedOf(row.pushAttached),
    retiredApprovalOf({ push_approval: row.pushApproval }),
  );

/** Rolls the transaction back and answers with its value. */
const refused = new TxSignal<SetAgentGitHubRepositoryResult>("refused");

type RepositorySettings = {
  repositories: string[];
  pushApproval: boolean;
  features: typeof agentGitHubSettings.$inferInsert.features;
  actionsAllow: unknown[];
  startRepositoryId: string | null;
  pushAttached: string | null;
};

// The columns were validated when they were written.
const settingsOf = (row: SettingsValues): RepositorySettings => ({
  repositories: Array.isArray(row.repositories)
    ? row.repositories.filter((id): id is string => typeof id === "string")
    : [],
  pushApproval: row.pushApproval,
  features: row.features as RepositorySettings["features"],
  actionsAllow: Array.isArray(row.actionsAllow) ? row.actionsAllow : [],
  startRepositoryId: row.startRepositoryId,
  pushAttached: row.pushAttached,
});

/**
 * What an agent with no settings row starts from: its active release's GitHub
 * pins, as the tab shows them, read again under the agent's lock. Null with
 * no active release or pins this image cannot read; a release with no pin
 * starts from the tab's defaults for it, cut to the workspace's ceiling.
 */
async function seedOf(
  tx: Database,
  releaseId: string | null,
  workspaceId: string,
): Promise<RepositorySettings | null> {
  if (releaseId === null) return null;
  const [release] = await tx
    .select({
      github: sql<unknown>`${agentReleases.policyPins} -> 'github'`,
    })
    .from(agentReleases)
    .where(eq(agentReleases.id, releaseId));
  if (release === undefined) return null;
  const github =
    release.github === null || release.github === undefined
      ? {
          repositories: [] as string[],
          push_approval: false,
          features: githubEffectiveFeatures(
            GITHUB_FEATURES_DEFAULT,
            await workspaceFeatureCeiling(tx, workspaceId),
          ),
          actions_allow: [],
        }
      : storedAgentGitHubSchema.safeParse(release.github).data;
  if (github === undefined) return null;
  const { features, actions_allow } = pinUnderSwitches(github);
  return {
    repositories: [...github.repositories],
    pushApproval: false,
    features,
    actionsAllow: actions_allow,
    startRepositoryId: null,
    // As a first save of settings writes it; a pin's retired approval
    // switch refuses pushes, as the policy reads it.
    pushAttached: retiredApprovalOf(github),
  };
}

/**
 * The push policy a first save that leaves it out keeps from the agent's
 * active release: a pin with the retired approval switch on, or one this
 * image cannot read, refuses.
 */
async function firstPushAttached(tx: Database, releaseId: string | null) {
  if (releaseId === null) return "allow";
  const [release] = await tx
    .select({ github: sql<unknown>`${agentReleases.policyPins} -> 'github'` })
    .from(agentReleases)
    .where(eq(agentReleases.id, releaseId));
  if (release?.github === null || release?.github === undefined) {
    return "allow";
  }
  const pin = storedAgentGitHubSchema.safeParse(release.github);
  return pin.success ? retiredApprovalOf(pin.data) : "deny";
}

/** The agent's settings row FOR UPDATE; undefined before its first save. */
async function lockSettings(tx: Database, agentId: string) {
  const [held] = await tx
    .select()
    .from(agentGitHubSettings)
    .where(eq(agentGitHubSettings.agentId, agentId))
    .for("update");
  return held;
}

/**
 * Writes `next` as the agent's settings: its first row, or over `held` at
 * the revision it was read at. Returns the new revision; undefined when
 * another write got there first.
 */
async function writeSettings(
  tx: Database,
  agentId: string,
  input: { workspaceId: string; userId: string },
  held: { revision: number } | undefined,
  next: Pick<typeof agentGitHubSettings.$inferInsert, keyof SettingsValues>,
): Promise<number | undefined> {
  if (held === undefined) {
    const [inserted] = await tx
      .insert(agentGitHubSettings)
      .values({
        agentId,
        workspaceId: input.workspaceId,
        ...next,
        revision: 1,
        updatedBy: input.userId,
      })
      .onConflictDoNothing({ target: agentGitHubSettings.agentId })
      .returning({ revision: agentGitHubSettings.revision });
    return inserted?.revision;
  }
  const [updated] = await tx
    .update(agentGitHubSettings)
    .set({
      ...next,
      revision: sql`${agentGitHubSettings.revision} + 1`,
      updatedBy: input.userId,
      updatedAt: sql`now()`,
    })
    .where(
      and(
        eq(agentGitHubSettings.agentId, agentId),
        eq(agentGitHubSettings.revision, held.revision),
      ),
    )
    .returning({ revision: agentGitHubSettings.revision });
  return updated?.revision;
}

/** The `set_agent_github` receipt of a change to the agent; returns its id. */
async function writeAgentReceipt(
  tx: Database,
  input: { principal: Principal; workspaceId: string },
  agentId: string,
  result: Record<string, unknown>,
): Promise<string> {
  const receiptId = randomUUID();
  await insertPrincipalReceipt(tx, input.principal, {
    id: receiptId,
    ownerId: input.principal.ownerId,
    actor: receiptActorOf(input.principal),
    operation: "set_agent_github",
    targetRef: {
      resource: { kind: "agent", id: agentId },
      workspace_id: input.workspaceId,
    },
    status: "succeeded",
    result,
  });
  return receiptId;
}

/** The agent's repositories: its settings', else its active release's. */
async function repositoriesOf(
  db: Database,
  agent: { workspaceId: string; agentId: string },
  held: SettingsValues | undefined,
) {
  const [row] = await db
    .select({ releaseId: agents.activeReleaseId })
    .from(agents)
    .where(eq(agents.id, agent.agentId));
  const base =
    held === undefined
      ? await seedOf(db, row?.releaseId ?? null, agent.workspaceId)
      : settingsOf(held);
  if (base === null || base.repositories.length === 0) return null;
  const names = new Map(
    (
      await db
        .select({
          id: catalogRepositories.id,
          name: sql<string>`${catalogRepositories.owner} || '/' || ${catalogRepositories.name}`,
        })
        .from(catalogRepositories)
        .where(inArray(catalogRepositories.id, base.repositories))
    ).map((repository) => [repository.id, repository.name]),
  );
  return {
    base,
    repositories: base.repositories.map((id) => ({
      id,
      name: names.get(id) ?? id,
    })),
  };
}

/** The repositories the agent's GitHub settings turn on, by name. */
export async function agentOwnRepositories(
  db: Database,
  agent: { workspaceId: string; agentId: string },
): Promise<AgentOwnConnections["repositories"]> {
  const [held] = await db
    .select()
    .from(agentGitHubSettings)
    .where(eq(agentGitHubSettings.agentId, agent.agentId));
  return (await repositoriesOf(db, agent, held))?.repositories ?? [];
}

/**
 * Turns the agent's repositories off but those in `keep`, as its settings
 * write that `userId` makes, and answers which. A release's own list is then
 * no longer read. The caller holds the agent's row.
 */
export async function cutAgentRepositories(
  tx: Database,
  input: {
    principal: Principal;
    workspaceId: string;
    agentId: string;
    userId: string;
  },
  keep: ReadonlySet<string>,
): Promise<AgentOwnConnections["repositories"]> {
  const held = await lockSettings(tx, input.agentId);
  const on = await repositoriesOf(tx, input, held);
  const cut = on?.repositories.filter(({ id }) => !keep.has(id)) ?? [];
  if (on === null || cut.length === 0) return [];
  const { base } = on;
  const gone = new Set<unknown>(cut.map(({ id }) => id));
  const next = {
    repositories: base.repositories.filter((id) => !gone.has(id)),
    pushApproval: false,
    features: base.features,
    actionsAllow: base.actionsAllow.filter(
      (entry) =>
        !gone.has((entry as { repository_id?: unknown }).repository_id),
    ),
    startRepositoryId: null,
    pushAttached: pushPolicyOfRow(base),
  };
  const revision = await writeSettings(tx, input.agentId, input, held, next);
  if (revision === undefined) {
    throw new Error("the agent's GitHub settings moved under its lock");
  }
  await writeAgentReceipt(tx, input, input.agentId, {
    agent_id: input.agentId,
    change: "managing_team",
    agent_settings_revision: revision,
    before: held === undefined ? null : valuesOf(held),
    after: valuesOf(next),
  });
  return cut;
}

export function createPostgresAgentGitHubStore(db: Database): AgentGitHubStore {
  const catalogStore = createPostgresCatalogRepositoryStore(db);
  const pinStore = createPostgresGitHubPinStore(db);
  return {
    settings: (agentId) => agentGitHubSettingsOf(db, agentId),
    repositoryCeiling: (workspaceId) =>
      workspaceRepositoryCeiling(db, workspaceId),

    async enabled(workspaceId, agentId) {
      const [row] = await db
        .select({ enabled: agents.githubEnabled })
        .from(agents)
        .where(
          and(
            eq(agents.workspaceId, workspaceId),
            eq(agents.id, agentId.toLowerCase()),
          ),
        )
        .limit(1);
      return row?.enabled ?? null;
    },

    setEnabled(input) {
      return db.transaction(async (tx) => {
        const agentId = input.agentId.toLowerCase();
        const locked = await lockAgentToChange(tx, input, agentId);
        if ("outcome" in locked) return locked;
        const [held] = await tx
          .select({ enabled: agents.githubEnabled })
          .from(agents)
          .where(eq(agents.id, agentId));
        if (held === undefined) return { outcome: "not_found" as const };
        if (held.enabled === input.enabled) {
          return { outcome: "saved" as const, receiptId: null };
        }
        await tx
          .update(agents)
          .set({ githubEnabled: input.enabled })
          .where(eq(agents.id, agentId));
        const receiptId = await writeAgentReceipt(tx, input, agentId, {
          agent_id: agentId,
          enabled: input.enabled,
        });
        return { outcome: "saved" as const, receiptId };
      });
    },

    putSettings(input) {
      return db.transaction(async (tx) => {
        const agentId = input.agentId.toLowerCase();
        // Agent row first, then its settings: the order a session start takes.
        const locked = await lockAgentToChange(tx, input, agentId);
        if ("outcome" in locked) return locked;
        const held = await lockSettings(tx, agentId);
        const heldRevision = held?.revision ?? null;
        if (heldRevision !== input.expectedRevision) {
          return { outcome: "conflict" as const, revision: heldRevision };
        }
        // First use of a workspace without a ceiling writes the default one,
        // after the agent and its settings are locked. Judged against what is
        // stored now, in this transaction.
        const ceiling = await ensureRepositoryCeilingWhenUnset(
          tx,
          input.workspaceId,
        );
        input.check(held ?? null, ceiling);
        const next = {
          repositories: input.settings.repositories,
          // Retired: no client sets it, and its NOT NULL column holds false
          // until it is dropped. An image from before reads false as
          // approval off and the push policy below as it applies.
          pushApproval: false,
          features: input.settings.features,
          actionsAllow: input.settings.actions_allow,
          // Read by nothing; the column goes in a later release.
          startRepositoryId: null,
          // Left out: a first save keeps what the active release's pin applies
          // (`allow` without one), a later one what the row applies now. The retired approval switch or `ask` keeps refusing
          // as `deny`, never turns into `allow` by a save that did not say so.
          pushAttached:
            input.pushAttached ??
            (held === undefined
              ? await firstPushAttached(tx, locked.agent.activeReleaseId)
              : pushPolicyOfRow(held)),
        };
        // A row a migration wrote has no `updated_by`; saving it, even
        // unchanged, is what makes it a person's, so it counts.
        if (
          held !== undefined &&
          held.updatedBy !== null &&
          canonical(held) === canonical(next)
        ) {
          return {
            outcome: "saved" as const,
            revision: held.revision,
            receiptId: null,
          };
        }
        const revision = await writeSettings(tx, agentId, input, held, next);
        if (revision === undefined) {
          return { outcome: "conflict" as const, revision: heldRevision };
        }
        const receiptId = await writeAgentReceipt(tx, input, agentId, {
          agent_id: agentId,
          change: "settings",
          agent_settings_revision: revision,
          before: held === undefined ? null : valuesOf(held),
          after: valuesOf(next),
        });
        return { outcome: "saved" as const, revision, receiptId };
      });
    },

    async setRepository(input) {
      const agentId = input.agentId.toLowerCase();
      try {
        return await db.transaction(async (tx) => {
          // Lock order, which every other writer of these also follows:
          // catalog writes, the App lock, then the agent, its settings and the
          // workspace's settings. App changes take theirs before the
          // workspace's settings.
          const pick = input.target.kind === "github" ? input.target : null;
          if (pick !== null) {
            await lockCatalogWrites(tx);
            if (pick.pin !== null) await lockGitHubApps(tx, input.workspaceId);
          }
          const locked = await lockAgentToChange(tx, input, agentId);
          if ("outcome" in locked) return locked;
          const held = await lockSettings(tx, agentId);
          const heldRevision = held?.revision ?? null;
          if (
            input.expectedRevision !== undefined &&
            heldRevision !== input.expectedRevision
          ) {
            return { outcome: "conflict" as const, revision: heldRevision };
          }
          const ceiling = await ensureRepositoryCeilingWhenUnset(
            tx,
            input.workspaceId,
          );

          let repository: { id: string; owner: string; name: string };
          let githubRepositoryId: number | null;
          let authKind: string;
          let catalogReceiptId: string | null = null;
          // Turning off may name a repository the catalog dropped or never
          // held, when the settings still list it: the console shows it.
          let offAfterCatalog = false;
          if (pick === null) {
            const wanted =
              input.target.kind === "catalog" ? input.target.id : "";
            const [row] = await tx
              .select({
                id: catalogRepositories.id,
                owner: catalogRepositories.owner,
                name: catalogRepositories.name,
                githubRepositoryId: catalogRepositories.githubRepositoryId,
                authKind: catalogRepositories.authKind,
                removedAt: catalogRepositories.removedAt,
              })
              .from(catalogRepositories)
              .where(eq(catalogRepositories.id, wanted));
            const active = row !== undefined && row.removedAt === null;
            if (!active && input.enabled) {
              throw refused.abort({ outcome: "repository_not_found" });
            }
            offAfterCatalog = !active;
            repository = row ?? { id: wanted, owner: "", name: wanted };
            authKind = row?.authKind ?? "none";
            githubRepositoryId = row?.githubRepositoryId ?? null;
          } else {
            const actor = receiptActorOf(input.principal);
            // A pick is made by a person; nobody behind the principal means
            // the right it rests on is gone.
            if (actor === null)
              throw refused.abort({ outcome: "actor_inactive" });
            const resolved = await catalogStore.resolve(
              {
                workspaceId: input.workspaceId,
                userId: input.userId,
                actor,
                requestId: input.principal.requestId ?? null,
                agentId,
                ...pick.resolve,
              },
              tx,
            );
            if (resolved.outcome === "name_held") {
              throw refused.abort({ outcome: "name_held", id: resolved.id });
            }
            if (resolved.outcome !== "resolved") {
              throw refused.abort({ outcome: resolved.outcome });
            }
            // `resolve` only matches the console App's rows.
            authKind = "github_app";
            githubRepositoryId = resolved.repository.github_repository_id;
            repository = resolved.repository;
            if (resolved.changed) catalogReceiptId = pick.resolve.receiptId;
          }

          const current = held === undefined ? null : settingsOf(held);
          const base =
            current ??
            (await seedOf(tx, locked.agent.activeReleaseId, input.workspaceId));
          if (base === null)
            throw refused.abort({ outcome: "seed_unavailable" });
          // The response schema wants a non-empty string, and a catalog row
          // can hold an empty owner or name.
          const label =
            repository.owner !== "" && repository.name !== ""
              ? `${repository.owner}/${repository.name}`
              : repository.id;
          const has = base.repositories.includes(repository.id);
          // A typo or a long-gone id that nothing lists has nothing to turn off.
          if (offAfterCatalog && !has) {
            throw refused.abort({ outcome: "repository_not_found" });
          }
          if (input.enabled && !has) {
            input.check(
              {
                id: repository.id,
                authKind,
                via: pick === null ? "catalog" : "github",
                heldCount: base.repositories.length,
              },
              ceiling,
            );
          }
          const repositories = input.enabled
            ? has
              ? base.repositories
              : [...base.repositories, repository.id]
            : base.repositories.filter((id) => id !== repository.id);
          const next = {
            repositories,
            pushApproval: false,
            features: base.features,
            actionsAllow: base.actionsAllow,
            startRepositoryId: null,
            pushAttached: pushPolicyOfRow(base),
          };

          let revision: number;
          let receiptId: string | null = null;
          if (held !== undefined && has === input.enabled) {
            revision = held.revision;
          } else {
            const written = await writeSettings(tx, agentId, input, held, next);
            if (written === undefined) {
              throw refused.abort({
                outcome: "conflict",
                revision: heldRevision,
              });
            }
            revision = written;
            receiptId = await writeAgentReceipt(tx, input, agentId, {
              agent_id: agentId,
              change: "repository",
              agent_settings_revision: revision,
              repository_id: repository.id,
              repository: label,
              github_repository_id: githubRepositoryId,
              enabled: input.enabled,
              before: held === undefined ? null : valuesOf(held),
              after: valuesOf(next),
            });
          }

          const pinActor = receiptActorOf(input.principal);
          if (pick?.pin != null && pinActor !== null) {
            const pinned = await pinStore.pinFirst(
              {
                repositoryId: repository.id,
                role: "author",
                connectionId: pick.pin.connectionId,
                appId: pick.pin.appId,
                pinnedBy: "selection",
                audit: {
                  ownerId: input.workspaceId,
                  actor: pinActor,
                  requestId: input.principal.requestId ?? null,
                  receiptId: pick.pin.receiptId,
                },
              },
              tx,
            );
            // Null: the App is gone, so enabling would leave no pin behind.
            if (pinned.pin === null)
              throw refused.abort({ outcome: "app_gone" });
          }
          return {
            outcome: "saved" as const,
            revision,
            receiptId: receiptId ?? catalogReceiptId,
            repository: {
              id: repository.id,
              owner: repository.owner,
              name: repository.name,
              label,
            },
            catalogChanged: catalogReceiptId !== null,
          };
        });
      } catch (error) {
        if (refused.caught(error)) return error.value;
        throw error;
      }
    },

    async activity(workspaceId, agentId, viewer, limit) {
      const id = agentId.toLowerCase();
      const agentTarget = and(
        inArray(receipts.operation, [...AGENT_OPERATIONS]),
        sql`${receipts.targetRef} -> 'resource' = ${JSON.stringify({ kind: "agent", id })}::jsonb`,
        or(
          inArray(receipts.operation, ["set_agent_github", "set_agent_mcp"]),
          sql`${receipts.result} -> 'github_changed' = 'true'::jsonb`,
        ),
      );
      // Filtered before the limit, so sessions the caller cannot see never
      // take a place among the latest. Neither does a token handed out: every
      // clone and push writes one.
      const visibleSession = and(
        inArray(receipts.operation, [...SESSION_OPERATIONS]),
        sql`NOT (${receipts.operation} = 'mint_github_token' AND ${receipts.status} = 'succeeded')`,
        sql`EXISTS (SELECT 1 FROM ${sessions} JOIN ${agentReleases} ON ${agentReleases.id} = ${sessions.agentReleaseId} WHERE ${sessions.id}::text = ${receipts.targetRef} ->> 'session_id' AND ${agentReleases.agentId} = ${id} AND ${sessionVisibleTo(db, viewer)} AND NOT ${sessionCleanedUp(sessions.id)})`,
      );
      const rows = await db
        .select()
        .from(receipts)
        .where(
          and(
            eq(receipts.ownerId, workspaceId),
            or(agentTarget, visibleSession),
          ),
        )
        .orderBy(desc(receipts.createdAt), desc(receipts.id))
        .limit(limit);
      return rows.map(receiptFromRow);
    },

    async repositoryNames(ids) {
      if (ids.length === 0) return new Map();
      const rows = await db
        .select({
          id: catalogRepositories.id,
          owner: catalogRepositories.owner,
          name: catalogRepositories.name,
        })
        .from(catalogRepositories)
        .where(inArray(catalogRepositories.id, [...ids]));
      return new Map(rows.map((row) => [row.id, `${row.owner}/${row.name}`]));
    },
  };
}
