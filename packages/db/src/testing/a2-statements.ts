// Test fixtures only: the statements the paths A2 moves send today, in order,
// as their SQL text (no values). A path that moves behind another folder's
// entrance sends the same text in the same order, which is what
// tests/fixtures/golden/db/a2-statements.json holds. Comments and runs of
// white space are dropped, so moving a fragment to another file does not
// change it; a reordered lock or a dropped condition does.
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationId,
  type ConversationTopicId,
  type ConversationTurnId,
  conversationIdSchema,
} from "@werft-ai/contracts";
import type { PendingConversationRoute } from "@werft-ai/platform";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresConversationStore } from "../conversations/conversation-store.ts";
import {
  adoptSessionParent,
  fillSessionParents,
} from "../conversations/session-parents.ts";
import { syncHandOffClosing } from "../conversations/standalone-tasks.ts";
import {
  lockSessionForSources,
  recordSourceInput,
} from "../conversations/turn-sources.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentReleases,
  memberships,
  sessionShares,
  sessions,
  slackInstallations,
  surfaceBindings,
  users,
} from "../schema.ts";
import {
  cancelChannelPosts,
  lockStopScope,
  markCutTurnsTold,
  stopChannelWork,
  stopJoiningSession,
} from "../sessions/emergency-stop.ts";
import {
  channelBindingKind,
  channelSessionPlaces,
  channelSessions,
  lockChannelSessions,
  narrowLinkedSession,
} from "../sessions/private-channel-scope.ts";
import { createPostgresTaskCloses } from "../sessions/task-close.ts";
import { createPostgresConversationRoutes } from "../surface/conversation-routes.ts";
import { createPostgresConversationTasks } from "../surface/conversation-tasks.ts";
import { createPostgresSlackOutboxStore } from "../surface/slack-outbox.ts";
import { makeFixtureRelease, sessionPinColumns } from "./spec-pins.ts";

const SECRET = { current: new Uint8Array(32) } as never;
const TEAM = "T0A2STMT";
const DM_CHANNEL = "D0A2STMT";

/** A statement's SQL as the golden file keeps it. */
export function statementText(query: string): string {
  return query
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * A database on `client` that writes down each statement it sends while a
 * `record` call runs. A path that throws ends its list with the error's name.
 */
export function recordingDatabase(client: PGlite) {
  const seen: string[] = [];
  let on = false;
  const db = drizzle(client, {
    schema,
    logger: {
      logQuery(query: string) {
        if (on) seen.push(statementText(query));
      },
    },
  }) as unknown as Database;
  return {
    db,
    async record(run: () => Promise<unknown>): Promise<string[]> {
      seen.length = 0;
      on = true;
      try {
        await run();
      } catch (error) {
        seen.push(
          `! ${error instanceof Error ? error.constructor.name : "thrown"}`,
        );
      } finally {
        on = false;
      }
      return [...seen];
    },
  };
}

/**
 * Each path A2 moves, run once on `db` against a DM and a channel of one
 * agent, by name in the order run. `record` is `recordingDatabase`'s.
 */
export async function a2Statements(
  db: Database,
  record: (run: () => Promise<unknown>) => Promise<string[]>,
): Promise<Record<string, string[]>> {
  const ws = randomUUID();
  const person = randomUUID();
  const installationId = randomUUID();
  const dmBinding = randomUUID();
  const channelBinding = randomUUID();
  const release = await makeFixtureRelease(db, { workspaceId: ws });
  const [row] = await db
    .select({ agentId: agentReleases.agentId })
    .from(agentReleases)
    .where(eq(agentReleases.id, release));
  const agentId = row?.agentId as string;
  await db.insert(users).values({
    id: person,
    email: `${person}@example.invalid`,
    passwordHash: "argon2id$placeholder",
    displayName: "person",
  });
  await db
    .insert(memberships)
    .values({ workspaceId: ws, userId: person, role: "member" });
  await db.insert(slackInstallations).values({
    id: installationId,
    workspaceId: ws,
    appId: "A0A2STMT",
    teamId: TEAM,
  });
  for (const [id, surfaceKind, external] of [
    [dmBinding, "dm", null],
    [channelBinding, "private_channel", "C0A2STMT"],
  ] as const) {
    await db.insert(surfaceBindings).values({
      id,
      workspaceId: ws,
      agentId,
      surface: "slack",
      installationId,
      surfaceKind,
      externalSurfaceId: external,
      mode: "on",
      ceilingActions: [],
      ceilingDisclosure: "summary",
    });
  }
  const dm = conversationIdSchema.parse(
    (
      await createPostgresConversationStore(db).findOrCreateConversation({
        kind: "dm",
        workspaceId: ws,
        agentId,
        personUserId: person,
      })
    ).id,
  );
  const standalone = async () => {
    const id = randomUUID();
    await db.insert(sessions).values({
      id,
      ownerId: ws,
      workspaceId: ws,
      repoUrl: "https://example.invalid/repo.git",
      branch: "main",
      createdByUserId: person,
      agentReleaseId: release,
      ...sessionPinColumns(),
    });
    await db.insert(sessionShares).values({
      sessionId: id,
      ownerId: ws,
      workspaceId: ws,
      scope: "private",
    });
    return id;
  };
  let thread = 0;
  const route = (sessionId: string): PendingConversationRoute => {
    thread += 1;
    const ts = `600.${String(thread).padStart(6, "0")}`;
    return {
      turnId: randomUUID() as ConversationTurnId,
      workspaceId: ws,
      agentId,
      conversationId: dm as ConversationId,
      topicId: randomUUID() as ConversationTopicId,
      sessionId,
      thread: {
        installationId,
        slackAppId: null,
        teamId: TEAM,
        channelId: DM_CHANNEL,
        threadTs: ts,
        messageTs: ts,
      },
      requesterUserId: person,
      subject: null,
      sources: null,
      dm: { personUserId: person, surfaceBindingId: dmBinding },
    };
  };

  const routes = createPostgresConversationRoutes(db, SECRET);
  const tasks = createPostgresConversationTasks(db, SECRET);
  const outbox = createPostgresSlackOutboxStore(db);
  const closes = createPostgresTaskCloses(db);
  const out: Record<string, string[]> = {};
  const path = async (name: string, run: () => Promise<unknown>) => {
    out[name] = await record(run);
  };

  // Hand-offs to a DM person's standalone session.
  const bound = await standalone();
  const r = route(bound);
  await path("routes.pending", () => routes.pending(r.turnId));
  await path("routes.handed", () => routes.handed(r));
  await path("routes.openTask (standalone)", () => routes.openTask(r));
  await path("routes.bindStandalone (bound)", () => routes.bindStandalone(r));
  await path("routes.openTask (linked)", () => routes.openTask(r));
  await path("routes.bindStandalone (thread taken)", async () =>
    routes.bindStandalone({ ...r, sessionId: await standalone() }),
  );
  await path("routes.settle (unhanded, bind taken back)", () =>
    routes.settle(r, "failed", null, null),
  );
  const kept = await standalone();
  const k = route(kept);
  await routes.bindStandalone(k);
  await db.execute(sql`
    INSERT INTO turns (session_id, sequence, message, status)
    VALUES (${kept}::uuid, 1, 'a reply in the DM thread', 'queued')`);
  await path("routes.settle (unhanded, bind kept)", () =>
    routes.settle(k, "failed", null, null),
  );
  await path("tasks.pending", () => tasks.pending(r.turnId));
  await path("tasks.madeSession", () =>
    tasks.madeSession({
      conversationId: dm,
      agentId,
      thread: { teamId: TEAM, channelId: DM_CHANNEL, messageTs: "600.1" },
    } as never),
  );

  // Parents and closing rules.
  await path("adoptSessionParent", async () =>
    adoptSessionParent(db, await standalone(), {
      kind: "dm",
      workspaceId: ws,
      agentId,
      personUserId: person,
    }),
  );
  await path("fillSessionParents", () => fillSessionParents(db));
  await path("syncHandOffClosing (dry run)", () =>
    syncHandOffClosing(db, { dryRun: true, limit: 10 }),
  );
  await path("syncHandOffClosing", () =>
    syncHandOffClosing(db, { dryRun: false, limit: 10 }),
  );
  await path("turn sources: lock and record", () =>
    db.transaction(async (tx) => {
      await lockSessionForSources(tx, kept);
      await recordSourceInput(tx, {
        sessionId: kept,
        inputId: randomUUID() as never,
        place: { teamId: TEAM, channelId: DM_CHANNEL, ts: "600.000002" },
      } as never);
    }),
  );

  // What the outbox reads of the work behind its threads.
  await path("outbox.advanceAnswered", () => outbox.advanceAnswered());
  await path("outbox.closeFinishedLinks", () => outbox.closeFinishedLinks(10));
  await path("outbox.unpostedInstructions", () =>
    outbox.unpostedInstructions(10),
  );
  await path("outbox.unansweredTurns", () => outbox.unansweredTurns(10));
  await path("outbox.afterTurnReplies", () =>
    outbox.afterTurnReplies(10, null as never),
  );
  await path("outbox.capacityWaits", async () => {
    await outbox.capacityWaits?.(10, 1_000);
  });
  await path("outbox.progressDue", async () => {
    await outbox.progressDue?.(10, 1_000);
  });
  await path("outbox.workReportsDue", async () => {
    await outbox.workReportsDue?.(10);
  });
  await path("outbox.unpromptedRequests", async () => {
    await outbox.unpromptedRequests?.(10);
  });
  await path("outbox.aiLabelFor", () =>
    outbox.aiLabelFor({ agentId, sessionId: kept, turnId: 1 } as never),
  );
  await path("outbox.progressLink", () => outbox.progressLink(kept));
  await path("outbox.claim", () => outbox.claim({ limit: 10, leaseMs: 1_000 }));

  // Task closes.
  await path("taskCloses.closeOnPullRequests", () =>
    closes.closeOnPullRequests(10),
  );
  await path("taskCloses.closeOnTimeRules", () => closes.closeOnTimeRules(10));

  // A channel's scope and its emergency stop.
  const place = {
    workspaceId: ws,
    agentId,
    installationId,
    teamId: TEAM,
    channelId: "C0A2STMT",
  };
  await path("channelSessionPlaces", () =>
    channelSessionPlaces(db, { workspaceId: ws }),
  );
  await path("channelBindingKind", () => channelBindingKind(db, place));
  await path("channelSessions", () => channelSessions(db, place));
  await path("lockChannelSessions", () =>
    db.transaction((tx) => lockChannelSessions(tx, place)),
  );
  await path("narrowLinkedSession", () =>
    db.transaction((tx) => narrowLinkedSession(tx, randomUUID(), kept)),
  );
  await path("lockStopScope", () =>
    db.transaction((tx) => lockStopScope(tx, place, { kinds: true })),
  );
  await path("stopChannelWork", () =>
    db.transaction((tx) =>
      stopChannelWork(
        tx,
        { ...place, installationIds: [installationId] },
        { now: new Date(), attempt: 0 },
      ),
    ),
  );
  await path("cancelChannelPosts", () =>
    db.transaction((tx) =>
      cancelChannelPosts(tx, { ...place, installationIds: [installationId] }),
    ),
  );
  await path("stopJoiningSession", () =>
    db.transaction((tx) => stopJoiningSession(tx, kept)),
  );
  await path("markCutTurnsTold", () =>
    db.transaction((tx) => markCutTurnsTold(tx, kept)),
  );
  return out;
}
