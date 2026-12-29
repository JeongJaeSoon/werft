import { randomUUID } from "node:crypto";
import {
  type Agent,
  type AgentId,
  type AgentRelease,
  type AgentStatus,
  type AgentVersion,
  agentIdSchema,
  agentReleaseIdSchema,
  agentReleaseSchema,
  behaviorKey,
  parseAgentId,
  parseWorkspaceId,
  type ReceiptOperation,
  storedAgentCardSchema,
  type UnreadableRelease,
} from "@werft-ai/contracts";
import type {
  ActivateResult,
  AgentRecord,
  AgentStore,
  Principal,
  SavedBehavior,
} from "@werft-ai/platform";
import {
  receiptActorOf,
  roleHolds,
  storedRuntimeRuns,
} from "@werft-ai/platform";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  max,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  actorStillMember,
  agentUsable,
  callerHoldsRight,
  holdsRight,
  insideAgent,
  lockAgentKeyIssue,
  lockedRole,
  lockTeamsForRule,
  lockWritePermission,
  managingTeamAllowed,
  namedPeople,
  newAgentPackages,
  revokeAgentIdentities,
  staffsAgent,
  teamHasManager,
  withoutManager,
} from "../access-control/index.ts";
import {
  containsPattern,
  transactionWithBindingRetry,
  UUID,
} from "../control-shared.ts";
import { dropUnlistenedBuffer } from "../conversations/index.ts";
import {
  decodeCreatedAtCursor,
  encodeCreatedAtCursor,
  rethrowCursorCastError,
} from "../cursors.ts";
import { DB_NOW } from "../db-clock.ts";
import {
  dropAgentApiConnections,
  dropWorkspaceMcpConnectionsOf,
  installDefaultsForNewAgent,
} from "../extensions/index.ts";
import { saveBudgetLimit, toStoredCost } from "../limits/index.ts";
import { oneRead, readEach } from "../one-read.ts";
import type { Database } from "../queries.ts";
import {
  agentActivationEvents,
  agentAdmins,
  agentGitHubSettings,
  agentReleases,
  agents,
  agentUsage,
  agentVersions,
  apiKeys,
  extensionAttachments,
  surfaceBindings,
  workspaces,
} from "../schema.ts";
import { storedReason } from "../schema-shared.ts";
import { insertPrincipalReceipt } from "../sessions/index.ts";
import { notDeleted } from "../soft-delete.ts";
import { destroyAgentSlackAppSecrets } from "../surface/index.ts";
import { newCharacter, redrawCharacter } from "./agent-character.ts";
import { type AgentLaterWork, stopForDeletion } from "./agent-deletion.ts";
import {
  agentOf,
  audienceTeams,
  draftOf,
  emergencyStopperName,
  managingTeamName,
} from "./agent-row.ts";
import { agentSummaries, slackInstalledNow } from "./agent-summaries.ts";
import {
  agentBudgetZero,
  awaitingBudget,
  readBudgetZeroReader,
} from "./awaiting-budget.ts";
import {
  agentColumns,
  agentReleaseColumns,
  type ReleaseRow,
} from "./live-columns.ts";
import { earlierInSecond, releaseLabel } from "./release-labels.ts";
import { agentRepositoryConfigs } from "./repository-configs.ts";

type VersionRow = typeof agentVersions.$inferSelect;

const newer = alias(agentReleases, "newer");

/** A release of the agent made after this one has been activated. */
export async function releaseSuperseded(
  db: Database,
  agentId: string,
  releaseId: string,
  workspaceId?: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: newer.id })
    .from(newer)
    .innerJoin(agents, eq(agents.id, newer.agentId))
    .innerJoin(
      agentReleases,
      and(
        eq(agentReleases.agentId, newer.agentId),
        eq(agentReleases.id, releaseId),
      ),
    )
    .where(
      and(
        eq(newer.agentId, agentId),
        workspaceId === undefined
          ? undefined
          : eq(agents.workspaceId, workspaceId),
        isNotNull(newer.approvedAt),
        gt(newer.createdAt, agentReleases.createdAt),
      ),
    )
    .limit(1);
  return row !== undefined;
}

function versionOf(row: VersionRow): AgentVersion {
  return {
    id: row.id,
    agent_id: row.agentId,
    version_no: row.versionNo,
    card: storedAgentCardSchema.parse(row.card),
    content_sha256: row.contentSha256,
    created_by: row.createdBy,
    created_at: row.createdAt.toISOString(),
  };
}

type ActivationSpan = Pick<AgentRelease, "activated_at" | "deactivated_at">;

// Each activation ends the one before it; a release's latest one counts.
async function activationSpans(
  db: Database,
  agentIds: readonly string[],
): Promise<Map<string, ActivationSpan>> {
  const spans = new Map<string, ActivationSpan>();
  if (agentIds.length === 0) return spans;
  const events = await db
    .select({
      agentId: agentActivationEvents.agentId,
      releaseId: agentActivationEvents.releaseId,
      at: agentActivationEvents.createdAt,
    })
    .from(agentActivationEvents)
    .where(
      and(
        inArray(agentActivationEvents.agentId, [...agentIds]),
        eq(agentActivationEvents.kind, "activated"),
      ),
    )
    .orderBy(
      asc(agentActivationEvents.agentId),
      asc(agentActivationEvents.activationRevision),
    );
  events.forEach((event, index) => {
    const next = events[index + 1];
    spans.set(event.releaseId, {
      activated_at: event.at.toISOString(),
      deactivated_at:
        next?.agentId === event.agentId ? next.at.toISOString() : null,
    });
  });
  return spans;
}

type ReadRelease =
  | AgentRelease
  | { unreadable: UnreadableRelease; agent_id: string };

const readable = (read: ReadRelease): read is AgentRelease =>
  !("unreadable" in read);

async function readReleases(
  db: Database,
  where: SQL | undefined,
): Promise<ReadRelease[]> {
  const rows = await db
    .select({
      release: agentReleaseColumns,
      earlier: earlierInSecond(agentReleases),
    })
    .from(agentReleases)
    .innerJoin(agents, eq(agents.id, agentReleases.agentId))
    .where(where)
    .orderBy(asc(agentReleases.createdAt), asc(agentReleases.id));
  const spans = await activationSpans(db, [
    ...new Set(rows.map(({ release }) => release.agentId)),
  ]);
  return rows.map(({ release, earlier }) =>
    releaseOf(release, earlier, spans.get(release.id)),
  );
}

const findRelease = readEach(
  async (
    db,
    asked: [workspaceId: string, releaseId: string][],
  ): Promise<(ReadRelease | null)[]> => {
    const read = await Promise.all(
      [...new Set(asked.map(([workspaceId]) => workspaceId))].map(
        async (workspaceId) => ({
          workspaceId,
          releases: await readReleases(
            db,
            and(
              eq(agents.workspaceId, workspaceId),
              inArray(
                agentReleases.id,
                asked.flatMap(([of, id]) => (of === workspaceId ? [id] : [])),
              ),
            ),
          ),
        }),
      ),
    );
    return asked.map(
      ([of, releaseId]) =>
        read
          .find(({ workspaceId }) => workspaceId === of)
          ?.releases.find(
            (release) =>
              (readable(release) ? release.id : release.unreadable.id) ===
              releaseId.toLowerCase(),
          ) ?? null,
    );
  },
);

/**
 * A row as this build reads it. A row a newer build wrote (a pin key or switch
 * value this build does not know) is `unreadable`: named by id and the
 * column at fault, never with its values, so one such row cannot fail every
 * read of the agent. Rows are insert-only, so it cannot be fixed in place.
 */
function releaseOf(
  row: ReleaseRow,
  earlier: number,
  span: ActivationSpan | undefined,
): ReadRelease {
  const read = agentReleaseSchema.safeParse({
    id: row.id,
    agent_id: row.agentId,
    version_id: row.versionId,
    card_sha256: row.cardSha256,
    connection_id: row.connectionId,
    repository_id: row.repositoryId,
    runtime_config_snapshot: row.runtimeConfigSnapshot,
    effective_tools: row.effectiveTools,
    policy_pins: row.policyPins,
    instructions_snapshot: row.instructionsSnapshot,
    instructions_length: row.instructionsLength,
    created_by: row.createdBy,
    created_at: row.createdAt.toISOString(),
    approved_by: row.approvedBy,
    approved_at: row.approvedAt?.toISOString() ?? null,
    label: releaseLabel(row.createdAt, earlier),
    activated_at: span?.activated_at ?? null,
    deactivated_at: span?.deactivated_at ?? null,
  });
  if (read.success) return read.data;
  return {
    unreadable: {
      // The primary key every build writes; one that fails is not a row to name.
      id: agentReleaseIdSchema.parse(row.id),
      reason_code: read.error.issues.every(
        (issue) => issue.path[0] === "policy_pins",
      )
        ? "policy_pins_unreadable"
        : "row_unreadable",
    },
    // Kept off every response: a caller checks whose row it is first.
    agent_id: agentIdSchema.parse(row.agentId),
  };
}

async function detailOf(
  db: Database,
  workspaceId: string,
  agentId: string,
): Promise<AgentRecord | null> {
  const [row] = await db
    .select({
      agent: agentColumns,
      teamName: managingTeamName,
      audienceTeams,
      stopperName: emergencyStopperName,
      awaitingBudget: awaitingBudget(),
      ownerless: withoutManager(db),
    })
    .from(agents)
    .where(
      and(
        eq(agents.id, agentId),
        eq(agents.workspaceId, workspaceId),
        notDeleted(agents),
      ),
    )
    .limit(1);
  if (!row) return null;
  const { agent } = row;
  const versions = await db
    .select()
    .from(agentVersions)
    .where(eq(agentVersions.agentId, agent.id))
    .orderBy(asc(agentVersions.versionNo));
  const read = await readReleases(db, eq(agentReleases.agentId, agent.id));
  const releases = read.filter(readable);
  return {
    agent: agentOf(
      agent,
      row.teamName,
      row.ownerless,
      row.audienceTeams,
      row.stopperName,
      row.awaitingBudget,
    ),
    versions: versions.map(versionOf),
    settings_history: releases,
    people: await namedPeople(
      db,
      workspaceId,
      releases.map((release) => release.created_by),
    ),
    active_settings:
      releases.find((release) => release.id === agent.activeReleaseId) ?? null,
    unreadable_settings: read.flatMap((release) =>
      "unreadable" in release ? [release.unreadable] : [],
    ),
    behavior_revision: agent.behaviorRevision,
    draft: draftOf(agent),
  };
}

/**
 * What the active release runs, as `behaviorKey` reads it: the card of its
 * version with the model its snapshot pins, on its connection.
 */
async function activeBehaviorKey(
  tx: Database,
  releaseId: string | null,
): Promise<string | null> {
  if (releaseId === null) return null;
  const [row] = await tx
    .select({
      connectionId: agentReleases.connectionId,
      snapshot: agentReleases.runtimeConfigSnapshot,
      card: agentVersions.card,
    })
    .from(agentReleases)
    .innerJoin(agentVersions, eq(agentVersions.id, agentReleases.versionId))
    .where(eq(agentReleases.id, releaseId))
    .limit(1);
  if (!row) return null;
  const model = (row.snapshot as { model?: unknown }).model;
  if (typeof model !== "string") return null;
  return behaviorKey(
    storedAgentCardSchema.parse(row.card),
    model,
    row.connectionId,
  );
}

async function writeReceipt(
  tx: Database,
  principal: Principal,
  input: {
    operation: ReceiptOperation;
    workspaceId: string;
    agentId: string;
    result?: unknown;
  },
): Promise<string> {
  const id = randomUUID();
  await insertPrincipalReceipt(tx, principal, {
    id,
    ownerId: principal.ownerId,
    actor: receiptActorOf(principal),
    operation: input.operation,
    targetRef: {
      resource: { kind: "agent", id: input.agentId },
      workspace_id: input.workspaceId,
    },
    status: "succeeded",
    result: input.result ?? null,
  });
  return id;
}

/**
 * The release's GitHub settings for its receipt, and whether they differ
 * from `previousReleaseId`'s, so the agent's GitHub activity lists only the
 * releases and activations that moved them.
 */
async function githubChange(
  tx: Database,
  releaseId: string,
  previousReleaseId: string | null,
) {
  const [row] = await tx
    .select({
      github: sql<unknown>`${agentReleases.policyPins} -> 'github'`,
      changed: sql<boolean>`(${agentReleases.policyPins} -> 'github') IS DISTINCT FROM (SELECT p.policy_pins -> 'github' FROM agent_releases p WHERE p.id = ${previousReleaseId})`,
    })
    .from(agentReleases)
    .where(eq(agentReleases.id, releaseId))
    .limit(1);
  return { github: row?.github ?? null, github_changed: row?.changed ?? false };
}

export async function lockAgent(
  tx: Database,
  workspaceId: string,
  agentId: string,
) {
  const [agent] = await tx
    .select({
      id: agents.id,
      activeReleaseId: agents.activeReleaseId,
      activationRevision: agents.activationRevision,
      behaviorRevision: agents.behaviorRevision,
      draftVersionId: agents.draftVersionId,
      draftConnectionId: agents.draftConnectionId,
      packagesEnabled: agents.packagesEnabled,
      securityLevel: agents.securityLevel,
      dockerPolicy: agents.dockerPolicy,
      characterKind: agents.characterKind,
      characterColor: agents.characterColor,
    })
    .from(agents)
    .where(
      and(
        eq(agents.id, agentId),
        eq(agents.workspaceId, workspaceId),
        notDeleted(agents),
      ),
    )
    .limit(1)
    .for("update");
  return agent;
}

/**
 * The agent row for a change to its settings, with the acting person's right
 * to make it read again under locks: their membership first, then the agent,
 * then what `holdsRight` rests on (agent-rbac R1). A managing-team change or
 * a team manager's demotion committed after the policy's decision is seen here, or
 * waits for this write.
 */
export async function lockAgentToChange(
  tx: Database,
  input: { principal: Principal; workspaceId: string },
  agentId: string,
): Promise<
  | { agent: NonNullable<Awaited<ReturnType<typeof lockAgent>>> }
  | { outcome: "actor_inactive" | "outranked" | "not_found" }
> {
  const userId = input.principal.actor?.userId;
  // No person behind the principal: nothing to re-read, as actorStillMember.
  const role = userId ? await lockedRole(tx, input.workspaceId, userId) : null;
  if (userId && role === null) return { outcome: "actor_inactive" };
  const agent = await lockAgent(tx, input.workspaceId, agentId);
  if (!agent) return { outcome: "not_found" };
  if (
    userId &&
    role !== null &&
    !(await holdsRight(tx, input.workspaceId, userId, {
      role,
      action: "agent.manage",
      agentId: agent.id,
    }))
  ) {
    return { outcome: "outranked" };
  }
  return { agent };
}

// Only the agents the reader is inside are in their list or counts, and of
// those not a private one they may not use: the same predicate the start
// decision and /v1/usable-agents read.
function visibleTo(db: Database, workspaceId: string, userId: string) {
  return and(
    insideAgent(db, workspaceId, userId, agents.id),
    agentUsable(db, workspaceId, { userId, keyAgentId: null }, agents.id),
  );
}

/** `later` is left out only where no agent is deleted. */
export function createPostgresAgentStore(
  db: Database,
  later?: AgentLaterWork,
): AgentStore {
  return {
    async list(workspaceId, query, reader) {
      const cursor = query.cursor ? decodeCreatedAtCursor(query.cursor) : null;
      const rows = await db
        .select({
          agent: agentColumns,
          teamName: managingTeamName,
          audienceTeams,
          stopperName: emergencyStopperName,
          awaitingBudget: awaitingBudget(),
          ownerless: withoutManager(db),
          cursorAt: sql<string>`${agents.createdAt}::text`,
        })
        .from(agents)
        .where(
          and(
            eq(agents.workspaceId, workspaceId),
            notDeleted(agents),
            visibleTo(db, workspaceId, reader.userId.toLowerCase()),
            query.q === undefined
              ? undefined
              : or(
                  sql`${agents.name} ILIKE ${containsPattern(query.q)}`,
                  sql`${agents.slug} ILIKE ${containsPattern(query.q)}`,
                ),
            query.ids === undefined
              ? undefined
              : inArray(
                  agents.id,
                  query.ids.map((id) => id.toLowerCase()),
                ),
            // The release's connection is a setting: filtering on it keeps
            // only the agents whose settings the reader reads, so the rows
            // never tell anyone else which connection an agent runs on.
            query.without_manager === undefined
              ? undefined
              : withoutManager(db),
            query.awaiting_budget === undefined ? undefined : agentBudgetZero,
            query.managing_team_id === undefined
              ? undefined
              : eq(agents.managingTeamId, query.managing_team_id),
            query.connection_id === undefined
              ? undefined
              : and(
                  insideAgent(
                    db,
                    workspaceId,
                    reader.userId.toLowerCase(),
                    agents.id,
                  ),
                  sql`exists (select 1 from ${agentReleases} where ${agentReleases.id} = ${agents.activeReleaseId} and ${agentReleases.agentId} = ${agents.id} and ${agentReleases.connectionId} = ${query.connection_id})`,
                ),
            cursor
              ? sql`(${agents.createdAt}, ${agents.id}) < (${cursor.created_at}::timestamptz, ${cursor.id}::uuid)`
              : undefined,
          ),
        )
        .orderBy(desc(agents.createdAt), desc(agents.id))
        .limit(query.limit + 1)
        .catch(rethrowCursorCastError);
      const page = rows.slice(0, query.limit);
      const last = page[page.length - 1];
      return {
        items: page.map((row) =>
          agentOf(
            row.agent,
            row.teamName,
            row.ownerless,
            row.audienceTeams,
            row.stopperName,
            row.awaitingBudget,
          ),
        ),
        next_cursor:
          rows.length > query.limit && last
            ? encodeCreatedAtCursor({
                created_at: last.cursorAt,
                id: last.agent.id,
              })
            : null,
      };
    },

    async listUsable(workspaceId, who, page) {
      const after = page.after ? decodeCreatedAtCursor(page.after) : null;
      const keyAgentId =
        who.keyAgentId !== null && UUID.test(who.keyAgentId)
          ? who.keyAgentId.toLowerCase()
          : null;
      // A key bound to an agent reaches that agent and nothing else.
      if (who.keyAgentId !== null && keyAgentId === null) return [];
      const rows = await db
        .select({
          agent: agentColumns,
          teamName: managingTeamName,
          audienceTeams,
          stopperName: emergencyStopperName,
          awaitingBudget: awaitingBudget(),
          ownerless: withoutManager(db),
          cursorAt: sql<string>`${agents.createdAt}::text`,
        })
        .from(agents)
        .where(
          and(
            eq(agents.workspaceId, workspaceId),
            eq(agents.status, "active"),
            isNotNull(agents.activeReleaseId),
            keyAgentId === null ? undefined : eq(agents.id, keyAgentId),
            agentUsable(db, workspaceId, who, agents.id),
            // A key no person made and no agent holds starts nothing.
            keyAgentId === null && who.userId === null ? sql`false` : undefined,
            after
              ? sql`(${agents.createdAt}, ${agents.id}) > (${after.created_at}::timestamptz, ${after.id}::uuid)`
              : undefined,
          ),
        )
        .orderBy(asc(agents.createdAt), asc(agents.id))
        .limit(page.size)
        .catch(rethrowCursorCastError);
      return rows.map((row) => ({
        agent: agentOf(
          row.agent,
          row.teamName,
          row.ownerless,
          row.audienceTeams,
          row.stopperName,
          row.awaitingBudget,
        ),
        cursor: encodeCreatedAtCursor({
          created_at: row.cursorAt,
          id: row.agent.id,
        }),
      }));
    },

    async count(workspaceId, reader) {
      const person = reader.userId.toLowerCase();
      const [row] = await db
        .select({
          all: sql<number>`count(*)::int`,
          assigned: sql<number>`(count(*) filter (where ${staffsAgent(db, workspaceId, person, agents.id)}))::int`,
          active: sql<number>`(count(*) filter (where ${agents.status} = 'active' and ${agents.activeReleaseId} is not null))::int`,
          draft: sql<number>`(count(*) filter (where ${agents.status} <> 'archived' and ${agents.activeReleaseId} is null))::int`,
          inactive: sql<number>`(count(*) filter (where ${agents.status} = 'archived' or (${agents.status} <> 'active' and ${agents.activeReleaseId} is not null)))::int`,
          ownerless: sql<number>`(count(*) filter (where ${withoutManager(db)}))::int`,
          awaitingBudget: sql<number>`(count(*) filter (where ${agentBudgetZero}))::int`,
          slackInstalled: sql<number>`(count(*) filter (where ${agents.status} <> 'archived' and ${slackInstalledNow(db, workspaceId, agents.id)}))::int`,
        })
        .from(agents)
        .where(
          and(
            eq(agents.workspaceId, workspaceId),
            notDeleted(agents),
            visibleTo(db, workspaceId, person),
          ),
        );
      return {
        all: row?.all ?? 0,
        assigned: row?.assigned ?? 0,
        active: row?.active ?? 0,
        draft: row?.draft ?? 0,
        inactive: row?.inactive ?? 0,
        without_manager: row?.ownerless ?? 0,
        awaiting_budget: row?.awaitingBudget ?? 0,
        slack_installed: row?.slackInstalled ?? 0,
      };
    },

    summaries: (workspaceId, agentIds, viewer) =>
      agentSummaries(db, workspaceId, agentIds, viewer),

    get: (workspaceId, agentId) => detailOf(db, workspaceId, agentId),
    repositoryConfigs: (workspaceId, agentId, pin) =>
      agentRepositoryConfigs(db, workspaceId, agentId, pin),

    async findVersion(workspaceId, agentId, versionId) {
      const [row] = await db
        .select({ version: agentVersions })
        .from(agentVersions)
        .innerJoin(agents, eq(agents.id, agentVersions.agentId))
        .where(
          and(
            eq(agentVersions.id, versionId),
            eq(agents.id, agentId),
            eq(agents.workspaceId, workspaceId),
          ),
        )
        .limit(1);
      return row ? versionOf(row.version) : null;
    },

    findRelease: (workspaceId, releaseId) =>
      findRelease(db, workspaceId, releaseId),
    forOneRead() {
      const one = oneRead(db);
      return {
        findRelease: (workspaceId, releaseId) =>
          findRelease(one, workspaceId, releaseId),
      };
    },

    async agentStatus(workspaceId, agentId) {
      const [row] = await db
        .select({ status: agents.status })
        .from(agents)
        .where(and(eq(agents.id, agentId), eq(agents.workspaceId, workspaceId)))
        .limit(1);
      return (row?.status as AgentStatus | undefined) ?? null;
    },

    budgetZeroReader: (workspaceId, agentId, userId) =>
      readBudgetZeroReader(db, workspaceId, agentId, userId),

    releaseSuperseded: (workspaceId, agentId, releaseId) =>
      releaseSuperseded(db, agentId, releaseId, workspaceId),

    create(input) {
      return db.transaction(async (tx) => {
        if (!(await actorStillMember(tx, input.principal))) {
          return { outcome: "actor_inactive" };
        }
        const role = await lockedRole(tx, input.workspaceId, input.createdBy);
        if (
          role === null ||
          !(await lockWritePermission(
            tx,
            input.workspaceId,
            input.createdBy,
            "agent.create",
          ))
        ) {
          return { outcome: "actor_inactive" };
        }
        const budget = input.monthlyBudget;
        if (budget && !roleHolds(role, "agent.budget.manage")) {
          return { outcome: "outranked" };
        }
        // Locked as the managing-team rule's trigger locks it, before
        // managingTeamAllowed share-locks it (a second, stronger lock would
        // deadlock two creations on one team). A removal of its last active
        // member then waits for this agent, and its trigger sees it.
        if (UUID.test(input.managingTeam.id)) {
          await lockTeamsForRule(tx, [input.managingTeam.id.toLowerCase()]);
        }
        const allowed = await managingTeamAllowed(
          tx,
          input.workspaceId,
          input.managingTeam.id,
          {
            userId: input.createdBy,
            manager: roleHolds(role, "agent.managers.manage"),
          },
        );
        if (allowed !== "ok") return { outcome: allowed };
        if (!(await teamHasManager(tx, input.managingTeam.id.toLowerCase()))) {
          return { outcome: "team_empty" };
        }
        const [workspace] = await tx
          .select({ packages: newAgentPackages })
          .from(workspaces)
          .where(eq(workspaces.id, input.workspaceId));
        const packagesEnabled = workspace?.packages ?? false;
        const agentId = randomUUID();
        const inserted = await tx
          .insert(agents)
          .values({
            id: agentId,
            workspaceId: input.workspaceId,
            slug: input.slug,
            name: input.name,
            description: input.description ?? null,
            ...(await newCharacter(tx, input, agentId)),
            managingTeamId: input.managingTeam.id.toLowerCase(),
            packagesEnabled,
            conversationShadowAwaitsInvite: true,
            createdBy: input.createdBy,
          })
          .onConflictDoNothing({
            target: [agents.workspaceId, agents.slug],
            where: notDeleted(agents),
          })
          .returning({ id: agents.id });
        if (inserted.length === 0) return { outcome: "slug_taken" };
        const budgetUsd = toStoredCost(budget?.costUsd ?? 0);
        if (budgetUsd > 0) {
          await saveBudgetLimit(
            tx,
            input.workspaceId,
            { kind: "agent", agentId },
            { costUsd: budgetUsd },
          );
        }
        await tx.insert(agentVersions).values({
          id: randomUUID(),
          agentId,
          versionNo: 1,
          card: input.card,
          contentSha256: input.contentSha256,
          createdBy: input.createdBy,
        });
        // Every agent starts usable by the whole workspace.
        await tx.insert(agentUsage).values({
          agentId,
          workspaceId: input.workspaceId,
          updatedBy: input.createdBy,
        });
        // Whoever creates an agent administers it.
        await tx.insert(agentAdmins).values({
          workspaceId: input.workspaceId,
          agentId,
          userId: input.createdBy,
          createdBy: input.createdBy,
        });
        const defaults = await installDefaultsForNewAgent(tx, {
          workspaceId: input.workspaceId,
          agentId,
          createdBy: input.createdBy,
        });
        await writeReceipt(tx, input.principal, {
          operation: "create_agent",
          workspaceId: input.workspaceId,
          agentId,
          result: {
            managing_team_id: input.managingTeam.id.toLowerCase(),
            monthly_budget_usd: budgetUsd,
            packages_enabled: packagesEnabled,
            default_skills: defaults.skills,
            workspace_mcp_servers_off: defaults.mcpServersOff,
          },
        });
        const detail = await detailOf(tx, input.workspaceId, agentId);
        if (!detail) throw new Error(`agent ${agentId} vanished in its tx`);
        return { outcome: "created", detail };
      });
    },

    update(input) {
      return db.transaction(async (tx) => {
        const locked = await lockAgentToChange(tx, input, input.agentId);
        if ("outcome" in locked) return locked;
        const { agent } = locked;
        // Before any write: a request that left values out was built from an
        // agent that has since moved.
        const basedOn = input.behavior?.basedOn;
        if (
          basedOn !== undefined &&
          (agent.behaviorRevision !== basedOn.behaviorRevision ||
            agent.activationRevision !== basedOn.activationRevision)
        ) {
          return { outcome: "stale" };
        }
        if (input.securityLevel !== undefined) {
          input.checkSecurityLevel?.(
            agent.securityLevel as Agent["security_level"],
          );
        }
        let changed = false;
        let saved: SavedBehavior | null = null;
        if (input.name !== undefined) {
          const renamed = await tx
            .update(agents)
            .set({ name: input.name, updatedAt: DB_NOW })
            .where(
              and(
                eq(agents.id, agent.id),
                sql`${agents.name} IS DISTINCT FROM ${input.name}`,
              ),
            )
            .returning({ id: agents.id });
          changed ||= renamed.length > 0;
        }
        if (input.description !== undefined) {
          const described = await tx
            .update(agents)
            .set({ description: input.description, updatedAt: DB_NOW })
            .where(
              and(
                eq(agents.id, agent.id),
                sql`${agents.description} IS DISTINCT FROM ${input.description}`,
              ),
            )
            .returning({ id: agents.id });
          changed ||= described.length > 0;
        }
        const redrawn = await redrawCharacter(tx, agent, input.character);
        changed ||= redrawn !== null;
        let packages: boolean | null = null;
        if (input.packagesEnabled !== undefined) {
          const flipped = await tx
            .update(agents)
            .set({ packagesEnabled: input.packagesEnabled, updatedAt: DB_NOW })
            .where(
              and(
                eq(agents.id, agent.id),
                sql`${agents.packagesEnabled} IS DISTINCT FROM ${input.packagesEnabled}`,
              ),
            )
            .returning({ id: agents.id });
          if (flipped.length > 0) {
            changed = true;
            packages = input.packagesEnabled;
          }
        }
        let level: string | null = null;
        if (input.securityLevel !== undefined) {
          const moved = await tx
            .update(agents)
            .set({ securityLevel: input.securityLevel, updatedAt: DB_NOW })
            .where(
              and(
                eq(agents.id, agent.id),
                sql`${agents.securityLevel} IS DISTINCT FROM ${input.securityLevel}`,
              ),
            )
            .returning({ id: agents.id });
          if (moved.length > 0) {
            changed = true;
            level = input.securityLevel;
          }
        }
        let docker: string | null = null;
        if (input.dockerPolicy !== undefined) {
          const moved = await tx
            .update(agents)
            .set({ dockerPolicy: input.dockerPolicy, updatedAt: DB_NOW })
            .where(
              and(
                eq(agents.id, agent.id),
                sql`${agents.dockerPolicy} IS DISTINCT FROM ${input.dockerPolicy}`,
              ),
            )
            .returning({ id: agents.id });
          if (moved.length > 0) {
            changed = true;
            docker = input.dockerPolicy;
          }
        }
        let account: boolean | null = null;
        if (input.agentAccountPublicChannels !== undefined) {
          const flipped = await tx
            .update(agents)
            .set({
              agentAccountPublicChannels: input.agentAccountPublicChannels,
              updatedAt: DB_NOW,
            })
            .where(
              and(
                eq(agents.id, agent.id),
                sql`${agents.agentAccountPublicChannels} IS DISTINCT FROM ${input.agentAccountPublicChannels}`,
              ),
            )
            .returning({ id: agents.id });
          if (flipped.length > 0) {
            changed = true;
            account = input.agentAccountPublicChannels;
          }
        }
        if (input.card !== undefined) {
          const [latest] = await tx
            .select({ versionNo: max(agentVersions.versionNo) })
            .from(agentVersions)
            .where(eq(agentVersions.agentId, agent.id));
          const added = await tx
            .insert(agentVersions)
            .values({
              id: randomUUID(),
              agentId: agent.id,
              versionNo: (latest?.versionNo ?? 0) + 1,
              card: input.card.card,
              contentSha256: input.card.contentSha256,
              createdBy: input.updatedBy,
            })
            .onConflictDoNothing({
              target: [agentVersions.agentId, agentVersions.contentSha256],
            })
            .returning({ id: agentVersions.id });
          if (added.length > 0) {
            changed = true;
            await tx
              .update(agents)
              .set({ updatedAt: DB_NOW })
              .where(eq(agents.id, agent.id));
          }
          const { behavior } = input;
          if (behavior !== undefined) {
            const [stored] = await tx
              .select({ id: agentVersions.id })
              .from(agentVersions)
              .where(
                and(
                  eq(agentVersions.agentId, agent.id),
                  eq(agentVersions.contentSha256, input.card.contentSha256),
                ),
              )
              .limit(1);
            if (!stored)
              throw new Error(`version of agent ${agent.id} vanished`);
            const same =
              (await activeBehaviorKey(tx, agent.activeReleaseId)) ===
              behaviorKey(
                input.card.card,
                input.card.card.model,
                behavior.connectionId,
              );
            // Every intent to change behavior takes a revision, a repeat of
            // what runs included: it is what retires a save still in flight.
            const [taken] = await tx
              .update(agents)
              .set({
                behaviorRevision: sql`${agents.behaviorRevision} + 1`,
                updatedAt: DB_NOW,
                ...(same
                  ? {
                      draftVersionId: null,
                      draftConnectionId: null,
                      draftFailure: null,
                    }
                  : {
                      draftVersionId: stored.id,
                      draftConnectionId: behavior.connectionId,
                      draftFailure: null,
                    }),
              })
              .where(eq(agents.id, agent.id))
              .returning({ revision: agents.behaviorRevision });
            if (!taken) throw new Error(`agent ${agent.id} vanished in its tx`);
            changed ||= !same;
            saved = {
              status: same ? "unchanged" : "pending",
              versionId: stored.id,
              behaviorRevision: taken.revision,
            };
          }
        }
        if (changed) {
          await writeReceipt(tx, input.principal, {
            operation: "update_agent",
            workspaceId: input.workspaceId,
            agentId: agent.id,
            ...(packages === null &&
            level === null &&
            docker === null &&
            account === null &&
            redrawn === null
              ? {}
              : {
                  result: {
                    ...redrawn,
                    ...(account === null
                      ? {}
                      : { agent_account_public_channels: account }),
                    ...(docker === null
                      ? {}
                      : {
                          docker_policy: docker,
                          docker_policy_before: agent.dockerPolicy,
                        }),
                    ...(packages === null
                      ? {}
                      : {
                          packages_enabled: packages,
                          packages_enabled_before: agent.packagesEnabled,
                        }),
                    ...(level === null
                      ? {}
                      : {
                          security_level: level,
                          security_level_before: agent.securityLevel,
                        }),
                  },
                }),
          });
        }
        const detail = await detailOf(tx, input.workspaceId, agent.id);
        if (!detail) throw new Error(`agent ${agent.id} vanished in its tx`);
        return { outcome: "updated", detail, saved };
      });
    },

    archive(input) {
      if (later === undefined) {
        throw new Error("agent store: a deletion needs the later work it ends");
      }
      return transactionWithBindingRetry(db, async (tx, attempt) => {
        // Membership, then the agent's keys, its sessions, then the agent: the
        // order a session start takes them in (requester-locks.ts). The issue
        // lock first keeps a new key out of the set locked here, and one
        // deletion of the agent behind another.
        await lockAgentKeyIssue(tx, input.agentId);
        const userId = input.principal.actor?.userId;
        if (userId) await lockedRole(tx, input.workspaceId, userId);
        await tx
          .select({ id: apiKeys.id })
          .from(apiKeys)
          .where(
            and(
              eq(apiKeys.workspaceId, input.workspaceId),
              eq(apiKeys.agentId, input.agentId),
              isNull(apiKeys.revokedAt),
            ),
          )
          .orderBy(apiKeys.id)
          .for("update");
        // Judged before anything is stopped, the agent's row not held yet: an
        // input holds its session and then reads the agent.
        const [there] = await tx
          .select({ id: agents.id })
          .from(agents)
          .where(
            and(
              eq(agents.id, input.agentId),
              eq(agents.workspaceId, input.workspaceId),
              notDeleted(agents),
            ),
          );
        if (!there) return { outcome: "not_found" };
        const right = await callerHoldsRight(
          tx,
          input.principal,
          input.workspaceId,
          input.agentId,
          "agent.manage",
        );
        if ("outcome" in right) return right;
        await later.lock(tx, input);
        const { agent, stopped, cancelledRequests } = await stopForDeletion(
          tx,
          input,
          attempt,
          () => lockAgent(tx, input.workspaceId, input.agentId),
        );
        await tx
          .update(agents)
          .set({
            status: "archived",
            deletedAt: DB_NOW,
            deletedBy: input.deletedBy,
            updatedAt: DB_NOW,
          })
          .where(eq(agents.id, agent.id));
        const ended = { workspaceId: input.workspaceId, agentId: agent.id };
        const { routineIds, memoryFiles } = await later.end(tx, ended);
        // Before the identities, which would revoke their installs' bindings
        // without naming them for the receipt.
        const bindings = await tx
          .update(surfaceBindings)
          .set({
            status: "revoked",
            home: false,
            revokedAt: DB_NOW,
            updatedAt: DB_NOW,
            revision: sql`${surfaceBindings.revision} + 1`,
          })
          .where(
            and(
              eq(surfaceBindings.agentId, agent.id),
              isNull(surfaceBindings.revokedAt),
            ),
          )
          .returning({ id: surfaceBindings.id });
        const identityIds = await revokeAgentIdentities(
          tx,
          agent.id,
          input.deletedBy,
        );
        await destroyAgentSlackAppSecrets(tx, ended, routineIds);
        await dropWorkspaceMcpConnectionsOf(tx, input.workspaceId, {
          kind: "agent",
          agentId: agent.id as AgentId,
        });
        await dropAgentApiConnections(
          tx,
          parseWorkspaceId(input.workspaceId),
          parseAgentId(agent.id),
        );
        await dropUnlistenedBuffer(tx, { agentId: agent.id });
        const keys = await tx
          .update(apiKeys)
          .set({ revokedAt: DB_NOW })
          .where(and(eq(apiKeys.agentId, agent.id), isNull(apiKeys.revokedAt)))
          .returning({ id: apiKeys.id });
        // Left, they would keep a version they name from being archived.
        const attachments = await tx
          .delete(extensionAttachments)
          .where(eq(extensionAttachments.agentId, agent.id))
          .returning({ id: extensionAttachments.id });
        const receiptId = await writeReceipt(tx, input.principal, {
          operation: "delete_agent",
          workspaceId: input.workspaceId,
          agentId: agent.id,
          result: {
            agent_identity_ids: identityIds,
            surface_binding_ids: bindings.map((row) => row.id),
            api_key_ids: keys.map((row) => row.id),
            stopped,
            cancelled_requests: cancelledRequests,
            memory_files: memoryFiles,
            ...(routineIds.length === 0 ? {} : { routine_ids: routineIds }),
            ...(attachments.length === 0
              ? {}
              : { extension_attachment_ids: attachments.map((row) => row.id) }),
          },
        });
        return { outcome: "archived", receiptId };
      });
    },

    async recordDraftFailure(input) {
      const failed = await db
        .update(agents)
        .set({ draftFailure: storedReason(input.failure), updatedAt: DB_NOW })
        .where(
          and(
            eq(agents.id, input.agentId),
            eq(agents.workspaceId, input.workspaceId),
            eq(agents.behaviorRevision, input.behaviorRevision),
            eq(agents.draftVersionId, input.draftVersionId),
          ),
        )
        .returning({ id: agents.id });
      return failed.length > 0;
    },

    holdsSave(input) {
      return db.transaction(async (tx) => {
        const [agent] = await tx
          .select({
            behaviorRevision: agents.behaviorRevision,
            draftVersionId: agents.draftVersionId,
          })
          .from(agents)
          .where(
            and(
              eq(agents.id, input.agentId),
              eq(agents.workspaceId, input.workspaceId),
            ),
          )
          .for("share");
        return (
          agent?.behaviorRevision === input.behaviorRevision &&
          agent.draftVersionId === input.draftVersionId
        );
      });
    },

    async hasGitHubSettings(agentId) {
      const [row] = await db
        .select({ agentId: agentGitHubSettings.agentId })
        .from(agentGitHubSettings)
        .where(eq(agentGitHubSettings.agentId, agentId.toLowerCase()))
        .limit(1);
      return row !== undefined;
    },

    insertRelease(input) {
      const { release } = input;
      return db.transaction(async (tx) => {
        // A release's label counts the agent's earlier releases in the same
        // second, so releases are made one at a time per agent and stamped
        // after the lock: the label they answer with is the one they keep.
        const held = await lockAgentToChange(tx, input, release.agent_id);
        if ("outcome" in held) return held;
        const locked = held.agent;
        // Agent row locked, settings row next: the session start's order.
        if (input.refuseGitHubWhenSettings === true) {
          const [row] = await tx
            .select({ agentId: agentGitHubSettings.agentId })
            .from(agentGitHubSettings)
            .where(eq(agentGitHubSettings.agentId, release.agent_id))
            .for("share");
          if (row !== undefined) {
            return { outcome: "github_settings_exist" as const };
          }
        }
        const [owned] = await tx
          .select({ id: agentVersions.id })
          .from(agentVersions)
          .innerJoin(agents, eq(agents.id, agentVersions.agentId))
          .where(
            and(
              eq(agentVersions.id, release.version_id),
              eq(agents.id, release.agent_id),
              eq(agents.workspaceId, input.workspaceId),
            ),
          )
          .limit(1);
        if (!owned) return { outcome: "not_found" };
        const [inserted] = await tx
          .insert(agentReleases)
          .values({
            id: release.id,
            agentId: release.agent_id,
            versionId: release.version_id,
            cardSha256: release.card_sha256,
            connectionId: release.connection_id,
            repositoryId: release.repository_id,
            runtimeConfigSnapshot: release.runtime_config_snapshot,
            effectiveTools: release.effective_tools,
            policyPins: release.policy_pins,
            instructionsSnapshot: release.instructions_snapshot,
            instructionsLength: release.instructions_length ?? null,
            createdBy: release.created_by,
            runtimeSpec: release.spec.runtime_spec,
            specSource: release.spec.spec_source,
            specSourceDigest: release.spec.spec_source_digest,
            specDigest: release.spec.spec_digest,
            createdAt: sql`clock_timestamp()`,
          })
          .onConflictDoNothing({ target: agentReleases.id })
          .returning({ id: agentReleases.id });
        const [stored] = await readReleases(
          tx,
          eq(agentReleases.id, release.id),
        );
        if (!stored) throw new Error(`release ${release.id} vanished`);
        // Only a same-id row a newer build wrote reads otherwise.
        if (!readable(stored)) {
          throw new Error(`release ${release.id} is not readable here`);
        }
        if (!inserted) return { outcome: "exists", release: stored };
        const receiptId = await writeReceipt(tx, input.principal, {
          operation: "save_agent_settings",
          workspaceId: input.workspaceId,
          agentId: release.agent_id,
          result: {
            settings_id: release.id,
            reason: input.reason ?? null,
            ...(await githubChange(
              tx,
              release.id,
              locked?.activeReleaseId ?? null,
            )),
          },
        });
        await tx.insert(agentActivationEvents).values({
          id: randomUUID(),
          workspaceId: input.workspaceId,
          agentId: release.agent_id,
          kind: "release_created",
          releaseId: release.id,
          actorUserId: release.created_by,
          actor: receiptActorOf(input.principal),
          receiptId,
        });
        return { outcome: "created", release: stored };
      });
    },

    activate(input): Promise<ActivateResult> {
      return db.transaction(async (tx) => {
        // The lock queues concurrent activations; the UPDATE below is the
        // compare-and-swap each of them is then judged by.
        const locked = await lockAgentToChange(tx, input, input.agentId);
        if ("outcome" in locked) return locked;
        const { agent } = locked;
        const current = agent.activationRevision;
        if (input.runtimeKinds !== undefined) {
          const [stored] = await tx
            .select({ snapshot: agentReleases.runtimeConfigSnapshot })
            .from(agentReleases)
            .where(eq(agentReleases.id, input.releaseId))
            .limit(1);
          if (
            stored !== undefined &&
            !storedRuntimeRuns(
              stored.snapshot as Record<string, unknown>,
              input.runtimeKinds,
            )
          ) {
            return { outcome: "runtime_unsupported" };
          }
        }
        const { intent } = input;
        // First, ahead of the early return below: a save a newer intent has
        // replaced must not finish, even when its release is already active.
        if (
          intent?.kind === "save" &&
          (agent.behaviorRevision !== intent.behaviorRevision ||
            agent.draftVersionId !== intent.draftVersionId)
        ) {
          return { outcome: "superseded" };
        }
        // A release that runs what the draft holds publishes that draft (a
        // save made with `activate: false`); any other, a rollback say,
        // leaves it waiting.
        const [target] =
          intent?.kind !== "save" && agent.draftVersionId !== null
            ? await tx
                .select({
                  versionId: agentReleases.versionId,
                  connectionId: agentReleases.connectionId,
                })
                .from(agentReleases)
                .where(eq(agentReleases.id, input.releaseId))
                .limit(1)
            : [];
        const draftPublished =
          target !== undefined &&
          target.versionId === agent.draftVersionId &&
          target.connectionId === agent.draftConnectionId;
        const clearDraft = {
          draftVersionId: null,
          draftConnectionId: null,
          draftFailure: null,
        };
        const intentColumns =
          intent?.kind === "save"
            ? clearDraft
            : intent?.kind === "direct"
              ? {
                  behaviorRevision: sql`${agents.behaviorRevision} + 1`,
                  ...(draftPublished ? clearDraft : {}),
                }
              : draftPublished
                ? clearDraft
                : {};
        // expected + 1: a retry of a request whose first attempt already swapped.
        if (
          agent.activeReleaseId === input.releaseId &&
          (current === input.expectedRevision ||
            current === input.expectedRevision + 1)
        ) {
          if (intent !== undefined) {
            await tx
              .update(agents)
              .set({ ...intentColumns, updatedAt: DB_NOW })
              .where(eq(agents.id, agent.id));
          }
          return {
            outcome: "unchanged",
            revision: current,
            previousReleaseId: null,
          };
        }
        const [swapped] = await tx
          .update(agents)
          .set({
            activeReleaseId: input.releaseId,
            activationRevision: sql`${agents.activationRevision} + 1`,
            updatedAt: DB_NOW,
            ...intentColumns,
          })
          .where(
            and(
              eq(agents.id, agent.id),
              eq(agents.activationRevision, input.expectedRevision),
            ),
          )
          .returning({ revision: agents.activationRevision });
        if (!swapped) {
          return {
            outcome: "conflict",
            activeReleaseId: agent.activeReleaseId,
            revision: current,
          };
        }
        await tx
          .update(agentReleases)
          .set({ approvedBy: input.approvedBy, approvedAt: DB_NOW })
          .where(
            and(
              eq(agentReleases.id, input.releaseId),
              sql`${agentReleases.approvedBy} IS NULL`,
            ),
          );
        const receiptId = await writeReceipt(tx, input.principal, {
          operation: "activate_agent",
          workspaceId: input.workspaceId,
          agentId: agent.id,
          result: {
            settings_id: input.releaseId,
            previous_settings_id: agent.activeReleaseId,
            activation_revision: swapped.revision,
            reason: input.reason ?? null,
            ...(await githubChange(tx, input.releaseId, agent.activeReleaseId)),
          },
        });
        await tx.insert(agentActivationEvents).values({
          id: randomUUID(),
          workspaceId: input.workspaceId,
          agentId: agent.id,
          kind: "activated",
          releaseId: input.releaseId,
          previousReleaseId: agent.activeReleaseId,
          activationRevision: swapped.revision,
          actorUserId: input.approvedBy,
          actor: receiptActorOf(input.principal),
          receiptId,
        });
        return {
          outcome: "activated",
          revision: swapped.revision,
          previousReleaseId: agent.activeReleaseId,
          receiptId,
        };
      });
    },
  };
}
