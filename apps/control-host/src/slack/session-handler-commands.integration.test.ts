import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  createOutboxSlackNoticeSink,
  createRowDelivery,
  createSlackBotApi,
  drainSlackOutbox,
  slackBotToken,
} from "@werft-ai/chat-slack";
import {
  SESSION_STATE_WORDS,
  SLACK_INBOUND_MAX_ATTEMPTS,
  SLACK_NOTICE_MESSAGES,
  TASK_CLOSING_DEFAULT,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  agents,
  createPostgresSecretStore,
  createPostgresSessionStops,
  createPostgresSlackInboundEventStore,
  linkedAccounts,
  memberships,
  sessionLinks,
  sessionShares,
  sessions,
  slackInboundEvents,
  surfaceBindings,
  turns,
  users,
  workspaces,
} from "@werft-ai/db";
import {
  confirmExecutionGone,
  launchSession,
} from "@werft-ai/db/testing/launches";
import { withGuestUseOpen } from "@werft-ai/db/testing/linked-slack";
import { settleSession } from "@werft-ai/db/testing/sessions";
import { settledNotices } from "@werft-ai/db/testing/settle-notices";
import { armedWait, type WaitWorld } from "@werft-ai/db/testing/waits";
import { createLogger } from "@werft-ai/observability";
import {
  createWorkerGateway,
  emptyPermissionPolicy,
  SessionServiceError,
  type SurfaceInboundEventStore,
  unsavedDrainNoticeText,
} from "@werft-ai/platform";
import { and, asc, eq, sql } from "drizzle-orm";
import { settingsCatalog } from "../testing/settings.ts";
import {
  adminless,
  agentInSlack,
  allowBots,
  BOT_USER,
  botMention,
  CHANNEL,
  claimAll,
  db,
  deliver,
  drain,
  ENGINES,
  type Fixture,
  handFolderOfAnother,
  handler,
  inboxDrops,
  inputsOf,
  key,
  LIMITS,
  links,
  logger,
  mention,
  message,
  PERSON,
  REVIEW_BOT,
  sessionsOf,
  shortLease,
  slack,
  TEAM,
  turnsOf,
  useDatabase,
  usedByItsTeam,
  useSlack,
} from "./test-support/slack-thread-work.ts";

useSlack();

describe.each(ENGINES)("Slack stop requests on %s", (engine) => {
  useDatabase(engine);
  // These are of the stop word: a reply of work going on waits for no M1
  // judgment here, and the work takes it as before.
  const stopHandler = (
    inbox?: Pick<SurfaceInboundEventStore, "renew">,
    log: typeof logger = logger,
  ) => handler(inbox, log, undefined, LIMITS, 0);
  let tick = 0;
  /** A Slack ts `seconds` from now, each one unique. */
  const at = (seconds: number) => {
    tick += 1;
    const second = Math.floor(Date.now() / 1000) + seconds;
    return `${second}.${String(tick).padStart(6, "0")}`;
  };
  const turnStatesOf = (sessionId: string | undefined) =>
    db
      .select({
        sequence: turns.sequence,
        status: turns.status,
        terminalReason: turns.terminalReason,
      })
      .from(turns)
      .where(eq(turns.sessionId, sessionId ?? ""))
      .orderBy(asc(turns.sequence));
  const interruptsOf = (sessionId: string | undefined) =>
    db
      .select({ kind: schema.controlIntents.kind, turnId: turns.sequence })
      .from(schema.controlIntents)
      .innerJoin(turns, eq(turns.id, schema.controlIntents.targetTurnId))
      .where(eq(schema.controlIntents.sessionId, sessionId ?? ""));
  const setTurn = async (
    sessionId: string,
    sequence: number,
    values: Partial<typeof turns.$inferInsert>,
  ) => {
    await db
      .update(turns)
      .set(values)
      .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, sequence)));
    await settleSession(db, sessionId);
  };
  const rolloutOn = (fixture: Fixture) =>
    db
      .update(agents)
      .set({ conversationRollout: "on" })
      .where(eq(agents.id, fixture.agentId));
  /** Another workspace member, linked to the Slack user `slackUserId`. */
  async function member(
    fixture: Fixture,
    slackUserId: string,
    role: "owner" | "member" = "owner",
  ) {
    const userId = randomUUID();
    await db.insert(users).values({
      id: userId,
      email: `${userId}@example.invalid`,
      displayName: slackUserId,
    });
    await db.insert(memberships).values({
      workspaceId: fixture.workspaceId,
      userId,
      role,
    });
    await db.insert(linkedAccounts).values({
      id: randomUUID(),
      workspaceId: fixture.workspaceId,
      userId,
      provider: "slack",
      externalTenant: TEAM,
      externalUserId: slackUserId,
      verifiedVia: "slack_oidc",
      verifiedAt: new Date(),
    });
    return userId;
  }
  /**
   * A thread's session, opened with rollout off as work is today: turn 1
   * running on a worker, turn 2 waiting behind it. Rollout goes on after.
   */
  async function workingThread(options: { dm?: boolean } = {}) {
    const fixture = await agentInSlack("main", { rollout: "off" });
    const view = stopHandler();
    const root = at(-100);
    const place = options.dm ? { channel: "D0OWNER", channel_type: "im" } : {};
    await deliver(
      fixture,
      options.dm
        ? message(root, { ...place, text: "summarize the thread" })
        : mention(root),
    );
    await deliver(
      fixture,
      message(at(-90), { ...place, thread_ts: root, text: "and the tests" }),
    );
    await drain(view.handle);
    const [session] = await sessionsOf(fixture);
    if (session === undefined) throw new Error("no session was opened");
    await setTurn(session.id, 1, {
      status: "running",
      attemptId: "attempt-1",
      startedAt: new Date(),
    });
    await rolloutOn(fixture);
    const post = (ts: string, extra: Record<string, unknown> = {}) =>
      message(ts, { ...place, thread_ts: root, ...extra });
    return { fixture, view, root, session, post };
  }

  test("the requester's stop word alone stops the work: the running turn is interrupted, waiting input from before it cancelled, one line, and neither the word nor a later post with no mention is input", async () => {
    const { fixture, view, root, session, post } = await workingThread();
    await deliver(fixture, post(at(1), { text: `<@${BOT_USER}> 멈춰!` }));
    expect(await drain(view.handle)).toMatchObject({ processed: 1 });
    // Stopped, the work goes on only when the agent is told to.
    await deliver(fixture, post(at(2), { text: "then the docs" }));
    await drain(view.handle);
    expect(await turnStatesOf(session.id)).toHaveLength(2);
    await deliver(
      fixture,
      post(at(3), { text: `<@${BOT_USER}> go on with the docs` }),
    );
    await drain(view.handle);

    expect(await turnStatesOf(session.id)).toEqual([
      { sequence: 1, status: "running", terminalReason: null },
      { sequence: 2, status: "cancelled", terminalReason: "stop_requested" },
      { sequence: 3, status: "queued", terminalReason: null },
    ]);
    expect(await interruptsOf(session.id)).toEqual([
      { kind: "interrupt", turnId: 1 },
    ]);
    expect(view.threadNotices).toMatchObject([
      {
        threadTs: root,
        sessionId: session.id,
        notice: { message: "sessionStoppedQueued", count: 1 },
      },
      // For the post it did not take.
      { threadTs: root, notice: { message: "workStopped" } },
    ]);
    expect(view.notices).toEqual([]);
    // The session stays open: decision 35.
    const [after] = await sessionsOf(fixture);
    expect(after?.admissionState).toBe("active");
  });

  test("a stop word with a file beside it stops the work as the word alone does", async () => {
    const { fixture, view, session, post } = await workingThread();
    await deliver(
      fixture,
      post(at(1), {
        text: "멈춰",
        subtype: "file_share",
        files: [{ id: "F1" }],
      }),
    );
    await drain(view.handle);
    expect((await turnStatesOf(session.id)).map((turn) => turn.status)).toEqual(
      ["running", "cancelled"],
    );
    expect(await interruptsOf(session.id)).toHaveLength(1);
  });

  test("`!restart` starts the work over once for the post's two events: the running turn is interrupted, what waited is not done, its wait ends, one line says so, and it is no input", async () => {
    const { fixture, view, root, session, post } = await workingThread();
    const waitId = await armedWait(db, {
      ...fixture,
      asker: fixture.owner,
      sessionId: session.id,
    } as unknown as WaitWorld);
    const ts = at(1);
    const said = { thread_ts: root, text: `<@${BOT_USER}> !restart` };
    await deliver(fixture, mention(ts, said), { stopWord: true });
    await deliver(fixture, post(ts, said), { stopWord: true });
    expect(await drain(view.handle)).toMatchObject({ failed: 0 });

    expect(await turnStatesOf(session.id)).toMatchObject([
      { sequence: 1, status: "running" },
      { sequence: 2, status: "cancelled" },
    ]);
    expect(await interruptsOf(session.id)).toEqual([
      { kind: "interrupt", turnId: 1 },
    ]);
    const [after] = await sessionsOf(fixture);
    expect(after?.admissionState).toBe("active");
    expect(after?.contextRestartRequestedAt).toBeInstanceOf(Date);
    expect(view.notices).toEqual([]);
    expect(view.threadNotices).toMatchObject([
      {
        threadTs: root,
        notice: { message: "restarted" },
        more: [
          { message: "restartStoppedTurn" },
          { message: "restartCancelled", count: 1 },
          { message: "restartEnded", count: 1 },
        ],
        restarted: {
          sessionId: session.id,
          items: [{ type: "wait", id: waitId }],
        },
      },
    ]);
  });

  test("the requester stops the work of an agent with no manager row, marked ownerless 15 days ago", async () => {
    const { fixture, view, session, post } = await workingThread();
    await adminless(fixture, 15);
    await deliver(fixture, post(at(1), { text: "stop" }));
    await drain(view.handle);
    expect((await turnStatesOf(session.id)).map((turn) => turn.status)).toEqual(
      ["running", "cancelled"],
    );
    expect(await interruptsOf(session.id)).toHaveLength(1);
  });

  test("a post written before the stop word but taken after its Slack time is cancelled too", async () => {
    const { fixture, view, session, post } = await workingThread();
    // The inbox took the earlier post late: its turn is newer than the stop
    // word's Slack timestamp, yet it waited when the stop ran.
    await deliver(fixture, post(at(-40), { text: "then the docs" }));
    await drain(view.handle);
    await deliver(fixture, post(at(-30), { text: "stop" }));
    await drain(view.handle);
    expect((await turnStatesOf(session.id)).map((turn) => turn.status)).toEqual(
      ["running", "cancelled", "cancelled"],
    );
  });

  test.each(
    [{ dm: false }, { dm: true }].flatMap((place) =>
      ["멈춰", "멈춰 주세요", "止めてください", "stop"].map(
        (word) => [place.dm ? "a DM" : "a channel", word, place] as const,
      ),
    ),
  )(
    "in a thread of %s, %p alone stops the work",
    async (_where, word, place) => {
      const { session, view, fixture, post } = await workingThread(place);
      await deliver(fixture, post(at(1), { text: word }));
      await drain(view.handle);
      expect(
        (await turnStatesOf(session.id)).map((turn) => turn.status),
      ).toEqual(["running", "cancelled"]);
      expect(await interruptsOf(session.id)).toHaveLength(1);
      expect(view.threadNotices).toMatchObject([
        { notice: { message: "sessionStoppedQueued", count: 1 } },
      ]);
    },
  );

  test("a requester who may not see a memory folder the work read is told to ask in a new thread, and still stops the work", async () => {
    const { fixture, view, session, post } = await workingThread();
    await member(fixture, "U0MEMBER");
    await handFolderOfAnother(fixture, session.id);
    await deliver(
      fixture,
      post(at(1), { text: `<@${BOT_USER}> and the docs` }),
    );
    await drain(view.handle);
    expect(await turnStatesOf(session.id)).toHaveLength(2);
    expect(view.notices.splice(0)).toMatchObject([
      { reason: "share_view_only", notice: { message: "workViewOnly" } },
    ]);
    // Starting it over goes on with it; anyone else does not stop it either.
    for (const [ts, extra] of [
      [at(2), { text: `<@${BOT_USER}> !restart` }],
      [at(3), { user: "U0MEMBER", text: "stop" }],
    ] as const) {
      await deliver(fixture, post(ts, extra), { stopWord: true });
      await drain(view.handle);
      expect(view.notices.splice(0)).toMatchObject([
        { notice: { message: "workViewOnly" } },
      ]);
    }
    expect(await interruptsOf(session.id)).toEqual([]);
    const [after] = await sessionsOf(fixture);
    expect(after?.contextRestartRequestedAt).toBeNull();
    await deliver(fixture, post(at(4), { text: "stop" }));
    await drain(view.handle);
    expect(await interruptsOf(session.id)).toHaveLength(1);
    expect(view.notices).toEqual([]);
  });

  test("a member outside the agent's team who may use it stops it too, and may not mute it", async () => {
    const { fixture, view, session, post } = await workingThread();
    await member(fixture, "U0MEMBER", "member");
    await deliver(
      fixture,
      post(at(0), { user: "U0MEMBER", text: `<@${BOT_USER}> !mute` }),
    );
    await drain(view.handle);
    expect(view.notices.splice(0)).toMatchObject([
      { slackUserId: "U0MEMBER", notice: { message: "muteNotPermitted" } },
    ]);
    const theirs = { user: "U0MEMBER", text: `<@${BOT_USER}> and the docs` };
    await deliver(fixture, post(at(1), theirs));
    await drain(view.handle);
    await deliver(fixture, post(at(2), { user: "U0MEMBER", text: "그만" }));
    await drain(view.handle);
    // Of what waits only their own goes: the requester's still runs next.
    expect(await turnStatesOf(session.id)).toEqual([
      { sequence: 1, status: "running", terminalReason: null },
      { sequence: 2, status: "queued", terminalReason: null },
      { sequence: 3, status: "cancelled", terminalReason: "own_input_stopped" },
    ]);
    expect(await interruptsOf(session.id)).toHaveLength(1);
    expect(view.notices).toEqual([]);
    // The line answers the member who stopped it, not the requester.
    expect(view.threadNotices).toMatchObject([
      {
        notice: { message: "sessionStoppedQueuedOthersWait", count: 1 },
        readerSlackUserId: "U0MEMBER",
      },
    ]);
  });

  test("a member who may stop the running turn and no more is told that the work may go on", async () => {
    const { fixture, view, session, post } = await workingThread();
    await member(fixture, "U0MEMBER", "member");
    // Nothing else is in line.
    await db
      .update(turns)
      .set({ status: "cancelled", endedAt: new Date() })
      .where(and(eq(turns.sessionId, session.id), eq(turns.status, "queued")));
    await deliver(
      fixture,
      post(at(1), { user: "U0MEMBER", text: `<@${BOT_USER}> 그만` }),
    );
    await drain(view.handle);
    expect(await interruptsOf(session.id)).toHaveLength(1);
    expect(view.threadNotices).toMatchObject([
      { notice: { message: "turnStopped" }, readerSlackUserId: "U0MEMBER" },
    ]);
  });

  test("someone the session lets write to it but not stop it is told so alone, and the word is no input of the work", async () => {
    const { fixture, view, session, post } = await workingThread();
    await member(fixture, "U0MEMBER");
    // A channel whose ceiling takes control away from everyone there.
    await db
      .update(surfaceBindings)
      .set({ ceilingActions: ["session.read", "session.submit"] })
      .where(eq(surfaceBindings.id, fixture.bindingId));
    await deliver(fixture, post(at(1), { user: "U0MEMBER", text: "stop" }));
    await drain(view.handle);
    expect(await turnStatesOf(session.id)).toMatchObject([
      { sequence: 1, status: "running" },
      { sequence: 2, status: "queued" },
    ]);
    expect(await turnsOf(session.id)).toHaveLength(2);
    expect(await interruptsOf(session.id)).toEqual([]);
    expect(view.notices).toMatchObject([
      {
        slackUserId: "U0MEMBER",
        reason: "stop_not_permitted",
        notice: { message: "stopNotPermitted" },
      },
    ]);
    expect(view.threadNotices).toEqual([]);
  });

  test("someone a workspace owner denied stopping work is told of that, not that the work is another's", async () => {
    const { fixture, view, session, post } = await workingThread();
    const userId = await member(fixture, "U0MEMBER");
    await db.insert(schema.workspacePermissionPolicies).values({
      workspaceId: fixture.workspaceId,
      revision: 1,
      changedBy: userId,
      policy: {
        ...emptyPermissionPolicy(fixture.workspaceId),
        assignments: [
          {
            target: { kind: "user", id: userId },
            roles: [],
            permissions: [{ action: "session.control", effect: "deny" }],
          },
        ],
      },
    });
    await deliver(fixture, post(at(1), { user: "U0MEMBER", text: "stop" }));
    await drain(view.handle);
    expect(await interruptsOf(session.id)).toEqual([]);
    expect(view.notices).toMatchObject([
      {
        slackUserId: "U0MEMBER",
        reason: "stop_not_permitted",
        notice: { message: "restrictedByAdmin" },
      },
    ]);
  });

  test("a stop the session refuses for good ends dropped at once, says so to the writer alone, and the thread's next post is taken", async () => {
    const { fixture, view, session, post } = await workingThread();
    // A running turn with no attempt is the legacy pod lifecycle's: it cannot
    // be interrupted, and asking again will not change that.
    await setTurn(session.id, 1, { attemptId: null });
    await deliver(fixture, post(at(1), { text: "stop" }));
    expect(await drain(view.handle)).toMatchObject({
      dropped: 1,
      retried: 0,
      failed: 0,
    });
    expect((await inboxDrops()).at(-1)).toEqual({
      status: "dropped",
      dropReason: "stop_failed",
    });
    expect(view.notices).toMatchObject([
      { reason: "stop_failed", notice: { message: "stopFailed" } },
    ]);
    expect(view.threadNotices).toEqual([]);
    await deliver(fixture, post(at(2), { text: "then the docs" }));
    expect(await drain(view.handle)).toMatchObject({
      processed: 1,
      retried: 0,
    });
    expect((await turnsOf(session.id)).map((turn) => turn.message).at(-1)).toBe(
      "then the docs",
    );
  });

  /** A stop view whose interrupt of the running turn throws `error`. */
  const failingStops = (error: Error) =>
    handler(undefined, logger, undefined, LIMITS, 0, undefined, {
      interrupt: async () => {
        throw error;
      },
    });

  test.each([
    "FORBIDDEN",
    "NOT_FOUND",
    "UNSUPPORTED_CAPABILITY",
    "IDEMPOTENCY_CONFLICT",
  ] as const)(
    "a stop whose interrupt is refused with %s is not tried again: dropped, told once, and the next post is taken",
    async (code) => {
      const { fixture, session, post } = await workingThread();
      const view = failingStops(new SessionServiceError(code, "refused"));
      await deliver(fixture, post(at(1), { text: "stop" }));
      expect(await drain(view.handle)).toMatchObject({
        dropped: 1,
        retried: 0,
      });
      expect(view.notices.map((notice) => notice.reason)).toEqual([
        "stop_failed",
      ]);
      await deliver(fixture, post(at(2), { text: "then the docs" }));
      expect(await drain(view.handle)).toMatchObject({ processed: 1 });
      expect(
        (await turnsOf(session.id)).map((turn) => turn.message).at(-1),
      ).toBe("then the docs");
    },
  );

  /** Ends the backoff of the rows waiting to be tried again. */
  const dueNow = () =>
    db
      .update(slackInboundEvents)
      .set({ nextAttemptAt: sql`now()` })
      .where(eq(slackInboundEvents.status, "received"));

  test.each<[string, Error]>([
    [
      "BACKEND_UNAVAILABLE",
      new SessionServiceError("BACKEND_UNAVAILABLE", "busy"),
    ],
    ["an unknown error", new Error("connection reset")],
  ])(
    "a stop whose interrupt fails with %s is tried again, says nothing until its last try, then tells the writer once",
    async (_, error) => {
      const { fixture, post } = await workingThread();
      const view = failingStops(error);
      const word = post(at(1), { text: "stop" });
      const eventId = `EvStop${randomUUID()}`;
      await deliver(fixture, word, { eventId });
      for (let attempt = 1; attempt < SLACK_INBOUND_MAX_ATTEMPTS; attempt++) {
        expect(await drain(view.handle)).toMatchObject({
          retried: 1,
          failed: 0,
        });
        expect(view.notices).toEqual([]);
        await dueNow();
      }
      expect(await drain(view.handle)).toMatchObject({ failed: 1, dropped: 0 });
      expect(view.notices).toMatchObject([
        {
          slackUserId: PERSON,
          reason: "stop_failed",
          notice: { message: "stopGaveUp" },
        },
      ]);
      expect(view.threadNotices).toEqual([]);
      expect(await deliver(fixture, word, { eventId })).toBe("duplicate");
      expect(await drain(view.handle)).toMatchObject({ claimed: 0 });
      expect(view.notices).toHaveLength(1);
    },
  );

  test("a second stop word the session refuses in the same thread is told too", async () => {
    const { fixture, post } = await workingThread();
    const view = failingStops(new SessionServiceError("FORBIDDEN", "refused"));
    for (const seconds of [1, 2]) {
      await deliver(fixture, post(at(seconds), { text: "stop" }));
      expect(await drain(view.handle)).toMatchObject({ dropped: 1 });
    }
    expect(view.notices.map((notice) => notice.notice.message)).toEqual([
      "stopFailed",
      "stopFailed",
    ]);
  });

  test("a stop word from a member the session is hidden from is done in one pass, and the requester's stop behind it takes at once", async () => {
    const { fixture, view, session, post } = await workingThread();
    await member(fixture, "U0MEMBER", "member");
    // The share's row alone: the thread's link stays open.
    const share = { sessionId: session.id, scope: "private" } as const;
    await db
      .insert(sessionShares)
      .values({
        ...share,
        ownerId: fixture.workspaceId,
        workspaceId: fixture.workspaceId,
      })
      .onConflictDoUpdate({ target: sessionShares.sessionId, set: share });
    await deliver(fixture, post(at(1), { user: "U0MEMBER", text: "그만" }));
    await deliver(fixture, post(at(2), { text: "그만" }));
    expect(await drain(view.handle)).toMatchObject({
      processed: 2,
      retried: 0,
      failed: 0,
    });

    expect((await turnStatesOf(session.id)).map((turn) => turn.status)).toEqual(
      ["running", "cancelled"],
    );
    expect(await interruptsOf(session.id)).toHaveLength(1);
    // Told once that they may not stop it, and nothing of the word as input.
    expect(view.notices).toMatchObject([
      { slackUserId: "U0MEMBER", reason: "stop_not_permitted" },
    ]);
    expect(view.threadNotices).toMatchObject([
      { notice: { message: "sessionStoppedQueued", count: 1 } },
    ]);
    await deliver(
      fixture,
      post(at(3), { user: "U0MEMBER", text: `<@${BOT_USER}> why?` }),
    );
    await drain(view.handle);
    expect(view.notices.map((notice) => notice.reason)).toEqual([
      "stop_not_permitted",
      "NOT_FOUND",
    ]);
  });

  /** A task's thread: its first turn waiting for a worker, rollout on. */
  async function unstartedTask() {
    const fixture = await agentInSlack("main", { rollout: "off" });
    const view = stopHandler();
    const root = at(-100);
    await deliver(fixture, mention(root));
    await drain(view.handle);
    const [session] = await sessionsOf(fixture);
    if (session === undefined) throw new Error("no session was opened");
    await db
      .update(sessions)
      .set({ taskClosing: TASK_CLOSING_DEFAULT })
      .where(eq(sessions.id, session.id));
    await rolloutOn(fixture);
    const post = (ts: string, extra: Record<string, unknown> = {}) =>
      message(ts, { thread_ts: root, ...extra });
    return { fixture, view, session, post, root };
  }

  test("a task's stop before its first turn closes the task, nothing left to launch, and the thread is told it was closed", async () => {
    const { fixture, view, session, post } = await unstartedTask();
    await deliver(fixture, post(at(1), { text: "그만" }));
    expect(await drain(view.handle)).toMatchObject({ processed: 1, failed: 0 });

    expect(await turnStatesOf(session.id)).toEqual([
      { sequence: 1, status: "cancelled", terminalReason: "stop_requested" },
    ]);
    expect(await interruptsOf(session.id)).toEqual([]);
    const [after] = await sessionsOf(fixture);
    expect(after).toMatchObject({
      admissionState: "closed",
      status: "stopped",
      taskClosedReason: "cancelled",
    });
    expect(
      await db
        .select()
        .from(schema.unassignedSessions)
        .where(eq(schema.unassignedSessions.sessionId, session.id)),
    ).toEqual([]);
    // The task's request is no waiting message: the line has no count. It
    // answers whoever stopped it, in their language.
    expect(view.threadNotices).toMatchObject([
      {
        notice: { message: "taskStoppedBeforeStart" },
        readerSlackUserId: PERSON,
      },
    ]);
    expect(view.threadNotices[0]?.notice).not.toHaveProperty("count");
  });

  test("messages waiting behind the task's request are counted in the closed line", async () => {
    const { fixture, view, session, post } = await unstartedTask();
    await deliver(fixture, post(at(1), { text: "and the tests" }));
    await drain(view.handle);
    await deliver(fixture, post(at(2), { text: "stop" }));
    await drain(view.handle);
    expect((await turnStatesOf(session.id)).map((turn) => turn.status)).toEqual(
      ["cancelled", "cancelled"],
    );
    expect(view.threadNotices).toMatchObject([
      { notice: { message: "taskStoppedBeforeStartQueued", count: 1 } },
    ]);
  });

  test("a closed task's stop line that cannot be written is not retried, so the stop word never becomes a new mention", async () => {
    const { fixture, view, session, post } = await unstartedTask();
    view.sink.recordInThread = async () => {
      throw new Error("outbox down");
    };
    await deliver(fixture, post(at(1), { text: `<@${BOT_USER}> stop` }));
    expect(await drain(view.handle)).toMatchObject({
      processed: 1,
      retried: 0,
      failed: 0,
    });
    const [after] = await sessionsOf(fixture);
    expect(after?.admissionState).toBe("closed");
    expect(await turnStatesOf(session.id)).toHaveLength(1);
    expect(
      await db
        .select({ id: schema.conversationTurns.id })
        .from(schema.conversationTurns)
        .where(eq(schema.conversationTurns.agentId, fixture.agentId)),
    ).toEqual([]);
  });

  const conversationTurnsOf = (fixture: Fixture) =>
    db
      .select({ id: schema.conversationTurns.id })
      .from(schema.conversationTurns)
      .where(eq(schema.conversationTurns.agentId, fixture.agentId));
  /** The task's one link, closed by the outbox pass as its stop closed it. */
  const expectLinkClosed = async (session: { id: string }) => {
    const rows = await db
      .select({
        closedAt: sessionLinks.closedAt,
        closedReason: sessionLinks.closedReason,
      })
      .from(sessionLinks)
      .where(eq(sessionLinks.sessionId, session.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.closedAt).toBeInstanceOf(Date);
    expect(rows[0]?.closedReason).toBe("cancelled");
  };
  const stopKeysOf = async (session: { id: string }) =>
    (
      await db
        .select({ key: schema.sessionStops.idempotencyKey })
        .from(schema.sessionStops)
        .where(eq(schema.sessionStops.sessionId, session.id))
    ).map((row) => row.key);

  test("a task's stop whose app_mention comes after an outbox pass closed the link stops once and opens no mention turn", async () => {
    const { fixture, view, session, post, root } = await unstartedTask();
    const ts = at(1);
    const text = `<@${BOT_USER}> stop`;
    await deliver(fixture, post(ts, { text }));
    expect(await drain(view.handle)).toMatchObject({ processed: 1, failed: 0 });
    // The outbox pass closes the finished task's link before the post's
    // other event is taken.
    await sendOutbox({ closeLinks: true });
    await expectLinkClosed(session);
    await deliver(fixture, mention(ts, { text, thread_ts: root }));
    expect(await drain(view.handle)).toMatchObject({
      processed: 1,
      retried: 0,
      failed: 0,
    });

    expect(await turnStatesOf(session.id)).toHaveLength(1);
    expect(await conversationTurnsOf(fixture)).toEqual([]);
    expect(await sessionsOf(fixture)).toHaveLength(1);
    expect(await stopKeysOf(session)).toEqual([
      `slack-stop:${TEAM}:${CHANNEL}:${ts}`,
    ]);
    expect(view.threadNotices.map((notice) => notice.notice.message)).toEqual([
      "taskStoppedBeforeStart",
    ]);
  });

  test("a task's stop whose pass lost its lease after the stop is retried once its link closed, and is done without a mention turn", async () => {
    const { fixture, view, session, post } = await unstartedTask();
    const ts = at(1);
    await deliver(fixture, post(ts, { text: `<@${BOT_USER}> stop` }));
    const [claim] = await claimAll(30_000);
    if (claim === undefined) throw new Error("nothing claimed");
    // The stop commits; the row's lease runs out before it completes.
    await stopHandler(shortLease).handle(claim);
    const key = `slack-stop:${TEAM}:${CHANNEL}:${ts}`;
    expect(await stopKeysOf(session)).toEqual([key]);
    await Bun.sleep(100);
    expect(await createPostgresSlackInboundEventStore(db).complete(claim)).toBe(
      false,
    );
    await sendOutbox({ closeLinks: true });
    await expectLinkClosed(session);
    expect(await drain(view.handle)).toMatchObject({
      processed: 1,
      retried: 0,
      failed: 0,
    });

    const [after] = await sessionsOf(fixture);
    expect(after).toMatchObject({
      admissionState: "closed",
      taskClosedReason: "cancelled",
    });
    expect(await turnStatesOf(session.id)).toHaveLength(1);
    expect(await conversationTurnsOf(fixture)).toEqual([]);
    expect(await sessionsOf(fixture)).toHaveLength(1);
    expect(await stopKeysOf(session)).toEqual([key]);
  });

  test("a task's stop read again after the thread opened new work stops nothing there; a new stop word stops it", async () => {
    const { fixture, view, session, post, root } = await unstartedTask();
    const ts = at(1);
    const text = `<@${BOT_USER}> stop`;
    await deliver(fixture, post(ts, { text }));
    await drain(view.handle);
    await sendOutbox({ closeLinks: true });
    await expectLinkClosed(session);
    // New work in the same thread: a mention opens its session, made a task
    // waiting for its first turn as the first one was.
    await db
      .update(agents)
      .set({ conversationRollout: "off" })
      .where(eq(agents.id, fixture.agentId));
    await deliver(fixture, mention(at(2), { thread_ts: root }));
    await drain(view.handle);
    const next = (await sessionsOf(fixture)).find(
      (row) => row.id !== session.id,
    );
    if (next === undefined) throw new Error("no new session was opened");
    await db
      .update(sessions)
      .set({ taskClosing: TASK_CLOSING_DEFAULT })
      .where(eq(sessions.id, next.id));
    await rolloutOn(fixture);

    await deliver(fixture, mention(ts, { text, thread_ts: root }));
    expect(await drain(view.handle)).toMatchObject({
      processed: 1,
      retried: 0,
      failed: 0,
    });
    expect(await turnStatesOf(next.id)).toEqual([
      { sequence: 1, status: "queued", terminalReason: null },
    ]);
    expect(await stopKeysOf(next)).toEqual([]);
    expect(await conversationTurnsOf(fixture)).toEqual([]);

    await deliver(fixture, post(at(3), { text: "그만" }));
    await drain(view.handle);
    expect(await turnStatesOf(next.id)).toEqual([
      { sequence: 1, status: "cancelled", terminalReason: "stop_requested" },
    ]);
  });

  test.each([["app_mention"], ["message with no channel_type"]])(
    "a task's stop read again in a channel turned private sends its binding to approval, and is no mention turn (%s)",
    async (replay) => {
      const { fixture, view, session, post, root } = await unstartedTask();
      const ts = at(1);
      const text = `<@${BOT_USER}> stop`;
      await deliver(fixture, post(ts, { text }));
      await drain(view.handle);
      await sendOutbox({ closeLinks: true });
      await expectLinkClosed(session);
      // Read again with no channel kind, the post asks Slack, which says the
      // channel is private now.
      slack.channels.set(CHANNEL, { isPrivate: true });
      await deliver(
        fixture,
        replay === "app_mention"
          ? mention(ts, { text, thread_ts: root })
          : post(ts, { text, channel_type: undefined }),
      );
      expect(await drain(view.handle)).toMatchObject({
        processed: 1,
        failed: 0,
      });
      const [binding] = await db
        .select()
        .from(surfaceBindings)
        .where(eq(surfaceBindings.id, fixture.bindingId));
      expect(binding).toMatchObject({
        status: "pending_approval",
        surfaceKind: "private_channel",
      });
      expect(await conversationTurnsOf(fixture)).toEqual([]);
      expect(await stopKeysOf(session)).toHaveLength(1);
    },
  );

  test.each([["channel"], [undefined]])(
    "an unmentioned stop word retried after its link closed is held for no judgment, in a channel listening to everything (channel_type %p)",
    async (channelType) => {
      const { fixture, session, post: threadPost } = await unstartedTask();
      const post = (ts: string, extra: Record<string, unknown> = {}) =>
        threadPost(ts, { channel_type: channelType, ...extra });
      await db
        .update(surfaceBindings)
        .set({ listen: "free" })
        .where(eq(surfaceBindings.id, fixture.bindingId));
      const ts = at(1);
      await deliver(fixture, post(ts, { text: "그만" }));
      const [claim] = await claimAll(30_000);
      if (claim === undefined) throw new Error("nothing claimed");
      await stopHandler(shortLease).handle(claim);
      expect(await stopKeysOf(session)).toHaveLength(1);
      await Bun.sleep(100);
      await sendOutbox({ closeLinks: true });
      await expectLinkClosed(session);
      const messages: string[] = [];
      const log = createLogger({
        level: "info",
        sinks: [{ write: ({ message }) => void messages.push(message) }],
      });
      expect(await drain(stopHandler(undefined, log).handle)).toMatchObject({
        processed: 1,
        retried: 0,
        failed: 0,
      });
      // The engaged thread's replies are judged for the record; this one,
      // already the stop, is not held for it.
      expect(messages).not.toContain("Slack message held for the judgment");
      expect(messages).toContain(
        "Slack stop request already made; its work closed",
      );
      expect(await conversationTurnsOf(fixture)).toEqual([]);
    },
  );

  test("a new stop word mentioned in a thread whose task the stop closed is a mention turn, as any mention there", async () => {
    const { fixture, view, session, post, root } = await unstartedTask();
    await deliver(fixture, post(at(1), { text: "그만" }));
    await drain(view.handle);
    await sendOutbox({ closeLinks: true });
    await expectLinkClosed(session);
    await deliver(
      fixture,
      mention(at(2), {
        text: `<@${BOT_USER}> stop`,
        thread_ts: root,
      }),
    );
    expect(await drain(view.handle)).toMatchObject({ processed: 1, failed: 0 });
    expect(await conversationTurnsOf(fixture)).toHaveLength(1);
  });

  test("a thread's closed links are read by their partial index", async () => {
    await db.execute(sql`SET enable_seqscan = off`);
    try {
      const result = await db.execute(
        sql`EXPLAIN SELECT session_id FROM session_links
          WHERE installation_id = ${randomUUID()}::uuid
            AND surface_ref = 'C1:1.000100' AND closed_at IS NOT NULL
            AND session_id IS NOT NULL`,
      );
      const rows = (result as unknown as { rows: Record<string, string>[] })
        .rows;
      expect(JSON.stringify(rows)).toContain(
        "session_links_closed_surface_ref_idx",
      );
    } finally {
      await db.execute(sql`RESET enable_seqscan`);
    }
  });

  test("a task whose first turn started stays open, and the thread gets the stop line it always had", async () => {
    const { fixture, view, session, post } = await unstartedTask();
    await setTurn(session.id, 1, {
      status: "running",
      attemptId: "attempt-1",
      startedAt: new Date(),
    });
    await deliver(fixture, post(at(1), { text: "and the tests" }));
    await drain(view.handle);
    await deliver(fixture, post(at(2), { text: "그만" }));
    await drain(view.handle);
    expect((await turnStatesOf(session.id)).map((turn) => turn.status)).toEqual(
      ["running", "cancelled"],
    );
    expect(await interruptsOf(session.id)).toHaveLength(1);
    const [after] = await sessionsOf(fixture);
    expect(after?.admissionState).toBe("active");
    expect(view.threadNotices).toMatchObject([
      {
        notice: { message: "sessionStoppedQueued", count: 1 },
        readerSlackUserId: PERSON,
      },
    ]);
  });

  test("with nothing running or waiting, a stop makes no turn and tells only whoever wrote it, mentioned or not", async () => {
    const { fixture, view, session, post, root } = await workingThread();
    await setTurn(session.id, 1, { status: "completed", endedAt: new Date() });
    await setTurn(session.id, 2, { status: "completed", endedAt: new Date() });
    await deliver(fixture, post(at(1), { text: "중지" }));
    await drain(view.handle);
    // A mentioned stop word: its message event and its app_mention, one post.
    const mentioned = at(2);
    await deliver(fixture, post(mentioned, { text: `<@${BOT_USER}> 그만` }));
    await deliver(
      fixture,
      mention(mentioned, { thread_ts: root, text: `<@${BOT_USER}> 그만` }),
    );
    expect(await drain(view.handle)).toMatchObject({ failed: 0 });
    expect((await turnStatesOf(session.id)).map((turn) => turn.status)).toEqual(
      ["completed", "completed"],
    );
    expect(await interruptsOf(session.id)).toEqual([]);
    expect(view.threadNotices).toEqual([]);
    expect(view.notices.length).toBeGreaterThanOrEqual(2);
    expect(
      view.notices.every(
        (line) =>
          line.slackUserId === PERSON &&
          line.threadTs === root &&
          line.notice.message === "nothingToStop",
      ),
    ).toBe(true);
    // One line per post: the post's two events and its retries share a key.
    expect(new Set(view.notices.map((line) => line.onceKey)).size).toBe(2);
  });

  test("a task whose turns have all ended takes a mentioned stop word as no turn either", async () => {
    const { fixture, view, session, post, root } = await unstartedTask();
    await setTurn(session.id, 1, {
      status: "completed",
      attemptId: "attempt-1",
      startedAt: new Date(),
      endedAt: new Date(),
    });
    await deliver(fixture, post(at(1), { text: `<@${BOT_USER}> 그만` }));
    expect(await drain(view.handle)).toMatchObject({ failed: 0 });
    expect((await turnStatesOf(session.id)).map((turn) => turn.status)).toEqual(
      ["completed"],
    );
    const [after] = await sessionsOf(fixture);
    expect(after?.admissionState).toBe("active");
    expect(view.threadNotices).toEqual([]);
    expect(view.notices).toMatchObject([
      {
        slackUserId: PERSON,
        threadTs: root,
        notice: { message: "nothingToStop" },
      },
    ]);
  });

  test("a stop word with more words, or with rollout off, is input as before", async () => {
    const { fixture, view, session, post } = await workingThread();
    await deliver(
      fixture,
      post(at(1), { text: "멈춰 주세요, 그런데 테스트는 돌려 줘" }),
    );
    await drain(view.handle);
    await db
      .update(agents)
      .set({ conversationRollout: "off" })
      .where(eq(agents.id, fixture.agentId));
    await deliver(fixture, post(at(2), { text: "stop" }));
    await drain(view.handle);
    expect((await turnsOf(session.id)).map((turn) => turn.message)).toEqual([
      "summarize the thread",
      "and the tests",
      "멈춰 주세요, 그런데 테스트는 돌려 줘",
      "stop",
    ]);
    expect(await interruptsOf(session.id)).toEqual([]);
    expect(view.threadNotices).toEqual([]);
  });

  test("a stop retried under its key replays what it did: work that started since is neither cancelled nor interrupted", async () => {
    const { fixture, view, session, post } = await workingThread();
    const stops = createPostgresSessionStops(db);
    const request = {
      principal: { ownerId: session.ownerId },
      sessionId: session.id,
      idempotencyKey: "slack-stop:retried",
    };
    const first = await stops.cancelQueued(request);
    expect(first).toEqual({
      outcome: "cancelled",
      cancelled: 1,
      waits: 0,
      runningTurnId: "1",
      closed: false,
    });
    // The process died before the stop was done; meanwhile turn 1 ended and
    // new work came in and started.
    await setTurn(session.id, 1, { status: "completed", endedAt: new Date() });
    await deliver(fixture, post(at(5), { text: `<@${BOT_USER}> new work` }));
    await drain(view.handle);
    await setTurn(session.id, 3, {
      status: "running",
      attemptId: "attempt-3",
      startedAt: new Date(),
    });
    await deliver(fixture, post(at(6), { text: "more new work" }));
    await drain(view.handle);

    expect(await stops.cancelQueued(request)).toEqual(first);
    expect((await turnStatesOf(session.id)).map((turn) => turn.status)).toEqual(
      ["completed", "cancelled", "running", "queued"],
    );
    // Closed since: the retry still says what the stop did; a new stop finds
    // the session closed.
    await db
      .update(sessions)
      .set({ admissionState: "closed" })
      .where(eq(sessions.id, session.id));
    expect(await stops.cancelQueued(request)).toEqual(first);
    expect(
      await stops.cancelQueued({
        ...request,
        idempotencyKey: "slack-stop:new",
      }),
    ).toEqual({ outcome: "closed" });
  });

  test("a stop word whose event comes again stops once and says so once", async () => {
    const { fixture, view, session, post } = await workingThread();
    const stop = post(at(1), { text: "stop" });
    await deliver(fixture, stop);
    await drain(view.handle);
    await deliver(fixture, stop);
    await drain(view.handle);
    expect(await interruptsOf(session.id)).toHaveLength(1);
    expect(view.threadNotices).toHaveLength(1);
  });

  test("once the interrupted turn ends, the thread's status goes back to active", async () => {
    const { fixture, view, root, session, post } = await workingThread();
    await sendOutbox();
    expect(
      slack.statuses.filter((s) => s.threadTs === root).at(-1)?.status,
    ).toBe("processing");
    await deliver(fixture, post(at(1), { text: "stop" }));
    await drain(view.handle);
    // The worker ends the turn it was told to stop, as its finalize does.
    await setTurn(session.id, 1, {
      status: "interrupted",
      endedAt: new Date(),
    });
    await db.execute(
      sql`SELECT slack_thread_status_touch(${session.id}::uuid)`,
    );
    await sendOutbox();
    expect(
      slack.statuses.filter((s) => s.threadTs === root).at(-1)?.status,
    ).toBe("active");
  });

  /** The outbox pass: the thread status writer and the sends. */
  function sendOutbox(options: { closeLinks?: boolean } = {}) {
    const api = createSlackBotApi({ apiUrl: slack.url });
    const tokenOf = (workspaceId: string, slackAppId: string) =>
      slackBotToken(
        createPostgresSecretStore(db, key),
        workspaceId,
        slackAppId,
      );
    return drainSlackOutbox({
      outbox: schema.createPostgresSlackOutboxStore(db),
      slack: api,
      botToken: tokenOf,
      delivery: createRowDelivery({
        slack: api,
        botToken: tokenOf,
        consoleOrigin: null,
      }),
      sharingOf: async () => "internal",
      logger,
      consoleOrigin: null,
      batchSize: 10,
      leaseMs: 30_000,
      deadline: Date.now() + 10_000,
      ...options,
    });
  }
});

describe.each(ENGINES)(
  "Slack input whose decision cannot be recorded on %s",
  (engine) => {
    useDatabase(engine);
    // Every decision row fails to land as a shut-down server's would: the
    // decision cannot be kept, so it is undecided.
    const storageDown = async () => {
      await db.execute(sql`
        CREATE OR REPLACE FUNCTION storage_down() RETURNS trigger
        LANGUAGE plpgsql AS $$ BEGIN
          RAISE EXCEPTION 'terminating connection due to administrator command'
            USING ERRCODE = '57P01';
        END $$`);
      await db.execute(sql`
        CREATE TRIGGER storage_down BEFORE INSERT ON authz_decisions
        FOR EACH ROW EXECUTE FUNCTION storage_down()`);
    };
    const storageUp = () =>
      db.execute(sql`DROP TRIGGER storage_down ON authz_decisions`);
    const dueNow = () =>
      db
        .update(slackInboundEvents)
        .set({ nextAttemptAt: sql`now()` })
        .where(eq(slackInboundEvents.status, "received"));
    const inboxRow = async () => {
      const t = slackInboundEvents;
      const [row] = await db
        .select({
          status: t.status,
          attempts: t.attempts,
          wait: sql<
            number | null
          >`round(extract(epoch FROM ${t.nextAttemptAt} - now()))::int`,
        })
        .from(t);
      return row;
    };
    const turnsOf = async (fixture: Fixture) =>
      (await sessionsOf(fixture)).length === 0
        ? []
        : db
            .select({ sequence: turns.sequence })
            .from(turns)
            .innerJoin(sessions, eq(sessions.id, turns.sessionId))
            .where(eq(sessions.workspaceId, fixture.workspaceId));

    test("an undecided mention is tried five times, 30, 60, 120 and 240 seconds apart, then ends failed with nothing taken", async () => {
      const fixture = await agentInSlack("main");
      const view = handler();
      await deliver(fixture, mention("100.000100"));
      await storageDown();
      const seen: unknown[] = [];
      const told: number[] = [];
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        await drain(view.handle);
        seen.push(await inboxRow());
        told.push(view.notices.length);
        await dueNow();
      }
      expect(seen).toEqual([
        { status: "received", attempts: 1, wait: 30 },
        { status: "received", attempts: 2, wait: 60 },
        { status: "received", attempts: 3, wait: 120 },
        { status: "received", attempts: 4, wait: 240 },
        { status: "failed", attempts: 5, wait: null },
      ]);
      // Nothing is said until the fifth try.
      expect(told).toEqual([0, 0, 0, 0, 1]);
      await storageUp();
      expect(await drain(view.handle)).toMatchObject({ claimed: 0 });
      expect(await sessionsOf(fixture)).toEqual([]);
      // Said once, on the fifth try, to the writer.
      expect(view.notices).toMatchObject([
        {
          slackUserId: "U0OWNER",
          reason: "input_failed",
          notice: { message: "failed" },
        },
      ]);
    });

    test("a retried mention is decided again when it is taken: a writer unlinked while it waited has nothing taken", async () => {
      const fixture = await agentInSlack("main");
      const view = handler();
      await deliver(fixture, mention("100.000100"));
      await storageDown();
      expect(await drain(view.handle)).toMatchObject({ retried: 1 });
      expect(await sessionsOf(fixture)).toEqual([]);
      await storageUp();
      await db
        .delete(linkedAccounts)
        .where(eq(linkedAccounts.externalUserId, PERSON));
      await dueNow();
      expect(await drain(view.handle)).toMatchObject({ processed: 1 });
      expect(await sessionsOf(fixture)).toEqual([]);
      expect(
        view.notices.map(({ reason, notice }) => ({ reason, notice })),
      ).toEqual([
        { reason: "unlinked", notice: { message: "connect", link_url: "" } },
      ]);
    });

    test("a retried mention is decided on who the person is when it is taken: a person let go while it waited has nothing taken", async () => {
      const fixture = await agentInSlack("main");
      const view = handler();
      await deliver(fixture, mention("100.000100"));
      await storageDown();
      expect(await drain(view.handle)).toMatchObject({ retried: 1 });
      expect(await sessionsOf(fixture)).toEqual([]);
      await storageUp();
      // The workspace keeps another live owner, so the person can be let go.
      const otherAdmin = randomUUID();
      await db.insert(users).values({
        id: otherAdmin,
        email: `${otherAdmin}@example.invalid`,
        passwordHash: "argon2id$placeholder",
        displayName: "other",
      });
      await db.insert(memberships).values({
        workspaceId: fixture.workspaceId,
        userId: otherAdmin,
        role: "owner",
      });
      await db
        .update(users)
        .set({ disabledAt: new Date() })
        .where(eq(users.id, fixture.ownerId));
      await dueNow();
      expect(await drain(view.handle)).toMatchObject({ processed: 1 });
      expect(await sessionsOf(fixture)).toEqual([]);
      expect(await turnsOf(fixture)).toEqual([]);
      expect(
        view.notices.map(({ reason, notice }) => ({ reason, notice })),
      ).toEqual([
        { reason: "disabled", notice: { message: "noRequestRight" } },
      ]);
    });

    test("a retried mention taken by two passes at once after storage is back makes one session and one turn", async () => {
      const fixture = await agentInSlack("main");
      const first = handler();
      const second = handler();
      await deliver(fixture, mention("100.000100"));
      await storageDown();
      expect(await drain(first.handle)).toMatchObject({ retried: 1 });
      await storageUp();
      await dueNow();
      const passes = await Promise.all([
        drain(first.handle),
        drain(second.handle),
      ]);
      expect(passes.map((pass) => pass.processed).sort()).toEqual([0, 1]);
      expect(await sessionsOf(fixture)).toHaveLength(1);
      expect(await turnsOf(fixture)).toEqual([{ sequence: 1 }]);
      expect([...first.notices, ...second.notices]).toEqual([]);
    });
  },
);

// `@agent !command` (Refs 94S-2988, C1): a person's command alone is done for
// them and is no turn; anything more is a plain post.
describe.each(ENGINES)("Slack `!` commands on %s", (engine) => {
  useDatabase(engine);
  const HELP = { text: `<@${BOT_USER}> !help` };
  const conversationTurnsOf = (fixture: Fixture) =>
    db
      .select({ id: schema.conversationTurns.id })
      .from(schema.conversationTurns)
      .where(eq(schema.conversationTurns.agentId, fixture.agentId));
  const told = (view: ReturnType<typeof handler>) =>
    view.notices.map(({ slackUserId, reason, notice, threadTs }) => ({
      slackUserId,
      reason,
      notice,
      threadTs,
    }));
  // The list names a stop only where the rollout is on.
  const helpTo = (
    slackUserId: string,
    threadTs: string,
    rollout: "off" | "shadow" | "on" = "off",
  ) => ({
    slackUserId,
    reason: "command_help",
    notice: {
      message:
        rollout === "on"
          ? ("commandHelpStop" as const)
          : ("commandHelp" as const),
    },
    threadTs,
  });
  const unknownTo = (slackUserId: string, threadTs: string) => ({
    slackUserId,
    reason: "command_unknown",
    notice: { message: "commandUnknown" as const },
    threadTs,
  });

  for (const rollout of ["off", "shadow", "on"] as const) {
    test(`with the switch ${rollout}, a mention that is \`!help\` alone makes no turn: its writer alone gets the list, once for the post's two events`, async () => {
      const fixture = await agentInSlack("main", { rollout });
      const view = handler();
      await deliver(fixture, mention("100.000100", HELP));
      await deliver(fixture, message("100.000100", HELP));
      expect(await drain(view.handle)).toMatchObject({ failed: 0 });
      expect(await sessionsOf(fixture)).toEqual([]);
      expect(await conversationTurnsOf(fixture)).toEqual([]);
      expect(view.threadNotices).toEqual([]);
      expect(told(view)).toEqual([helpTo(PERSON, "100.000100", rollout)]);
    });
  }

  test("with the switch on and the channel's listening off, a mention that is `!help` alone gets the list, no line that the channel is off and no turn", async () => {
    const fixture = await agentInSlack("main", {
      rollout: "on",
      listen: "off",
    });
    const view = handler();
    await deliver(fixture, mention("100.000100", HELP));
    expect(await drain(view.handle)).toMatchObject({ failed: 0 });
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(await conversationTurnsOf(fixture)).toEqual([]);
    expect(view.threadNotices).toEqual([]);
    expect(told(view)).toEqual([helpTo(PERSON, "100.000100", "on")]);
  });

  test("two `!help` posts with the same ts in two channels are two commands: each gets its list", async () => {
    const fixture = await agentInSlack("main", { rollout: "on" });
    const view = handler();
    slack.channels.set("C0NEWOPEN", { isPrivate: false });
    await deliver(
      fixture,
      {
        type: "member_joined_channel",
        user: BOT_USER,
        channel: "C0NEWOPEN",
        channel_type: "C",
      },
      { thread: false },
    );
    expect(await drain(view.handle)).toMatchObject({ failed: 0 });
    await deliver(fixture, mention("100.000100", HELP));
    await deliver(
      fixture,
      mention("100.000100", { ...HELP, channel: "C0NEWOPEN" }),
    );
    expect(await drain(view.handle)).toMatchObject({ failed: 0 });
    expect(view.notices.map(({ channelId }) => channelId).sort()).toEqual(
      [CHANNEL, "C0NEWOPEN"].sort(),
    );
    expect(told(view)).toEqual([
      helpTo(PERSON, "100.000100", "on"),
      helpTo(PERSON, "100.000100", "on"),
    ]);
    expect(await conversationTurnsOf(fixture)).toEqual([]);
  });

  for (const rollout of ["off", "on"] as const) {
    test(`with the switch ${rollout}, \`!help\` with other words is a plain mention`, async () => {
      const fixture = await agentInSlack("main", { rollout });
      const view = handler();
      await deliver(
        fixture,
        mention("100.000100", { text: `<@${BOT_USER}> !help me deploy` }),
      );
      expect(await drain(view.handle)).toMatchObject({ failed: 0 });
      expect(view.notices).toEqual([]);
      if (rollout === "off") {
        const [session, ...others] = await sessionsOf(fixture);
        expect(others).toEqual([]);
        expect(await turnsOf(session?.id)).toMatchObject([
          { sequence: 1, message: "!help me deploy" },
        ]);
      } else {
        expect(await conversationTurnsOf(fixture)).toHaveLength(1);
      }
    });
  }

  test("a `!` word alone that names no command makes no turn: its writer alone is told it is unknown", async () => {
    const fixture = await agentInSlack("main", { rollout: "on" });
    const view = handler();
    await deliver(
      fixture,
      mention("100.000100", { text: `<@${BOT_USER}> !stauts` }),
    );
    expect(await drain(view.handle)).toMatchObject({ failed: 0 });
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(await conversationTurnsOf(fixture)).toEqual([]);
    expect(told(view)).toEqual([unknownTo(PERSON, "100.000100")]);
  });

  test("`!help` needs no linked Slack account", async () => {
    const fixture = await agentInSlack("main", { linkPerson: false });
    const view = handler();
    await deliver(fixture, mention("100.000100", HELP));
    expect(await drain(view.handle)).toMatchObject({ failed: 0 });
    expect(told(view)).toEqual([helpTo(PERSON, "100.000100")]);
  });

  test("`!help` unmentioned in a channel is no command", async () => {
    const fixture = await agentInSlack("main", {
      rollout: "on",
      listen: "free",
    });
    const view = handler();
    await deliver(fixture, message("100.000100", { text: "!help" }));
    expect(await drain(view.handle)).toMatchObject({ failed: 0 });
    expect(view.notices).toEqual([]);
    expect(await sessionsOf(fixture)).toEqual([]);
  });

  test("`!help` unmentioned in a thread bound to work is the work's input", async () => {
    const fixture = await agentInSlack();
    const view = handler();
    await deliver(fixture, mention("100.000100"));
    await deliver(
      fixture,
      message("100.000200", { text: "!help", thread_ts: "100.000100" }),
    );
    expect(await drain(view.handle)).toMatchObject({ failed: 0 });
    const [session] = await sessionsOf(fixture);
    expect(await turnsOf(session?.id)).toMatchObject([
      { sequence: 1 },
      { sequence: 2, message: "!help" },
    ]);
    expect(view.notices).toEqual([]);
  });

  test("in a DM, `!help` alone is a command with no mention", async () => {
    const fixture = await agentInSlack();
    const view = handler();
    await deliver(fixture, {
      type: "message",
      channel: "D0OWNER",
      channel_type: "im",
      user: PERSON,
      ts: "100.000100",
      text: "!help",
    });
    expect(await drain(view.handle)).toMatchObject({ failed: 0 });
    expect(await inputsOf(fixture)).toEqual([]);
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(told(view)).toEqual([helpTo(PERSON, "100.000100")]);
  });

  for (const rollout of ["off", "on"] as const) {
    test(`with the switch ${rollout}, a binding whose mode is off runs no command`, async () => {
      const fixture = await agentInSlack("main", { rollout, mode: "off" });
      const view = handler();
      await deliver(fixture, mention("100.000100", HELP));
      expect(await drain(view.handle)).toMatchObject({ failed: 0 });
      expect(
        view.notices.filter((line) => line.reason.startsWith("command_")),
      ).toEqual([]);
      expect(await sessionsOf(fixture)).toEqual([]);
      expect(await conversationTurnsOf(fixture)).toEqual([]);
    });
  }

  test("an allowed bot's `!help` is its mention, no command", async () => {
    const fixture = await agentInSlack();
    await allowBots(fixture, [REVIEW_BOT]);
    slack.users.set(REVIEW_BOT, { isBot: true, name: "code-review" });
    try {
      const view = handler();
      await deliver(fixture, botMention("100.000100", HELP));
      expect(await drain(view.handle)).toMatchObject({ failed: 0 });
      expect(view.notices).toEqual([]);
      const [session] = await sessionsOf(fixture);
      expect(await turnsOf(session?.id)).toMatchObject([
        { sequence: 1, message: "!help" },
      ]);
    } finally {
      slack.users.delete(REVIEW_BOT);
    }
  });

  test("someone from another organization gets no list: their `!help` goes on as their mention, which is refused", async () => {
    const fixture = await agentInSlack();
    slack.users.set("U0STRANGER", { teamId: "T0OTHER", name: "stranger" });
    try {
      const view = handler();
      await deliver(
        fixture,
        mention("100.000100", { ...HELP, user: "U0STRANGER" }),
      );
      expect(await drain(view.handle)).toMatchObject({ failed: 0 });
      expect(
        view.notices.filter((line) => line.reason.startsWith("command_")),
      ).toEqual([]);
      expect(await sessionsOf(fixture)).toEqual([]);
    } finally {
      slack.users.delete("U0STRANGER");
    }
  });

  test("in a thread bound to work, `!help` and an unknown command are no input of the work", async () => {
    const fixture = await agentInSlack();
    const view = handler();
    await deliver(fixture, mention("100.000100"));
    expect(await drain(view.handle)).toMatchObject({ failed: 0 });
    const [session] = await sessionsOf(fixture);
    await deliver(
      fixture,
      mention("100.000200", { ...HELP, thread_ts: "100.000100" }),
    );
    await deliver(
      fixture,
      mention("100.000300", {
        text: `<@${BOT_USER}> !stauts`,
        thread_ts: "100.000100",
      }),
    );
    expect(await drain(view.handle)).toMatchObject({ failed: 0 });
    expect(await turnsOf(session?.id)).toMatchObject([{ sequence: 1 }]);
    expect(told(view)).toEqual([
      helpTo(PERSON, "100.000100"),
      unknownTo(PERSON, "100.000100"),
    ]);
  });
});

// A bare mention in a thread whose work's last turn was cut off is [Continue]
// on that turn's notice (Refs 94S-2988, C5).
describe.each(ENGINES)("a bare mention of cut-off work on %s", (engine) => {
  useDatabase(engine);
  const ROOT = "100.000100";
  const CARD_TS = "100.000150";
  const bare = (ts: string, extra: Record<string, unknown> = {}) =>
    mention(ts, { text: `<@${BOT_USER}>`, thread_ts: ROOT, ...extra });

  /** Work in ROOT's thread whose first turn ended as `end` says. */
  async function workEnded(
    end: { status: "completed" } | { status: "failed"; reason: string },
    options: { card?: boolean } = {},
  ) {
    const fixture = await agentInSlack();
    const view = handler();
    await deliver(fixture, mention(ROOT));
    expect(await drain(view.handle)).toMatchObject({ failed: 0 });
    const [session] = await sessionsOf(fixture);
    const [link] = await links();
    if (session === undefined || link === undefined) throw new Error("none");
    await db
      .update(turns)
      .set({
        status: end.status,
        attemptId: `att-${randomUUID()}`,
        endedAt: new Date(),
        ...(end.status === "failed" ? { terminalReason: end.reason } : {}),
      })
      .where(and(eq(turns.sessionId, session.id), eq(turns.sequence, 1)));
    // The notice the outbox posted of the cut-off turn, with its button.
    if (options.card === true) {
      await db.insert(schema.slackOutbox).values({
        id: randomUUID(),
        workspaceId: fixture.workspaceId,
        agentId: fixture.agentId,
        slackAppId: fixture.slackAppId,
        installationId: link.installationId,
        kind: "failure_notice",
        channelId: CHANNEL,
        threadTs: ROOT,
        sessionId: session.id,
        sessionLinkId: link.id,
        body: {
          tells: "ownershipLost",
          text: SLACK_NOTICE_MESSAGES.ko.ownershipLost,
          locale: "ko",
        },
        dedupeKey: `failure:${link.id}:1`,
        status: "sent",
        slackTs: CARD_TS,
      });
    }
    return { fixture, view, sessionId: session.id };
  }

  const continuationsOf = (sessionId: string) =>
    db
      .select({
        sequence: turns.sequence,
        message: turns.message,
        prependedTurn: turns.prependedTurn,
        prependSkipReason: turns.prependSkipReason,
      })
      .from(turns)
      .where(eq(turns.sessionId, sessionId))
      .orderBy(asc(turns.sequence));

  test("goes on from the cut-off turn: one turn with its input for the post's two events, and the notice redrawn with no button", async () => {
    const { fixture, view, sessionId } = await workEnded(
      { status: "failed", reason: "worker_ownership_lost" },
      { card: true },
    );
    await deliver(fixture, bare("100.000200"));
    await deliver(
      fixture,
      message("100.000200", { text: `<@${BOT_USER}>`, thread_ts: ROOT }),
    );
    expect(await drain(view.handle)).toMatchObject({ failed: 0 });
    expect(await continuationsOf(sessionId)).toEqual([
      {
        sequence: 1,
        message: "summarize the thread",
        prependedTurn: null,
        prependSkipReason: null,
      },
      {
        sequence: 2,
        message: "summarize the thread",
        prependedTurn: 1,
        prependSkipReason: "continuation",
      },
    ]);
    // Its notice is redrawn by the pass every notice is.
    expect(await settledNotices(db)).toMatchObject([
      { tells: "ownershipLost", standing: "went_on" },
    ]);
    expect(view.notices).toEqual([]);
  });

  test("a second bare mention after it went on makes no second turn", async () => {
    const { fixture, view, sessionId } = await workEnded({
      status: "failed",
      reason: "worker_gone",
    });
    await deliver(fixture, bare("100.000200"));
    expect(await drain(view.handle)).toMatchObject({ failed: 0 });
    await deliver(fixture, bare("100.000300"));
    expect(await drain(view.handle)).toMatchObject({ failed: 0 });
    expect(
      (await continuationsOf(sessionId)).map((turn) => turn.prependedTurn),
    ).toEqual([null, 1]);
    expect(view.notices).toEqual([]);
  });

  test("a mention with text too long to send is no bare mention: nothing goes on from the cut-off turn", async () => {
    const { fixture, view, sessionId } = await workEnded(
      { status: "failed", reason: "worker_ownership_lost" },
      { card: true },
    );
    const updatesBefore = slack.updates.length;
    await deliver(
      fixture,
      bare("100.000200", { text: `<@${BOT_USER}> ${"가".repeat(11_000)}` }),
    );
    expect(await drain(view.handle)).toMatchObject({ failed: 0 });
    expect(await turnsOf(sessionId)).toMatchObject([{ sequence: 1 }]);
    expect(slack.updates.slice(updatesBefore)).toEqual([]);
  });

  test.each<[string, Record<string, unknown>, string[]]>([
    [
      "files goes on with them as its input",
      { files: [{ id: "F0LOG", name: "error.log" }] },
      ["📎 error.log"],
    ],
    [
      "attachments goes on with nothing",
      { attachments: [{ fallback: "error.log" }] },
      [],
    ],
  ])(
    "a mention with no text is no bare mention once it brings something: one with %s",
    async (_what, brought, asked) => {
      const { fixture, view, sessionId } = await workEnded(
        { status: "failed", reason: "worker_ownership_lost" },
        { card: true },
      );
      const updatesBefore = slack.updates.length;
      await deliver(fixture, bare("100.000200", brought));
      expect(await drain(view.handle)).toMatchObject({ failed: 0 });
      expect(
        (await turnsOf(sessionId)).slice(1).map((turn) => turn.message),
      ).toEqual(asked);
      expect(slack.updates.slice(updatesBefore)).toEqual([]);
    },
  );

  test("a reply with no text that does not mention the agent is no bare mention", async () => {
    const { fixture, view, sessionId } = await workEnded(
      { status: "failed", reason: "worker_ownership_lost" },
      { card: true },
    );
    const updatesBefore = slack.updates.length;
    await deliver(
      fixture,
      message("100.000200", { text: "", thread_ts: ROOT }),
    );
    expect(await drain(view.handle)).toMatchObject({ failed: 0 });
    expect(await turnsOf(sessionId)).toMatchObject([{ sequence: 1 }]);
    expect(slack.updates.slice(updatesBefore)).toEqual([]);
  });

  test("another agent's bot, allowed to ask for work, does not go on from a cut-off turn by a bare mention", async () => {
    const { fixture, view, sessionId } = await workEnded(
      { status: "failed", reason: "worker_ownership_lost" },
      { card: true },
    );
    await allowBots(fixture, [REVIEW_BOT]);
    slack.users.set(REVIEW_BOT, { isBot: true, name: "code-review" });
    const updatesBefore = slack.updates.length;
    await deliver(
      fixture,
      botMention("100.000200", { text: `<@${BOT_USER}>`, thread_ts: ROOT }),
    );
    expect(await drain(view.handle)).toMatchObject({ failed: 0 });
    expect(await turnsOf(sessionId)).toMatchObject([{ sequence: 1 }]);
    expect(slack.updates.slice(updatesBefore)).toEqual([]);
  });

  test("a turn cancelled after the cut-off one is not the last: a bare mention goes on from the cut-off turn", async () => {
    const { fixture, view, sessionId } = await workEnded({
      status: "failed",
      reason: "worker_ownership_lost",
    });
    await deliver(fixture, mention("100.000200", { thread_ts: ROOT }));
    expect(await drain(view.handle)).toMatchObject({ failed: 0 });
    await db
      .update(turns)
      .set({ status: "cancelled", endedAt: new Date() })
      .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 2)));
    await deliver(fixture, bare("100.000300"));
    expect(await drain(view.handle)).toMatchObject({ failed: 0 });
    expect(
      (await continuationsOf(sessionId)).map((turn) => turn.prependedTurn),
    ).toEqual([null, null, 1]);
  });

  test("with no cut-off turn last, a bare mention is ignored as before: no turn, no line, nothing redrawn", async () => {
    const { fixture, view, sessionId } = await workEnded({
      status: "completed",
    });
    // A turn that did not fail is not cut off, whatever reason its row names.
    await db
      .update(turns)
      .set({ terminalReason: "worker_ownership_lost" })
      .where(eq(turns.sessionId, sessionId));
    const updatesBefore = slack.updates.length;
    await deliver(fixture, bare("100.000200"));
    expect(await drain(view.handle)).toMatchObject({ failed: 0 });
    expect(await turnsOf(sessionId)).toMatchObject([{ sequence: 1 }]);
    expect(view.notices).toEqual([]);
    expect(slack.updates.slice(updatesBefore)).toEqual([]);
  });

  test("a turn failed for another reason is no cut-off turn: a bare mention is ignored", async () => {
    const { fixture, view, sessionId } = await workEnded({
      status: "failed",
      reason: "turn_stalled",
    });
    await deliver(fixture, bare("100.000200"));
    expect(await drain(view.handle)).toMatchObject({ failed: 0 });
    expect(await turnsOf(sessionId)).toMatchObject([{ sequence: 1 }]);
    expect(view.notices).toEqual([]);
  });

  test("paused work is not resumed by a bare mention, its last turn cut off or not", async () => {
    const { fixture, view, sessionId } = await workEnded({
      status: "failed",
      reason: "emergency_stopped",
    });
    await db
      .update(sessions)
      .set({ admissionState: "paused" })
      .where(eq(sessions.id, sessionId));
    await deliver(fixture, bare("100.000200"));
    expect(await drain(view.handle)).toMatchObject({ failed: 0 });
    expect(await turnsOf(sessionId)).toMatchObject([{ sequence: 1 }]);
    const [session] = await sessionsOf(fixture);
    expect(session?.admissionState).toBe("paused");
    expect(view.notices).toEqual([]);
  });

  test("someone the decision refuses, with no linked account, makes no turn and alone is told why", async () => {
    const { fixture, view, sessionId } = await workEnded({
      status: "failed",
      reason: "worker_ownership_lost",
    });
    await deliver(fixture, bare("100.000200", { user: "U0STRANGER" }));
    expect(await drain(view.handle)).toMatchObject({ failed: 0 });
    expect(await turnsOf(sessionId)).toMatchObject([{ sequence: 1 }]);
    expect(
      view.notices.map(({ slackUserId, reason }) => ({ slackUserId, reason })),
    ).toEqual([{ slackUserId: "U0STRANGER", reason: "unlinked" }]);
  });
});

// `!status` (Refs 94S-2988, C2): where the thread's work or conversation
// stands, for its writer alone; it makes no turn and no receipt.
describe.each(ENGINES)("`!status` on %s", (engine) => {
  useDatabase(engine);
  const ROOT = "100.000100";
  const STATUS = `<@${BOT_USER}> !status`;
  const told = (view: ReturnType<typeof handler>) =>
    view.notices.map(({ slackUserId, reason, notice, more }) => ({
      slackUserId,
      reason,
      notice,
      ...(more === undefined ? {} : { more }),
    }));
  const receiptCount = async () =>
    (await db.select({ id: schema.receipts.id }).from(schema.receipts)).length;
  const cut = (reason: string) => ({
    status: "failed" as const,
    attemptId: `att-${randomUUID()}`,
    endedAt: new Date(),
    terminalReason: reason,
  });

  const sessionAt = (id: string, running: boolean) =>
    db
      .update(sessions)
      .set({ status: running ? "running" : "idle" })
      .where(eq(sessions.id, id));

  /** Work in ROOT's thread, its first turn as `first` sets it. */
  async function work(first?: Partial<typeof turns.$inferInsert>) {
    const fixture = await agentInSlack();
    const view = handler();
    await deliver(fixture, mention(ROOT));
    expect(await drain(view.handle)).toMatchObject({ failed: 0 });
    const [session] = await sessionsOf(fixture);
    const [link] = await links();
    if (session === undefined || link === undefined) throw new Error("none");
    if (first !== undefined) {
      await db
        .update(turns)
        .set(first)
        .where(and(eq(turns.sessionId, session.id), eq(turns.sequence, 1)));
      await sessionAt(session.id, first.status === "running");
    }
    return { fixture, view, sessionId: session.id, linkId: link.id };
  }

  /**
   * `!status` in ROOT's thread, as Slack sends it (two events), by `user`:
   * what was told, once the work's turns and the receipts are seen not to
   * grow.
   */
  async function asked(
    at: { fixture: Fixture; view: ReturnType<typeof handler> },
    sessionId: string | null,
    options: { ts?: string; user?: string } = {},
  ) {
    const ts = options.ts ?? "100.000900";
    const extra = {
      text: STATUS,
      thread_ts: ROOT,
      ...(options.user === undefined ? {} : { user: options.user }),
    };
    const turnsBefore =
      sessionId === null ? 0 : (await turnsOf(sessionId)).length;
    const receiptsBefore = await receiptCount();
    await deliver(at.fixture, mention(ts, extra));
    await deliver(at.fixture, message(ts, extra));
    expect(await drain(at.view.handle)).toMatchObject({ failed: 0 });
    if (sessionId !== null) {
      expect(await turnsOf(sessionId)).toHaveLength(turnsBefore);
    }
    expect(await receiptCount()).toBe(receiptsBefore);
    return told(at.view);
  }

  test.each([
    ["notify_only", false],
    ["notify_only", true],
    ["per_step", false],
  ] as const)(
    "a turn a shutdown cut and could not save is told of once in a %s thread (muted: %p)",
    async (reportMode, muted) => {
      const at = await work();
      const gateway = createWorkerGateway({
        work: schema.createPostgresWorkerUnitOfWork(db),
        catalog: await settingsCatalog(db),
        checkpoints: { verify: async () => ({ status: "verified" }) },
        pending: schema.createPostgresWorkerPendingStore(db),
        options: {
          sessionBudget: { costUsd: 1_000, tokens: null },
          leaseTtlMs: 60_000,
          sleep: async () => {},
        },
      });
      const launch = await launchSession(db, { sessionId: at.sessionId });
      const claimed = await gateway.bootstrapClaim(
        { kind: "bootstrap" },
        {
          execution_id: launch.executionId,
          execution_generation: launch.generation,
          credential: { kind: "launch_nonce", nonce: launch.nonce },
        },
      );
      const principal = {
        kind: "session" as const,
        attemptId: claimed.attempt_id,
        sessionId: claimed.session_id,
        leaseEpoch: claimed.lease_epoch,
        executionGeneration: claimed.execution_generation,
        authRevision: claimed.auth_revision,
      };
      const scope = {
        session_id: claimed.session_id,
        turn_id: null,
        attempt_id: claimed.attempt_id,
        lease_epoch: claimed.lease_epoch,
        execution_generation: claimed.execution_generation,
        auth_revision: claimed.auth_revision,
      };
      const turnId = (await gateway.nextInput(principal, scope)).input?.turn_id;
      if (turnId === undefined) throw new Error("no input delivered");
      await db.update(schema.sessionLinks).set({ reportMode, muted });
      await sendThreadLines();
      slack.messages.length = 0;

      // Asked twice, as a retried request would be: told once all the same.
      for (let ask = 0; ask < 2; ask += 1) {
        await expect(
          gateway.finalize(principal, {
            ...scope,
            turn_id: turnId,
            finalize_key: `${scope.attempt_id}:${turnId}`,
            final_source_sequence: 0,
            terminal: {
              status: "interrupted",
              reason: "worker_drained",
              result: null,
              usage: null,
            },
            checkpoint: null,
          }),
        ).rejects.toMatchObject({ code: "CHECKPOINT_UNAVAILABLE" });
      }
      await gateway.release(principal, {
        ...scope,
        reason: "received SIGTERM",
        stop_kind: "drain",
      });
      await confirmExecutionGone(db, launch.executionId);
      await sendThreadLines();
      await sendThreadLines();

      const told = slack.messages.filter(
        (posted) =>
          posted.method === "chat.postMessage" && posted.threadTs === ROOT,
      );
      expect(told).toHaveLength(1);
      expect(told[0]?.text).toBe(
        muted
          ? unsavedDrainNoticeText("en")
          : `${SLACK_NOTICE_MESSAGES.en.workerGone} ${SLACK_NOTICE_MESSAGES.en.workerGoneNote}`,
      );
    },
  );

  function sendThreadLines() {
    const api = createSlackBotApi({ apiUrl: slack.url });
    const botToken = (workspaceId: string, slackAppId: string) =>
      slackBotToken(
        createPostgresSecretStore(db, key),
        workspaceId,
        slackAppId,
      );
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
    });
  }

  test("work on a turn: how long the turn has run and the messages waiting behind it, once for the post's two events", async () => {
    const at = await work({
      status: "running",
      attemptId: `att-${randomUUID()}`,
      startedAt: new Date(Date.now() - 12 * 60_000 - 5_000),
    });
    for (const ts of ["100.000200", "100.000300"]) {
      await deliver(
        at.fixture,
        mention(ts, { text: `<@${BOT_USER}> and this`, thread_ts: ROOT }),
      );
    }
    expect(await drain(at.view.handle)).toMatchObject({ failed: 0 });
    expect(await turnsOf(at.sessionId)).toHaveLength(3);
    // The first run of its input: no line that it is tried again.
    expect(await asked(at, at.sessionId)).toEqual([
      {
        slackUserId: PERSON,
        reason: "command_status",
        notice: { message: "statusRunning", count: 12, state: "running" },
        more: [{ message: "statusQueued", count: 2 }],
      },
    ]);
  });

  for (const run of [2, 3] as const) {
    test(`the platform's run ${run} of a cut-off turn's input says it is run ${run}`, async () => {
      const at = await work(cut("worker_gone"));
      const [first] = await db
        .select()
        .from(turns)
        .where(and(eq(turns.sessionId, at.sessionId), eq(turns.sequence, 1)));
      if (first === undefined) throw new Error("no first turn");
      const { id: _id, ...row } = first;
      // Each run again of the one before, as retryCutTurn writes it.
      for (let sequence = 2; sequence <= run; sequence++) {
        const last = sequence === run;
        await db.insert(turns).values({
          ...row,
          sequence,
          slackMessage: null,
          prependedTurn: sequence - 1,
          prependSkipReason: "retry",
          ...(last
            ? {
                status: "running" as const,
                attemptId: `att-${randomUUID()}`,
                startedAt: new Date(Date.now() - 30_000),
                endedAt: null,
                terminalReason: null,
              }
            : cut("worker_gone")),
        });
      }
      await sessionAt(at.sessionId, true);
      expect(await asked(at, at.sessionId)).toEqual([
        {
          slackUserId: PERSON,
          reason: "command_status",
          notice: { message: "statusRunning", count: 1, state: "running" },
          more: [{ message: "statusRetrying", count: run }],
        },
      ]);
    });
  }

  test("work whose turn has not started says it is starting, linking the console where there is one", async () => {
    const at = await work();
    const view = handler(undefined, logger, undefined, {
      ...LIMITS,
      CONSOLE_ORIGIN: "https://console.example",
    });
    expect(await asked({ ...at, view }, at.sessionId)).toEqual([
      {
        slackUserId: PERSON,
        reason: "command_status",
        notice: {
          message: "statusStarting",
          state: "queued",
          link_url: `https://console.example/sessions/${at.sessionId}`,
        },
      },
    ]);
  });

  test("work whose last turn was cut off says a bare mention goes on from it", async () => {
    const at = await work(cut("worker_ownership_lost"));
    expect(await asked(at, at.sessionId)).toEqual([
      {
        slackUserId: PERSON,
        reason: "command_status",
        notice: { message: "statusCutOff", state: "cut_off" },
      },
    ]);
  });

  test("idle work says when its last turn ended", async () => {
    const endedAt = new Date("2026-12-17T05:02:00.000Z");
    const at = await work({
      status: "completed",
      attemptId: `att-${randomUUID()}`,
      endedAt,
    });
    const [said] = await asked(at, at.sessionId);
    expect(said?.notice).toMatchObject({
      message: "statusIdle",
      state: "idle",
    });
    expect(said?.notice.time?.toISOString()).toBe(endedAt.toISOString());
    expect(said?.more).toBeUndefined();
  });

  test("a muted thread's status ends with a line that it is muted", async () => {
    const at = await work(cut("worker_gone"));
    await db
      .update(schema.sessionLinks)
      .set({ muted: true })
      .where(eq(schema.sessionLinks.id, at.linkId));
    expect(await asked(at, at.sessionId)).toEqual([
      {
        slackUserId: PERSON,
        reason: "command_status",
        notice: { message: "statusCutOff", state: "cut_off" },
        more: [{ message: "statusMuted" }],
      },
    ]);
  });

  test("paused work says what its thread's posts are told of it, and stays paused", async () => {
    const at = await work(cut("worker_gone"));
    await db
      .update(sessions)
      .set({ admissionState: "paused" })
      .where(eq(sessions.id, at.sessionId));
    expect(await asked(at, at.sessionId)).toEqual([
      {
        slackUserId: PERSON,
        reason: "command_status",
        notice: { message: "workPaused", state: "stopped" },
      },
    ]);
    const [session] = await sessionsOf(at.fixture);
    expect(session?.admissionState).toBe("paused");
  });

  test.each([
    ["paused", {}, "workPaused", "stopped"],
    ["stopped", {}, "workStopped", "stopped"],
    ["recovery_required", {}, "needsPersonRecovery", "needs_look"],
    ["active", cut("worker_gone"), "statusCutOff", "cut_off"],
  ] as const)(
    "%s work tells a requester how it goes on, and one who may not see a memory folder it read to ask in a new thread",
    async (admissionState, first, message, state) => {
      const at = await work({ ...cut("completed"), ...first });
      await db
        .update(sessions)
        .set({ admissionState })
        .where(eq(sessions.id, at.sessionId));
      const status = (said: typeof message | "workViewOnly") => ({
        slackUserId: PERSON,
        reason: "command_status",
        notice: { message: said, state },
      });
      expect(await asked(at, at.sessionId)).toEqual([status(message)]);
      await handFolderOfAnother(at.fixture, at.sessionId);
      expect(await asked(at, at.sessionId, { ts: "100.000910" })).toEqual([
        status(message),
        status("workViewOnly"),
      ]);
    },
  );

  test("someone linked who may not read the work gets no status, only that they can't see it", async () => {
    const at = await work({
      status: "running",
      attemptId: `att-${randomUUID()}`,
      startedAt: new Date(),
    });
    const outsiderId = randomUUID();
    await db.insert(users).values({
      id: outsiderId,
      email: `${outsiderId}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName: "outsider",
    });
    await db.insert(memberships).values({
      workspaceId: at.fixture.workspaceId,
      userId: outsiderId,
      role: "member",
    });
    await db.insert(linkedAccounts).values({
      id: randomUUID(),
      workspaceId: at.fixture.workspaceId,
      userId: outsiderId,
      provider: "slack",
      externalTenant: TEAM,
      externalUserId: "U0OUTSIDER",
      verifiedVia: "slack_oidc",
      verifiedAt: new Date(),
    });
    await usedByItsTeam(at.fixture);
    expect(await asked(at, at.sessionId, { user: "U0OUTSIDER" })).toEqual([
      {
        slackUserId: "U0OUTSIDER",
        reason: "command_status",
        notice: { message: "statusNoRead" },
      },
    ]);
  });

  test("someone with no linked account is asked to link it, and gets no status", async () => {
    const at = await work(cut("worker_gone"));
    const [said, ...rest] = await asked(at, at.sessionId, {
      user: "U0STRANGER",
    });
    expect(rest).toEqual([]);
    expect(said).toMatchObject({
      slackUserId: "U0STRANGER",
      reason: "command_status",
      notice: { message: "connect" },
    });
    expect(said?.more).toBeUndefined();
  });

  test("the outbox says the status's lines as one message, in its reader's language", async () => {
    const fixture = await agentInSlack();
    const sink = createOutboxSlackNoticeSink(
      schema.createPostgresSlackOutboxStore(db),
    );
    const view = handler(undefined, logger, undefined, LIMITS, undefined, sink);
    await deliver(fixture, mention(ROOT));
    expect(await drain(view.handle)).toMatchObject({ failed: 0 });
    const [session] = await sessionsOf(fixture);
    if (session === undefined) throw new Error("none");
    await db
      .update(turns)
      .set(cut("worker_gone"))
      .where(and(eq(turns.sessionId, session.id), eq(turns.sequence, 1)));
    await sessionAt(session.id, false);
    await db.update(schema.sessionLinks).set({ muted: true });
    await deliver(
      fixture,
      mention("100.000900", { text: STATUS, thread_ts: ROOT }),
    );
    expect(await drain(view.handle)).toMatchObject({ failed: 0 });
    const rows = await db
      .select({ body: schema.slackOutbox.body })
      .from(schema.slackOutbox)
      .where(eq(schema.slackOutbox.kind, "notice"));
    expect(rows).toHaveLength(1);
    const body = rows[0]?.body as {
      text: string;
      locale: keyof typeof SLACK_NOTICE_MESSAGES;
    };
    const copy = SLACK_NOTICE_MESSAGES[body.locale];
    expect(body.text).toBe(
      `*${SESSION_STATE_WORDS[body.locale].cut_off}* · ${copy.statusCutOff} ${copy.statusMuted}`,
    );
  });

  test("a thread with no work and no conversation turn says nothing is running", async () => {
    const fixture = await agentInSlack();
    const view = handler();
    expect(await asked({ fixture, view }, null)).toEqual([
      {
        slackUserId: PERSON,
        reason: "command_status",
        notice: { message: "statusNothing" },
      },
    ]);
    expect(await sessionsOf(fixture)).toEqual([]);
  });

  test("a conversation's thread says its turn waits, then that it is answering", async () => {
    const fixture = await agentInSlack("main", { rollout: "on" });
    const view = handler();
    await deliver(fixture, mention(ROOT, { text: `<@${BOT_USER}> hello` }));
    expect(await drain(view.handle)).toMatchObject({ failed: 0 });
    expect(await sessionsOf(fixture)).toEqual([]);
    const queue = schema.conversationTurnQueue;
    expect(
      (await db.select({ state: queue.state }).from(queue)).map(
        ({ state }) => state,
      ),
    ).toEqual(["queued"]);
    const [waiting] = await asked({ fixture, view }, null);
    expect(waiting?.notice.message).toBe("statusWaitingTurn");
    expect(waiting?.notice.count).toBeGreaterThanOrEqual(0);
    expect(waiting?.notice.count).toBeLessThan(60);
    // Taken by a runtime, as a lease writes it.
    await db.update(queue).set({
      state: "leased",
      leaseId: randomUUID(),
      runtimeId: randomUUID(),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      inputKeptUntil: new Date(Date.now() + 60_000),
    });
    const answering = await asked({ fixture, view }, null, {
      ts: "100.000950",
    });
    expect(answering.at(-1)).toEqual({
      slackUserId: PERSON,
      reason: "command_status",
      notice: { message: "statusAnswering" },
    });
  });
});

// `!mute` / `!unmute` (Refs 94S-2988, C3): the agent stops posting in the
// thread, its reading and its work going on; a person's request unmutes it.
describe.each(ENGINES)("`!mute` and `!unmute` on %s", (engine) => {
  useDatabase(engine);
  const ROOT = "100.000100";
  const say = (text: string, extra: Record<string, unknown> = {}) => ({
    text: `<@${BOT_USER}> ${text}`,
    thread_ts: ROOT,
    ...extra,
  });
  const linkState = async () => {
    const [link] = await db
      .select({
        muted: schema.sessionLinks.muted,
        revision: schema.sessionLinks.revision,
      })
      .from(schema.sessionLinks);
    return link;
  };
  const topicMuted = async () =>
    (
      await db
        .select({ mutedAt: schema.conversationTopics.mutedAt })
        .from(schema.conversationTopics)
        .where(eq(schema.conversationTopics.slackThreadTs, ROOT))
    ).map(({ mutedAt }) => mutedAt !== null);
  const inThread = (view: ReturnType<typeof handler>) =>
    view.threadNotices.map(({ notice, sessionLinkId, threadTs }) => ({
      message: notice.message,
      sessionLinkId,
      threadTs,
    }));
  const alone = (view: ReturnType<typeof handler>) =>
    view.notices.map(({ slackUserId, reason, notice }) => ({
      slackUserId,
      reason,
      message: notice.message,
    }));
  const MUTED_LINE = {
    message: "muteOn" as const,
    sessionLinkId: null,
    threadTs: ROOT,
  };
  const UNMUTED_LINE = { ...MUTED_LINE, message: "muteOff" as const };

  type At = { fixture: Fixture; view: ReturnType<typeof handler> };
  async function post(at: At, ...events: Record<string, unknown>[]) {
    for (const event of events) await deliver(at.fixture, event);
    expect(await drain(at.view.handle)).toMatchObject({ failed: 0 });
  }

  /** Work in ROOT's thread, its first turn done, muted by `!mute`. */
  async function mutedWork() {
    const fixture = await agentInSlack();
    const at = { fixture, view: handler() };
    await post(at, mention(ROOT));
    const [session] = await sessionsOf(fixture);
    if (session === undefined) throw new Error("none");
    await db
      .update(turns)
      .set({
        status: "completed",
        attemptId: `att-${randomUUID()}`,
        endedAt: new Date(),
      })
      .where(eq(turns.sessionId, session.id));
    await post(
      at,
      mention("100.000200", say("!mute")),
      message("100.000200", say("!mute")),
    );
    return { ...at, sessionId: session.id };
  }

  test("`!mute` in work's thread mutes it: one line there for everyone, once for the post's two events, and no turn", async () => {
    const at = await mutedWork();
    expect(await linkState()).toEqual({ muted: true, revision: 2 });
    expect(inThread(at.view)).toEqual([MUTED_LINE]);
    expect(at.view.notices).toEqual([]);
    expect(await turnsOf(at.sessionId)).toHaveLength(1);
  });

  test("`!mute` again tells its writer alone it is muted already, and changes nothing", async () => {
    const at = await mutedWork();
    await post(at, mention("100.000300", say("!mute")));
    expect(await linkState()).toEqual({ muted: true, revision: 2 });
    expect(inThread(at.view)).toEqual([MUTED_LINE]);
    expect(alone(at.view)).toEqual([
      { slackUserId: PERSON, reason: "command_mute", message: "muteAlready" },
    ]);
  });

  test("`!unmute` unmutes it with a line for everyone; `!unmute` again tells its writer alone", async () => {
    const at = await mutedWork();
    await post(at, mention("100.000300", say("!unmute")));
    expect(await linkState()).toEqual({ muted: false, revision: 3 });
    expect(inThread(at.view)).toEqual([MUTED_LINE, UNMUTED_LINE]);
    await post(at, mention("100.000400", say("!unmute")));
    expect(alone(at.view)).toEqual([
      {
        slackUserId: PERSON,
        reason: "command_unmute",
        message: "unmuteAlready",
      },
    ]);
    expect(await turnsOf(at.sessionId)).toHaveLength(1);
  });

  test("an unmentioned reply in the muted thread still goes to the work, and leaves it muted", async () => {
    const at = await mutedWork();
    await post(
      at,
      message("100.000300", { text: "one more thing", thread_ts: ROOT }),
    );
    expect(await turnsOf(at.sessionId)).toMatchObject([
      { sequence: 1 },
      { sequence: 2, message: "one more thing" },
    ]);
    expect(await linkState()).toMatchObject({ muted: true });
    expect(inThread(at.view)).toEqual([MUTED_LINE]);
  });

  test("a person's mention asking something unmutes it, the thread told once, and goes to the work", async () => {
    const at = await mutedWork();
    await post(
      at,
      mention("100.000300", say("and the tests?")),
      message("100.000300", say("and the tests?")),
    );
    expect(await linkState()).toEqual({ muted: false, revision: 3 });
    expect(inThread(at.view)).toEqual([MUTED_LINE, UNMUTED_LINE]);
    expect(await turnsOf(at.sessionId)).toMatchObject([
      { sequence: 1 },
      { sequence: 2, message: "and the tests?" },
    ]);
  });

  test("an allowed bot's mention does not unmute it", async () => {
    const at = await mutedWork();
    await allowBots(at.fixture, [REVIEW_BOT]);
    slack.users.set(REVIEW_BOT, { isBot: true, name: "code-review" });
    try {
      await post(at, botMention("100.000300", { thread_ts: ROOT }));
    } finally {
      slack.users.delete(REVIEW_BOT);
    }
    expect(await linkState()).toMatchObject({ muted: true });
    expect(inThread(at.view)).toEqual([MUTED_LINE]);
  });

  test("a mention the decision refuses does not unmute it: its writer alone is told why", async () => {
    const at = await mutedWork();
    await post(
      at,
      mention("100.000300", say("and the tests?", { user: "U0STRANGER" })),
    );
    expect(await linkState()).toMatchObject({ muted: true });
    expect(inThread(at.view)).toEqual([MUTED_LINE]);
    expect(alone(at.view)).toEqual([
      { slackUserId: "U0STRANGER", reason: "unlinked", message: "connect" },
    ]);
    expect(await turnsOf(at.sessionId)).toHaveLength(1);
  });

  test("someone the decision refuses cannot mute work's thread: they alone are told why", async () => {
    const fixture = await agentInSlack();
    const at = { fixture, view: handler() };
    await post(at, mention(ROOT));
    await post(at, mention("100.000200", say("!mute", { user: "U0STRANGER" })));
    expect(await linkState()).toEqual({ muted: false, revision: 1 });
    expect(inThread(at.view)).toEqual([]);
    expect(alone(at.view)).toEqual([
      { slackUserId: "U0STRANGER", reason: "command_mute", message: "connect" },
    ]);
  });

  test("a guest's command, in work's thread, one with no work or a DM, is answered as their mention is and does nothing; with guest use open it runs", async () => {
    const GUEST = "U0GUEST";
    slack.users.set(GUEST, { isRestricted: true });
    try {
      const fixture = await agentInSlack();
      const at = { fixture, view: handler() };
      await post(at, mention(ROOT));
      const served = await sessionsOf(fixture);
      const refused = {
        slackUserId: GUEST,
        reason: "guest_disabled",
        message: "guestDisabled",
      };
      const commands = ["!mute", "!unmute", "!status", "!help", "!nothing"];
      for (const [n, command] of commands.entries()) {
        const text = `<@${BOT_USER}> ${command}`;
        const from = at.view.notices.length;
        await post(
          at,
          mention(`100.00020${n}`, say(command, { user: GUEST })),
          mention(`100.00030${n}`, { text, user: GUEST }),
          message(`100.00040${n}`, {
            text: command,
            user: GUEST,
            channel: "D0GUEST",
            channel_type: "im",
          }),
        );
        // Told once in a thread, as for their mentions.
        expect(alone(at.view).slice(from), command).toEqual(
          Array(n === 0 ? 3 : 2).fill(refused),
        );
      }
      expect(at.view.threadNotices).toEqual([]);
      expect(await linkState()).toEqual({ muted: false, revision: 1 });
      expect(await sessionsOf(fixture)).toEqual(served);

      await db
        .update(workspaces)
        .set({ settings: { slack_guest_enabled: true } })
        .where(eq(workspaces.id, fixture.workspaceId));
      // A guest who linked their account.
      slack.users.set(PERSON, { isRestricted: true });
      await withGuestUseOpen(() =>
        post(at, mention("100.000500", say("!mute"))),
      );
      expect(inThread(at.view)).toEqual([MUTED_LINE]);
      expect(await linkState()).toEqual({ muted: true, revision: 2 });
      const [session] = served;
      expect(await turnsOf(session?.id)).toHaveLength(1);
    } finally {
      slack.users.delete(GUEST);
      slack.users.delete(PERSON);
    }
  });

  test("`!mute` in a channel thread with no work makes its topic, muted: its status says so, and a person's mention there unmutes it", async () => {
    const fixture = await agentInSlack("main", { rollout: "on" });
    const at = { fixture, view: handler() };
    await post(at, mention("100.000200", say("!mute")));
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(await topicMuted()).toEqual([true]);
    expect(inThread(at.view)).toEqual([MUTED_LINE]);
    await post(at, mention("100.000300", say("!status")));
    expect(alone(at.view)).toEqual([
      {
        slackUserId: PERSON,
        reason: "command_status",
        message: "statusNothing",
      },
    ]);
    expect(at.view.notices[0]?.more).toEqual([{ message: "statusMuted" }]);
    await post(at, mention("100.000400", say("what changed?")));
    expect(await topicMuted()).toEqual([false]);
    expect(inThread(at.view)).toEqual([MUTED_LINE, UNMUTED_LINE]);
  });

  test("`!mute` in a DM thread with no conversation yet writes nothing: its writer alone is told", async () => {
    const fixture = await agentInSlack();
    const at = { fixture, view: handler() };
    await post(at, {
      type: "message",
      channel: "D0OWNER",
      channel_type: "im",
      user: PERSON,
      ts: "100.000100",
      text: "!mute",
    });
    expect(await topicMuted()).toEqual([]);
    expect(inThread(at.view)).toEqual([]);
    expect(alone(at.view)).toEqual([
      { slackUserId: PERSON, reason: "command_mute", message: "muteNothing" },
    ]);
  });

  test("someone who may read the work but not write to it cannot mute it: they alone are told so, and the link stays", async () => {
    const fixture = await agentInSlack();
    const at = { fixture, view: handler() };
    await post(at, mention(ROOT));
    // A channel whose ceiling lets people read the work and nothing more.
    await db
      .update(schema.surfaceBindings)
      .set({ ceilingActions: ["session.read"] })
      .where(eq(schema.surfaceBindings.id, fixture.bindingId));
    await post(at, mention("100.000200", say("!mute")));
    expect(await linkState()).toEqual({ muted: false, revision: 1 });
    expect(inThread(at.view)).toEqual([]);
    expect(alone(at.view)).toEqual([
      {
        slackUserId: PERSON,
        reason: "command_mute",
        message: "muteNotPermitted",
      },
    ]);
  });

  test("a stop word asked of a muted thread does not unmute it", async () => {
    const at = await mutedWork();
    await post(at, mention("100.000300", say("stop")));
    expect(await linkState()).toMatchObject({ muted: true });
    expect(inThread(at.view)).toEqual([MUTED_LINE]);
  });

  test("a plain post in a DM thread, with no mention, unmutes the thread's conversation", async () => {
    const fixture = await agentInSlack("main", { rollout: "on" });
    const at = { fixture, view: handler() };
    const dm = (ts: string, text: string) => ({
      type: "message",
      channel: "D0OWNER",
      channel_type: "im",
      user: PERSON,
      ts,
      thread_ts: ROOT,
      text,
    });
    await post(at, dm(ROOT, "hello"), dm("100.000200", "!mute"));
    expect(await topicMuted()).toEqual([true]);
    await post(at, dm("100.000300", "what changed?"));
    expect(await topicMuted()).toEqual([false]);
  });

  test("a thread with no work leaves another such thread of its channel alone: its mute, unmute and status are its own", async () => {
    const fixture = await agentInSlack("main", { rollout: "on" });
    const at = { fixture, view: handler() };
    const OTHER = "200.000100";
    const inOther = (ts: string, text: string) =>
      mention(ts, { text: `<@${BOT_USER}> ${text}`, thread_ts: OTHER });
    const mutedTopics = async () =>
      (
        await db
          .select({
            threadTs: schema.conversationTopics.slackThreadTs,
            mutedAt: schema.conversationTopics.mutedAt,
          })
          .from(schema.conversationTopics)
      )
        .map(({ threadTs, mutedAt }) => [threadTs, mutedAt !== null])
        .sort();
    await post(at, mention("100.000200", say("!mute")));
    expect(await mutedTopics()).toEqual([[ROOT, true]]);
    // The other thread has no topic: it is not told it is muted, and
    // unmuting it changes nothing of the first.
    await post(at, inOther("200.000200", "!status"));
    expect(at.view.notices.at(-1)?.more).toBeUndefined();
    await post(at, inOther("200.000300", "!unmute"));
    expect(alone(at.view).at(-1)).toMatchObject({ message: "unmuteAlready" });
    expect(await mutedTopics()).toEqual([[ROOT, true]]);
    // Muting it makes its own topic, and the first stays muted.
    await post(at, inOther("200.000400", "!mute"));
    expect(await mutedTopics()).toEqual([
      [ROOT, true],
      [OTHER, true],
    ]);
    await post(at, inOther("200.000500", "!unmute"));
    expect(await mutedTopics()).toEqual([
      [ROOT, true],
      [OTHER, false],
    ]);
  });
});

// A session shown to fewer people than its channel leaves its thread, which is
// free for a new one, as a closed session's is.
describe.each(ENGINES)("a thread its session has left on %s", (engine) => {
  useDatabase(engine);
  const ROOT = "100.000100";
  const OTHER_PERSON = "U0SECOND";
  const say = (text: string, extra: Record<string, unknown> = {}) => ({
    text: `<@${BOT_USER}> ${text}`,
    thread_ts: ROOT,
    ...extra,
  });

  async function secondPerson(fixture: Fixture) {
    const userId = randomUUID();
    await db.insert(users).values({
      id: userId,
      email: `${userId}@example.invalid`,
      displayName: "second",
    });
    await db
      .insert(memberships)
      .values({ workspaceId: fixture.workspaceId, userId, role: "owner" });
    await db.insert(linkedAccounts).values({
      id: randomUUID(),
      workspaceId: fixture.workspaceId,
      userId,
      provider: "slack",
      externalTenant: TEAM,
      externalUserId: OTHER_PERSON,
      verifiedVia: "slack_oidc",
      verifiedAt: new Date(),
    });
    return userId;
  }

  /** ROOT's work, asked by PERSON, its first turn still running. */
  async function work(rollout: "off" | "on" = "off") {
    const fixture = await agentInSlack();
    const second = await secondPerson(fixture);
    const view = handler();
    const post = async (...events: Record<string, unknown>[]) => {
      for (const event of events) await deliver(fixture, event);
      expect(await drain(view.handle)).toMatchObject({ failed: 0 });
    };
    await post(mention(ROOT, { text: `<@${BOT_USER}> plan the offsite` }));
    const [session] = await sessionsOf(fixture);
    if (session === undefined) throw new Error("no session was opened");
    await db
      .update(turns)
      .set({ status: "running", attemptId: "attempt-1", startedAt: new Date() })
      .where(eq(turns.sessionId, session.id));
    await db
      .update(agents)
      .set({ conversationRollout: rollout })
      .where(eq(agents.id, fixture.agentId));
    const [team] = await db.select().from(schema.memberTeams);
    const share = async (scope: "private" | "people" | "team" | "workspace") =>
      expect(
        await schema.createPostgresSessionShareStore(db).set({
          principal: fixture.owner,
          ownerId: fixture.workspaceId,
          workspaceId: fixture.workspaceId,
          sessionId: session.id,
          scope,
          userIds: scope === "people" ? [second] : [],
          teamIds: scope === "team" && team !== undefined ? [team.id] : [],
          updatedBy: fixture.ownerId,
          receiptId: randomUUID(),
        }),
      ).toMatchObject({ outcome: "changed" });
    return { fixture, view, post, session, share };
  }

  test.each(["private", "people", "team"] as const)(
    "shown to %s: a mention there opens a new session with nothing of the first, and replies go to it",
    async (scope) => {
      const { fixture, post, session, share } = await work();
      await share(scope);
      await post(mention("100.000200", say("and the budget?")));
      await post(message("100.000300", { text: "in euros", thread_ts: ROOT }));
      expect(await turnsOf(session.id)).toHaveLength(1);
      const opened = (await sessionsOf(fixture)).filter(
        ({ id }) => id !== session.id,
      );
      expect(opened).toHaveLength(1);
      const asked = await turnsOf(opened[0]?.id);
      expect(asked).toMatchObject([{ sequence: 1 }, { message: "in euros" }]);
      expect(asked[0]?.message).toContain("and the budget?");
      expect(asked[0]?.message).not.toContain("plan the offsite");
    },
  );

  test("shown to the workspace again, a mention there still opens a new session", async () => {
    const { fixture, post, session, share } = await work();
    await share("people");
    await share("workspace");
    await post(mention("100.000200", say("and the budget?")));
    expect(await turnsOf(session.id)).toHaveLength(1);
    expect(await sessionsOf(fixture)).toHaveLength(2);
  });

  test("a mention goes to the session of a thread whose share did not change", async () => {
    const { fixture, post, session } = await work();
    await post(mention("100.000200", say("and the budget?")));
    expect(await turnsOf(session.id)).toHaveLength(2);
    expect(await sessionsOf(fixture)).toHaveLength(1);
  });

  test.each([
    ["still there", false],
    ["gone", true],
  ] as const)(
    "with conversations on, a plain reply waits on a session %s: %p",
    async (_, left) => {
      const { post, session, share } = await work("on");
      if (left) await share("private");
      await post(message("100.000200", { text: "one more", thread_ts: ROOT }));
      expect(
        await db
          .select({ session: schema.conversationJudgments.workSessionId })
          .from(schema.conversationJudgments),
      ).toEqual([{ session: left ? null : session.id }]);
      expect(await turnsOf(session.id)).toHaveLength(1);
    },
  );

  test("a thread command answers only the people its session is shown to", async () => {
    const { fixture, view, post, session } = await work();
    // The share's row alone: the thread's link stays open.
    await db
      .insert(sessionShares)
      .values({
        sessionId: session.id,
        ownerId: fixture.workspaceId,
        workspaceId: fixture.workspaceId,
        scope: "private",
      })
      .onConflictDoUpdate({
        target: sessionShares.sessionId,
        set: { scope: "private" },
      });
    const by = (user: string, ts: string, text: string) =>
      mention(ts, say(text, { user }));
    await post(by(OTHER_PERSON, "100.000200", "!mute"));
    await post(by(OTHER_PERSON, "100.000300", "!unmute"));
    await post(by(OTHER_PERSON, "100.000400", "!status"));
    const [link] = await db
      .select()
      .from(sessionLinks)
      .where(eq(sessionLinks.sessionId, session.id));
    expect(link).toMatchObject({ muted: false, revision: 1 });
    expect(view.threadNotices).toEqual([]);
    expect(
      view.notices.map(({ slackUserId, notice, more }) => [
        slackUserId,
        notice,
        more,
      ]),
    ).toEqual([
      [OTHER_PERSON, { message: "muteNotPermitted" }, undefined],
      [OTHER_PERSON, { message: "muteNotPermitted" }, undefined],
      [OTHER_PERSON, { message: "statusNoRead" }, undefined],
    ]);
    expect(await sessionsOf(fixture)).toHaveLength(1);
    await post(by(PERSON, "100.000500", "!mute"));
    expect(
      (
        await db
          .select()
          .from(sessionLinks)
          .where(eq(sessionLinks.sessionId, session.id))
      )[0]?.muted,
    ).toBe(true);
  });
});
