import { randomUUID } from "node:crypto";
import {
  SLACK_APP_SECRET_PURPOSE_VALUES,
  type SlackAppSecretPurpose,
  type SlackAppSettings,
} from "@werft-ai/contracts";
import {
  changedList,
  type DeletionRecords,
  type MadeSurfaceApp,
  receiptActorOf,
  type SecretBox,
  type SecretOwner,
  type SecretSlot,
  type SecretSummary,
  type SurfaceAppActor,
  type SurfaceAppAgent,
  type SurfaceAppRecord,
  type SurfaceAppStore,
  type SurfaceEventsCheck,
  secretOwnerRef,
} from "@werft-ai/platform";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import {
  holdsRight,
  lockedRole,
  werftBotUserIds,
} from "../access-control/index.ts";
import { UUID } from "../control-shared.ts";
import { DB_NOW } from "../db-clock.ts";
import { storePendingRecords } from "../deletion-records.ts";
import type { Database } from "../queries.ts";
import {
  agentIdentities,
  agentReleases,
  agents,
  agentVersions,
  secretValues,
  slackAppCleanups,
  slackApps,
  slackInstallations,
  surfaceBindings,
  workspaces,
} from "../schema.ts";
import {
  deleteSecretInTx,
  describeSecrets,
  readSecretInTx,
  secretSummaryKey,
  secretTransaction,
  writeSecretInTx,
} from "../secrets/index.ts";
import {
  insertPrincipalReceipt,
  mergeReceiptResult,
} from "../sessions/index.ts";
import { notDeleted } from "../soft-delete.ts";
import { takeLastNotice } from "./member-notices.ts";
import { noticeLocale } from "./notice-locale.ts";
import {
  bookSlackAppCleanup,
  recheckSlackAppCleanup,
  slackAppCleanupStore,
} from "./slack-app-cleanups.ts";
import { closeSlackApp } from "./slack-app-close.ts";
import { slackFeatureSettings } from "./slack-app-features.ts";
import { introductionOf, questionsOf } from "./slack-app-questions.ts";
import { endBotToken } from "./slack-card-token.ts";

type Row = typeof slackApps.$inferSelect;

/**
 * The receipt of a change to the bots an agent answers, written in the
 * transaction that changed the list. Nothing is written when the list holds
 * the same bots as before.
 */
async function writeAllowedBotsReceipt(
  tx: Database,
  input: {
    workspaceId: string;
    agentId: string;
    by: ReceiptBy;
    before: readonly string[];
    after: readonly string[];
  },
): Promise<void> {
  const added = input.after.filter((id) => !input.before.includes(id));
  const removed = input.before.filter((id) => !input.after.includes(id));
  if (added.length + removed.length === 0) return;
  const person = input.by === "operator_cli" ? null : input.by.userId;
  await insertPrincipalReceipt(
    tx,
    input.by === "operator_cli" ? null : input.by,
    {
      id: randomUUID(),
      ownerId: input.workspaceId,
      operation: "set_slack_allowed_bots",
      targetRef: {
        resource: { kind: "agent", id: input.agentId },
        workspace_id: input.workspaceId,
      },
      status: "succeeded",
      result: {
        agent_id: input.agentId,
        added,
        removed,
        count_before: input.before.length,
        count_after: input.after.length,
        by: person === null ? "operator_cli" : "web",
      },
      ...(person === null
        ? {}
        : {
            actor: {
              principal: { kind: "user", id: person },
              actor_user_id: person,
              agent_id: null,
            },
          }),
    },
  );
}

/**
 * The receipt of an approval in Slack, started or come back: which app and
 * the scopes, asked for or granted. No token or install state is ever in it.
 */
export async function writeApprovalReceipt(
  tx: Database,
  operation: "start_slack_app_approval" | "approve_slack_app",
  input: {
    app: Pick<Row, "id" | "workspaceId" | "agentId" | "appId">;
    actor: SurfaceAppActor;
    scopes: readonly string[];
  },
): Promise<void> {
  const { app } = input;
  const principal = input.actor?.principal ?? null;
  await insertPrincipalReceipt(tx, principal, {
    id: randomUUID(),
    ownerId: app.workspaceId,
    operation,
    targetRef: {
      resource: { kind: "agent", id: app.agentId },
      workspace_id: app.workspaceId,
    },
    status: "succeeded",
    result: {
      slack_app_id: app.id,
      app_id: app.appId,
      agent_id: app.agentId,
      scopes: [...input.scopes],
    },
    actor: principal && receiptActorOf(principal),
  });
}

function receiptBy(actor: SurfaceAppActor): ReceiptBy {
  if (actor === null) return "operator_cli";
  const userId = actor.principal.actor?.userId;
  if (!userId) throw new Error("actor without a user passed actorRefusal");
  return { userId, requestId: actor.principal.requestId ?? null };
}

type ReceiptBy = "operator_cli" | { userId: string; requestId: string | null };

const LIVE_STATES = ["creating", "created", "deleting"] as const;

export const secretSlot = (
  row: Pick<Row, "workspaceId" | "id">,
  purpose: SlackAppSecretPurpose,
): SecretSlot => ({
  workspaceId: row.workspaceId,
  owner: { kind: "slack_app", id: row.id },
  purpose,
});

/** The name a secret goes by outside the store, e.g. an identity's `credential_ref`. */
export function slackAppSecretRef(
  slackAppId: string,
  purpose: SlackAppSecretPurpose,
): string {
  return `${secretOwnerRef({ kind: "slack_app", id: slackAppId })}/${purpose}`;
}

async function recordOf(db: Database, row: Row): Promise<SurfaceAppRecord> {
  return recordFrom(
    row,
    await describeSecrets(db, row.workspaceId, [appOwner(row)]),
    await slackFeatureSettings(db, row.agentId === null ? [] : [row.agentId]),
  );
}

const appOwner = (row: Pick<Row, "id">): SecretOwner => ({
  kind: "slack_app",
  id: row.id,
});

const EVENTS_RECEIVED_STEP_MS = 60_000;

// One app once Slack has made it, as the conditions of an `and`.
export const createdApp = (workspaceId: string, slackAppId: string) => [
  eq(slackApps.workspaceId, workspaceId),
  eq(slackApps.id, slackAppId),
  eq(slackApps.state, "created"),
];

/** Whether the bot of the enclosing query's `slack_apps` row is installed. */
export const botInstalled = (db: Database) =>
  sql<boolean>`exists (${db
    .select({ one: sql`1` })
    .from(agentIdentities)
    .where(
      and(
        eq(agentIdentities.workspaceId, slackApps.workspaceId),
        eq(agentIdentities.agentId, slackApps.agentId),
        eq(agentIdentities.provider, "slack_bot"),
        eq(agentIdentities.status, "active"),
      ),
    )})`;

const eventsColumns = (events: SurfaceEventsCheck) => ({
  eventsState: events.state,
  eventsCheckedAt:
    events.checked_at === null ? null : new Date(events.checked_at),
  eventsError: events.error ?? null,
  updatedAt: DB_NOW,
});

/**
 * What a begin does about the live app it found: reports one Slack has made
 * or is still making, or abandons a lost `creating` row the caller asked to
 * replace. Undefined when nothing stands in the way of a new one.
 */
async function standingApp(
  tx: Database,
  live: Row | undefined,
  input: { staleBefore: Date; replaceUncertain: boolean },
) {
  if (!live) return undefined;
  if (live.state !== "creating") {
    return { outcome: "exists" as const, app: await recordOf(tx, live) };
  }
  const uncertain = live.createdAt < input.staleBefore;
  if (!(uncertain && input.replaceUncertain)) {
    return {
      outcome: "creating" as const,
      app: await recordOf(tx, live),
      uncertain,
    };
  }
  await tx
    .update(slackApps)
    .set({ state: "abandoned", updatedAt: DB_NOW })
    .where(eq(slackApps.id, live.id));
  return undefined;
}

function recordFrom(
  row: Row,
  summaries: ReadonlyMap<string, SecretSummary>,
  settingsOf: (agentId: string | null) => readonly string[],
): SurfaceAppRecord {
  const ownerRef = secretOwnerRef(appOwner(row));
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    kind: row.kind,
    agentId: row.agentId,
    state: row.state,
    appId: row.appId,
    clientId: row.clientId,
    redirectUrl: row.redirectUrl,
    createdByTokenUser: row.createdByTokenUser,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    events: {
      state: row.eventsState,
      checked_at: row.eventsCheckedAt?.toISOString() ?? null,
      url: row.eventsUrl,
      ...(row.eventsError === null ? {} : { error: row.eventsError }),
      ...(row.eventsReceivedAt === null
        ? {}
        : { last_received_at: row.eventsReceivedAt.toISOString() }),
    },
    manifestSync:
      row.manifestSyncCheckedAt === null
        ? null
        : {
            error: row.manifestSyncError,
            checked_at: row.manifestSyncCheckedAt.toISOString(),
          },
    botScopes: row.botScopes,
    featureSettings: settingsOf(row.agentId),
    secrets: Object.fromEntries(
      SLACK_APP_SECRET_PURPOSE_VALUES.map((purpose) => [
        purpose,
        summaries.get(secretSummaryKey(ownerRef, purpose)) ?? null,
      ]),
    ) as SurfaceAppRecord["secrets"],
  };
}

// The actor's role and agent manager row as they stand under share locks, so
// a demotion committed after the policy's decision is seen here.
export async function actorRefusal(
  tx: Database,
  workspaceId: string,
  agentId: string | null,
  actor: SurfaceAppActor,
): Promise<"actor_inactive" | "outranked" | null> {
  if (actor === null) return null;
  const userId = actor.principal.actor?.userId;
  if (!userId) return "actor_inactive";
  const role = await lockedRole(tx, workspaceId, userId);
  if (role === null) return "actor_inactive";
  return (await holdsRight(tx, workspaceId, userId, {
    role,
    action: actor.action,
    agentId,
  }))
    ? null
    : "outranked";
}

async function agentForApp(
  tx: Database,
  workspaceId: string,
  agentId: string,
): Promise<(SurfaceAppAgent & { active: boolean }) | null> {
  const [agent] = await tx
    .select({
      id: agents.id,
      name: agents.name,
      slug: agents.slug,
      status: agents.status,
      activeReleaseId: agents.activeReleaseId,
      description: agents.description,
    })
    .from(agents)
    .where(and(eq(agents.id, agentId), eq(agents.workspaceId, workspaceId)))
    // Requests for this agent's app queue here, so two never both find no
    // app and both begin one.
    .for("no key update");
  if (!agent || agent.status === "archived") return null;
  if (agent.activeReleaseId === null) {
    return {
      id: agent.id,
      name: agent.name,
      slug: agent.slug,
      role: "",
      active: false,
    };
  }
  const [version] = await tx
    .select({
      card: agentVersions.card,
      language: noticeLocale(sql`${agentReleases.id}`, sql`NULL`),
      questions: questionsOf(
        agentId,
        introductionOf(
          sql`${agentVersions.card}`,
          sql`${agent.description}::text`,
        ),
      ),
    })
    .from(agentReleases)
    .innerJoin(agentVersions, eq(agentVersions.id, agentReleases.versionId))
    .where(
      and(
        eq(agentReleases.agentId, agentId),
        eq(agentReleases.id, agent.activeReleaseId),
      ),
    );
  const role = (version?.card as { role?: unknown } | undefined)?.role;
  return {
    id: agent.id,
    name: agent.name,
    slug: agent.slug,
    // An agent made without a role has an empty one, and Slack rejects an
    // empty app description, so its own description stands in.
    role:
      typeof role === "string" && role.trim() !== ""
        ? role
        : (agent.description ?? ""),
    language: version?.language ?? null,
    questions: version?.questions ?? null,
    active: true,
  };
}

async function lockedApp(
  tx: Database,
  workspaceId: string,
  slackAppId: string,
): Promise<Row | undefined> {
  const [row] = await tx
    .select()
    .from(slackApps)
    .where(
      and(eq(slackApps.id, slackAppId), eq(slackApps.workspaceId, workspaceId)),
    )
    .for("update");
  return row;
}

/**
 * Before a secret write: the app's agent, locked ahead of the app as an
 * archive takes them, so a Slack answer landing after the archive stores
 * nothing. False when that agent is deleted; a link app has none.
 */
async function appAgentLive(
  tx: Database,
  workspaceId: string,
  slackAppId: string,
): Promise<boolean> {
  const [app] = await tx
    .select({ agentId: slackApps.agentId })
    .from(slackApps)
    .where(
      and(eq(slackApps.id, slackAppId), eq(slackApps.workspaceId, workspaceId)),
    );
  if (!app?.agentId) return true;
  const [agent] = await tx
    .select({ id: agents.id })
    .from(agents)
    .where(
      and(
        eq(agents.id, app.agentId),
        eq(agents.workspaceId, workspaceId),
        notDeleted(agents),
      ),
    )
    .for("key share");
  return agent !== undefined;
}

/**
 * Destroys the secrets of the agent's own Slack apps in the caller's
 * transaction. The app rows stay, so the app can still be removed from Slack.
 * One deleted already keeps the bot token its cleanup has yet to revoke, and
 * `endBotToken` may keep one for the cards of `endedRoutineIds`.
 */
export async function destroyAgentSlackAppSecrets(
  tx: Database,
  { workspaceId, agentId }: { workspaceId: string; agentId: string },
  endedRoutineIds: readonly string[],
): Promise<void> {
  const rows = await tx
    .select()
    .from(slackApps)
    .where(
      and(
        eq(slackApps.workspaceId, workspaceId),
        eq(slackApps.agentId, agentId),
        ne(slackApps.state, "deleted"),
      ),
    )
    .orderBy(slackApps.id)
    .for("update");
  for (const row of rows) {
    for (const purpose of SLACK_APP_SECRET_PURPOSE_VALUES) {
      if (purpose === "slack_bot_token") continue;
      await deleteSecretInTx(tx, secretSlot(row, purpose));
    }
    await endBotToken(
      tx,
      {
        workspaceId,
        slackAppId: row.id,
        hasBotToken: row.botTokenRef !== null,
      },
      endedRoutineIds,
    );
  }
  if (rows.length === 0) return;
  await tx
    .update(slackApps)
    .set({
      signingSecretRef: null,
      clientSecretRef: null,
      botTokenRef: null,
      updatedAt: DB_NOW,
    })
    .where(
      inArray(
        slackApps.id,
        rows.map((row) => row.id),
      ),
    );
}

// Needs no secret key, so the Slack event handler reads it without the store.
export async function getSlackAppSettings(
  db: Database,
  workspaceId: string,
  agentId: string,
): Promise<SlackAppSettings | null> {
  if (!UUID.test(agentId)) return null;
  const [row] = await db
    .select({ mention_only: agents.slackMentionOnly })
    .from(agents)
    .where(
      and(
        eq(agents.workspaceId, workspaceId),
        eq(agents.id, agentId.toLowerCase()),
      ),
    );
  return row ?? null;
}

export function createPostgresSlackAppStore(
  db: Database,
  box: SecretBox,
  records: DeletionRecords = "disabled",
): SurfaceAppStore {
  return {
    ...slackAppCleanupStore(db, box),
    async setEvents(workspaceId, slackAppId, events) {
      await db
        .update(slackApps)
        .set(eventsColumns(events))
        .where(and(...createdApp(workspaceId, slackAppId)));
    },
    async registerEventsUrl(workspaceId, slackAppId, url, checkedAt) {
      // Slack keeps a verified app's Request URL verified when a manifest
      // update moves it, and sends no url_verification for the new one.
      const kept = sql`${slackApps.eventsState} = 'verified'`;
      await db
        .update(slackApps)
        .set({
          eventsState: sql`CASE WHEN ${kept} THEN 'verified' ELSE 'pending' END`,
          eventsCheckedAt: sql`CASE WHEN ${kept} THEN ${slackApps.eventsCheckedAt} ELSE ${new Date(checkedAt)} END`,
          eventsError: sql`CASE WHEN ${kept} THEN ${slackApps.eventsError} ELSE NULL END`,
          eventsUrl: url,
          updatedAt: DB_NOW,
        })
        .where(and(...createdApp(workspaceId, slackAppId)));
    },
    async setEventsUnlessVerified(workspaceId, slackAppId, events) {
      await db
        .update(slackApps)
        .set(eventsColumns(events))
        .where(
          and(
            ...createdApp(workspaceId, slackAppId),
            ne(slackApps.eventsState, "verified"),
          ),
        );
    },
    async listAgentAppsForManifestCheck() {
      const rows = await db
        .select({
          workspaceId: slackApps.workspaceId,
          slackAppId: slackApps.id,
          agentId: slackApps.agentId,
        })
        .from(slackApps)
        .where(and(eq(slackApps.kind, "agent"), eq(slackApps.state, "created")))
        .orderBy(slackApps.workspaceId, slackApps.createdAt);
      return rows.flatMap(({ agentId, ...row }) =>
        agentId === null ? [] : [{ ...row, agentId }],
      );
    },
    async claimManifestCheck({ workspaceId, slackAppId, at, staleBefore }) {
      if (!UUID.test(workspaceId) || !UUID.test(slackAppId)) return false;
      // updated_at is left alone: a check changes nothing the owner set.
      const claimed = await db
        .update(slackApps)
        .set({ manifestSyncCheckedAt: at })
        .where(
          and(
            ...createdApp(workspaceId, slackAppId),
            or(
              isNull(slackApps.manifestSyncCheckedAt),
              lt(slackApps.manifestSyncCheckedAt, staleBefore),
            ),
          ),
        )
        .returning({ id: slackApps.id });
      return claimed.length > 0;
    },
    async setManifestSync(workspaceId, slackAppId, sync) {
      if (!UUID.test(workspaceId) || !UUID.test(slackAppId)) return;
      await db
        .update(slackApps)
        .set({
          manifestSyncError: sync.error,
          manifestSyncCheckedAt: sync.checkedAt,
        })
        .where(and(...createdApp(workspaceId, slackAppId)));
    },
    async setBotScopes(workspaceId, slackAppId, scopes, tokenVersion) {
      if (!UUID.test(workspaceId) || !UUID.test(slackAppId)) return;
      const slot = secretSlot(
        {
          workspaceId: workspaceId.toLowerCase(),
          id: slackAppId.toLowerCase(),
        },
        "slack_bot_token",
      );
      await db.transaction(async (tx) => {
        // storeBotToken holds this lock while it writes a new token, and the
        // version is read by a statement of its own after it: one snapshot
        // taken before the lock would still see the old token.
        const row = await lockedApp(
          tx,
          slot.workspaceId,
          slackAppId.toLowerCase(),
        );
        if (row?.state !== "created") return;
        const [token] = await tx
          .select({ version: secretValues.secretVersion })
          .from(secretValues)
          .where(
            and(
              eq(secretValues.workspaceId, slot.workspaceId),
              eq(secretValues.ownerRef, secretOwnerRef(slot.owner)),
              eq(secretValues.purpose, slot.purpose),
            ),
          );
        if (token?.version !== tokenVersion) return;
        // updated_at is left alone: Slack's grant changed, not the app.
        await tx
          .update(slackApps)
          .set({ botScopes: [...scopes] })
          .where(eq(slackApps.id, row.id));
      });
    },
    async markEventsReceived(workspaceId, slackAppId, at) {
      // updated_at is left alone: it says when the app was last changed.
      await db
        .update(slackApps)
        .set({ eventsReceivedAt: at })
        .where(
          and(
            ...createdApp(workspaceId, slackAppId),
            or(
              isNull(slackApps.eventsReceivedAt),
              lt(
                slackApps.eventsReceivedAt,
                new Date(at.getTime() - EVENTS_RECEIVED_STEP_MS),
              ),
            ),
          ),
        );
    },
    getSettings: (workspaceId, agentId) =>
      getSlackAppSettings(db, workspaceId, agentId),
    putSettings(input) {
      return db.transaction(async (tx) => {
        const refused = await actorRefusal(
          tx,
          input.workspaceId,
          input.agentId,
          input.actor,
        );
        if (refused) return refused;
        const [row] = await tx
          .update(agents)
          .set({ slackMentionOnly: input.settings.mention_only })
          .where(
            and(
              eq(agents.workspaceId, input.workspaceId),
              eq(agents.id, input.agentId.toLowerCase()),
            ),
          )
          .returning({ id: agents.id });
        return row ? ("saved" as const) : ("not_found" as const);
      });
    },
    async getAllowedBots(workspaceId, agentId) {
      if (!UUID.test(agentId)) return null;
      const [agent] = await db
        .select({ allowed: agents.slackAllowedBotUserIds })
        .from(agents)
        .where(
          and(
            eq(agents.workspaceId, workspaceId),
            eq(agents.id, agentId.toLowerCase()),
          ),
        );
      if (!agent) return null;
      // The install its live identity pins, as an event resolves it.
      const [install] = await db
        .select({
          teamId: slackInstallations.teamId,
          botUserId: slackInstallations.botUserId,
        })
        .from(agentIdentities)
        .innerJoin(
          slackInstallations,
          eq(slackInstallations.id, agentIdentities.installationId),
        )
        .where(
          and(
            eq(agentIdentities.workspaceId, workspaceId),
            eq(agentIdentities.agentId, agentId.toLowerCase()),
            eq(agentIdentities.status, "active"),
            eq(slackInstallations.status, "verified"),
          ),
        )
        .limit(1);
      return {
        allowedBotUserIds: agent.allowed,
        install:
          install?.botUserId == null
            ? null
            : { teamId: install.teamId, botUserId: install.botUserId },
        werftBotUserIds:
          install === undefined
            ? []
            : await werftBotUserIds(db, install.teamId),
      };
    },
    putAllowedBots(input) {
      return db.transaction(async (tx) => {
        const refused = await actorRefusal(
          tx,
          input.workspaceId,
          input.agentId,
          input.actor,
        );
        if (refused) return refused;
        const agentId = input.agentId.toLowerCase();
        const [current] = await tx
          .select({ allowed: agents.slackAllowedBotUserIds })
          .from(agents)
          .where(
            and(
              eq(agents.workspaceId, input.workspaceId),
              eq(agents.id, agentId),
            ),
          )
          .for("update");
        if (!current) return "not_found" as const;
        const after = changedList(current.allowed, input.change);
        if (after === null) return "list_changed" as const;
        await tx
          .update(agents)
          .set({ slackAllowedBotUserIds: after })
          .where(
            and(
              eq(agents.workspaceId, input.workspaceId),
              eq(agents.id, agentId),
            ),
          );
        await writeAllowedBotsReceipt(tx, {
          workspaceId: input.workspaceId,
          agentId,
          by: receiptBy(input.actor),
          before: current.allowed,
          after,
        });
        return { allowedBotUserIds: after };
      });
    },
    beginAgentApp(input) {
      const workspaceId = input.workspaceId.toLowerCase();
      if (!UUID.test(input.agentId)) {
        return Promise.resolve({ outcome: "agent_not_found" as const });
      }
      const agentId = input.agentId.toLowerCase();
      return db.transaction(async (tx) => {
        const refused = await actorRefusal(
          tx,
          workspaceId,
          agentId,
          input.actor,
        );
        if (refused) return { outcome: refused };
        const agent = await agentForApp(tx, workspaceId, agentId);
        if (agent === null) return { outcome: "agent_not_found" as const };
        // Before the uncertain row is given up: nothing would take its place.
        if (input.replaceUncertain && !agent.active) {
          return { outcome: "agent_not_active" as const };
        }
        const [live] = await tx
          .select()
          .from(slackApps)
          .where(
            and(
              eq(slackApps.workspaceId, workspaceId),
              eq(slackApps.agentId, agentId),
              eq(slackApps.kind, "agent"),
              inArray(slackApps.state, [...LIVE_STATES]),
            ),
          )
          .for("update");
        const standing = await standingApp(tx, live, input);
        if (standing) return standing;
        if (!agent.active) return { outcome: "agent_not_active" as const };
        const [row] = await tx
          .insert(slackApps)
          .values({
            id: input.newId,
            workspaceId,
            kind: "agent",
            agentId,
            state: "creating",
            redirectUrl: input.redirectUrl,
            createdBy: input.actor?.principal.actor?.userId ?? null,
          })
          .returning();
        if (!row) throw new Error("slack_apps insert returned no row");
        if (live) await writeRecreateReceipt(tx, row, live.id, input.actor);
        return {
          outcome: "begun" as const,
          app: await recordOf(tx, row),
          agent: {
            id: agent.id,
            name: agent.name,
            slug: agent.slug,
            role: agent.role,
          },
        };
      });
    },

    beginLinkApp(input) {
      const workspaceId = input.workspaceId.toLowerCase();
      if (!UUID.test(workspaceId)) {
        return Promise.resolve({ outcome: "workspace_not_found" as const });
      }
      return db.transaction(async (tx) => {
        // Starts and an owner's install queue here, so two never both find
        // no link app and both begin one.
        const [workspace] = await tx
          .select({ name: workspaces.name, slug: workspaces.slug })
          .from(workspaces)
          .where(eq(workspaces.id, workspaceId))
          .for("no key update");
        if (!workspace) return { outcome: "workspace_not_found" as const };
        const refused = await actorRefusal(tx, workspaceId, null, input.actor);
        if (refused) return { outcome: refused };
        const [live] = await tx
          .select()
          .from(slackApps)
          .where(
            and(
              eq(slackApps.workspaceId, workspaceId),
              eq(slackApps.kind, "link"),
              inArray(slackApps.state, [...LIVE_STATES]),
            ),
          )
          .for("update");
        const standing = await standingApp(tx, live, input);
        if (standing) return standing;
        const [row] = await tx
          .insert(slackApps)
          .values({
            id: input.newId,
            workspaceId,
            kind: "link",
            agentId: null,
            state: "creating",
            redirectUrl: input.redirectUrl,
            createdBy: input.actor?.principal.actor?.userId ?? null,
          })
          .returning();
        if (!row) throw new Error("slack_apps insert returned no row");
        if (live) await writeRecreateReceipt(tx, row, live.id, input.actor);
        return {
          outcome: "begun" as const,
          app: await recordOf(tx, row),
          workspaceName: workspace.name,
          workspaceSlug: workspace.slug,
        };
      });
    },

    finishCreate(input) {
      const workspaceId = input.workspaceId.toLowerCase();
      return secretTransaction(db, box, async (tx, keys) => {
        const live = await appAgentLive(tx, workspaceId, input.slackAppId);
        const row = await lockedApp(tx, workspaceId, input.slackAppId);
        if (!live || !row || row.state !== "creating") {
          throw new Error(
            `Slack app ${input.slackAppId} is no longer being created`,
          );
        }
        await writeSecretInTx(
          tx,
          keys,
          secretSlot(row, "slack_signing_secret"),
          input.created.signingSecret,
          null,
        );
        await writeSecretInTx(
          tx,
          keys,
          secretSlot(row, "slack_client_secret"),
          input.created.clientSecret,
          null,
        );
        const [updated] = await tx
          .update(slackApps)
          .set({
            state: "created",
            appId: input.created.appId,
            clientId: input.created.clientId,
            createdByTokenUser: input.tokenUserId,
            signingSecretRef: slackAppSecretRef(row.id, "slack_signing_secret"),
            clientSecretRef: slackAppSecretRef(row.id, "slack_client_secret"),
            updatedAt: DB_NOW,
          })
          .where(eq(slackApps.id, row.id))
          .returning();
        if (!updated) throw new Error("slack_apps update returned no row");
        await mergeReceiptResult(tx, row.id, {
          outcome: "created",
          app_id: updated.appId,
        });
        return recordOf(tx, updated);
      });
    },

    storeBotToken(input) {
      return secretTransaction(db, box, async (tx, keys) => {
        const workspaceId = input.workspaceId.toLowerCase();
        const slackAppId = input.slackAppId.toLowerCase();
        const [app] = await tx
          .select({ agentId: slackApps.agentId })
          .from(slackApps)
          .where(and(...createdApp(workspaceId, slackAppId)));
        if (!app) return { outcome: "not_created" as const };
        const refused = await actorRefusal(
          tx,
          workspaceId,
          app.agentId,
          input.actor,
        );
        if (refused) return { outcome: refused };
        if (!(await appAgentLive(tx, workspaceId, slackAppId)))
          return { outcome: "not_created" as const };
        const row = await lockedApp(tx, workspaceId, slackAppId);
        if (row?.state !== "created")
          return { outcome: "not_created" as const };
        await writeSecretInTx(
          tx,
          keys,
          secretSlot(row, "slack_bot_token"),
          input.botToken,
          null,
        );
        const [updated] = await tx
          .update(slackApps)
          .set({
            botTokenRef: slackAppSecretRef(row.id, "slack_bot_token"),
            botScopes: [...input.scopes],
            approvedBy: input.actor?.principal.actor?.userId ?? null,
            approvedAt: DB_NOW,
            updatedAt: DB_NOW,
          })
          .where(eq(slackApps.id, row.id))
          .returning();
        if (!updated) throw new Error("slack_apps update returned no row");
        await writeApprovalReceipt(tx, "approve_slack_app", {
          app: updated,
          actor: input.actor,
          scopes: input.scopes,
        });
        return { outcome: "stored" as const, app: await recordOf(tx, updated) };
      });
    },

    async failCreate(workspaceId, slackAppId) {
      await db.transaction(async (tx) => {
        const [failed] = await tx
          .update(slackApps)
          .set({ state: "failed", updatedAt: DB_NOW })
          .where(
            and(
              eq(slackApps.id, slackAppId),
              eq(slackApps.workspaceId, workspaceId.toLowerCase()),
              eq(slackApps.state, "creating"),
            ),
          )
          .returning({ id: slackApps.id });
        if (failed) {
          await mergeReceiptResult(tx, failed.id, { outcome: "failed" });
        }
      });
    },

    async find(workspaceId, slackAppId) {
      if (!UUID.test(slackAppId)) return null;
      const [row] = await db
        .select()
        .from(slackApps)
        .where(
          and(
            eq(slackApps.id, slackAppId.toLowerCase()),
            eq(slackApps.workspaceId, workspaceId.toLowerCase()),
          ),
        );
      return row ? recordOf(db, row) : null;
    },

    async findAgentApp(agentId) {
      if (!UUID.test(agentId)) return null;
      const [row] = await db
        .select()
        .from(slackApps)
        .where(
          and(
            eq(slackApps.agentId, agentId.toLowerCase()),
            eq(slackApps.kind, "agent"),
            eq(slackApps.state, "created"),
          ),
        )
        .limit(1);
      return row ? recordOf(db, row) : null;
    },

    manifestAgent(workspaceId, agentId) {
      if (!UUID.test(agentId)) return Promise.resolve(null);
      return db.transaction(async (tx) => {
        const agent = await agentForApp(
          tx,
          workspaceId.toLowerCase(),
          agentId.toLowerCase(),
        );
        return agent === null
          ? null
          : {
              id: agent.id,
              name: agent.name,
              slug: agent.slug,
              role: agent.role,
              language: agent.language ?? null,
              questions: agent.questions ?? null,
            };
      });
    },

    async findForAgent(workspaceId, agentId) {
      if (!UUID.test(agentId)) return null;
      const [row] = await db
        .select()
        .from(slackApps)
        .where(
          and(
            eq(slackApps.workspaceId, workspaceId.toLowerCase()),
            eq(slackApps.agentId, agentId.toLowerCase()),
            eq(slackApps.kind, "agent"),
            inArray(slackApps.state, [...LIVE_STATES]),
          ),
        );
      return row ? recordOf(db, row) : null;
    },

    async findInstalledAgentApp(workspaceId) {
      if (!UUID.test(workspaceId)) return null;
      const [row] = await db
        .select()
        .from(slackApps)
        .where(
          and(
            eq(slackApps.workspaceId, workspaceId.toLowerCase()),
            eq(slackApps.kind, "agent"),
            eq(slackApps.state, "created"),
            isNotNull(slackApps.botTokenRef),
            botInstalled(db),
          ),
        )
        .orderBy(asc(slackApps.createdAt), asc(slackApps.id))
        .limit(1);
      return row ? recordOf(db, row) : null;
    },

    listMade: (workspaceId) =>
      madeApps(
        db,
        workspaceId,
        and(
          inArray(slackApps.kind, ["agent", "link"]),
          inArray(slackApps.state, ["creating", "created"]),
        ),
      ),

    listLeftInSlack: (workspaceId) =>
      madeApps(
        db,
        workspaceId,
        or(
          // Only an earlier release leaves a row here: its delete was cut
          // short, and no cleanup of it was stored.
          eq(slackApps.state, "deleting"),
          inArray(
            slackApps.id,
            db
              .select({ id: slackAppCleanups.slackAppId })
              .from(slackAppCleanups)
              .where(isNull(slackAppCleanups.nextAt)),
          ),
        ),
      ),

    linkAppClient(workspaceId) {
      if (!UUID.test(workspaceId)) return Promise.resolve(null);
      return secretTransaction(db, box, async (tx, keys) => {
        const [row] = await tx
          .select()
          .from(slackApps)
          .where(
            and(
              eq(slackApps.workspaceId, workspaceId.toLowerCase()),
              eq(slackApps.kind, "link"),
              eq(slackApps.state, "created"),
            ),
          );
        if (!row) return null;
        const clientSecret = await readSecretInTx(
          tx,
          keys,
          secretSlot(row, "slack_client_secret"),
        );
        return clientSecret === null
          ? null
          : { app: await recordOf(tx, row), clientSecret };
      });
    },

    async lastTokenUser(workspaceId) {
      const [row] = await db
        .select({ user: slackApps.createdByTokenUser })
        .from(slackApps)
        .where(
          and(
            eq(slackApps.workspaceId, workspaceId.toLowerCase()),
            isNotNull(slackApps.createdByTokenUser),
          ),
        )
        .orderBy(desc(slackApps.updatedAt))
        .limit(1);
      return row?.user ?? null;
    },

    async deleteApp(input) {
      const workspaceId = input.workspaceId.toLowerCase();
      if (!UUID.test(input.slackAppId)) return { outcome: "not_found" };
      const slackAppId = input.slackAppId.toLowerCase();
      const deleted = await secretTransaction(db, box, async (tx, keys) => {
        const [owner] = await tx
          .select({ agentId: slackApps.agentId, appId: slackApps.appId })
          .from(slackApps)
          .where(
            and(
              eq(slackApps.id, slackAppId),
              eq(slackApps.workspaceId, workspaceId),
            ),
          );
        if (!owner) return { outcome: "not_found" as const };
        const refused = await actorRefusal(
          tx,
          workspaceId,
          owner.agentId,
          input.actor,
        );
        if (refused) return { outcome: refused };
        // The agents first, as an archive takes its agent: an archive
        // revokes bindings before identities, this close the other way round,
        // so the two must queue before either holds a row of the other's.
        // An install's identity or binding may be another agent's.
        const touched = new Set<string>();
        if (owner.agentId) touched.add(owner.agentId);
        if (owner.appId) {
          const installs = and(
            eq(slackInstallations.workspaceId, workspaceId),
            eq(slackInstallations.appId, owner.appId),
          );
          const held = await tx
            .selectDistinct({ agentId: agentIdentities.agentId })
            .from(agentIdentities)
            .innerJoin(
              slackInstallations,
              eq(slackInstallations.id, agentIdentities.installationId),
            )
            .where(and(installs, eq(agentIdentities.status, "active")));
          const bound = await tx
            .selectDistinct({ agentId: surfaceBindings.agentId })
            .from(surfaceBindings)
            .innerJoin(
              slackInstallations,
              eq(slackInstallations.id, surfaceBindings.installationId),
            )
            .where(and(installs, isNull(surfaceBindings.revokedAt)));
          for (const { agentId } of [...held, ...bound]) touched.add(agentId);
        }
        if (touched.size > 0) {
          await tx
            .select({ id: agents.id })
            .from(agents)
            .where(inArray(agents.id, [...touched]))
            .orderBy(asc(agents.id))
            .for("key share");
        }
        // NO KEY UPDATE, not lockedApp's FOR UPDATE: an outbox insert holds a
        // binding this close revokes and takes the app's key share for its
        // foreign key; FOR UPDATE would wait on it while it waits here.
        const [row] = await tx
          .select()
          .from(slackApps)
          .where(
            and(
              eq(slackApps.id, slackAppId),
              eq(slackApps.workspaceId, workspaceId),
            ),
          )
          .for("no key update");
        if (!row) return { outcome: "not_found" as const };
        if (row.state === "creating") {
          return { outcome: "creating" as const, app: await recordOf(tx, row) };
        }
        if (
          (row.state !== "created" && row.state !== "deleting") ||
          row.appId === null
        ) {
          return { outcome: "settled" as const, app: await recordOf(tx, row) };
        }
        const by = receiptBy(input.actor);
        const closedBy = by === "operator_cli" ? null : by.userId;
        const receiptId = randomUUID();
        const tried = await bookSlackAppCleanup(tx, keys, {
          workspaceId,
          slackAppId,
          receiptId,
        });
        const last =
          row.kind === "link"
            ? await takeLastNotice(tx, {
                workspaceId,
                slackAppId: row.id,
                actorUserId: closedBy,
                receiptId,
                canSend: tried.botToken !== null,
              })
            : null;
        const closed = await closeSlackApp(
          tx,
          {
            workspaceId,
            slackAppId,
            appId: row.appId,
            agentId: row.agentId,
            closedBy,
          },
          records,
        );
        await deleteSecretInTx(tx, secretSlot(row, "slack_signing_secret"));
        await deleteSecretInTx(tx, secretSlot(row, "slack_client_secret"));
        const [updated] = await tx
          .update(slackApps)
          .set({
            state: "deleted",
            signingSecretRef: null,
            clientSecretRef: null,
            botTokenRef: null,
            updatedAt: DB_NOW,
          })
          .where(eq(slackApps.id, row.id))
          .returning();
        if (!updated) throw new Error("slack_apps update returned no row");
        await writeAppReceipt(tx, row, by, {
          id: receiptId,
          operation: "delete_slack_app",
          result: {
            closed,
            bot_token_unreadable: tried.botTokenUnreadable,
            slack_cleanup: null,
            ...(last?.wasInstalled && { notices_ended: true }),
          },
        });
        return {
          ...tried,
          outcome: "deleted" as const,
          app: await recordOf(tx, updated),
          closed,
          lastNotice: last?.notice ?? null,
        };
      });
      // Not waited for: the app is deleted whatever the object store does.
      if (records !== "disabled") {
        storePendingRecords(db, records).catch(() => {});
      }
      return deleted;
    },

    async recheckCleanup(input) {
      const workspaceId = input.workspaceId.toLowerCase();
      if (!UUID.test(input.slackAppId)) return { outcome: "not_found" };
      return secretTransaction(db, box, async (tx, keys) => {
        const refused = await actorRefusal(tx, workspaceId, null, input.actor);
        if (refused) return { outcome: refused };
        const row = await lockedApp(
          tx,
          workspaceId,
          input.slackAppId.toLowerCase(),
        );
        if (!row) return { outcome: "not_found" as const };
        const app = await recordOf(tx, row);
        const receiptId = randomUUID();
        const tried = await recheckSlackAppCleanup(tx, keys, row.id, receiptId);
        if (tried === null) return { outcome: "settled" as const, app };
        await writeAppReceipt(tx, row, receiptBy(input.actor), {
          id: receiptId,
          operation: "recheck_slack_app_delete",
          result: { slack_cleanup: null },
        });
        return { outcome: "begun" as const, app, tried };
      });
    },

    bookUnkeptApp(workspaceId, slackAppId, made) {
      return secretTransaction(db, box, async (tx, keys) => {
        const row = await lockedApp(tx, workspaceId, slackAppId);
        if (!row) throw new Error(`Slack app ${slackAppId} not found`);
        // A finish whose commit was not heard of kept it after all.
        if (row.appId === made.appId) return null;
        await tx
          .update(slackApps)
          .set({
            state: "abandoned",
            appId: made.appId,
            createdByTokenUser: made.maker,
            updatedAt: DB_NOW,
          })
          .where(eq(slackApps.id, row.id));
        await mergeReceiptResult(tx, row.id, { outcome: "failed" });
        return bookSlackAppCleanup(tx, keys, {
          workspaceId,
          slackAppId,
          receiptId: null,
        });
      });
    },
  };
}

/** The workspace's apps `which` holds for, with the agent each was made for. */
async function madeApps(
  db: Database,
  workspaceId: string,
  which: SQL | undefined,
): Promise<MadeSurfaceApp[]> {
  if (!UUID.test(workspaceId)) return [];
  const rows = await db
    .select({
      app: slackApps,
      name: agents.name,
      slug: agents.slug,
      deletedAt: agents.deletedAt,
      installed: sql<boolean>`exists (${db
        .select({ one: sql`1` })
        .from(agentIdentities)
        .where(
          and(
            eq(agentIdentities.workspaceId, slackApps.workspaceId),
            eq(agentIdentities.agentId, slackApps.agentId),
            eq(agentIdentities.provider, "slack_bot"),
            eq(agentIdentities.status, "active"),
          ),
        )})`,
    })
    .from(slackApps)
    .leftJoin(
      agents,
      and(
        eq(agents.workspaceId, slackApps.workspaceId),
        eq(agents.id, slackApps.agentId),
      ),
    )
    .where(and(eq(slackApps.workspaceId, workspaceId.toLowerCase()), which))
    .orderBy(
      sql`${slackApps.kind} = 'agent'`,
      agents.name,
      slackApps.createdAt,
    );
  const summaries = await describeSecrets(
    db,
    workspaceId,
    rows.map((row) => appOwner(row.app)),
  );
  const settings = await slackFeatureSettings(
    db,
    rows.flatMap(({ app }) => (app.agentId === null ? [] : [app.agentId])),
  );
  return rows.map((row) => ({
    app: recordFrom(row.app, summaries, settings),
    agent:
      row.app.agentId === null || row.name === null || row.slug === null
        ? null
        : {
            id: row.app.agentId,
            name: row.name,
            slug: row.slug,
            installed: row.installed,
            deleted: row.deletedAt !== null,
          },
  }));
}

/**
 * The receipt of making an app again in place of one whose creation was cut
 * short. Its id is the new app's, which is how the creation's end finds it:
 * `outcome` stays `creating` when Slack's answer is lost again.
 */
const writeRecreateReceipt = (
  tx: Database,
  row: Row,
  replacedId: string,
  actor: SurfaceAppActor,
) =>
  writeAppReceipt(tx, row, receiptBy(actor), {
    id: row.id,
    operation: "recreate_slack_app",
    result: { replaced_slack_app_id: replacedId, outcome: "creating" },
  });

/** The receipt of a person's act on one app; never a token or secret in it. */
async function writeAppReceipt(
  tx: Database,
  row: Pick<Row, "id" | "workspaceId" | "agentId" | "appId" | "kind">,
  by: ReceiptBy,
  receipt: {
    id: string;
    operation:
      | "delete_slack_app"
      | "recheck_slack_app_delete"
      | "recreate_slack_app";
    result: Record<string, unknown>;
  },
): Promise<void> {
  const person = by === "operator_cli" ? null : by;
  await insertPrincipalReceipt(tx, person, {
    id: receipt.id,
    ownerId: row.workspaceId,
    operation: receipt.operation,
    targetRef: {
      resource:
        row.agentId === null
          ? { kind: "workspace", id: row.workspaceId }
          : { kind: "agent", id: row.agentId },
      workspace_id: row.workspaceId,
    },
    status: "succeeded",
    result: {
      slack_app_id: row.id,
      app_id: row.appId,
      kind: row.kind,
      agent_id: row.agentId,
      ...receipt.result,
    },
    ...(person === null
      ? {}
      : {
          actor: {
            principal: { kind: "user", id: person.userId },
            actor_user_id: person.userId,
            agent_id: null,
          },
        }),
  });
}

/** The kind of one of the workspace's apps, for the per-app secret route. */
export async function slackAppKind(
  db: Database,
  workspaceId: string,
  slackAppId: string,
) {
  if (!UUID.test(slackAppId)) return null;
  const [row] = await db
    .select({ kind: slackApps.kind })
    .from(slackApps)
    .where(
      and(
        eq(slackApps.id, slackAppId.toLowerCase()),
        eq(slackApps.workspaceId, workspaceId.toLowerCase()),
        inArray(slackApps.state, [...LIVE_STATES]),
      ),
    );
  return row?.kind ?? null;
}
