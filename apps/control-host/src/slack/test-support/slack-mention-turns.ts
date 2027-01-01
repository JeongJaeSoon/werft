import { expect } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  createOutboxSlackNoticeSink,
  createRowDelivery,
  createSlackBotApi,
  drainSlackOutbox,
  slackBotToken,
} from "@werft-ai/chat-slack";
import {
  CONVERSATION_TURN_LEASE_MS,
  type ConversationDecision,
  type ConversationTurnId,
  type ConversationTurnResult,
  conversationCallIdSchema,
  conversationRuntimeIdSchema,
  conversationTurnLeaseIdSchema,
  SLACK_NOTICE_MESSAGES,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createPostgresConversationCalls,
  createPostgresConversationReadToolStore,
  createPostgresConversationTurnQueue,
  createPostgresSecretStore,
  createPostgresSlackAppStore,
  slackInboundEvents,
} from "@werft-ai/db";
import {
  conversationCallReserve,
  hashConversationCallToken,
  MENTION_TURN_RETRY_DELAYS_MS,
  type MentionTurnStatusStore,
  placeSource,
} from "@werft-ai/platform";
import { and, asc, eq, sql } from "drizzle-orm";
import { wireAuthorization } from "../../wiring/authorization.ts";
import { slackCatalog } from "../catalog.ts";
import { slackConversationTasks } from "../conversation-tasks.ts";
import { slackMentionTurnEndings } from "../mention-turn-endings.ts";
import {
  BOT_USER,
  CHANNEL,
  db,
  deliver,
  drain,
  type Fixture,
  handler,
  key,
  LIMITS,
  links,
  logger,
  mention,
  PERSON,
  slack,
  TEAM,
} from "./slack-thread-work.ts";

export const RUNTIME = conversationRuntimeIdSchema.parse(randomUUID());

export const queue = () => createPostgresConversationTurnQueue(db, key);

export const mentionTurnsOf = (fixture: Fixture) =>
  db
    .select({
      id: schema.conversationTurns.id,
      state: schema.conversationTurns.state,
      requesterKind: schema.conversationTurns.requesterKind,
      requesterId: schema.conversationTurns.requesterId,
      decision: schema.conversationTurns.decision,
      limitReached: schema.conversationTurns.limitReached,
      resetAt: schema.conversationTurns.slackStatusResetAt,
      threadTs: schema.conversationTopics.slackThreadTs,
    })
    .from(schema.conversationTurns)
    .innerJoin(
      schema.conversationTopics,
      eq(schema.conversationTopics.id, schema.conversationTurns.topicId),
    )
    .where(eq(schema.conversationTurns.agentId, fixture.agentId))
    .orderBy(asc(schema.conversationTurns.createdAt));

export const statusesOf = (threadTs: string) =>
  slack.statuses
    .filter((status) => status.threadTs === threadTs)
    .map((status) => status.status);

export const secrets = () => createPostgresSecretStore(db, key);

/** The Slack role's step, as a pass runs it after the inbox. */
export const endings = async (
  now?: Date,
  claimMs = 60_000,
  statuses?: MentionTurnStatusStore,
  on: typeof db = db,
) => {
  // As a pass does: the catalog read before a task is opened. Read as
  // the first turn ends, not before the pass looks for turns, so the
  // pass reads its turns as soon as a pass would.
  const catalog = slackCatalog(db, LIMITS);
  let refreshed: Promise<unknown> | undefined;
  const tasks = slackConversationTasks({
    db,
    pool: {
      connect: () => {
        throw new Error("no session control is asked of this role");
      },
    },
    environment: LIMITS,
    logger,
    secretKey: key,
    catalog,
    slack: createSlackBotApi({ apiUrl: slack.url }),
    botToken: (workspaceId, slackAppId) =>
      slackBotToken(secrets(), workspaceId, slackAppId),
    outbox: schema.createPostgresSlackOutboxStore(db),
    slackApiUrl: slack.url,
  });
  // A try again reads the release's connection from the catalog, which
  // a pass reads before its endings.
  const mentionCatalog = slackCatalog(db, LIMITS);
  await mentionCatalog.refresh();
  return slackMentionTurnEndings({
    db: on,
    secretKey: key,
    catalog: mentionCatalog,
    slack: createSlackBotApi({ apiUrl: slack.url }),
    botToken: (workspaceId, slackAppId) =>
      slackBotToken(secrets(), workspaceId, slackAppId),
    authorization: wireAuthorization({
      db,
      apiUrl: slack.url,
      appStore: createPostgresSlackAppStore(db, key),
      secrets,
      logger,
    }).authorization,
    logger,
    tasks: {
      spawn: async (turnId) => {
        refreshed ??= catalog.refresh();
        await refreshed;
        return tasks.spawn(turnId);
      },
      route: (turnId) => tasks.route(turnId),
    },
    limit: 10,
    claimMs,
    ...(statuses === undefined ? {} : { statuses }),
    deadline: Date.now() + 10_000,
    ...(now === undefined ? {} : { now: () => now }),
  });
};

export const leased = async () => {
  const turn = await queue().lease({
    runtimeId: RUNTIME,
    now: new Date(),
    leaseMs: CONVERSATION_TURN_LEASE_MS,
  });
  if (turn === null) throw new Error("no turn was queued");
  return turn;
};

export const report = (
  turn: { turn_id: ConversationTurnId; lease_id: string },
  result: ConversationTurnResult,
) =>
  queue().report({
    turnId: turn.turn_id,
    leaseId: conversationTurnLeaseIdSchema.parse(turn.lease_id),
    runtimeId: RUNTIME,
    result,
    now: new Date(),
  });

/**
 * Moves every try of `turnId`'s input `ms` back, as if queued that long
 * ago: when a try was queued is read from its row's creation.
 */
export const olderBy = (turnId: ConversationTurnId, ms: number) =>
  db.execute(sql`
        UPDATE conversation_turn_queue
        SET created_at = created_at - make_interval(secs => ${ms / 1000})
        WHERE input_id = (SELECT input_id FROM conversation_turn_queue
          WHERE turn_id = ${turnId}::uuid)`);

export const decide = (
  turn: { turn_id: ConversationTurnId; lease_id: string },
  body: string,
) =>
  createPostgresConversationReadToolStore(db).recordDecision({
    turnId: turn.turn_id,
    leaseId: conversationTurnLeaseIdSchema.parse(turn.lease_id),
    runtimeId: RUNTIME,
    decision: { tool: "reply", body, reason: "asked" },
  });

// Ends a turn on staying quiet: a decision, so it is not tried again.
export const quiet = async (
  turn: { turn_id: ConversationTurnId; lease_id: string },
  text: string,
) => {
  const decision = { tool: "no_reply", reason: "nothing to add" } as const;
  await createPostgresConversationReadToolStore(db).recordDecision({
    turnId: turn.turn_id,
    leaseId: conversationTurnLeaseIdSchema.parse(turn.lease_id),
    runtimeId: RUNTIME,
    decision,
  });
  return report(turn, { outcome: "completed", text, decision });
};

/** The outbox's sends, as the pass runs them after the endings. */
export const sendOutbox = (closeLinks = false) => {
  const api = createSlackBotApi({ apiUrl: slack.url });
  const botToken = (workspaceId: string, slackAppId: string) =>
    slackBotToken(secrets(), workspaceId, slackAppId);
  return drainSlackOutbox({
    outbox: schema.createPostgresSlackOutboxStore(db),
    slack: api,
    botToken,
    delivery: createRowDelivery({
      slack: api,
      botToken,
      consoleOrigin: null,
    }),
    sharingOf: async () => "internal",
    logger,
    consoleOrigin: null,
    batchSize: 10,
    leaseMs: 30_000,
    deadline: Date.now() + 10_000,
    closeLinks,
  });
};

export const conversationRepliesOf = (fixture: Fixture) =>
  db
    .select({
      status: schema.slackOutbox.status,
      channelId: schema.slackOutbox.channelId,
      threadTs: schema.slackOutbox.threadTs,
      sessionId: schema.slackOutbox.sessionId,
      turnId: schema.slackOutbox.conversationTurnId,
    })
    .from(schema.slackOutbox)
    .where(
      and(
        eq(schema.slackOutbox.agentId, fixture.agentId),
        eq(schema.slackOutbox.kind, "conversation_reply"),
      ),
    );

export const postsIn = (threadTs: string) =>
  slack.messages.filter(
    (posted) =>
      posted.method === "chat.postMessage" &&
      posted.channelId === CHANNEL &&
      posted.threadTs === threadTs,
  );

export const decided = async (body: string) => {
  // The fake keeps every post: each test reads its own.
  slack.messages.length = 0;
  const turn = await leased();
  expect(await decide(turn, body)).toMatchObject({ outcome: "recorded" });
  await report(turn, {
    outcome: "completed",
    text: body,
    // What the runtime reports is not where the answer goes (G3).
    decision: { tool: "reply", body, reason: "asked" },
  });
  return turn;
};

// v1-b/E3: a turn that decides spawn_task opens a task session.
export const DRAFT = {
  goal: "Summarize the thread for the release notes.",
  done_when: "The summary is posted in the thread.",
};

export const spawnDecided = async (
  draft: { goal?: string; done_when?: string; repository?: string } = {},
  read: readonly string[] = [],
) => {
  slack.messages.length = 0;
  const turn = await leased();
  if (read.length > 0) {
    await createPostgresConversationReadToolStore(db).addDirectSources(
      turn.turn_id,
      read.map((ts) => placeSource({ teamId: TEAM, channelId: CHANNEL, ts })),
      [],
    );
  }
  const decision: ConversationDecision = {
    tool: "spawn_task",
    ...DRAFT,
    ...draft,
    reason: "asked for work",
  };
  expect(
    await createPostgresConversationReadToolStore(db).recordDecision({
      turnId: turn.turn_id,
      leaseId: conversationTurnLeaseIdSchema.parse(turn.lease_id),
      runtimeId: RUNTIME,
      decision,
    }),
  ).toMatchObject({ outcome: "recorded" });
  await report(turn, {
    outcome: "completed",
    text: "MODEL-TEXT I will start on it.",
    decision,
  });
  return turn;
};

export const taskOfTurn = async (turnId: ConversationTurnId) => {
  const [row] = await db
    .select({
      conversationId: schema.conversationTurns.conversationId,
      effect: schema.conversationTurns.taskEffect,
      draft: schema.conversationTurns.taskDraft,
      sources: schema.conversationTurns.sources,
      nonce: schema.conversationTurnQueue.turnNonce,
      keptUntil: schema.conversationTurnQueue.inputKeptUntil,
    })
    .from(schema.conversationTurns)
    .innerJoin(
      schema.conversationTurnQueue,
      eq(schema.conversationTurnQueue.turnId, schema.conversationTurns.id),
    )
    .where(eq(schema.conversationTurns.id, turnId));
  return row;
};

export const ephemerals = () =>
  slack.messages.filter((posted) => posted.method === "chat.postEphemeral");

export const threadPosts = () =>
  slack.messages.filter((posted) => posted.method === "chat.postMessage");

// v1-b/E4: a turn that decides route_to_task hands the message to an
// open task of its conversation.
export const routeTasks = () => {
  const catalog = slackCatalog(db, LIMITS);
  const tasks = slackConversationTasks({
    db,
    pool: { connect: () => Promise.reject(new Error("none")) },
    environment: LIMITS,
    logger,
    secretKey: key,
    catalog,
    slack: createSlackBotApi({ apiUrl: slack.url }),
    botToken: (workspaceId, slackAppId) =>
      slackBotToken(secrets(), workspaceId, slackAppId),
    outbox: schema.createPostgresSlackOutboxStore(db),
    slackApiUrl: slack.url,
  });
  return tasks;
};

/** A task opened from a top-level mention at `ts`: its session id. */
export const openTask = async (fixture: Fixture, ts: string) => {
  await deliver(fixture, mention(ts));
  await drain(handler().handle);
  await spawnDecided();
  expect(await endings()).toMatchObject({ spawned: 1 });
  const link = (await links()).find((row) => row.threadId === ts);
  if (!link?.sessionId) throw new Error(`no task in ${ts}`);
  return link.sessionId;
};

/** The next queued turn decides route_to_task to `sessionId`. */
export const routeDecided = async (
  sessionId: string,
  read: readonly string[] = [],
) => {
  slack.messages.length = 0;
  const turn = await leased();
  const store = createPostgresConversationReadToolStore(db);
  if (read.length > 0) {
    await store.addDirectSources(
      turn.turn_id,
      read.map((ts) => placeSource({ teamId: TEAM, channelId: CHANNEL, ts })),
      [],
    );
  }
  const decision: ConversationDecision = {
    tool: "route_to_task",
    task_id: sessionId,
    reason: "a follow-up of that task",
  };
  expect(
    await store.recordDecision({
      turnId: turn.turn_id,
      leaseId: conversationTurnLeaseIdSchema.parse(turn.lease_id),
      runtimeId: RUNTIME,
      decision,
    }),
  ).toMatchObject({ outcome: "recorded" });
  await report(turn, {
    outcome: "completed",
    text: "MODEL-TEXT handing it over.",
    decision,
  });
  return turn;
};

/** A mention in the mirror thread `threadTs` (or its root when equal). */
export const followUp = async (fixture: Fixture, ts: string, threadTs = ts) => {
  await deliver(
    fixture,
    mention(ts, {
      text: `<@${BOT_USER}> and add the risks`,
      ...(threadTs === ts ? {} : { thread_ts: threadTs }),
    }),
  );
  await drain(handler().handle);
};

export const taskTurns = (sessionId: string) =>
  db
    .select({
      sequence: schema.turns.sequence,
      message: schema.turns.message,
      status: schema.turns.status,
      actorId: schema.turns.actorId,
      sources: schema.turns.sources,
    })
    .from(schema.turns)
    .where(eq(schema.turns.sessionId, sessionId))
    .orderBy(asc(schema.turns.sequence));

export const mirrors = () => db.select().from(schema.taskThreadMirrors);

export const threadUrl = (ts: string) =>
  `https://slack.com/archives/${CHANNEL}/p${ts.replace(".", "")}`;

export const closeLinks = async () => {
  const outbox = schema.createPostgresSlackOutboxStore(db);
  await sendOutbox();
  await outbox.advanceAnswered();
  return outbox.closeFinishedLinks(10);
};

/** Whether `task`'s thread let go of it after a pass as the setting says. */
export const letGo = async (task: string, closesLinks: boolean) => {
  await sendOutbox(closesLinks);
  const link = (await links()).find(({ sessionId }) => sessionId === task);
  return link?.closedAt != null;
};

// Its notices go through the outbox, which keeps one per key, as main.
export const outboxHandler = (closesLinks?: boolean) =>
  handler(
    undefined,
    logger,
    undefined,
    LIMITS,
    undefined,
    createOutboxSlackNoticeSink(schema.createPostgresSlackOutboxStore(db)),
    undefined,
    undefined,
    closesLinks,
  );

export const FAILED_LINE = SLACK_NOTICE_MESSAGES.en.failed;

export const dueNow = () =>
  db
    .update(slackInboundEvents)
    .set({ nextAttemptAt: sql`now()` })
    .where(eq(slackInboundEvents.status, "received"));

// v1-b/DM3: from a DM, the person's standalone session is an open task.
export const standaloneOf = async (
  fixture: Fixture,
  createdBy = fixture.ownerId,
) => {
  const id = randomUUID();
  await db.execute(sql`
        INSERT INTO sessions (id, owner_id, workspace_id, repo_url, branch,
          created_by_user_id, agent_release_id, model, runtime_spec,
          spec_source, spec_source_digest, spec_digest, status)
        SELECT ${id}::uuid, ${fixture.workspaceId}, ${fixture.workspaceId}::uuid,
          'https://example.invalid/repo.git', 'main', ${createdBy}::uuid, r.id,
          r.spec_source->>'model', r.runtime_spec, r.spec_source,
          r.spec_source_digest, r.spec_digest, 'idle'
        FROM agent_releases r WHERE r.id = ${fixture.releaseId}`);
  await db.insert(schema.sessionShares).values({
    sessionId: id,
    ownerId: fixture.workspaceId,
    workspaceId: fixture.workspaceId,
    scope: "private",
  });
  // Its earlier work, answered on the web: never posted to the DM.
  await db.insert(schema.turns).values({
    sessionId: id,
    sequence: 1,
    message: "earlier work",
    status: "completed",
    endedAt: new Date(),
  });
  return id;
};

export const dmToStandalone = async (fixture: Fixture, task: string) => {
  await deliver(fixture, {
    type: "message",
    channel: "D0OWNER",
    channel_type: "im",
    user: PERSON,
    ts: "100.000100",
    text: "carry on with that session",
  });
  await drain(handler().handle);
  return routeDecided(task);
};

export const boundTo = async (task: string) =>
  (await links())
    .filter((link) => link.sessionId === task)
    .map((link) => [link.channelId, link.threadId, link.closedAt]);

// Each way a turn ends sets its thread back once: a try that ends with
// no decision and nothing out of it is tried again first, to its third.
export const ends: [
  string,
  (turn: Awaited<ReturnType<typeof leased>>) => Promise<unknown>,
  { state: string; decision?: string; limitReached?: string | null },
  number,
][] = [
  [
    "a decision",
    async (turn) => {
      await decide(turn, "here");
      await report(turn, {
        outcome: "completed",
        text: "here",
        decision: { tool: "reply", body: "here", reason: "asked" },
      });
    },
    { state: "decided", decision: "reply" },
    1,
  ],
  [
    "no decision",
    (turn) => report(turn, { outcome: "completed", text: "hm" }),
    { state: "no_decision", limitReached: null },
    3,
  ],
  [
    "a failure",
    (turn) => report(turn, { outcome: "failed", reason: "runtime_failed" }),
    { state: "no_decision", limitReached: null },
    3,
  ],
  [
    "the model call cap",
    (turn) => report(turn, { outcome: "failed", reason: "model_call_limit" }),
    { state: "no_decision", limitReached: "model_call_limit" },
    3,
  ],
  [
    "a refused budget",
    async (turn) => {
      // The proxy's grant refused its call on the agent's account.
      await db
        .update(schema.conversationTurnPermits)
        .set({ refusal: "budget" })
        .where(eq(schema.conversationTurnPermits.turnId, turn.turn_id));
      await report(turn, { outcome: "failed", reason: "runtime_failed" });
    },
    { state: "no_decision", limitReached: null },
    1,
  ],
  [
    "the time limit, with no report",
    async (turn) => {
      // Still within its time: nothing is set back.
      await endings();
      expect(statusesOf("100.000100")).toEqual(["processing"]);
      // Its lease runs out, as no report came.
      await db
        .update(schema.conversationTurnQueue)
        .set({ leaseExpiresAt: new Date(Date.now() - 1_000) })
        .where(eq(schema.conversationTurnQueue.turnId, turn.turn_id));
      // Tried again by time, not by its tries: each try ten minutes on,
      // the third's next would come past the time it is given up by.
      await olderBy(turn.turn_id, 10 * 60_000);
    },
    { state: "no_decision", limitReached: "time_limit" },
    3,
  ],
];

/** A runtime that is there but takes nothing: no waiting line without one. */
export const runtimeThere = () =>
  db.execute(sql`
        INSERT INTO conversation_runtime_tokens (id, seat, token_hash, origin,
          reported_at)
        VALUES (gen_random_uuid(), 'full', sha256('full'), 'env', '2030-01-01')`);

/** The words of the thread's posts that are still up. */
export const upIn = (threadTs: string) =>
  postsIn(threadTs)
    .filter(({ ts }) => !slack.deletions.some((gone) => gone.ts === ts))
    .map(({ text }) => text);

/** Sends what is due: the one line the thread hears meanwhile. */
export const toldMeanwhile = async (threadTs: string, text: string) => {
  slack.messages.length = 0;
  await sendOutbox();
  expect(upIn(threadTs)).toEqual([text]);
};

// v1-b/F1: a mention's try that ends with no decision is tried again.
/** The call a try's model request asks for, as the proxy asks it. */
export const callOn = async (turn: Awaited<ReturnType<typeof leased>>) => {
  const { auth } = turn.provider;
  if (auth.kind !== "egress_token") throw new Error(auth.kind);
  const exchangeId = randomUUID();
  const callId = conversationCallIdSchema.parse(randomUUID());
  const granted = await createPostgresConversationCalls(
    db,
  ).authorizeTurnCallAtomic({
    tokenHash: hashConversationCallToken(auth.token),
    exchangeId,
    callId,
    reserveFor: () => ({
      reserve: conversationCallReserve({
        model: turn.model,
        maxTokens: turn.call.max_tokens,
        maxRequestBytes: 4_096,
      }),
      unmetered: false,
      pricedBy: "table",
    }),
  });
  return {
    outcome: granted.outcome,
    // The proxy's report of the call once the provider answered, an
    // error included.
    settle: () =>
      createPostgresConversationCalls(db).settleAtomic({
        callId,
        exchangeId,
        usage: {
          model: turn.model,
          inputTokens: 900,
          outputTokens: 0,
          cacheCreationInputTokens: 0,
          cacheCreation1hInputTokens: 0,
          cacheReadInputTokens: 0,
          speed: "standard",
          inferenceGeo: "unknown",
          webSearchRequests: 0,
          webFetchRequests: 0,
          codeExecutionRequests: 0,
          estimated: false,
        },
        priceFor: () => ({ costUsd: 0.001, pricedBy: "table" }),
      }),
  };
};

/** Each try's input and attempt as the queue holds them, oldest first. */
export const triesOf = async (fixture: Fixture) =>
  db
    .select({
      inputId: schema.conversationTurnQueue.inputId,
      attempt: schema.conversationTurnQueue.attempt,
    })
    .from(schema.conversationTurnQueue)
    .innerJoin(
      schema.conversationTurns,
      eq(schema.conversationTurns.id, schema.conversationTurnQueue.turnId),
    )
    .where(eq(schema.conversationTurns.agentId, fixture.agentId))
    .orderBy(asc(schema.conversationTurnQueue.attempt));

/**
 * When the fixture's mention came in, as its wait is measured: when its
 * first try was queued, by the database's clock. A clock read before the
 * delivery is earlier by however long the delivery took, so a pass timed
 * from that one may come before the wait is over.
 */
export const cameIn = async (fixture: Fixture) => {
  const [first] = await db
    .select({ at: schema.conversationTurnQueue.createdAt })
    .from(schema.conversationTurnQueue)
    .innerJoin(
      schema.conversationTurns,
      eq(schema.conversationTurns.id, schema.conversationTurnQueue.turnId),
    )
    .where(eq(schema.conversationTurns.agentId, fixture.agentId))
    .orderBy(asc(schema.conversationTurnQueue.createdAt))
    .limit(1);
  if (first === undefined) throw new Error("the mention was not queued");
  return first.at.getTime();
};

/** A pass, and one past the wait before a third try. */
export const endingsPastWait = async () => {
  await endings();
  await endings(new Date(Date.now() + MENTION_TURN_RETRY_DELAYS_MS[1] + 1));
};

// Werft's own line is a grey notice: its text carries no AI line.
export const line = (text: string) => text;

/** Answers the try handed out now with `body`, as a runtime would. */
export const answer = async (body: string) => {
  const turn = await leased();
  const call = await callOn(turn);
  expect(call.outcome).toBe("ok");
  await call.settle();
  expect(await decide(turn, body)).toMatchObject({ outcome: "recorded" });
  await report(turn, {
    outcome: "completed",
    text: body,
    decision: { tool: "reply", body, reason: "asked" },
  });
};

/** A person's DM to the agent; a thread reply with `thread_ts`. */
export const dmPost = (ts: string, extra: Record<string, unknown> = {}) => ({
  type: "message",
  channel: "D0OWNER",
  channel_type: "im",
  user: PERSON,
  ts,
  text: "what changed this week",
  ...extra,
});
