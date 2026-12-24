// Test fixtures only: the statements the paths A2 moves send today, in the
// order sent, as their SQL text. A path that moves behind another folder's
// entrance sends the same text in the same order, which is what
// tests/fixtures/golden/db/a2-statements.json holds. Comments and runs of
// white space are dropped, so moving a fragment to another file does not
// change it; a dropped condition or a reordered statement does. Values are
// parameters and are not kept, nor is BEGIN or COMMIT (savepoints are): a
// change carried by a value alone (a lock's key, a bound status) or by the
// transaction a statement runs in leaves the text as it is.
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationId,
  type ConversationInputId,
  type ConversationTopicId,
  type ConversationTurnId,
  conversationIdSchema,
  type JudgmentRule,
  TASK_CLOSING_DEFAULT,
  TASK_LIMITS_DEFAULT,
} from "@werft-ai/contracts";
import type {
  ChannelScopeChange,
  ChannelScopePlan,
  PendingConversationRoute,
} from "@werft-ai/platform";
import { and, eq, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { endUnstartedAgentTurns } from "../conversations/channel-turn-stops.ts";
import { createPostgresContextFragmentSource } from "../conversations/context-fragments.ts";
import { createPostgresConversationReadToolStore } from "../conversations/conversation-read-tools.ts";
import { createPostgresConversationStore } from "../conversations/conversation-store.ts";
import { lockedDeletedSource } from "../conversations/deleted-sources.ts";
import { conversationSessionSourceParticipation } from "../conversations/index.ts";
import {
  adoptSessionParent,
  fillSessionParents,
} from "../conversations/session-parents.ts";
import { takeSlackTurnInput } from "../conversations/slack-turn-inputs.ts";
import { syncHandOffClosing } from "../conversations/standalone-tasks.ts";
import {
  lockSessionForSources,
  recordSourceInput,
} from "../conversations/turn-sources.ts";
import {
  createPostgresPendingRequests,
  createPostgresSessionControl,
  createPostgresSessionReader,
  createPostgresSessionStops,
  createPostgresTaskCloses,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentReleases,
  memberships,
  sessionOutcomes,
  sessionShares,
  sessions,
  slackInstallations,
  surfaceBindings,
  turns,
  users,
} from "../schema.ts";
import { deliveredTurnInput } from "../sessions/cut-off-input.ts";
import { CLOSE } from "../sessions/drain.ts";
import { stopJoiningSession } from "../sessions/emergency-stop.ts";
import { closeParkedGroup } from "../sessions/parked-group.ts";
import { stopSessionsOnDeletedSource } from "../sessions/source-deletion.ts";
import { readSessionTask } from "../sessions/task-close.ts";
import { rowsOf } from "../statement-rows.ts";
import { createPostgresBoundReplyStore } from "../surface/bound-replies.ts";
import {
  channelBindingKind,
  channelSessionPlaces,
  channelSessions,
  lockChannelSessions,
  markChannelKindChecked,
  moveChannelSessionScope,
  narrowLinkedSession,
  readChannelScopePlan,
} from "../surface/channel-scope.ts";
import {
  cancelChannelPosts,
  enqueueEmergencyStopNotice,
  lockStopScope,
  markCutTurnsTold,
  slackSessionStopParticipation,
  stopChannelWork,
} from "../surface/channel-stop.ts";
import { deleteConversationRecords } from "../surface/conversation-records.ts";
import { createPostgresConversationRoutes } from "../surface/conversation-routes.ts";
import { createPostgresConversationTasks } from "../surface/conversation-tasks.ts";
import {
  emergencyStopHolds,
  lockChannelBindingsBeforeSession,
} from "../surface/emergency-stop-hold.ts";
import {
  createPostgresM1JudgmentStore,
  requestReplyJudgment,
} from "../surface/m1-judgments.ts";
import { slackSessionThreadNotices } from "../surface/model-cut-notices.ts";
import { slackSessionCloseParticipation } from "../surface/session-close-participation.ts";
import { createPostgresSessionLinkStore } from "../surface/session-links.ts";
import { createPostgresSlackOutboxStore } from "../surface/slack-outbox.ts";
import { createPostgresSlackThreadStatusStore } from "../surface/slack-thread-status.ts";
import { createPostgresUsageReader } from "../usage/usage-reader.ts";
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
 * agent, by name in the order run (`statements`), and what some of them
 * left, by what it shows (`checks`). `record` is `recordingDatabase`'s.
 */
export async function a2Statements(
  db: Database,
  record: (run: () => Promise<unknown>) => Promise<string[]>,
): Promise<{
  statements: Record<string, string[]>;
  checks: Record<string, unknown>;
}> {
  const checks: Record<string, unknown> = {};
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
  const standalone = async (scope: "private" | "workspace" = "private") => {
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
      scope,
    });
    return id;
  };
  // An open thread of the session, as a mention or a bind leaves it.
  const linkOf = async (
    sessionId: string | null,
    bindingId: string,
    channelId: string,
    ts: string,
  ) => {
    const id = randomUUID();
    await db.execute(sql`
      INSERT INTO session_links (id, workspace_id, owner_id, session_id,
        installation_id, surface_binding_id, surface_ref, channel_id,
        thread_id, opened_by_ts, agent_id, release_id, created_by)
      VALUES (${id}::uuid, ${ws}::uuid, ${ws}, ${sessionId}::uuid,
        ${installationId}::uuid, ${bindingId}::uuid, ${`${channelId}:${ts}`},
        ${channelId}, ${ts}, ${ts}, ${agentId}::uuid, ${release},
        ${person}::uuid)`);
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
        appId: null,
        teamId: TEAM,
        channelId: DM_CHANNEL,
        threadTs: ts,
        messageTs: ts,
      },
      requesterUserId: person,
      subject: null,
      sources: null,
      dm: { personUserId: person, surfaceBindingId: dmBinding },
      traceContext: null,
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
  const revisionOf = async (sessionId: string) => {
    const [found] = await db
      .select({ revision: sessions.revision })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    return found?.revision ?? 0;
  };

  // Hand-offs to a DM person's standalone session.
  const bound = await standalone();
  const r = route(bound);
  await path("routes.pending", () => routes.pending(r.turnId));
  await path("routes.handed", () => routes.handed(r));
  await path("routes.openTask (standalone)", () => routes.openTask(r));
  await path("routes.bindStandalone (bound)", () => routes.bindStandalone(r));
  await path("routes.openTask (linked)", () => routes.openTask(r));
  const other = await standalone();
  await path("routes.bindStandalone (thread taken)", () =>
    routes.bindStandalone({ ...r, sessionId: other }),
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
  const adopting = await standalone();
  await path("adoptSessionParent", () =>
    adoptSessionParent(db, adopting, {
      kind: "dm",
      workspaceId: ws,
      agentId,
      personUserId: person,
    }),
  );
  // A DM thread's session with no parent yet: the fill adopts the DM.
  await linkOf(await standalone(), dmBinding, DM_CHANNEL, "600.800001");
  await path("fillSessionParents", () => fillSessionParents(db));
  await path("syncHandOffClosing (dry run)", () =>
    syncHandOffClosing(db, { dryRun: true, limit: 10 }),
  );
  await path("syncHandOffClosing", () =>
    syncHandOffClosing(db, { dryRun: false, limit: 10 }),
  );
  await db
    .update(turns)
    .set({
      sources: {
        direct: [{ team_id: TEAM, channel_id: DM_CHANNEL, ts: "600.000002" }],
        inherited: [],
      },
    })
    .where(eq(turns.sessionId, kept));
  const sourceInput = randomUUID() as ConversationInputId;
  await path("turn sources: lock and record", () =>
    db.transaction(async (tx) => {
      await lockSessionForSources(tx, kept);
      await recordSourceInput(tx, {
        sessionId: kept,
        inputId: sourceInput,
        place: { teamId: TEAM, channelId: DM_CHANNEL, ts: "600.000002" },
      });
    }),
  );
  // The source the UPDATE wrote, so its golden is of a write that happened.
  const [sourced] = await db
    .select({ sources: turns.sources })
    .from(turns)
    .where(eq(turns.sessionId, kept));
  if (
    (sourced?.sources as { direct?: { input_id?: string }[] } | null)
      ?.direct?.[0]?.input_id !== sourceInput
  ) {
    throw new Error("the kept turn's source did not take the input");
  }

  // What the outbox reads of the work behind its threads.
  await path("outbox.advanceAnswered", () => outbox.advanceAnswered());
  // A closed session whose thread is still open: the pass closes it.
  const finished = await standalone();
  await linkOf(finished, dmBinding, DM_CHANNEL, "600.800002");
  await db
    .update(sessions)
    .set({ admissionState: "closed" })
    .where(eq(sessions.id, finished));
  await path("outbox.closeFinishedLinks", () => outbox.closeFinishedLinks(10));
  await path("outbox.closeFinishedLinks.endedByPerson", () =>
    outbox.closeFinishedLinks(10, "ended_by_person"),
  );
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
  // A task 20 days idle: the pass chooses it, and its close reads it again.
  const idle = await standalone();
  const longAgo = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000);
  await db
    .update(sessions)
    .set({
      taskClosing: TASK_CLOSING_DEFAULT,
      taskInterpretation: {
        goal: "Fix the flaky test",
        doneWhen: "It passes ten times",
        limits: { ...TASK_LIMITS_DEFAULT },
      },
      admissionState: "paused",
      status: "idle",
      createdAt: new Date(longAgo.getTime() - 60_000),
      lastTurnAt: longAgo,
    })
    .where(eq(sessions.id, idle));
  await db.insert(turns).values({
    sessionId: idle,
    sequence: 1,
    message: "the task",
    status: "completed",
    createdAt: longAgo,
    startedAt: longAgo,
    endedAt: longAgo,
  });
  await path("taskCloses.applyTimeRules", () => closes.applyTimeRules(10));

  // A channel's scope and its emergency stop.
  // Shared with the workspace: a private channel's link narrows it.
  const inChannel = await standalone();
  await db
    .update(sessionShares)
    .set({
      scope: "workspace",
      updatedBy: person,
      updatedAt: new Date("2026-01-01T00:00:00Z"),
    })
    .where(eq(sessionShares.sessionId, inChannel));
  const channelLink = await linkOf(
    inChannel,
    channelBinding,
    "C0A2STMT",
    "600.900001",
  );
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
  await path("markChannelKindChecked", () => markChannelKindChecked(db, place));
  await path("channelBindingKind", () => channelBindingKind(db, place));
  await path("channelSessions", () => channelSessions(db, place));
  await path("lockChannelSessions", () =>
    db.transaction((tx) => lockChannelSessions(tx, place)),
  );
  // What a transaction still open did to each row a narrow reads, read in it
  // before it commits: a row it wrote is a version an open transaction made,
  // a row it only locked names an open transaction as its locker, and any
  // other row it left alone. The database has one connection, so an open
  // transaction is this one or one of its savepoints. The probe's statement
  // is dropped from a path's list.
  const narrowProbe = async (tx: Database, link: string, session: string) =>
    rowsOf<{ what: string; mark: string }>(
      await tx.execute(sql`
        WITH me AS (SELECT txid_current() / 4294967296 * 4294967296 AS epoch,
          'a2-probe' AS probe),
        rows AS (
          SELECT 'link' AS what, l.xmin, l.xmax FROM session_links l
            WHERE l.id = ${link}::uuid
          UNION ALL
          SELECT 'binding', b.xmin, b.xmax FROM surface_bindings b
            JOIN session_links l ON l.surface_binding_id = b.id
            WHERE l.id = ${link}::uuid
          UNION ALL
          SELECT 'session', s.xmin, s.xmax FROM sessions s
            WHERE s.id = ${session}::uuid
          UNION ALL
          SELECT 'share', sh.xmin, sh.xmax FROM session_shares sh
            WHERE sh.session_id = ${session}::uuid)
        SELECT what, CASE
            WHEN pg_xact_status((epoch + xmin::text::bigint)::text::xid8)
              = 'in progress' THEN 'written'
            WHEN xmax::text <> '0' AND pg_xact_status(
              (epoch + xmax::text::bigint)::text::xid8) = 'in progress'
              THEN 'locked'
            ELSE 'left' END AS mark
        FROM rows, me`),
    )
      .map(({ what, mark }) => `${what}:${mark}`)
      .sort()
      .join();
  // The share row's values: scope, whether a person is named, revision, and
  // when it was written.
  const shareOf = async (session: string) =>
    rowsOf<{ scope: string; by: boolean; revision: number; at: string }>(
      await db.execute(sql`
        SELECT scope, updated_by IS NOT NULL AS by, revision,
          updated_at::text AS at
        FROM session_shares WHERE session_id = ${session}::uuid`),
    )[0];
  const narrowPath = async (
    name: string,
    link: string,
    session: string,
  ): Promise<string> => {
    let probed = "";
    await path(name, () =>
      db.transaction(async (tx) => {
        await narrowLinkedSession(tx, link, session);
        probed = await narrowProbe(tx, link, session);
      }),
    );
    out[name] = (out[name] ?? []).filter(
      (text) => !text.includes("'a2-probe'"),
    );
    return probed;
  };
  const shareBefore = await shareOf(inChannel);
  const narrowRows = await narrowPath(
    "narrowLinkedSession",
    channelLink,
    inChannel,
  );
  const shareAfter = await shareOf(inChannel);
  if (
    narrowRows !== "binding:left,link:left,session:left,share:written" ||
    shareBefore?.scope !== "workspace" ||
    !shareBefore.by ||
    shareAfter?.scope !== "private_channel" ||
    shareAfter.by ||
    shareAfter.revision !== shareBefore.revision + 1 ||
    shareAfter.at === shareBefore.at
  ) {
    throw new Error(
      `the narrow left ${narrowRows} ${JSON.stringify([shareBefore, shareAfter])}`,
    );
  }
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
    db.transaction((tx) =>
      stopJoiningSession(tx, kept, slackSessionStopParticipation),
    ),
  );
  await path("markCutTurnsTold", () =>
    db.transaction((tx) => markCutTurnsTold(tx, kept)),
  );

  // A thread owed an answer, then a follow-up: what the turn said, and what
  // the engine said after it, are read only once a row is owed.
  await db.execute(sql`
    INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id,
      client_id, redirect_url)
    VALUES (gen_random_uuid(), ${ws}::uuid, 'agent', ${agentId}::uuid,
      'created', 'A0A2STMT', '1.a2stmt',
      'https://example.invalid/slack/callback')`);
  const answered = await standalone("workspace");
  const answeredLink = await linkOf(
    answered,
    channelBinding,
    "C0A2STMT",
    "600.950001",
  );
  await db.execute(sql`
    UPDATE session_links SET report_mode = 'per_step'
    WHERE id = ${answeredLink}::uuid`);
  const [asked] = await db
    .insert(turns)
    .values({
      sessionId: answered,
      sequence: 1,
      message: "asked",
      status: "completed",
      attemptId: "a2-attempt",
      endedAt: new Date(),
    })
    .returning({ id: turns.id });
  for (const [type, payload, neutral, at] of [
    ["assistant", { text: "done" }, null, 1],
    ["assistant", { text: "and more" }, { after_turn: true }, 2],
    ["result", { subtype: "success" }, { after_turn: true }, 3],
  ] as const) {
    await db.execute(sql`
      INSERT INTO events (session_id, type, payload, neutral, turn_id,
        attempt_id, source_sequence)
      VALUES (${answered}::uuid, ${type}, ${JSON.stringify(payload)}::jsonb,
        ${neutral === null ? null : JSON.stringify(neutral)}::jsonb,
        ${asked?.id}, 'a2-attempt', ${at})`);
  }
  await path("outbox.unansweredTurns (what the turn said)", () =>
    outbox.unansweredTurns(10),
  );
  // Its reply went up to the whole thread: the follow-up is owed next.
  await db.execute(sql`
    INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
      installation_id, kind, channel_id, thread_ts, session_id,
      session_link_id, body, dedupe_key, status)
    SELECT gen_random_uuid(), l.workspace_id, l.agent_id, a.id,
      l.installation_id, 'reply', l.channel_id, l.thread_id, l.session_id,
      l.id, '{"text":"done"}'::jsonb, 'reply:' || l.id || ':1', 'sent'
    FROM session_links l
    JOIN slack_installations i ON i.id = l.installation_id
    JOIN slack_apps a ON a.app_id = i.app_id
    WHERE l.id = ${answeredLink}::uuid`);
  await path("outbox.afterTurnReplies (what was said after)", () =>
    outbox.afterTurnReplies(10, null as never),
  );

  // A card a person can still answer, sent in that thread: how the settle
  // pass and a press draw it again.
  const requestId = randomUUID();
  await db.execute(sql`
    INSERT INTO pending_requests (request_id, session_id, turn_id, attempt_id,
      kind, payload, input_hash, expires_at)
    VALUES (${requestId}, ${answered}::uuid, ${asked?.id}, 'a2-attempt',
      'permission', '{"kind":"permission","tool":"Bash","input":{}}'::jsonb,
      'a2-input', now() + interval '1 hour')`);
  await db.execute(sql`
    INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
      installation_id, kind, channel_id, thread_ts, session_id,
      session_link_id, body, dedupe_key, status, slack_ts, settle_state)
    SELECT gen_random_uuid(), l.workspace_id, l.agent_id, a.id,
      l.installation_id, 'input_notice', l.channel_id, l.thread_id,
      l.session_id, l.id, '{"text":"card","blocks":[]}'::jsonb,
      'prompt:' || l.id || ':' || ${requestId}, 'sent', '600.960001', 'due'
    FROM session_links l
    JOIN slack_installations i ON i.id = l.installation_id
    JOIN slack_apps a ON a.app_id = i.app_id
    WHERE l.id = ${answeredLink}::uuid`);
  const cards = outbox.cards;
  if (cards === undefined) throw new Error("the outbox has no card store");
  let card: Awaited<ReturnType<typeof cards.claim>>[number] | undefined;
  await path("cards.claim", async () => {
    [card] = await cards.claim({ limit: 10, leaseMs: 60_000, graceMs: 0 });
  });
  if (card === undefined) throw new Error("the settle pass claimed no card");
  const claimedCard = card;
  await path("cards.card", () => cards.card(claimedCard));
  await path("cards.turnWaits", () => cards.turnWaits(claimedCard));
  await path("outbox.promptCard", () =>
    outbox.promptCard({
      sessionId: answered,
      channelId: "C0A2STMT",
      messageTs: "600.960001",
      requestId,
    } as never),
  );

  // A row due to go out in that thread: who it goes out as.
  const due = randomUUID();
  await db.execute(sql`
    INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
      installation_id, kind, channel_id, thread_ts, session_id,
      session_link_id, body, dedupe_key, status)
    SELECT ${due}::uuid, l.workspace_id, l.agent_id, a.id,
      l.installation_id, 'reply', l.channel_id, l.thread_id, l.session_id,
      l.id, '{"text":"again"}'::jsonb, 'reply:' || l.id || ':2', 'pending'
    FROM session_links l
    JOIN slack_installations i ON i.id = l.installation_id
    JOIN slack_apps a ON a.app_id = i.app_id
    WHERE l.id = ${answeredLink}::uuid`);
  const fence = (await outbox.claim({ limit: 10, leaseMs: 60_000 })).find(
    (claim) => claim.id === due,
  );
  if (fence === undefined) throw new Error("the pass claimed no due row");
  await path("outbox.beginSend", () => outbox.beginSend(fence));

  // A second card in that thread, pressed: the settle pass takes that card
  // alone.
  const pressed = randomUUID();
  await db.execute(sql`
    INSERT INTO pending_requests (request_id, session_id, turn_id, attempt_id,
      kind, payload, input_hash, expires_at)
    VALUES (${pressed}, ${answered}::uuid, ${asked?.id}, 'a2-attempt',
      'permission', '{"kind":"permission","tool":"Bash","input":{}}'::jsonb,
      'a2-input', now() + interval '1 hour')`);
  await db.execute(sql`
    INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
      installation_id, kind, channel_id, thread_ts, session_id,
      session_link_id, body, dedupe_key, status, slack_ts, settle_state)
    SELECT gen_random_uuid(), l.workspace_id, l.agent_id, a.id,
      l.installation_id, 'input_notice', l.channel_id, l.thread_id,
      l.session_id, l.id, '{"text":"card","blocks":[]}'::jsonb,
      'prompt:' || l.id || ':' || ${pressed}, 'sent', '600.960002', 'due'
    FROM session_links l
    JOIN slack_installations i ON i.id = l.installation_id
    JOIN slack_apps a ON a.app_id = i.app_id
    WHERE l.id = ${answeredLink}::uuid`);
  await path("cards.claim (the pressed card)", async () => {
    const taken = await cards.claim({
      limit: 10,
      leaseMs: 60_000,
      graceMs: 0,
      only: { channelId: "C0A2STMT", messageTs: "600.960002" },
    });
    if (taken.map((c) => c.messageTs).join() !== "600.960002")
      throw new Error("the press took another card");
  });
  // Turn cards of that thread: one whose turn has a request a person can
  // still answer, one whose turn has none. A sent one with nothing to wait on
  // is due to be drawn again; a pending one with nothing to wait on closes.
  const turnCard = async (sequence: number, sent: string | null) => {
    const id = randomUUID();
    await db.execute(sql`
      INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
        installation_id, kind, channel_id, thread_ts, session_id,
        session_link_id, body, dedupe_key, status, slack_ts)
      SELECT ${id}::uuid, l.workspace_id, l.agent_id, a.id,
        l.installation_id, 'input_notice', l.channel_id, l.thread_id,
        l.session_id, l.id, '{"text":"card","blocks":[]}'::jsonb,
        'turn:' || l.id || ':' || ${sequence}::text || ':' || ${id}::text,
        ${sent === null ? "pending" : "sent"}, ${sent}
      FROM session_links l
      JOIN slack_installations i ON i.id = l.installation_id
      JOIN slack_apps a ON a.app_id = i.app_id
      WHERE l.id = ${answeredLink}::uuid`);
    return id;
  };
  // Turn 1's attempt, and a request of it parked for a person.
  await db.execute(sql`
    INSERT INTO attempts (id, session_id, execution_id, lease_epoch,
      execution_generation, auth_revision, state, lease_expires_at, ended_at)
    VALUES ('a2-attempt', ${answered}::uuid, 'a2-execution', 1, 1, 0, 'ended',
      now(), now())`);
  await db.execute(sql`
    INSERT INTO pending_requests (request_id, session_id, turn_id, attempt_id,
      kind, payload, input_hash, expires_at, parked_at)
    VALUES (${randomUUID()}, ${answered}::uuid, ${asked?.id}, 'a2-attempt',
      'permission', '{"kind":"permission","tool":"Bash","input":{}}'::jsonb,
      'a2-input', now() + interval '1 hour', now())`);
  const sentWaiting = await turnCard(1, "600.960003");
  const sentIdle = await turnCard(9, "600.960004");
  await path("cards.markDue", () => cards.markDue());
  const settles = rowsOf<{ id: string; settle_state: string | null }>(
    await db.execute(sql`
      SELECT id, settle_state FROM slack_outbox
      WHERE id IN (${sentWaiting}::uuid, ${sentIdle}::uuid) ORDER BY slack_ts`),
  ).map((row) => row.settle_state);
  if (settles.join() !== ",due") {
    throw new Error("the settle pass marked a card whose turn still waits");
  }
  const pendingWaiting = await turnCard(1, null);
  const pendingIdle = await turnCard(9, null);
  let closedRows: { id: string }[] = [];
  await path("outbox.closeUnaddressed", async () => {
    closedRows = await outbox.closeUnaddressed();
  });
  const closedIds = new Set(closedRows.map((row) => row.id));
  const pendingStatuses = rowsOf<{ status: string }>(
    await db.execute(sql`
      SELECT status FROM slack_outbox
      WHERE id IN (${pendingWaiting}::uuid, ${pendingIdle}::uuid)
      ORDER BY id = ${pendingIdle}::uuid`),
  ).map((row) => row.status);
  if (
    !closedIds.has(pendingIdle) ||
    closedIds.has(pendingWaiting) ||
    pendingStatuses.join() !== "pending,failed"
  ) {
    throw new Error("the outbox closed a card whose turn still waits");
  }

  // What the conversation side reads of a session: a DM's context, a
  // reply's judgment, the tasks a read tool lists, a deleted source's
  // checks, the thread's work, and a turn's input. A path is checked by what
  // it returns too, so a moved read that comes back empty fails here.
  await db.execute(sql`
    UPDATE agents SET conversation_rollout = 'on' WHERE id = ${agentId}::uuid`);
  const topicId = randomUUID() as ConversationTopicId;
  await db.execute(sql`
    INSERT INTO conversation_topics (id, workspace_id, agent_id,
      conversation_id, conversation_kind, slack_team_id, slack_channel_id,
      slack_thread_ts)
    VALUES (${topicId}::uuid, ${ws}::uuid, ${agentId}::uuid, ${dm}::uuid,
      'dm', ${TEAM}, ${DM_CHANNEL}, '600.970001')`);
  // The thread's work: a session linked before its replies came.
  const working = await standalone();
  await linkOf(working, dmBinding, DM_CHANNEL, "600.970001");
  let inputs = 0;
  const replyIn = async (ts: string) => {
    const id = randomUUID() as ConversationInputId;
    inputs += 1;
    await db.execute(sql`
      INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id,
        seq, slack_team_id, slack_channel_id, slack_ts, requester_kind,
        requester_id, body, received_at, buffer_expires_at)
      VALUES (${id}::uuid, ${ws}::uuid, ${agentId}::uuid, ${topicId}::uuid,
        ${inputs}, ${TEAM}, ${DM_CHANNEL}, ${ts}, 'slack_user', 'U0A2STMT',
        'a reply', now() + interval '1 minute', now() + interval '10 minutes')`);
    return id;
  };
  // The agent's mention in that thread, of the session the DM parents.
  await db
    .update(sessions)
    .set({ parentConversationId: dm })
    .where(eq(sessions.id, working));
  await db.execute(sql`
    INSERT INTO conversation_engagements (workspace_id, agent_id, team_id,
      channel_id, ts, kind, session_id)
    VALUES (${ws}::uuid, ${agentId}::uuid, ${TEAM}, ${DM_CHANNEL},
      '600.970001', 'mention', ${working}::uuid)`);
  let context: Awaited<
    ReturnType<ReturnType<typeof createPostgresContextFragmentSource>["read"]>
  > = { fragments: [], unreadable: 0 };
  await path("contexts.read (the DM)", async () => {
    context = await createPostgresContextFragmentSource(db).read({
      kind: "dm",
      workspaceId: ws,
      agentId,
      personUserId: person,
    });
  });
  const engaged = context.fragments.flatMap((f) =>
    f.kind === "engagement" && f.target.kind === "session"
      ? [f.target.sessionId]
      : [],
  );
  if (engaged.join() !== working) {
    throw new Error("the DM's context did not take the session's mention");
  }
  const rule: JudgmentRule = { decision: "reply", reason: "default_reply" };
  const reply = { workspaceId: ws, agentId, teamId: TEAM, topicId, rule };
  const inSession = await replyIn("600.970002");
  await path("requestReplyJudgment (in a session)", () =>
    db.transaction((tx) =>
      requestReplyJudgment(tx, {
        ...reply,
        channelId: DM_CHANNEL,
        ts: "600.970002",
        inputId: inSession,
        sessionId: working,
      }),
    ),
  );
  const [judged] = rowsOf<{ grade: string; work_session_id: string | null }>(
    await db.execute(sql`
      SELECT grade, work_session_id FROM conversation_judgments
      WHERE input_id = ${inSession}::uuid`),
  );
  if (judged?.grade !== "m1_to_task" || judged.work_session_id !== working) {
    throw new Error("the reply's judgment did not wait on its open session");
  }
  // A task of the DM's person, shared with the workspace, its title cut
  // from its first message.
  const task = await standalone();
  await db
    .update(sessionShares)
    .set({ scope: "workspace" })
    .where(eq(sessionShares.sessionId, task));
  await db
    .update(sessions)
    .set({ title: "the task", titleSource: "derived" })
    .where(eq(sessions.id, task));
  await db.insert(turns).values({
    sessionId: task,
    sequence: 1,
    message: "the task",
    status: "completed",
    sources: {
      direct: [{ team_id: TEAM, channel_id: DM_CHANNEL, ts: "600.970004" }],
      inherited: [],
    },
  });
  let listed: unknown[] = [];
  await path("readTools.openTasks (the DM's person)", async () => {
    listed = await createPostgresConversationReadToolStore(db).openTasks({
      turn: {
        workspaceId: ws,
        agentId,
        conversationId: dm,
        installationId,
        place: { kind: "dm", personUserId: person },
        requester: { kind: "user", id: person },
        thread: { channelId: DM_CHANNEL },
      } as never,
      viewer: null,
      limit: 10,
    });
  });
  if (listed.length !== 0) {
    throw new Error("the read tool listed a task others see to a DM");
  }
  // An overflowed set whose earlier turn's source was deleted: found only
  // through the turns before it.
  const overflowed = await standalone();
  await db.insert(turns).values({
    sessionId: overflowed,
    sequence: 1,
    message: "before",
    status: "completed",
    sources: {
      direct: [{ team_id: TEAM, channel_id: DM_CHANNEL, ts: "600.970006" }],
      inherited: [],
    },
  });
  await db.execute(sql`
    INSERT INTO deleted_sources (workspace_id, team_id, channel_id, ts,
      deleted_at)
    VALUES (${ws}::uuid, ${TEAM}, ${DM_CHANNEL}, '600.970006', now())`);
  let deleted: { ts?: string } | null = null;
  await path("lockedDeletedSource (an overflowed set)", async () => {
    deleted = await db.transaction((tx) =>
      lockedDeletedSource(tx, {
        workspaceId: ws,
        sessionId: overflowed,
        sources: {
          direct: [{ team_id: TEAM, channel_id: DM_CHANNEL, ts: "600.970007" }],
          inherited: [],
          overflow: true,
        },
        throughTurn: 1,
      }),
    );
  });
  if ((deleted as { ts?: string } | null)?.ts !== "600.970006") {
    throw new Error("the overflowed set missed its earlier turn's delete");
  }
  // A place no turn holds: the check reads, and stops nothing.
  await path("stopSessionsOnDeletedSource (no session holds it)", () =>
    stopSessionsOnDeletedSource(
      db,
      {
        workspaceId: ws,
        teamId: TEAM,
        channelId: DM_CHANNEL,
        ts: "600.970009",
      },
      conversationSessionSourceParticipation,
    ),
  );
  // A reply held for the thread's work, recorded with no session: its work
  // is the session the thread's link named when it was held.
  const heldReply = await replyIn("600.970003");
  await db.transaction((tx) =>
    requestReplyJudgment(tx, {
      ...reply,
      channelId: DM_CHANNEL,
      ts: "600.970003",
      inputId: heldReply,
      sessionId: null,
      heldAs: "m1_to_task",
    }),
  );
  let heldWork: { sessionId: string | null } | null = null;
  await path("boundReplies.heldWorkSession", async () => {
    heldWork = await createPostgresBoundReplyStore(db).heldWorkSession({
      agentId,
      teamId: TEAM,
      channelId: DM_CHANNEL,
      ts: "600.970003",
    } as never);
  });
  if (
    (heldWork as { sessionId: string | null } | null)?.sessionId !== working
  ) {
    throw new Error("the held reply's work is not the thread's session");
  }
  // A turn the session does not have: the take reads it and stops there.
  await path("takeSlackTurnInput (no such turn)", () =>
    db.transaction((tx) =>
      takeSlackTurnInput(tx, { workspaceId: ws, agentId, teamId: TEAM }, {
        topicId,
        turn: { sessionId: kept, sequence: 9 },
      } as never),
    ),
  );

  // What the Slack side reads of a session: a bound reply's work, the
  // reply judge's post and held work, a thread's status, an emergency stop's
  // hold, and the messages a records delete would mark.
  const closing = await standalone();
  await db
    .update(sessions)
    .set({ admissionState: "closing" })
    .where(eq(sessions.id, closing));
  const closeReceipt = randomUUID();
  await db.execute(sql`
    INSERT INTO receipts (id, owner_id, operation, target_ref, status)
    VALUES (${closeReceipt}::uuid, ${ws}, ${CLOSE},
      jsonb_build_object('session_id', ${closing}::text), 'accepted')`);
  const replies = createPostgresBoundReplyStore(db);
  let work = "";
  await path("boundReplies.work", async () => {
    work = await replies.work(working);
  });
  if (work !== "open" || (await replies.work(closing)) !== "closed") {
    throw new Error("a bound reply read another session's work");
  }
  let closedWork: unknown = null;
  await path("boundReplies.closedWork", async () => {
    closedWork = await replies.closedWork(closing);
  });
  if (
    JSON.stringify(closedWork) !==
      JSON.stringify({
        state: "settling",
        endReceiptId: closeReceipt,
        endedByPerson: false,
      }) ||
    (await replies.closedWork(working)) !== null
  ) {
    throw new Error("the closed work read another session");
  }
  // A reply a turn took, its text the turn's: judged before the others.
  const [taken] = await db
    .insert(turns)
    .values({
      sessionId: working,
      sequence: 1,
      message: "the turn's text",
      status: "completed",
    })
    .returning({ id: turns.id });
  const turnInput = randomUUID();
  inputs += 1;
  await db.execute(sql`
    INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id,
      seq, slack_team_id, slack_channel_id, slack_ts, requester_kind,
      requester_id, received_at, turn_id)
    VALUES (${turnInput}::uuid, ${ws}::uuid, ${agentId}::uuid,
      ${topicId}::uuid, ${inputs}, ${TEAM}, ${DM_CHANNEL}, '600.970010',
      'slack_user', 'U0A2STMT', now(), ${taken?.id})`);
  const turnJudgment = randomUUID();
  await db.execute(sql`
    INSERT INTO conversation_judgments (id, workspace_id, agent_id,
      conversation_id, grade, slack_team_id, slack_channel_id, refs, input_id,
      prompt_version, rule_decision, rule_reason, created_at)
    SELECT ${turnJudgment}::uuid, ${ws}::uuid, ${agentId}::uuid, ${dm}::uuid,
      'm1_to_task', ${TEAM}, ${DM_CHANNEL}, ARRAY['600.970010'],
      ${turnInput}::uuid, 1, 'reply', 'default_reply',
      min(created_at) - interval '1 millisecond'
    FROM conversation_judgments`);
  // The held reply's judgment after the in-session one, so the claims'
  // order does not rest on a clock that may not move between them.
  await db.execute(sql`
    UPDATE conversation_judgments SET created_at = created_at + interval '1 second'
    WHERE input_id = ${heldReply}::uuid`);
  const judgments = createPostgresM1JudgmentStore(db);
  let claimed: Awaited<ReturnType<typeof judgments.claimReplies>> = [];
  await path("m1.claimReplies", async () => {
    claimed = await judgments.claimReplies();
  });
  const [claimedReply] = claimed;
  if (
    claimedReply?.id !== turnJudgment ||
    claimedReply?.subject.posts.map((p) => p.body).join() !== "the turn's text"
  ) {
    throw new Error("the reply judge read another post");
  }
  const [inSessionJudgment] = rowsOf<{ id: string }>(
    await db.execute(sql`
      SELECT id FROM conversation_judgments WHERE input_id = ${inSession}::uuid`),
  );
  // Taken with it, its thread's: the buffered reply, its own text with no
  // turn, then the held one.
  const [, buffered, held] = claimed;
  if (
    buffered?.id !== inSessionJudgment?.id ||
    buffered?.subject.posts.map((p) => p.body).join() !== "a reply"
  ) {
    throw new Error("the reply judge skipped the buffered reply");
  }
  if (held?.subject.posts[0]?.inputId !== heldReply || claimed.length !== 3) {
    throw new Error("the thread's replies were not taken together, in order");
  }
  // Held for open work, then for work that is closing: closed only then.
  if (await judgments.heldWorkClosed(inSessionJudgment?.id as never)) {
    throw new Error("the held reply's open work read as closed");
  }
  await db.execute(sql`
    UPDATE conversation_judgments SET work_session_id = ${closing}::uuid
    WHERE id = ${inSessionJudgment?.id}::uuid`);
  let heldClosed = false;
  await path("m1.heldWorkClosed", async () => {
    heldClosed = await judgments.heldWorkClosed(inSessionJudgment?.id as never);
  });
  if (!heldClosed) {
    throw new Error("the held reply's closing work read as open");
  }
  // A session with a channel thread and a turn waiting to run.
  const queued = await standalone("workspace");
  await linkOf(queued, channelBinding, "C0A2STMT", "600.980000");
  await db.insert(turns).values({
    sessionId: queued,
    sequence: 1,
    message: "waiting",
    status: "queued",
    sources: {
      direct: [{ team_id: TEAM, channel_id: "C0A2STMT", ts: "600.980001" }],
      inherited: [],
    },
  });
  // One with a turn running; one whose turn's end is unknown. The queued
  // and the running ones had their execution revoked, so no two facts read
  // the same across the three.
  const busy = await standalone();
  const lost = await standalone();
  await db
    .update(sessions)
    .set({
      executionRevokedAt: new Date(),
      executionRevokedReason: "agent_archived",
    })
    .where(inArray(sessions.id, [busy, queued]));
  await db.insert(turns).values([
    { sessionId: busy, sequence: 1, message: "going", status: "running" },
    {
      sessionId: lost,
      sequence: 1,
      message: "lost",
      status: "outcome_unknown",
    },
  ]);
  const statuses = createPostgresSlackThreadStatusStore(db);
  let facts: Awaited<ReturnType<typeof statuses.facts>> = null;
  await path("threadStatus.facts", async () => {
    facts = await statuses.facts(queued);
  });
  const queuedFacts = facts as Awaited<ReturnType<typeof statuses.facts>>;
  const busyFacts = await statuses.facts(busy);
  const lostFacts = await statuses.facts(lost);
  if (
    queuedFacts?.admissionState !== "active" ||
    !queuedFacts.queuedTurn ||
    queuedFacts.runningTurn ||
    queuedFacts.unknownTurn ||
    !queuedFacts.executionRevoked ||
    busyFacts?.queuedTurn !== false ||
    !busyFacts.runningTurn ||
    busyFacts.unknownTurn ||
    !busyFacts.executionRevoked ||
    !lostFacts?.unknownTurn ||
    lostFacts.runningTurn ||
    lostFacts.executionRevoked ||
    (await statuses.facts(working))?.queuedTurn !== false ||
    queuedFacts.answerableRequest ||
    busyFacts.answerableRequest ||
    lostFacts.answerableRequest ||
    (await statuses.facts(answered))?.answerableRequest !== true
  ) {
    throw new Error("the thread's status read another session's turns");
  }
  // The channel stopped: the thread's session is held, the DM's is not.
  await db
    .update(surfaceBindings)
    .set({
      mode: "off",
      emergencyStoppedAt: new Date(),
      emergencyStopReason: "a leak suspected",
    })
    .where(eq(surfaceBindings.id, channelBinding));
  let holds = false;
  await path("emergencyStopHolds (a stopped channel's thread)", async () => {
    holds = await emergencyStopHolds(db, queued);
  });
  if (!holds || (await emergencyStopHolds(db, working))) {
    throw new Error("the stop's hold read another session");
  }
  await path("lockChannelBindingsBeforeSession", () =>
    db.transaction((tx) =>
      lockChannelBindingsBeforeSession(tx, {
        sessionId: queued,
        channelId: "C0A2STMT",
      }),
    ),
  );
  // The binding locked is the channel's, by this transaction.
  const locked = await db.transaction(async (tx) => {
    await lockChannelBindingsBeforeSession(tx, {
      sessionId: queued,
      channelId: "C0A2STMT",
    });
    return rowsOf<{ id: string }>(
      await tx.execute(sql`
        SELECT id FROM surface_bindings
        WHERE agent_id = ${agentId}::uuid
          AND xmax::text = (txid_current() % 4294967296)::text`),
    ).map((r) => r.id);
  });
  if (locked.join() !== channelBinding) {
    throw new Error("the lock took another channel's bindings");
  }
  // A records delete of the channel, asked by an admin: of two mentions,
  // the one a turn names as its source stays unmarked.
  const channelConversation = conversationIdSchema.parse(
    (
      await createPostgresConversationStore(db).findOrCreateConversation({
        kind: "channel",
        workspaceId: ws,
        agentId,
        teamId: TEAM,
        channelId: "C0A2STMT",
      })
    ).id,
  );
  for (const ts of ["600.980001", "600.980002"]) {
    await db.execute(sql`
      INSERT INTO conversation_engagements (workspace_id, agent_id, team_id,
        channel_id, ts, kind, session_id)
      VALUES (${ws}::uuid, ${agentId}::uuid, ${TEAM}, 'C0A2STMT', ${ts},
        'mention', ${queued}::uuid)`);
  }
  await db
    .update(memberships)
    .set({ role: "admin" })
    .where(eq(memberships.userId, person));
  let deletion: Awaited<ReturnType<typeof deleteConversationRecords>> | null =
    null;
  await path("deleteConversationRecords (dry run)", async () => {
    deletion = await deleteConversationRecords(db, {
      conversationId: channelConversation,
      by: `${person}@example.invalid`,
      dryRun: true,
    });
  });
  const counted = deletion as Awaited<
    ReturnType<typeof deleteConversationRecords>
  > | null;
  if (
    counted?.outcome !== "dry_run" ||
    counted.counts.engagements !== 2 ||
    counted.counts.marked !== 1
  ) {
    throw new Error("the records delete marked a message a turn holds");
  }
  // Done for real: the mention no turn names is marked, the other is not.
  await deleteConversationRecords(db, {
    conversationId: channelConversation,
    by: `${person}@example.invalid`,
  });
  const marked = rowsOf<{ ts: string }>(
    await db.execute(sql`
      SELECT ts FROM deleted_sources
      WHERE workspace_id = ${ws}::uuid AND team_id = ${TEAM}
        AND channel_id = 'C0A2STMT' AND ts IN ('600.980001', '600.980002')`),
  ).map((r) => r.ts);
  if (marked.join() !== "600.980002") {
    throw new Error("the records delete marked a message a turn holds");
  }
  // An emergency stop with work under way, in a channel of its own: a Slack
  // turn still queued, one a runtime leased, a task's running turn in a
  // thread of the channel, and a post not sent yet.
  const haltConversation = conversationIdSchema.parse(
    (
      await createPostgresConversationStore(db).findOrCreateConversation({
        kind: "channel",
        workspaceId: ws,
        agentId,
        teamId: TEAM,
        channelId: "C0A2HALT",
      })
    ).id,
  );
  const haltTopic = (
    await createPostgresConversationStore(db).findOrCreateThreadTopic(
      haltConversation,
      { teamId: TEAM, channelId: "C0A2HALT", threadTs: "600.990001" },
    )
  ).id;
  const slackTurn = async (queue: "queued" | "leased") => {
    const id = randomUUID();
    await db.execute(sql`
      INSERT INTO conversation_turns (id, workspace_id, agent_id,
        conversation_id, topic_id, origin, state, requester_kind,
        requester_id, slack_installation_id)
      VALUES (${id}::uuid, ${ws}::uuid, ${agentId}::uuid,
        ${haltConversation}::uuid, ${haltTopic}::uuid, 'm2', 'running',
        'slack_user', 'U0PERSON', ${installationId}::uuid)`);
    await db.execute(sql`
      INSERT INTO conversation_turn_permits (turn_id, token_hash, root_kind,
        connection_id, path, model, max_tokens, max_request_bytes, call_key,
        expires_at)
      VALUES (${id}::uuid, decode(${id.replaceAll("-", "")}, 'hex'), 'user',
        'conn', '/v1/messages', 'model', 256, 4096, ${`turn-${id}:m2`},
        now() + interval '1 hour')`);
    await db.execute(
      queue === "queued"
        ? sql`
          INSERT INTO conversation_turn_queue (turn_id, input_id, attempt,
            topic_id, state, take_by, take_ms, turn_nonce, turn_ciphertext)
          VALUES (${id}::uuid, ${randomUUID()}::uuid, 1, ${haltTopic}::uuid,
            'queued', now() + interval '1 minute', 60000, '\\x01', '\\x02')`
        : sql`
          INSERT INTO conversation_turn_queue (turn_id, input_id, attempt,
            topic_id, state, take_by, take_ms, lease_id, runtime_id,
            lease_expires_at)
          VALUES (${id}::uuid, ${randomUUID()}::uuid, 1, ${haltTopic}::uuid,
            'leased', now(), 0, ${randomUUID()}::uuid, ${randomUUID()}::uuid,
            now() + interval '1 minute')`,
    );
    return id;
  };
  const queuedTurn = await slackTurn("queued");
  const leasedTurn = await slackTurn("leased");
  // A lowered rollout ends the queued turn and leaves the leased one.
  let unstarted: string[] = [];
  await path("endUnstartedAgentTurns (a queued Slack turn)", async () => {
    unstarted = await db.transaction((tx) =>
      endUnstartedAgentTurns(tx, agentId, "rollout_lowered"),
    );
  });
  if (unstarted.join() !== queuedTurn) {
    throw new Error("the rollout ended a turn it should have left");
  }
  const halted = await standalone();
  await db
    .update(sessions)
    .set({
      parentConversationId: haltConversation,
      admissionState: "active",
      status: "running",
    })
    .where(eq(sessions.id, halted));
  await db.insert(turns).values({
    sessionId: halted,
    sequence: 1,
    message: "the work",
    status: "running",
    startedAt: new Date(),
  });
  const haltLink = await linkOf(
    halted,
    channelBinding,
    "C0A2HALT",
    "600.990001",
  );
  const [haltApp] = rowsOf<{ id: string }>(
    await db.execute(sql`
      SELECT id::text AS id FROM slack_apps WHERE app_id = 'A0A2STMT'`),
  );
  await db.execute(sql`
    INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
      installation_id, kind, channel_id, thread_ts, body, dedupe_key)
    VALUES (gen_random_uuid(), ${ws}::uuid, ${agentId}::uuid,
      ${haltApp?.id}::uuid, ${installationId}::uuid, 'reply', 'C0A2HALT',
      '600.990001', '{"text":"a reply on its way"}'::jsonb, 'reply:a2halt')`);
  const haltPlace = {
    ...place,
    channelId: "C0A2HALT",
    installationIds: [installationId],
  };
  let haltCounts: unknown = null;
  await path("stopChannelWork (work under way)", async () => {
    haltCounts = await db.transaction((tx) =>
      stopChannelWork(tx, haltPlace, { now: new Date(), attempt: 0 }),
    );
  });
  // The task's turn and the leased Slack turn are cut (the queued one ended
  // above), the post is cancelled, and the cut turn is told in its thread.
  const haltRows = rowsOf<{ what: string }>(
    await db.execute(sql`
      SELECT 'turn:' || status || ':' || coalesce(terminal_reason, '') AS what
        FROM turns WHERE session_id = ${halted}::uuid
      UNION ALL
      SELECT 'slack:' || ct.state || ':' || q.state || ':'
          || coalesce(q.outcome ->> 'reason', '')
        FROM conversation_turns ct JOIN conversation_turn_queue q
          ON q.turn_id = ct.id
        WHERE ct.id = ${leasedTurn}::uuid
      UNION ALL
      SELECT 'post:' || kind || ':' || status || ':' || coalesce(error_code, '')
        FROM slack_outbox WHERE channel_id = 'C0A2HALT'
          AND (dedupe_key = 'reply:a2halt'
            OR dedupe_key = ${`failure:${haltLink}:1`})
      ORDER BY 1`),
  ).map((r) => r.what);
  if (
    JSON.stringify(haltCounts) !==
      JSON.stringify({ sessions: 1, turns: 2, posts: 1 }) ||
    haltRows.join() !==
      [
        "post:failure_notice:failed:emergency_stopped",
        "post:reply:failed:emergency_stopped",
        "slack:no_decision:ended:emergency_stopped",
        "turn:failed:emergency_stopped",
      ].join()
  ) {
    throw new Error("the stop left work under way in the channel");
  }
  const haltReceipt = randomUUID();
  await path("enqueueEmergencyStopNotice", () =>
    db.transaction((tx) =>
      enqueueEmergencyStopNotice(tx, {
        ...haltPlace,
        receiptId: haltReceipt,
        stoppedBy: person,
      }),
    ),
  );
  const [notice] = rowsOf<{ kind: string; installation: string }>(
    await db.execute(sql`
      SELECT kind, installation_id::text AS installation FROM slack_outbox
      WHERE dedupe_key = ${`emergency-stop:${haltReceipt}`}
        AND channel_id = 'C0A2HALT'`),
  );
  if (
    notice?.kind !== "emergency_stop_notice" ||
    notice.installation !== installationId
  ) {
    throw new Error("the stop's line was not queued for the channel");
  }
  // Their threads are read no more: private, the channel's moves below leave
  // them as they are.
  await db
    .update(sessionShares)
    .set({ scope: "private" })
    .where(inArray(sessionShares.sessionId, [answered, queued]));
  // A channel's sessions follow its kind: a workspace session of the private
  // channel narrows to it with its receipt, and widens back once the channel
  // is public.
  const scoped = await standalone();
  await db
    .update(sessionShares)
    .set({ scope: "workspace" })
    .where(eq(sessionShares.sessionId, scoped));
  await linkOf(scoped, channelBinding, "C0A2STMT", "600.990101");
  const scopeChange: ChannelScopeChange = {
    ref: { run_id: "a2-scope" },
    reason: "operator_private_channel_migration",
    by: "operator_cli",
    noInstall: () => false,
    peopleLosing: null,
  };
  let readPlan: ChannelScopePlan | undefined;
  await path("readChannelScopePlan", async () => {
    readPlan = (await readChannelScopePlan(db, place, "private_channel")).plan;
  });
  let narrowedPlan: ChannelScopePlan | undefined;
  await path("moveChannelSessionScope (to private_channel)", async () => {
    narrowedPlan = await db.transaction((tx) =>
      moveChannelSessionScope(
        tx,
        place,
        "private_channel",
        undefined,
        scopeChange,
      ),
    );
  });
  const scopeRows = async () =>
    rowsOf<{ what: string }>(
      await db.execute(sql`
        SELECT 'share:' || coalesce(sh.scope, 'workspace') || ':'
            || (s.parent_conversation_id IS NOT NULL) AS what
          FROM sessions s LEFT JOIN session_shares sh ON sh.session_id = s.id
          WHERE s.id = ${scoped}::uuid
        UNION ALL
        SELECT 'receipt:' || (result ->> 'previous_scope') || '>'
            || (result ->> 'scope') || ':' || (result ->> 'run_id')
          FROM receipts
          WHERE operation = 'share_session'
            AND target_ref ->> 'session_id' = ${scoped}
        ORDER BY 1`),
    ).map((row) => row.what);
  const scopedMove = (plan: ChannelScopePlan | undefined) =>
    JSON.stringify(plan?.moves.filter((move) => move.sessionId === scoped));
  if (
    scopedMove(readPlan) !==
      JSON.stringify([
        { sessionId: scoped, from: "workspace", to: "private_channel" },
      ]) ||
    scopedMove(narrowedPlan) !== scopedMove(readPlan) ||
    (await scopeRows()).join() !==
      [
        "receipt:workspace>private_channel:a2-scope",
        "share:private_channel:true",
      ].join()
  ) {
    throw new Error("the private channel's session was not narrowed to it");
  }
  let widenedPlan: ChannelScopePlan | undefined;
  await path("moveChannelSessionScope (to public_channel)", async () => {
    widenedPlan = await db.transaction((tx) =>
      moveChannelSessionScope(
        tx,
        place,
        "public_channel",
        undefined,
        scopeChange,
      ),
    );
  });
  if (
    scopedMove(widenedPlan) !==
      JSON.stringify([
        { sessionId: scoped, from: "private_channel", to: "workspace" },
      ]) ||
    (await scopeRows()).join() !==
      [
        "receipt:private_channel>workspace:a2-scope",
        "receipt:workspace>private_channel:a2-scope",
        "share:workspace:true",
      ].join()
  ) {
    throw new Error("the public channel's session was not widened back");
  }
  // A narrow of a session with no share row yet writes one.
  const fresh = await standalone();
  await db.delete(sessionShares).where(eq(sessionShares.sessionId, fresh));
  const freshLink = await linkOf(
    fresh,
    channelBinding,
    "C0A2STMT",
    "600.990201",
  );
  const freshRows = await narrowPath(
    "narrowLinkedSession (no share row)",
    freshLink,
    fresh,
  );
  const freshShare = await shareOf(fresh);
  if (
    freshRows !== "binding:left,link:left,session:locked,share:written" ||
    freshShare?.scope !== "private_channel" ||
    freshShare.by ||
    freshShare.revision !== 1
  ) {
    throw new Error(
      `the narrow of no share left ${freshRows} ${JSON.stringify(freshShare)}`,
    );
  }
  // A session attached to a private channel's empty link, as a mention's
  // made session is: the whole attach transaction is recorded, and the same
  // scene run again inside an open transaction shows what it wrote and
  // locked before it commits.
  const links = createPostgresSessionLinkStore(db);
  // The channel's stop lifted: an attach under a stop is another path.
  await db.execute(sql`
    UPDATE surface_bindings SET emergency_stopped_at = NULL,
      emergency_stopped_by = NULL, emergency_stop_reason = NULL
    WHERE external_surface_id = 'C0A2STMT'`);
  const attachScene = async (ts: string, shared: boolean) => {
    const session = await standalone();
    if (shared) {
      await db
        .update(sessionShares)
        .set({
          scope: "workspace",
          updatedBy: person,
          updatedAt: new Date("2026-01-01T00:00:00Z"),
        })
        .where(eq(sessionShares.sessionId, session));
    } else {
      await db
        .delete(sessionShares)
        .where(eq(sessionShares.sessionId, session));
    }
    const link = await linkOf(null, channelBinding, "C0A2STMT", ts);
    return { session, link };
  };
  for (const [name, shared, ts, expected] of [
    [
      "sessionLinks.attachSession (private channel)",
      true,
      "600.990301",
      "binding:left,link:written,session:locked,share:written",
    ],
    [
      "sessionLinks.attachSession (private channel, no share row)",
      false,
      "600.990401",
      "binding:left,link:written,session:locked,share:written",
    ],
  ] as const) {
    const recorded = await attachScene(ts, shared);
    await path(name, () =>
      links.attachSession(recorded.link, recorded.session),
    );
    const recordedShare = await shareOf(recorded.session);
    const probed = await attachScene(`${ts}1`, shared);
    let attached = "";
    await db.transaction(async (tx) => {
      await createPostgresSessionLinkStore(tx).attachSession(
        probed.link,
        probed.session,
      );
      attached = await narrowProbe(tx, probed.link, probed.session);
    });
    const probedShare = await shareOf(probed.session);
    if (
      attached !== expected ||
      recordedShare?.scope !== "private_channel" ||
      recordedShare.by ||
      recordedShare.revision !== (shared ? 2 : 1) ||
      probedShare?.scope !== "private_channel"
    ) {
      throw new Error(
        `${name} left ${attached} ${JSON.stringify([recordedShare, probedShare])}`,
      );
    }
  }
  // A claim of thread statuses takes only the rows it picked: a link whose
  // status has nothing new to send is left unclaimed beside one that has.
  const statusOf = async (sessionId: string, ts: string, dirty: boolean) => {
    const link = await linkOf(sessionId, channelBinding, "C0A2STMT", ts);
    await db.execute(sql`
      INSERT INTO slack_thread_status (session_link_id, dirty_rev, sent_rev)
      VALUES (${link}::uuid, ${dirty ? 2 : 1}, 1)
      ON CONFLICT (session_link_id) DO UPDATE SET
        dirty_rev = EXCLUDED.dirty_rev, sent_rev = EXCLUDED.sent_rev,
        claim_token = NULL, lease_expires_at = NULL, next_at = NULL,
        inflight_at = NULL, uncertain_latest_at = NULL,
        disabled_reason = NULL, disabled_at = NULL`);
    return link;
  };
  const dirtyLink = await statusOf(
    await standalone("workspace"),
    "600.990501",
    true,
  );
  const cleanLink = await statusOf(
    await standalone("workspace"),
    "600.990601",
    false,
  );
  const claimedLinks = (
    await statuses.claim({ limit: 100, leaseMs: 60_000, graceMs: 0 })
  ).map((claim) => claim.sessionLinkId);
  const [cleanRow] = rowsOf<{ claimed: boolean }>(
    await db.execute(sql`
      SELECT claim_token IS NOT NULL AS claimed FROM slack_thread_status
      WHERE session_link_id = ${cleanLink}::uuid`),
  );
  checks["a claim of thread statuses takes only the rows it picked"] = {
    dirtyClaimed: claimedLinks.includes(dirtyLink),
    cleanClaimed: claimedLinks.includes(cleanLink),
    cleanRowClaimed: cleanRow?.claimed ?? null,
  };
  // A paused session with a thread in a stopped channel: its stopped work
  // says the stop holds it, and once the channel is on again it does not.
  const pausedHere = await standalone("workspace");
  await linkOf(pausedHere, channelBinding, "C0A2STMT", "600.990701");
  await db
    .update(sessions)
    .set({ admissionState: "paused", pausedAt: new Date() })
    .where(eq(sessions.id, pausedHere));
  const stopChannel = (stopped: boolean) =>
    db
      .update(surfaceBindings)
      .set(
        stopped
          ? {
              mode: "off",
              emergencyStoppedAt: new Date(),
              emergencyStopReason: "a leak suspected",
            }
          : { emergencyStoppedAt: null, emergencyStopReason: null },
      )
      .where(eq(surfaceBindings.id, channelBinding));
  await stopChannel(true);
  const heldByStop = await replies.stoppedWork(pausedHere);
  // Putting it back to work waits on the channel as well.
  const controls = createPostgresSessionControl(db);
  const control = {
    principal: { ownerId: ws },
    sessionId: pausedHere,
    payloadHash: "a2-statements",
    now: new Date(),
  };
  const revision = await revisionOf(pausedHere);
  let resumed = "";
  await path("controls.resumeAtomic (a stopped channel's thread)", async () => {
    resumed = (
      await controls.resumeAtomic({
        ...control,
        idempotencyKey: randomUUID(),
        expectedRevision: revision,
      })
    ).outcome;
  });
  let decided = "";
  await path(
    "controls.decideRecoveryAtomic (a stopped channel's thread)",
    async () => {
      decided = (
        await controls.decideRecoveryAtomic({
          ...control,
          idempotencyKey: randomUUID(),
          decision: {
            decision: "start_fresh",
            expected_revision: revision,
            reason: "go on",
          },
        })
      ).outcome;
    },
  );
  await stopChannel(false);
  const heldAfter = await replies.stoppedWork(pausedHere);
  checks["a paused session's work follows its channel's stop"] = {
    heldByStop: heldByStop?.emergencyStopHolds ?? null,
    heldAfter: heldAfter?.emergencyStopHolds ?? null,
    resumed,
    decided,
  };

  // A task handed off from a DM: a pull request merged after its first
  // primary link closes it, and its detail reads its thread's activity.
  const handed = await standalone();
  await db
    .update(sessions)
    .set({ taskClosing: TASK_CLOSING_DEFAULT })
    .where(eq(sessions.id, handed));
  await linkOf(handed, dmBinding, DM_CHANNEL, "600.990801");
  await db.insert(sessionOutcomes).values({
    id: randomUUID(),
    ownerId: ws,
    sessionId: handed,
    type: "github_pull_request",
    url: "https://example.invalid/repo/pull/1",
    externalId: "1",
    state: "merged",
    stateChangedAt: new Date(Date.now() + 60_000),
  });
  await path("readSessionTask (a handed-off task)", () =>
    readSessionTask(db, handed, slackSessionCloseParticipation),
  );
  let closedOnMerge = 0;
  await path(
    "taskCloses.closeOnPullRequests (merged after the hand-off)",
    async () => {
      closedOnMerge = await closes.closeOnPullRequests(10);
    },
  );
  const [handedRow] = await db
    .select({ reason: sessions.taskClosedReason })
    .from(sessions)
    .where(eq(sessions.id, handed));
  checks["a pull request merged after a hand-off closes the task"] = {
    closed: closedOnMerge,
    reason: handedRow?.reason ?? null,
  };

  // A stop's cancel of a thread's queued input marks the thread's status.
  const queuedHere = await standalone("workspace");
  const queuedLink = await linkOf(
    queuedHere,
    channelBinding,
    "C0A2STMT",
    "600.990901",
  );
  await db.insert(turns).values({
    sessionId: queuedHere,
    sequence: 1,
    message: "wait",
    status: "queued",
  });
  const dirtyRev = async () =>
    rowsOf<{ rev: number | null }>(
      await db.execute(sql`
        SELECT (SELECT dirty_rev FROM slack_thread_status
          WHERE session_link_id = ${queuedLink}::uuid) AS rev`),
    )[0]?.rev ?? null;
  const revBefore = await dirtyRev();
  let cancelled = -1;
  await path(
    "sessionStops.cancelQueued (a thread's queued input)",
    async () => {
      const stopped = await createPostgresSessionStops(db).cancelQueued({
        principal: { ownerId: ws },
        sessionId: queuedHere,
        idempotencyKey: randomUUID(),
      });
      cancelled = stopped.outcome === "cancelled" ? stopped.cancelled : -1;
    },
  );
  const revAfter = await dirtyRev();
  checks["a stop's cancel of a thread's queued input marks its status"] = {
    cancelled,
    marked: revAfter !== null && (revBefore === null || revAfter > revBefore),
  };
  // What the session side reads of a turn's sources and a session's title,
  // and writes of them: the requests a person can answer, the session list,
  // detail, turns and events, a tool's calls, a parked turn carried on, and
  // a cut-off turn's input given to the turn after it.
  const pending = createPostgresPendingRequests(db);
  let listedOpen = -1;
  await path("pendingRequests.listOpen (a thread's session)", async () => {
    listedOpen = (await pending.listOpen(ws, answered))?.length ?? -1;
  });
  let listedAcross = -1;
  await path("pendingRequests.listOpenAcross", async () => {
    listedAcross = (await pending.listOpenAcross(ws, 10)).length;
  });
  const reader = createPostgresSessionReader(db);
  const viewer = { userId: person, apiKeyId: null, agentIds: [] };
  // A term that also passes as an id prefix keeps the id branch in the
  // recorded statement; the dash sits where no uuid has one before its 9th
  // character, so no other session id can match by chance.
  await db
    .update(sessions)
    .set({ title: "a2- search", titleSource: "derived" })
    .where(eq(sessions.id, answered));
  let searched = -1;
  await path("reader.listSessions (a title search)", async () => {
    searched = (
      await reader.listSessions(ws, { limit: 10, q: "a2-" } as never, viewer)
    ).items.length;
  });
  let detailTurns = -1;
  await path("reader.getSession", async () => {
    detailTurns = (await reader.getSession(ws, answered, viewer)) ? 1 : 0;
  });
  await path("reader.listTurns", () =>
    reader.listTurns(ws, answered, { limit: 10 } as never),
  );
  await path("reader.readEvents", () =>
    reader.readEvents(ws, answered, {} as never),
  );
  await path("usage.usageToolCalls", () =>
    createPostgresUsageReader(db).usageToolCalls(
      { kind: "installation" },
      {
        period: { since: new Date(0) },
        name: "Bash",
        sort: "recent",
        limit: 10,
        ownerId: ws,
        viewer,
      },
    ),
  );
  // A parked group answered: closing it carries the turn on, with the
  // sources a new turn takes.
  const parkedHere = await standalone();
  const parkedInput = await replyIn("600.991101");
  const [parkedTurn] = await db
    .insert(turns)
    .values({
      sessionId: parkedHere,
      sequence: 1,
      message: "ask",
      status: "completed",
      sources: { direct: [{ input_id: parkedInput }], inherited: [] },
    })
    .returning({ id: turns.id });
  await db.execute(sql`
    INSERT INTO attempts (id, session_id, execution_id, lease_epoch,
      execution_generation, auth_revision, state, lease_expires_at, ended_at)
    VALUES ('a2-parked-attempt', ${parkedHere}::uuid, 'a2-parked-execution', 1,
      1, 0, 'ended', now(), now())`);
  await db.execute(sql`
    INSERT INTO pending_requests (request_id, session_id, turn_id, attempt_id,
      kind, payload, input_hash, expires_at, parked_at, answered_at, answer)
    VALUES (${randomUUID()}, ${parkedHere}::uuid, ${parkedTurn?.id},
      'a2-parked-attempt', 'permission',
      '{"kind":"permission","tool":"Bash","input":{}}'::jsonb, 'a2-input',
      now() + interval '1 hour', now(), now(),
      '{"kind":"permission","decision":"allow"}'::jsonb)`);
  let carried: unknown = null;
  await path("closeParkedGroup (an answered group)", () =>
    db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(sessions)
        .where(eq(sessions.id, parkedHere))
        .for("update");
      if (!row) throw new Error("no parked session");
      carried = await closeParkedGroup(
        tx as unknown as Database,
        row,
        { by: "answer", at: new Date() },
        {
          ...conversationSessionSourceParticipation,
          notices: slackSessionThreadNotices,
        },
      );
    }),
  );
  const carriedTurns = rowsOf<{ sequence: number; sources: unknown }>(
    await db.execute(sql`
      SELECT sequence, sources FROM turns
      WHERE session_id = ${parkedHere}::uuid ORDER BY sequence`),
  );
  // A turn cut off with a web input, and the turn after it: the input given
  // to that turn puts the cut-off one first. Begun, with its attempt, after
  // every control-host marked what a turn let out; else it reads as traced.
  const cutHere = await standalone();
  const webInput = await replyIn("600.991001");
  await db.execute(sql`
    INSERT INTO installation_config (key, value)
    VALUES ('cut_turn_retry_since', to_jsonb(clock_timestamp() - interval '1 minute'))`);
  await db.execute(sql`
    INSERT INTO attempts (id, session_id, execution_id, lease_epoch,
      execution_generation, auth_revision, state, lease_expires_at, ended_at)
    VALUES ('a2-cut-attempt', ${cutHere}::uuid, 'a2-cut-execution', 1,
      1, 0, 'ended', now(), now())`);
  await db.insert(turns).values([
    {
      sessionId: cutHere,
      sequence: 1,
      attemptId: "a2-cut-attempt",
      message: "the cut-off input",
      status: "failed",
      terminalReason: "worker_ownership_lost",
      sources: { direct: [{ input_id: webInput }], inherited: [] },
    },
    { sessionId: cutHere, sequence: 2, message: "next", status: "queued" },
  ]);
  const [nextTurn] = await db
    .select()
    .from(turns)
    .where(and(eq(turns.sessionId, cutHere), eq(turns.sequence, 2)));
  if (!nextTurn) throw new Error("no turn after the cut-off one");
  let delivered = "";
  await path("deliveredTurnInput (after a cut-off web input)", () =>
    db.transaction(async (tx) => {
      delivered = (
        await deliveredTurnInput(
          tx as unknown as Database,
          {
            turn: nextTurn,
            attemptId: "the-next-attempt",
            workspaceId: ws,
            redelivery: false,
          },
          conversationSessionSourceParticipation,
        )
      ).message;
    }),
  );
  checks["what the session side reads of sources and titles"] = {
    listedOpen,
    listedAcross,
    searched,
    detailTurns,
    carried,
    carriedTurns: carriedTurns.map((t) => ({
      sequence: t.sequence,
      sourced: t.sources !== null,
    })),
    delivered,
  };
  return { statements: out, checks };
}
