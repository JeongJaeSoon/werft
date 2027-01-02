import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  authorizeSlackInput,
  createOutboxSlackNoticeSink,
  createSlackBotApi,
  reasonCodeOf,
  SlackInboundDeferred,
  slackBotToken,
  slackCallerOf,
} from "@werft-ai/chat-slack";
import {
  CONVERSATION_TURN_LEASE_MS,
  type ConversationDecision,
  conversationTurnLeaseIdSchema,
  DEFAULT_SURFACE_CEILING,
  SLACK_NOTICE_MESSAGES,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  agents,
  createPostgresAgentIdentityStore,
  createPostgresConversationCalls,
  createPostgresConversationReadToolStore,
  createPostgresConversationRuntimeTokenStore,
  createPostgresSecretStore,
  createPostgresSessionLinkStore,
  createPostgresSlackAppStore,
  createPostgresSlackInboundEventStore,
  createPostgresSurfaceBindingStore,
  createPostgresTopicTurnContexts,
  linkedAccounts,
  sessionLinks,
  sessions,
  slackRequestMarks,
  turns,
  users,
} from "@werft-ai/db";
import {
  createConversationReadTools,
  createConversationRuntimeTurns,
  createPendingRequestService,
  createTopicSessionChecks,
  hashToken,
  MENTION_TURN_LATE_LINE_MS,
  MENTION_TURN_OUTSIDE_RETRY,
  PERSON_TURN_TAKE_MS,
  type SessionServiceError,
  type StoredSourceSet,
} from "@werft-ai/platform";
import { textReply, toolReply } from "@werft-ai/testkit/fake-anthropic";
import { asc, eq, sql } from "drizzle-orm";
import { conversationRuntimeTokenOf } from "../api/conversation-runtime.ts";
import { wireAuthorization } from "../wiring/authorization.ts";
import { slackRequestMarksStep } from "./request-marks.ts";
import { conversationResumeRuntime } from "./test-support/conversation-resume.ts";
import {
  boundTo,
  cameIn,
  conversationRepliesOf,
  decide,
  decided,
  dmPost,
  dmToStandalone,
  endings,
  endingsPastWait,
  ends,
  ephemerals,
  followUp,
  leased,
  line,
  mentionTurnsOf,
  mirrors,
  openTask,
  postsIn,
  queue,
  RUNTIME,
  report,
  routeDecided,
  routeTasks,
  runtimeThere,
  secrets,
  sendOutbox,
  spawnDecided,
  standaloneOf,
  statusesOf,
  taskOfTurn,
  taskTurns,
  threadUrl,
  triesOf,
} from "./test-support/slack-mention-turns.ts";
import {
  APP_ID,
  agentInSlack,
  CHANNEL,
  claimSideBySide,
  db,
  deliver,
  drain,
  ENGINES,
  type Fixture,
  handler,
  key,
  LIMITS,
  links,
  logger,
  mention,
  message,
  PERSON,
  sessionsOf,
  slack,
  TEAM,
  useDatabase,
  useSlack,
} from "./test-support/slack-thread-work.ts";

useSlack();

describe.each(ENGINES)(
  "Slack mentions as conversation turns on %s",
  (engine) => {
    useDatabase(engine);
    const mirrorLines = (threadTs: string) =>
      postsIn(threadTs).filter((post) =>
        post.text.includes(SLACK_NOTICE_MESSAGES.en.routeMirror),
      );

    const setShare = async (
      sessionId: string,
      scope: "private" | "workspace" | "people" | "team" | "none",
    ) => {
      const share = eq(schema.sessionShares.sessionId, sessionId);
      if (scope === "none") {
        await db.delete(schema.sessionShares).where(share);
      } else {
        await db.update(schema.sessionShares).set({ scope }).where(share);
      }
    };
    const shareOf = async (sessionId: string) =>
      (
        await db
          .select({ scope: schema.sessionShares.scope })
          .from(schema.sessionShares)
          .where(eq(schema.sessionShares.sessionId, sessionId))
      )[0]?.scope;

    test.each([
      ["private", "routed", 2],
      ["workspace", "failed", 1],
      ["people", "failed", 1],
      ["team", "failed", 1],
      ["none", "failed", 1],
    ] as const)(
      "a DM and a standalone session, by share: %s, %s",
      async (scope, effect, turnCount) => {
        const fixture = await agentInSlack("main", { rollout: "on" });
        const task = await standaloneOf(fixture);
        await setShare(task, scope);
        const turn = await dmToStandalone(fixture, task);
        await endings();
        expect(await taskTurns(task)).toHaveLength(turnCount);
        expect(await taskOfTurn(turn.turn_id)).toMatchObject({ effect });
        expect(await boundTo(task)).toEqual(
          effect === "routed" ? [["D0OWNER", "100.000100", null]] : [],
        );
      },
    );

    test.each(["on", "off"] as const)(
      "a DM thread whose session's share changed, rollout %s: its next message opens another session",
      async (rollout) => {
        const fixture = await agentInSlack("main", { rollout: "on" });
        const task = await standaloneOf(fixture);
        await dmToStandalone(fixture, task);
        expect(await endings()).toMatchObject({ routed: 1 });
        await setShare(task, "workspace");
        await db
          .update(agents)
          .set({ conversationRollout: rollout })
          .where(eq(agents.id, fixture.agentId));
        await deliver(fixture, {
          type: "message",
          channel: "D0OWNER",
          channel_type: "im",
          user: PERSON,
          ts: "100.000200",
          thread_ts: "100.000100",
          text: "and one more thing",
        });
        await drain(handler().handle);
        await drain(handler().handle);
        expect((await taskTurns(task)).map((row) => row.message)).toEqual([
          "earlier work",
          "carry on with that session",
        ]);
        if (rollout === "on") {
          await spawnDecided();
          expect(await endings()).toMatchObject({ spawned: 1 });
        }
        const [next, ...others] = (await sessionsOf(fixture)).filter(
          (row) => row.id !== task,
        );
        expect(others).toEqual([]);
        if (next === undefined) throw new Error("no session opened");
        expect(await shareOf(next.id)).toBe("private");
        expect(await boundTo(next.id)).toEqual([
          ["D0OWNER", "100.000100", null],
        ]);
      },
    );

    // The DM thread is bound to `task`; the current path takes its messages.
    const boundDm = async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      const task = await standaloneOf(fixture);
      await dmToStandalone(fixture, task);
      expect(await endings()).toMatchObject({ routed: 1 });
      await db
        .update(agents)
        .set({ conversationRollout: "off" })
        .where(eq(agents.id, fixture.agentId));
      const say = (ts: string, text: string) =>
        deliver(fixture, {
          type: "message",
          channel: "D0OWNER",
          channel_type: "im",
          user: PERSON,
          ts,
          thread_ts: "100.000100",
          text,
        });
      const others = async () =>
        Promise.all(
          (await sessionsOf(fixture))
            .filter((row) => row.id !== task)
            .map(async (row) =>
              (await taskTurns(row.id)).map((turn) => turn.message),
            ),
        );
      return { task, say, others };
    };

    test("two messages at once in a DM thread whose session's share changed open one session, each its turn once, sent again or not", async () => {
      const { task, say, others } = await boundDm();
      await setShare(task, "workspace");
      await say("100.000200", "the second thing");
      await say("100.000300", "the third thing");
      const claims = await claimSideBySide(1);
      expect(claims).toHaveLength(2);
      const looked = await Promise.allSettled(
        claims.map((claim) => handler().handle(claim)),
      );
      expect(
        looked.map((look) => look.status === "rejected" && look.reason),
      ).toEqual([
        expect.any(SlackInboundDeferred),
        expect.any(SlackInboundDeferred),
      ]);
      await Bun.sleep(5);
      await drain(handler().handle);
      await drain(handler().handle);
      await say("100.000200", "the second thing");
      await say("100.000300", "the third thing");
      await drain(handler().handle);
      await drain(handler().handle);
      expect(await others()).toEqual([["the second thing", "the third thing"]]);
      expect(await taskTurns(task)).toHaveLength(2);
      // The session it left is as it was, and its thread is the new one's.
      expect(await shareOf(task)).toBe("workspace");
      expect(await boundTo(task)).toEqual([
        ["D0OWNER", "100.000100", expect.any(Date)],
      ]);
    });

    describe("the line a DM thread gets as its next message opens another session", () => {
      const en = SLACK_NOTICE_MESSAGES.en;
      const outboxSink = () =>
        createOutboxSlackNoticeSink(schema.createPostgresSlackOutboxStore(db));
      const via = (sink: ReturnType<typeof createOutboxSlackNoticeSink>) =>
        handler(
          undefined,
          logger,
          undefined,
          { ...LIMITS, CONSOLE_ORIGIN: "https://console.example" },
          undefined,
          sink,
        ).handle;
      const said = async () =>
        (await db.select().from(schema.slackOutbox))
          .filter((row) => row.dedupeKey.includes(":moved_on:"))
          .map((row) => [row.channelId, row.threadTs, row.body]);

      test("two messages at once: one line, with a link to the session before", async () => {
        const { task, say, others } = await boundDm();
        await setShare(task, "workspace");
        await say("100.000200", "the second thing");
        await say("100.000300", "the third thing");
        const handle = via(outboxSink());
        const claims = await claimSideBySide(1);
        expect(claims).toHaveLength(2);
        await Promise.allSettled(claims.map((claim) => handle(claim)));
        await Bun.sleep(5);
        await drain(handle);
        await drain(handle);
        expect(await others()).toEqual([
          ["the second thing", "the third thing"],
        ]);
        expect(await said()).toEqual([
          [
            "D0OWNER",
            "100.000100",
            {
              tells: "threadMovedOn",
              text: en.threadMovedOn,
              locale: "en",
              under_stop: "goes",
              link_url: `https://console.example/sessions/${task}`,
            },
          ],
        ]);
      });

      test("a writer who may not read the session before is told of the new one alone", async () => {
        const { task, say, others } = await boundDm();
        await setShare(task, "people");
        const stranger = randomUUID();
        await db.insert(users).values({
          id: stranger,
          email: `${stranger}@example.invalid`,
          passwordHash: "argon2id$placeholder",
          displayName: "stranger",
        });
        await db
          .update(sessions)
          .set({ createdByUserId: stranger })
          .where(eq(sessions.id, task));
        await say("100.000200", "the second thing");
        const handle = via(outboxSink());
        await drain(handle);
        await drain(handle);
        expect(await others()).toEqual([["the second thing"]]);
        expect(await said()).toEqual([
          [
            "D0OWNER",
            "100.000100",
            {
              tells: "threadMovedOnAlone",
              text: en.threadMovedOnAlone,
              locale: "en",
              under_stop: "goes",
            },
          ],
        ]);
      });

      test("the line cannot be written: the message still opens its session", async () => {
        const { task, say, others } = await boundDm();
        await setShare(task, "workspace");
        await say("100.000200", "the second thing");
        const handle = via({
          ...outboxSink(),
          recordInThread: async () => {
            throw new Error("the outbox is down");
          },
        });
        await drain(handle);
        await drain(handle);
        expect(await others()).toEqual([["the second thing"]]);
        expect(await said()).toEqual([]);
      });
    });

    test("a DM link closes once, and keeps the reason and the report mode it closed with", async () => {
      const { task } = await boundDm();
      await db.update(agents).set({ conversationRollout: "on" });
      await setShare(task, "workspace");
      const linkOf = async () =>
        (await links()).find((link) => link.sessionId === task);
      const open = await linkOf();
      if (open === undefined) throw new Error("no link");
      expect(open).toMatchObject({ closedAt: null, reportMode: null });
      const close = () =>
        createPostgresSessionLinkStore(db).closeUnlessPrivate({
          id: open.id,
          sessionId: task,
        });
      expect(await close()).toBe(true);
      expect(await linkOf()).toMatchObject({
        closedReason: "abandoned",
        reportMode: "progress",
      });
      await db
        .update(sessionLinks)
        .set({ closedReason: "completed" })
        .where(eq(sessionLinks.id, open.id));
      const closed = await linkOf();
      expect(await close()).toBe(true);
      expect(await linkOf()).toEqual(closed);
    });

    test("a share that changes between a DM message's look and its write: the message opens another session", async () => {
      const { task, say, others } = await boundDm();
      await say("100.000200", "the second thing");
      const store = createPostgresSlackInboundEventStore(db);
      await drain(
        handler({
          renew: async (fence, leaseMs) => {
            await setShare(task, "workspace");
            return store.renew(fence, leaseMs);
          },
        }).handle,
      );
      await drain(handler().handle);
      expect(await taskTurns(task)).toHaveLength(2);
      expect(await others()).toEqual([["the second thing"]]);
    });

    test("which answers a session takes, by its share and where they are pressed", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      const task = await standaloneOf(fixture);
      const [turn] = await db
        .select({ id: schema.turns.id })
        .from(schema.turns)
        .where(eq(schema.turns.sessionId, task));
      if (turn === undefined) throw new Error("no turn");
      const { authorization } = wireAuthorization({
        db,
        apiUrl: slack.url,
        appStore: createPostgresSlackAppStore(db, key),
        secrets: () => createPostgresSecretStore(db, key),
        logger,
      });
      const bindings = createPostgresSurfaceBindingStore(db);
      const dm = await bindings.set({
        principal: fixture.owner,
        workspaceId: fixture.workspaceId,
        agentId: fixture.agentId,
        channelId: null,
        channelKind: "dm",
        mode: "on",
        home: false,
        ceiling: DEFAULT_SURFACE_CEILING,
      });
      if (dm.outcome !== "set") throw new Error(dm.outcome);
      const pending = createPendingRequestService({
        authorization,
        store: schema.createPostgresPendingRequests(db),
      });
      const answered = async (
        kind: "question" | "permission",
        from: "slack" | "web",
        channelId?: string,
      ) => {
        const requestId = randomUUID();
        // Asked by a worker that is gone: past the share, `stale` answers it.
        await db.insert(schema.pendingRequests).values({
          requestId,
          sessionId: task,
          turnId: turn.id,
          attemptId: randomUUID(),
          kind,
          payload: { kind, tool: "Bash", input: {}, questions: [] },
          inputHash: randomUUID(),
          expiresAt: new Date(Date.now() + 3_600_000),
        });
        // Who pressed, as the decision on a real press in the DM names them.
        const pressed = async () => {
          const requestedAs = randomUUID();
          const decision = await authorizeSlackInput(
            {
              authorization,
              agents: createPostgresAgentIdentityStore(db),
              links: schema.createPostgresLinkedAccountStore(db),
              bindings,
            },
            {
              event: { appId: APP_ID, teamId: TEAM, agentId: fixture.agentId },
              user: { id: PERSON, team_id: TEAM },
              action: "session.approve",
              channel: { id: "D0OWNER", dm: true },
              resource: {
                kind: "session",
                id: task,
                pendingRequestId: requestId,
              },
              requestId: requestedAs,
              connectUrl: "https://console.example/connect",
            },
          );
          if (decision.status === "dropped") throw new Error(decision.reason);
          expect(decision.decision.reason_code).toBe("ok");
          return slackCallerOf(decision, requestedAs);
        };
        const refused = await pending
          .answer(from === "slack" ? await pressed() : fixture.owner, task, {
            idempotencyKey: randomUUID(),
            body:
              kind === "question"
                ? { request_id: requestId, kind, answers: [] }
                : { request_id: requestId, kind, decision: "allow" },
            ...(channelId === undefined ? {} : { channelId }),
          })
          .then(
            () => null,
            (error: unknown) => error as SessionServiceError,
          );
        return reasonCodeOf(refused?.details) ?? refused?.code;
      };
      for (const [scope, fromDm] of [
        ["private", "REQUEST_STALE"],
        ["workspace", "session_shared"],
        ["people", "session_shared"],
        ["none", "session_shared"],
      ] as const) {
        await setShare(task, scope);
        expect(await answered("question", "slack", "D0OWNER")).toBe(fromDm);
        // A press whose channel is not told is held as a DM's.
        expect(await answered("question", "slack")).toBe(fromDm);
        expect(await answered("question", "slack", CHANNEL)).toBe(
          "REQUEST_STALE",
        );
        expect(await answered("permission", "slack", "D0OWNER")).toBe(
          "REQUEST_STALE",
        );
        expect(await answered("question", "web")).toBe("REQUEST_STALE");
      }
    });

    test("no session.submit on the task (G5): the requester alone is told, nothing handed", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      const task = await openTask(fixture, "100.000100");
      await followUp(fixture, "100.000200");
      const turn = await routeDecided(task);
      await db.delete(linkedAccounts);
      expect(await endings()).toMatchObject({ routed: 0 });
      expect(await taskTurns(task)).toHaveLength(1);
      expect(await mirrors()).toEqual([]);
      expect(await taskOfTurn(turn.turn_id)).toMatchObject({
        effect: "refused",
        nonce: null,
      });
      expect(ephemerals()).toMatchObject([{ userId: PERSON, threadTs: null }]);
      expect(ephemerals()[0]?.text).toContain(
        SLACK_NOTICE_MESSAGES.en.routeConnect,
      );
      await sendOutbox();
      expect(postsIn("100.000200")).toEqual([]);
      // Refused is final: a later run hands nothing on.
      expect(await routeTasks().route(turn.turn_id)).toBe("none");
      expect(await taskTurns(task)).toHaveLength(1);
    });

    test("a second follow-up in the same mirror thread is judged again and handed on with no second line", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      const task = await openTask(fixture, "100.000100");
      await followUp(fixture, "100.000200");
      await routeDecided(task);
      await endings();
      // Not bound to the task: the conversation's turn judges it again.
      await followUp(fixture, "100.000210", "100.000200");
      await routeDecided(task);
      expect(await endings()).toMatchObject({ routed: 1 });
      expect(await taskTurns(task)).toHaveLength(3);
      expect(await mirrors()).toMatchObject([{ sessionId: task, rev: 1 }]);
      slack.messages.length = 0;
      await sendOutbox();
      // Both turns' outbox rows go now: one line for the thread in all.
      expect(mirrorLines("100.000200")).toHaveLength(1);
    });

    test("a mirror thread names the task it last handed to: A→B one line, B→B none, B→A one more", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      const a = await openTask(fixture, "100.000100");
      const b = await openTask(fixture, "100.000300");
      const lines: string[] = [];
      const step = async (ts: string, to: string) => {
        await followUp(fixture, ts, "100.000200");
        await routeDecided(to);
        expect(await endings()).toMatchObject({ routed: 1 });
        await sendOutbox();
        lines.push(...mirrorLines("100.000200").map((post) => post.text));
      };
      await step("100.000200", a);
      await step("100.000210", b);
      await step("100.000220", b);
      await step("100.000230", a);
      expect(lines).toHaveLength(3);
      expect(lines[0]).toContain(threadUrl("100.000100"));
      expect(lines[1]).toContain(threadUrl("100.000300"));
      expect(lines[2]).toContain(threadUrl("100.000100"));
      expect(await mirrors()).toMatchObject([{ sessionId: a, rev: 3 }]);
      expect(await taskTurns(a)).toHaveLength(3);
      expect(await taskTurns(b)).toHaveLength(3);
    });

    test("two follow-ups of one mirror thread handed to the same task at once post one line", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      const task = await openTask(fixture, "100.000100");
      await followUp(fixture, "100.000200");
      const first = await routeDecided(task);
      await followUp(fixture, "100.000210", "100.000200");
      const second = await routeDecided(task);
      const tasks = routeTasks();
      expect(
        (
          await Promise.all([
            tasks.route(first.turn_id),
            tasks.route(second.turn_id),
          ])
        ).sort(),
      ).toEqual(["routed", "routed"]);
      expect(await taskTurns(task)).toHaveLength(3);
      expect(await mirrors()).toMatchObject([{ sessionId: task, rev: 1 }]);
      await sendOutbox();
      expect(mirrorLines("100.000200")).toHaveLength(1);
    });

    test("a follow-up deleted after the decision is handed nowhere and says nothing", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      const task = await openTask(fixture, "100.000100");
      await followUp(fixture, "100.000200");
      const turn = await routeDecided(task);
      await schema.createPostgresSlackSourceMarkStore(db).markDeleted({
        workspaceId: fixture.workspaceId,
        teamId: TEAM,
        channelId: CHANNEL,
        ts: "100.000200",
        at: new Date(),
      });
      expect(await endings()).toMatchObject({ routed: 0 });
      expect(await taskTurns(task)).toHaveLength(1);
      expect(await mirrors()).toEqual([]);
      expect(await taskOfTurn(turn.turn_id)).toMatchObject({
        effect: "voided",
        nonce: null,
        keptUntil: null,
      });
      await sendOutbox();
      expect(postsIn("100.000200")).toEqual([]);
    });

    test("a hand-off written before a crash is settled on the next run: one input, one mirror row, one line", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      const task = await openTask(fixture, "100.000100");
      await followUp(fixture, "100.000200");
      const turn = await routeDecided(task);
      await db.execute(
        sql.raw(`CREATE FUNCTION fail_settle() RETURNS trigger LANGUAGE plpgsql
          AS $$ BEGIN RAISE EXCEPTION 'settle lost'; END $$`),
      );
      await db.execute(
        sql.raw(`CREATE TRIGGER fail_settle BEFORE UPDATE OF task_effect
          ON conversation_turns FOR EACH ROW EXECUTE FUNCTION fail_settle()`),
      );
      try {
        expect(await endings()).toMatchObject({ routed: 0, failed: 1 });
      } finally {
        await db.execute(
          sql.raw("DROP TRIGGER fail_settle ON conversation_turns"),
        );
        await db.execute(sql.raw("DROP FUNCTION fail_settle()"));
      }
      expect(await taskTurns(task)).toHaveLength(2);
      expect(await mirrors()).toEqual([]);
      // The right lost since does not undo what was written.
      await db.delete(linkedAccounts);
      expect(await endings()).toMatchObject({ routed: 1 });
      expect(await routeTasks().route(turn.turn_id)).toBe("none");
      expect(await taskTurns(task)).toHaveLength(2);
      expect(await mirrors()).toHaveLength(1);
      await sendOutbox();
      expect(mirrorLines("100.000200")).toHaveLength(1);
    });

    test("a hand-off written before a crash and deleted since is still routed, and its line is stopped", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      const task = await openTask(fixture, "100.000100");
      await followUp(fixture, "100.000200");
      const turn = await routeDecided(task);
      await db.execute(
        sql.raw(`CREATE FUNCTION fail_settle() RETURNS trigger LANGUAGE plpgsql
          AS $$ BEGIN RAISE EXCEPTION 'settle lost'; END $$`),
      );
      await db.execute(
        sql.raw(`CREATE TRIGGER fail_settle BEFORE UPDATE OF task_effect
          ON conversation_turns FOR EACH ROW EXECUTE FUNCTION fail_settle()`),
      );
      try {
        expect(await endings()).toMatchObject({ routed: 0, failed: 1 });
      } finally {
        await db.execute(
          sql.raw("DROP TRIGGER fail_settle ON conversation_turns"),
        );
        await db.execute(sql.raw("DROP FUNCTION fail_settle()"));
      }
      expect(await taskTurns(task)).toHaveLength(2);
      await schema.createPostgresSlackSourceMarkStore(db).markDeleted({
        workspaceId: fixture.workspaceId,
        teamId: TEAM,
        channelId: CHANNEL,
        ts: "100.000200",
        at: new Date(),
      });
      // The input is in the task: the turn says so, not voided.
      expect(await endings()).toMatchObject({ routed: 1 });
      expect(await taskOfTurn(turn.turn_id)).toMatchObject({
        effect: "routed",
      });
      await sendOutbox();
      expect(postsIn("100.000200")).toEqual([]);
    });

    test("a caller's key that names a turn's hand-off does not stand in for it", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      const task = await openTask(fixture, "100.000100");
      await followUp(fixture, "100.000200");
      const turn = await routeDecided(task);
      // What a person's own API message under that key would have left.
      const receiptId = crypto.randomUUID();
      await db.insert(schema.receipts).values({
        id: receiptId,
        ownerId: fixture.workspaceId,
        operation: "append_message",
        targetRef: { session_id: task, turn_id: "1", request_id: null },
      });
      await db.insert(schema.idempotencyKeys).values({
        principal: fixture.workspaceId,
        operation: "append_message",
        resource: task,
        key: `conversation_route:${turn.turn_id}`,
        payloadHash: "planted",
        receiptId,
      });
      expect(await endings()).toMatchObject({ routed: 1 });
      expect(await taskTurns(task)).toHaveLength(2);
      // The planted key was in the hand-off's own principal and operation.
      expect(
        (await db.select().from(schema.idempotencyKeys)).filter(
          (row) => row.key === turn.turn_id,
        ),
      ).toMatchObject([
        {
          principal: fixture.workspaceId,
          operation: "append_message",
          resource: `${task}:conversation_turn`,
        },
      ]);
    });

    test("an input written after its turn ended other than handed is refused", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      const task = await openTask(fixture, "100.000100");
      await followUp(fixture, "100.000200");
      const turn = await routeDecided(task);
      // Another run recorded failed before this one wrote the input.
      await db.execute(
        sql`UPDATE conversation_turns SET task_effect = 'failed' WHERE id = ${turn.turn_id}::uuid`,
      );
      const late = await schema
        .createPostgresSessionUnitOfWork(db)
        .appendInputAtomic({
          principal: fixture.owner,
          sessionId: task,
          idempotencyKey: "late",
          payloadHash: "late",
          message: "and add the risks",
          limits: { storageLimitBytes: 1e9 },
          conversationTurnId: turn.turn_id,
        });
      expect(late).toEqual({ outcome: "conflict" });
      expect(await taskTurns(task)).toHaveLength(1);
    });

    test("a task closed after its input went in, before the hand-off is recorded, is routed but points no thread", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      const task = await openTask(fixture, "100.000100");
      await followUp(fixture, "100.000200");
      const turn = await routeDecided(task);
      // A stop before the task's first turn, committed with the input.
      await db.execute(
        sql.raw(`CREATE FUNCTION close_task() RETURNS trigger LANGUAGE plpgsql
          AS $$ BEGIN UPDATE sessions SET admission_state = 'closed'
            WHERE id = split_part(NEW.resource, ':', 1)::uuid; RETURN NEW; END $$`),
      );
      await db.execute(
        sql.raw(`CREATE TRIGGER close_task AFTER INSERT ON idempotency_keys
          FOR EACH ROW WHEN (NEW.resource LIKE '%:conversation_turn')
          EXECUTE FUNCTION close_task()`),
      );
      try {
        expect(await endings()).toMatchObject({ routed: 1 });
      } finally {
        await db.execute(
          sql.raw("DROP TRIGGER close_task ON idempotency_keys"),
        );
        await db.execute(sql.raw("DROP FUNCTION close_task()"));
      }
      expect(await taskOfTurn(turn.turn_id)).toMatchObject({
        effect: "routed",
      });
      expect(await mirrors()).toEqual([]);
      await sendOutbox();
      expect(postsIn("100.000200")).toEqual([]);
    });

    test("a mirror row its task's delete took away starts a new line for the next task", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      const a = await openTask(fixture, "100.000100");
      const b = await openTask(fixture, "100.000300");
      const step = async (ts: string, to: string) => {
        await followUp(fixture, ts, "100.000200");
        await routeDecided(to);
        expect(await endings()).toMatchObject({ routed: 1 });
        await sendOutbox();
      };
      await step("100.000200", b);
      await step("100.000210", a);
      expect(mirrorLines("100.000200")).toHaveLength(1);
      // As the cascade of a's delete leaves it: no row for the thread.
      await db.delete(schema.taskThreadMirrors);
      await step("100.000220", b);
      expect(await mirrors()).toMatchObject([{ sessionId: b, rev: 1 }]);
      expect(mirrorLines("100.000200")).toHaveLength(1);
      expect(mirrorLines("100.000200")[0]?.text).toContain(
        threadUrl("100.000300"),
      );
    });

    test.each([
      ["the post that asked", "100.000200", "voided"],
      ["a post the turn only read", "100.000150", "routed"],
    ] as const)(
      "the handed input carries the post that asked and its line the turn's whole source set: with %s (%s) deleted the line is not sent and the task's next input is %s",
      async (_, deleted, effect) => {
        const fixture = await agentInSlack("main", { rollout: "on" });
        const task = await openTask(fixture, "100.000100");
        await followUp(fixture, "100.000200");
        // The turn read another post of the channel with a tool.
        const turn = await routeDecided(task, ["100.000150"]);
        const kept = await taskOfTurn(turn.turn_id);
        const tsOf = (keys: StoredSourceSet["direct"] | undefined) =>
          (keys ?? []).map((key) => key.ts).sort();
        expect(tsOf(kept?.sources?.direct)).toEqual([
          "100.000150",
          "100.000200",
        ]);
        // Listed again as what was only read, not asked by.
        expect(tsOf(kept?.sources?.inherited)).toEqual(["100.000150"]);
        expect(await endings()).toMatchObject({ routed: 1 });
        const handed = (await taskTurns(task))[1]?.sources as
          | StoredSourceSet
          | null
          | undefined;
        expect(tsOf(handed?.direct)).toEqual(["100.000200"]);
        // The task's first input's.
        expect(tsOf(handed?.inherited)).toEqual(["100.000100"]);
        await schema.createPostgresSlackSourceMarkStore(db).markDeleted({
          workspaceId: fixture.workspaceId,
          teamId: TEAM,
          channelId: CHANNEL,
          ts: deleted,
          at: new Date(),
        });
        await sendOutbox();
        expect(postsIn("100.000200")).toEqual([]);
        // The task's next input inherits what the handed one carries.
        await followUp(fixture, "100.000400");
        const next = await routeDecided(task);
        await endings();
        expect(await taskOfTurn(next.turn_id)).toMatchObject({ effect });
        expect(await taskTurns(task)).toHaveLength(effect === "routed" ? 3 : 2);
      },
    );

    test("a task's first turn carries what the turn that opened it read, beside its own message", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      // The turn read another post of the channel with a tool.
      await spawnDecided({}, ["100.000150"]);
      expect(await endings()).toMatchObject({ spawned: 1 });
      const link = (await links()).find((row) => row.threadId === "100.000100");
      if (!link?.sessionId) throw new Error("no task");
      const first = (await taskTurns(link.sessionId))[0]?.sources as
        | StoredSourceSet
        | null
        | undefined;
      const tsOf = (keys: StoredSourceSet["direct"] | undefined) =>
        (keys ?? []).map((key) => key.ts).sort();
      expect(tsOf(first?.direct)).toEqual(["100.000100", "100.000150"]);
      // Listed again as what was only read, not asked by.
      expect(tsOf(first?.inherited)).toEqual(["100.000150"]);
    });

    // The emoji on the message that called a turn, with no work of a session.
    const marksPass = () =>
      slackRequestMarksStep({
        db,
        slack: createSlackBotApi({ apiUrl: slack.url }),
        botToken: (workspaceId, slackAppId) =>
          slackBotToken(secrets(), workspaceId, slackAppId),
        logger,
        limit: 10,
        deadline: Date.now() + 10_000,
      });
    const emojiOn = (ts: string) =>
      slack.reactions.filter((one) => one.ts === ts).map((one) => one.name);
    const ZERO_ID = "00000000-0000-4000-8000-000000000001";
    const decisions: [string, ConversationDecision | null, string[]][] = [
      ["reply", { tool: "reply", body: "Ok.", reason: "asked" }, ["eyes"]],
      [
        "spawn_task",
        {
          tool: "spawn_task",
          goal: "Write it up.",
          done_when: "It is written.",
          reason: "asked",
        },
        ["eyes"],
      ],
      [
        "route_to_task",
        { tool: "route_to_task", task_id: ZERO_ID, reason: "asked" },
        ["eyes"],
      ],
      ["no_reply", { tool: "no_reply", reason: "quiet" }, ["white_check_mark"]],
      // It is tried again.
      ["no decision", null, ["eyes"]],
    ];

    const inThread = { thread_ts: "100.000050" };
    const calls: [string, (ts: string) => Record<string, unknown>][] = [
      ["a channel", (ts) => mention(ts)],
      ["a channel's thread", (ts) => mention(ts, inThread)],
      ["a DM", (ts) => dmPost(ts)],
      ["a DM's thread", (ts) => dmPost(ts, inThread)],
    ];
    test.each(calls)(
      "a call in %s has its emoji before it is read, and keeps it while its turn runs",
      async (_place, call) => {
        slack.reactions.length = 0;
        const fixture = await agentInSlack("main", { rollout: "on" });
        await deliver(fixture, call("100.000100"));
        await marksPass();
        expect(emojiOn("100.000100")).toEqual(["eyes"]);
        await drain(handler().handle);
        await leased();
        await marksPass();
        expect(emojiOn("100.000100")).toEqual(["eyes"]);
      },
    );

    test.each(calls)(
      "a call in %s that is turned down loses its emoji as it is read, and its row is looked at no more later",
      async (_place, call) => {
        slack.reactions.length = 0;
        const fixture = await agentInSlack("main", { rollout: "on" });
        await db
          .update(agents)
          .set({ status: "paused" })
          .where(eq(agents.id, fixture.agentId));
        await deliver(fixture, call("100.000100"));
        await marksPass();
        expect(emojiOn("100.000100")).toEqual(["eyes"]);
        await drain(handler().handle);
        await marksPass();
        expect(emojiOn("100.000100")).toEqual([]);
        await db
          .update(slackRequestMarks)
          .set({ createdAt: new Date(Date.now() - 11 * 60_000) });
        await marksPass();
        const [mark] = await db.select().from(slackRequestMarks);
        expect(mark?.settledAt).not.toBeNull();
      },
    );

    test("a post that calls nobody, and a bot's, get no emoji as they come in", async () => {
      slack.reactions.length = 0;
      const fixture = await agentInSlack("main", {
        rollout: "on",
        listen: "free",
      });
      await deliver(fixture, message("100.000100"));
      await deliver(fixture, dmPost("100.000200", { bot_id: "B0OTHER" }));
      await marksPass();
      expect(slack.reactions).toEqual([]);
    });

    test.each(decisions)(
      "a turn ending in %s: the emoji on the mention",
      async (_name, decision, emoji) => {
        slack.reactions.length = 0;
        const fixture = await agentInSlack("main", { rollout: "on" });
        await deliver(fixture, mention("100.000100"));
        await drain(handler().handle);
        const turn = await leased();
        await marksPass();
        expect(emojiOn("100.000100")).toEqual(["eyes"]);
        if (decision !== null) {
          await createPostgresConversationReadToolStore(db).recordDecision({
            turnId: turn.turn_id,
            leaseId: conversationTurnLeaseIdSchema.parse(turn.lease_id),
            runtimeId: RUNTIME,
            decision,
          });
        }
        await report(turn, {
          outcome: "completed",
          text: "done",
          ...(decision === null ? {} : { decision }),
        });
        await marksPass();
        expect(emojiOn("100.000100")).toEqual(emoji);
      },
    );

    test("a mention answered is marked done once its answer is in Slack", async () => {
      slack.reactions.length = 0;
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      await decided("Once.");
      await endings();
      await marksPass();
      expect(emojiOn("100.000100")).toEqual(["eyes"]);
      await sendOutbox();
      await marksPass();
      expect(emojiOn("100.000100")).toEqual(["white_check_mark"]);
    });

    test("in a muted thread a mention answered on the web is marked done, and a post the mute keeps unheard gets none", async () => {
      slack.reactions.length = 0;
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      await db.update(schema.conversationTopics).set({ mutedAt: new Date() });
      await decided("Once.");
      await endings();
      await deliver(
        fixture,
        message("100.000200", { thread_ts: "100.000100", text: "and this?" }),
      );
      await drain(handler().handle);
      await sendOutbox();
      await marksPass();
      expect(emojiOn("100.000100")).toEqual(["white_check_mark"]);
      expect(emojiOn("100.000200")).toEqual([]);
    });

    test("a mention that opened a task shows where the task stands", async () => {
      slack.reactions.length = 0;
      const fixture = await agentInSlack("main", { rollout: "on" });
      const task = await openTask(fixture, "100.000100");
      await marksPass();
      expect(emojiOn("100.000100")).toEqual(["eyes"]);
      await db
        .update(turns)
        .set({ status: "failed", endedAt: new Date() })
        .where(eq(turns.sessionId, task));
      await marksPass();
      expect(emojiOn("100.000100")).toEqual(["warning"]);
    });

    test("a mention Slack deleted after the decision gets no emoji, as its answer goes unsent", async () => {
      slack.reactions.length = 0;
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      await decided("Too late.");
      await schema.createPostgresSlackSourceMarkStore(db).markDeleted({
        workspaceId: fixture.workspaceId,
        teamId: TEAM,
        channelId: CHANNEL,
        ts: "100.000100",
        at: new Date(),
      });
      await endings();
      await marksPass();
      expect(slack.reactions).toEqual([]);
    });
    for (const [name, end, recorded, tries] of ends) {
      test(`a turn ended by ${name} sets its thread back to active once`, async () => {
        const fixture = await agentInSlack("main", { rollout: "on" });
        await deliver(fixture, mention("100.000100"));
        await drain(handler().handle);
        for (let tried = 1; tried <= tries; tried += 1) {
          await end(await leased());
          await endings();
          // Past the wait before the third try, and before a try again of
          // a second try that ended outside the model.
          await endings(
            new Date(Date.now() + MENTION_TURN_OUTSIDE_RETRY.retryGaps[1] + 1),
          );
          // A try again keeps the thread processing: nothing is said to Slack.
          expect(statusesOf("100.000100").at(-1)).toBe(
            tried === tries ? "active" : "processing",
          );
        }
        expect(statusesOf("100.000100")).toEqual(["processing", "active"]);
        const rows = await mentionTurnsOf(fixture);
        expect(rows).toHaveLength(tries);
        for (const row of rows) {
          expect(row).toMatchObject(recorded);
          expect(row.resetAt).not.toBeNull();
        }
      });
    }

    // A turn of a DM's thread is set back on each of those ends too; the DM's
    // own talk is in no thread to set.
    const dmReply = () => dmPost("100.000300", { thread_ts: "100.000100" });
    for (const [name, end, , tries] of ends) {
      test(`a turn of a DM's thread ended by ${name} sets the thread back to active once`, async () => {
        const fixture = await agentInSlack("main", { rollout: "on" });
        await deliver(fixture, dmReply());
        await drain(handler().handle);
        for (let tried = 1; tried <= tries; tried += 1) {
          await end(await leased());
          await endings();
          await endings(
            new Date(Date.now() + MENTION_TURN_OUTSIDE_RETRY.retryGaps[1] + 1),
          );
        }
        expect(slack.statuses).toEqual([
          {
            channelId: "D0OWNER",
            threadTs: "100.000100",
            status: "processing",
          },
          { channelId: "D0OWNER", threadTs: "100.000100", status: "active" },
        ]);
      });
    }

    test("a turn of a DM's thread an emergency stop ended sets the thread back to active", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, dmReply());
      await drain(handler().handle);
      const turn = await leased();
      await db.execute(sql`
        UPDATE conversation_turns SET state = 'no_decision',
          ended_at = clock_timestamp()
        WHERE id = ${turn.turn_id}::uuid`);
      await db.execute(sql`
        UPDATE conversation_turn_queue SET state = 'ended',
          outcome = ${JSON.stringify({ outcome: "failed", reason: "emergency_stopped" })}::jsonb,
          ended_at = clock_timestamp(), turn_nonce = NULL, turn_ciphertext = NULL
        WHERE turn_id = ${turn.turn_id}::uuid`);
      await endings();
      await endingsPastWait();
      expect(slack.statuses).toEqual([
        { channelId: "D0OWNER", threadTs: "100.000100", status: "processing" },
        { channelId: "D0OWNER", threadTs: "100.000100", status: "active" },
      ]);
    });

    test("a DM turn's answer goes in the DM itself and sets no status; a DM reply's in its thread", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      const { handle } = handler();
      await deliver(fixture, dmPost("100.000100"));
      await drain(handle);
      const answer = async (body: string) => {
        const turn = await leased();
        await decide(turn, body);
        await report(turn, {
          outcome: "completed",
          text: body,
          decision: { tool: "reply", body, reason: "asked" },
        });
        await endings();
      };
      await answer("first answer");
      expect(slack.statuses).toEqual([]);
      await deliver(fixture, dmReply());
      await drain(handle);
      await answer("second answer");
      slack.messages.length = 0;
      await sendOutbox();
      const posts = slack.messages.filter(
        (posted) => posted.method === "chat.postMessage",
      );
      expect(
        posts.map((posted) => [posted.channelId, posted.threadTs]),
      ).toEqual([
        ["D0OWNER", null],
        ["D0OWNER", "100.000100"],
      ]);
      expect(posts.every((posted) => posted.text.includes("answer"))).toBe(
        true,
      );
    });

    test("a DM turn's answer row with no thread is refused, as a channel's is", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, dmPost("100.000100"));
      await drain(handler().handle);
      const turn = await leased();
      const [installation] = await db
        .select({ id: schema.slackInstallations.id })
        .from(schema.slackInstallations);
      await expect(
        schema.createPostgresSlackOutboxStore(db).enqueue({
          workspaceId: fixture.workspaceId,
          agentId: fixture.agentId,
          appId: fixture.slackAppId,
          installationId: installation?.id ?? "",
          kind: "conversation_reply",
          channelId: "D0OWNER",
          threadTs: "",
          surfaceUserId: null,
          sessionId: null,
          sessionLinkId: null,
          body: { text: "at the top" },
          dedupeKey: `dm-top:${turn.turn_id}`,
          conversationTurnId: turn.turn_id,
        }),
      ).rejects.toBeInstanceOf(schema.SlackOutboxDmThreadError);
    });

    /** Each try's queue state and the input it keeps, oldest first. */
    const queuedOf = async (fixture: Fixture) =>
      db
        .select({
          state: schema.conversationTurnQueue.state,
          keptUntil: schema.conversationTurnQueue.inputKeptUntil,
        })
        .from(schema.conversationTurnQueue)
        .innerJoin(
          schema.conversationTurns,
          eq(schema.conversationTurns.id, schema.conversationTurnQueue.turnId),
        )
        .where(eq(schema.conversationTurns.agentId, fixture.agentId))
        .orderBy(asc(schema.conversationTurnQueue.attempt));
    const MINUTE_MS = 60_000;

    /** What was posted for one person alone: who, the thread, the words. */
    const toldAlone = () =>
      slack.messages
        .filter((posted) => posted.method === "chat.postEphemeral")
        .map((posted) => [posted.userId, posted.threadTs, posted.text]);

    test("with no runtime a mention waits 2 min in its queue, then ends once on the thread's line that it cannot be answered: no late, retry or failure line, no second try, its thread set back once", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      await endings();
      const cameIn = Date.now();
      expect(statusesOf("100.000100")).toEqual(["processing"]);

      for (const ms of [MINUTE_MS, PERSON_TURN_TAKE_MS - 10_000]) {
        await endings(new Date(cameIn + ms));
      }
      expect(await queuedOf(fixture)).toEqual([
        { state: "queued", keptUntil: null },
      ]);
      // No waiting line where no runtime is there.
      expect(await conversationRepliesOf(fixture)).toHaveLength(0);
      expect(statusesOf("100.000100")).toEqual(["processing"]);

      const past = new Date(cameIn + PERSON_TURN_TAKE_MS + 1_000);
      const passes = [await endings(past), await endings(past)];
      for (const minutes of [1, 5]) {
        await endings(new Date(past.getTime() + minutes * MINUTE_MS));
      }

      expect(passes.map((pass) => [pass.retried, pass.gaveUp])).toEqual([
        [0, 1],
        [0, 0],
      ]);
      // Its input kept unanswered 7 days from when it was given up, for no
      // next try.
      expect(
        (await queuedOf(fixture)).map((row) => [
          row.state,
          row.keptUntil?.toISOString(),
        ]),
      ).toEqual([
        [
          "ended",
          new Date(past.getTime() + 7 * 24 * 60 * MINUTE_MS).toISOString(),
        ],
      ]);
      expect((await mentionTurnsOf(fixture)).map((turn) => turn.state)).toEqual(
        ["no_decision"],
      );
      slack.messages.length = 0;
      await sendOutbox();
      expect(postsIn("100.000100").map((post) => post.text)).toEqual([
        line(SLACK_NOTICE_MESSAGES.en.mentionExpiredShort),
      ]);
      expect(toldAlone()).toEqual([]);
      expect(statusesOf("100.000100")).toEqual(["processing", "active"]);
    });

    test("a runtime back 1 min 50 s after a mention came in takes it: its answer, and no line that it cannot be answered", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      await endings();
      const back = new Date(Date.now() + PERSON_TURN_TAKE_MS - 10_000);
      await endings(back);

      const turn = await queue().lease({
        runtimeId: RUNTIME,
        now: back,
        leaseMs: CONVERSATION_TURN_LEASE_MS,
      });
      if (turn === null) throw new Error("the waiting mention was not taken");
      expect(await decide(turn, "Here it is.")).toMatchObject({
        outcome: "recorded",
      });
      await queue().report({
        turnId: turn.turn_id,
        leaseId: conversationTurnLeaseIdSchema.parse(turn.lease_id),
        runtimeId: RUNTIME,
        result: {
          outcome: "completed",
          text: "Here it is.",
          decision: { tool: "reply", body: "Here it is.", reason: "asked" },
        },
        now: new Date(back.getTime() + 10_000),
      });
      const after = new Date(back.getTime() + 2 * MINUTE_MS);
      expect(await endings(after)).toMatchObject({ replied: 1, gaveUp: 0 });
      await endings(new Date(after.getTime() + PERSON_TURN_TAKE_MS));

      slack.messages.length = 0;
      await sendOutbox();
      expect(postsIn("100.000100").map((post) => post.text)).toEqual([
        expect.stringContaining("Here it is."),
      ]);
      expect(toldAlone()).toEqual([]);
      expect((await mentionTurnsOf(fixture)).map((row) => row.state)).toEqual([
        "decided",
      ]);
      expect(statusesOf("100.000100")).toEqual(["processing", "active"]);
    });

    test("a mention still waiting 2 min after it came in is told once it runs late, two passes at once or not; the line goes once its answer is there", async () => {
      await runtimeThere();
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      const start = await cameIn(fixture);
      for (const seen of [slack.messages, slack.updates, slack.deletions]) {
        seen.length = 0;
      }
      expect(
        await endings(new Date(start + MENTION_TURN_LATE_LINE_MS - 1_000)),
      ).toMatchObject({ late: 0 });

      const late = new Date(start + MENTION_TURN_LATE_LINE_MS + 100);
      // A runtime with no room was there 20 s before: the wait started again.
      await db.update(schema.conversationTurnQueue).set({
        takeBy: new Date(late.getTime() - 20_000 + PERSON_TURN_TAKE_MS),
      });
      const passes = await Promise.all([endings(late), endings(late)]);
      expect(passes.map((pass) => pass.late).sort()).toEqual([0, 1]);
      expect(await endings(new Date(late.getTime() + MINUTE_MS))).toMatchObject(
        { late: 0, gaveUp: 0 },
      );

      const back = new Date(late.getTime() + 2 * MINUTE_MS);
      const turn = await queue().lease({
        runtimeId: RUNTIME,
        now: back,
        leaseMs: CONVERSATION_TURN_LEASE_MS,
      });
      if (turn === null) throw new Error("the waiting mention was not taken");
      await sendOutbox();
      expect(await decide(turn, "Here it is.")).toMatchObject({
        outcome: "recorded",
      });
      await queue().report({
        turnId: turn.turn_id,
        leaseId: conversationTurnLeaseIdSchema.parse(turn.lease_id),
        runtimeId: RUNTIME,
        result: {
          outcome: "completed",
          text: "Here it is.",
          decision: { tool: "reply", body: "Here it is.", reason: "asked" },
        },
        now: new Date(back.getTime() + 10_000),
      });
      expect(await endings(new Date(back.getTime() + MINUTE_MS))).toMatchObject(
        { replied: 1, gaveUp: 0 },
      );

      // Past the pause between two changes of one post.
      await db.update(schema.slackOutbox).set({ nextAttemptAt: null });
      await db.delete(schema.slackOutboxRateBlocks);
      await sendOutbox();
      const posts = postsIn("100.000100");
      expect(posts.map((post) => post.text)).toEqual([
        line(SLACK_NOTICE_MESSAGES.en.mentionLate),
        expect.stringContaining("Here it is."),
      ]);
      expect(slack.updates).toEqual([]);
      expect(slack.deletions.map(({ ts }) => ts)).toEqual([posts[0]?.ts ?? ""]);
    });

    test("two passes at once write one line to call again and no next try", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      await endings();
      const past = new Date(Date.now() + PERSON_TURN_TAKE_MS + 1_000);

      const passes = await Promise.all([endings(past), endings(past)]);

      expect(passes.reduce((sum, pass) => sum + pass.gaveUp, 0)).toBe(1);
      expect(passes.reduce((sum, pass) => sum + pass.retried, 0)).toBe(0);
      expect(
        (await queuedOf(fixture)).map((row) => [
          row.state,
          row.keptUntil?.toISOString(),
        ]),
      ).toEqual([
        [
          "ended",
          new Date(past.getTime() + 7 * 24 * 60 * MINUTE_MS).toISOString(),
        ],
      ]);
      slack.messages.length = 0;
      await sendOutbox();
      expect(postsIn("100.000100").map((post) => post.text)).toEqual([
        line(SLACK_NOTICE_MESSAGES.en.mentionExpiredShort),
      ]);
      expect(toldAlone()).toEqual([]);
    });

    test.skipIf(engine !== "PostgreSQL").each([
      [
        "T-C",
        "the retry starts with what it read and uses fewer model requests",
      ],
      ["T-D2", "a recorded decision survives the runtime being killed"],
      ["T-D3", "a reply lost before the decision route is retried"],
      ["T-E", "the third attempt starts with what the first two read"],
      ["T-F", "deleting a post the first attempt read prevents retry"],
    ])(
      "%s: %s",
      async (scene) => {
        const fixture = await agentInSlack("main", { rollout: "on" });
        const mentionTs = "100.000100";
        const readTs = "100.000200";
        const threadText = "THREAD-FROM-READ-TOOL";
        const answer = "The runtime answered.";
        const readStore = createPostgresConversationReadToolStore(db);
        const contexts = createPostgresTopicTurnContexts(
          db,
          async () => "internal",
        );
        const calls = createPostgresConversationCalls(db);
        const turns = createConversationRuntimeTurns({
          queue: queue(),
          earlierReads: readStore.earlierReads,
          topicSessions: createTopicSessionChecks({
            progress: async () => ({ threadOnly: false, unseen: [] }),
            outsidersRead: async () => false,
            contexts,
            turns: readStore,
            instructions: () => Promise.resolve(""),
          }),
          leased: (turn) =>
            calls.boundTurnPermitAtomic({
              turnId: turn.turn_id,
              until: new Date(turn.lease_expires_at),
            }),
        });
        const readTools = createConversationReadTools({
          store: readStore,
          contexts,
          threads: {
            read: async () => ({
              outcome: "read",
              withheld: 0,
              messages: [
                {
                  ts: readTs,
                  author: { kind: "person", slackUserId: PERSON },
                  text: threadText,
                },
              ],
            }),
          },
          door: {
            membership: async () => "member",
            slackMembership: async () => "member",
          },
          sharingOf: async () => "internal",
        });
        let attempt = 1;
        let modelCalls = 0;
        let modelBlocked = Promise.withResolvers<void>();
        let unblockModel = Promise.withResolvers<Response>();
        const decisionScene = scene === "T-D2" || scene === "T-D3";
        const token = randomUUID();
        // In the token table: a lease checks the row.
        const tokens = createPostgresConversationRuntimeTokenStore(db);
        await tokens.enroll({
          tokenHash: hashToken(token),
          seat: "runtime-0",
          runtimeId: randomUUID(),
          via: { kind: "socket" },
          now: new Date(),
        });
        const runtime = await conversationResumeRuntime({
          turns,
          readTools,
          token,
          runtimeTokenOf: conversationRuntimeTokenOf(tokens),
          ...(decisionScene
            ? { stopAtDecision: scene === "T-D2" ? "after" : "before" }
            : {}),
          model: () => {
            modelCalls += 1;
            if (attempt === 1 && !decisionScene) {
              if (modelCalls === 1)
                return toolReply("mcp__conversation__read_turns", {});
              if (modelCalls === 2)
                return toolReply("mcp__conversation__read_thread", {});
            }
            if (
              (attempt === 1 && !decisionScene) ||
              (attempt === 2 && scene === "T-E")
            ) {
              modelBlocked.resolve();
              return unblockModel.promise;
            }
            return modelCalls === 1
              ? toolReply("mcp__conversation__reply", {
                  body: answer,
                  reason: "asked",
                })
              : textReply("Done.");
          },
        });
        const lastTurn = () => runtime.polls.at(-1)?.turn;
        const expire = async () => {
          const turn = lastTurn();
          if (turn === undefined)
            throw new Error("No leased conversation turn");
          // Advance just the lost lease so the real queue settles it immediately.
          const expired = new Date(Date.now() - 1_000);
          await db
            .update(schema.conversationTurnQueue)
            .set({ leaseExpiresAt: expired })
            .where(eq(schema.conversationTurnQueue.turnId, turn.turn_id));
          expect(await queue().outcome(turn.turn_id, new Date())).toEqual({
            outcome: "failed",
            reason: "lease_expired",
          });
          await endings();
          await endings(
            new Date(
              Date.now() + MENTION_TURN_OUTSIDE_RETRY.retryGaps[1] + 1_000,
            ),
          );
        };
        const waitAt = async (reached: Promise<void>, stage: string) => {
          await Promise.race([
            reached,
            delay(45_000, undefined, { ref: false }).then(() => {
              throw new Error(
                `${scene} did not reach ${stage} on attempt ${attempt}`,
              );
            }),
          ]);
        };
        const crash = async (reached: Promise<void>) => {
          await waitAt(reached, "the crash barrier");
          expect(await runtime.crash()).toBe("SIGKILL");
          unblockModel.resolve(new Response(null, { status: 503 }));
          runtime.releaseDecision();
        };
        const assertReread = (index: number) => {
          const firstRequest = runtime.model.requests[index];
          const messages = firstRequest?.body.messages;
          expect(JSON.stringify(messages)).toContain(threadText);
          expect(JSON.stringify(messages)).toContain(
            "read_thread — read again",
          );
        };

        try {
          await deliver(fixture, mention(mentionTs));
          await drain(handler().handle);
          runtime.start();
          await crash(
            decisionScene ? runtime.decisionReached : modelBlocked.promise,
          );
          const firstCalls = runtime.model.requests.length;
          const requestsPerAttempt = [firstCalls];
          expect((await mentionTurnsOf(fixture))[0]?.state).toBe(
            scene === "T-D2" ? "decided" : "running",
          );
          if (!decisionScene) {
            expect(
              JSON.stringify(runtime.model.requests.at(-1)?.body.messages),
            ).toContain(threadText);
          }
          if (scene === "T-F") {
            await schema.createPostgresSlackSourceMarkStore(db).markDeleted({
              workspaceId: fixture.workspaceId,
              teamId: TEAM,
              channelId: CHANNEL,
              ts: readTs,
              at: new Date(),
            });
          }
          await expire();
          const retries =
            scene === "T-D2" || scene === "T-F" ? 0 : scene === "T-E" ? 2 : 1;
          slack.messages.length = 0;
          for (let retry = 1; retry <= retries; retry += 1) {
            attempt += 1;
            modelCalls = 0;
            modelBlocked = Promise.withResolvers<void>();
            unblockModel = Promise.withResolvers<Response>();
            const requestIndex = runtime.model.requests.length;
            const reported = runtime.start();
            if (retry < retries) {
              await crash(modelBlocked.promise);
              requestsPerAttempt.push(
                runtime.model.requests.length - requestIndex,
              );
              assertReread(requestIndex);
              await expire();
              continue;
            }
            await waitAt(reported, "the final runtime result");
            const finalCalls = runtime.model.requests.length - requestIndex;
            requestsPerAttempt.push(finalCalls);
            expect(runtime.polls).toHaveLength(attempt);
            const turn = lastTurn();
            if (turn === undefined)
              throw new Error("No final conversation turn");
            expect(
              await queue().outcome(turn.turn_id, new Date()),
            ).toMatchObject({
              outcome: "completed",
            });
            await endings();
            if (scene === "T-C" || scene === "T-E") assertReread(requestIndex);
            if (scene === "T-C") expect(finalCalls).toBeLessThan(firstCalls);
          }
          await endings();
          const tries = await triesOf(fixture);
          expect(tries.map(({ attempt }) => attempt)).toEqual(
            Array.from({ length: retries + 1 }, (_, index) => index + 1),
          );
          expect(new Set(tries.map(({ inputId }) => inputId)).size).toBe(1);
          await sendOutbox();
          await sendOutbox();
          const reply = `${answer}\n\nAI agent · Werft`;
          const posts = postsIn(mentionTs).map(({ text }) => text);
          expect(posts).toEqual(scene === "T-F" ? [] : [reply]);
          console.info(scene, { requestsPerAttempt });
        } finally {
          unblockModel.resolve(new Response(null, { status: 503 }));
          await runtime.close();
        }
      },
      120_000,
    );
  },
);
