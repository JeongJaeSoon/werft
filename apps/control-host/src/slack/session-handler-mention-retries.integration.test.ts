import { describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import {
  createOutboxSlackNoticeSink,
  slackBatchMessage,
} from "@werft-ai/chat-slack";
import {
  CONVERSATION_TURN_BEAT_LEASE_MS,
  CONVERSATION_TURN_LEASE_MS,
  CONVERSATION_TURN_TEXT_MAX,
  type ConversationCallId,
  type ConversationId,
  type ConversationInputId,
  type ConversationTurnId,
  conversationCallIdSchema,
  conversationCallKeySchema,
  conversationRuntimeIdSchema,
  conversationTurnIdSchema,
  conversationTurnLeaseIdSchema,
  inBudgetTimeZone,
  SLACK_INBOUND_MAX_ATTEMPTS,
  SLACK_NOTICE_MESSAGES,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  agents,
  authzDecisions,
  createPostgresConversationCalls,
  createPostgresConversationReadToolStore,
  createPostgresMentionTurnStatuses,
  createPostgresSlackInboundEventStore,
  createPostgresSurfaceBindingStore,
  createPostgresTopicTurnContexts,
  linkedAccounts,
  memberships,
  slackInboundEvents,
  surfaceBindings,
  users,
} from "@werft-ai/db";
import { removeAllRecords } from "@werft-ai/db/testing/conversation-records";
import { issueTurnPermit } from "@werft-ai/db/testing/turn-permit";
import {
  CONVERSATION_TURN_PERMIT_TOKEN_PREFIX,
  conversationCallReserve,
  createTopicSessionChecks,
  hashConversationCallToken,
  MENTION_TURN_ATTEMPTS,
  MENTION_TURN_CALL_SETTLE_WAIT_MS,
  MENTION_TURN_OUTSIDE_RETRY,
  MENTION_TURN_PLACE_RETRY_MS,
  MENTION_TURN_RETRY_DELAYS_MS,
  MENTION_TURN_WAIT_LINE_MS,
  type MentionTurnStatusStore,
  PERSON_TURN_TAKE_MS,
} from "@werft-ai/platform";
import { and, asc, eq, sql } from "drizzle-orm";
import {
  answer,
  callOn,
  cameIn,
  closeLinks,
  conversationRepliesOf,
  decide,
  dmPost,
  dueNow,
  endings,
  endingsPastWait,
  ephemerals,
  FAILED_LINE,
  leased,
  line,
  mentionTurnsOf,
  olderBy,
  openTask,
  outboxHandler,
  postsIn,
  queue,
  quiet,
  RUNTIME,
  report,
  runtimeThere,
  sendOutbox,
  statusesOf,
  taskOfTurn,
  threadPosts,
  toldMeanwhile,
  triesOf,
  upIn,
} from "./test-support/slack-mention-turns.ts";
import {
  adminless,
  agentInSlack,
  BOT_USER,
  CHANNEL,
  db,
  deliver,
  drain,
  ENGINES,
  type Fixture,
  handler,
  LIMITS,
  links,
  logger,
  mention,
  message,
  PERSON,
  sessionsOf,
  slack,
  TEAM,
  turnsOf,
  useDatabase,
  usedByItsTeam,
  useSlack,
} from "./test-support/slack-thread-work.ts";

useSlack();

describe.each(ENGINES)(
  "Slack mentions as conversation turns on %s",
  (engine) => {
    useDatabase(engine);
    /** The ledger's rows: each call reserved on its account. */
    const ledgerOf = async (fixture: Fixture) =>
      db
        .select({ callId: schema.budgetReservations.callId })
        .from(schema.budgetReservations)
        .innerJoin(
          schema.conversationCalls,
          // The ledger keys a call by its id as text.
          sql`${schema.conversationCalls.id}::text = ${schema.budgetReservations.callId}`,
        )
        .where(eq(schema.conversationCalls.agentId, fixture.agentId));
    const answerLine = (text: string) => `${text}\n\nAI agent · Werft`;
    /** A budget line as sent now: on the 1st of the next UTC month. */
    const datedLine = async (text: string) => {
      const { rows } = (await db.execute(sql`
        SELECT (date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC')
          + interval '1 month')::date::text AS day`)) as unknown as {
        rows: { day: string }[];
      };
      return inBudgetTimeZone(text, "UTC", rows[0]?.day);
    };

    test("a model that fails twice and answers the third time: one retry line and the answer, three tries of one input, three ledger rows, the thread active", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      const inputs: string[] = [];
      const messageIds = new Set<string>();
      for (let tried = 1; tried <= MENTION_TURN_ATTEMPTS; tried += 1) {
        const turn = await leased();
        inputs.push(turn.input.text);
        messageIds.add(turn.input.id);
        const call = await callOn(turn);
        expect(call.outcome).toBe("ok");
        await call.settle();
        if (tried < MENTION_TURN_ATTEMPTS) {
          await report(turn, { outcome: "failed", reason: "runtime_failed" });
        } else {
          expect(await decide(turn, "Here it is.")).toMatchObject({
            outcome: "recorded",
          });
          await report(turn, {
            outcome: "completed",
            text: "Here it is.",
            decision: { tool: "reply", body: "Here it is.", reason: "asked" },
          });
        }
        await endingsPastWait();
        if (tried === 1) {
          await toldMeanwhile(
            "100.000100",
            line(SLACK_NOTICE_MESSAGES.en.mentionRetrying),
          );
        }
        expect(statusesOf("100.000100").at(-1)).toBe(
          tried === MENTION_TURN_ATTEMPTS ? "active" : "processing",
        );
      }
      // The same input each time, under the next attempt number (v1-b/Q1),
      // sent to the engine as a message of its own each time: one it has
      // seen in the topic's live session it would skip.
      expect(new Set(inputs).size).toBe(1);
      expect(messageIds.size).toBe(MENTION_TURN_ATTEMPTS);
      const tries = await triesOf(fixture);
      expect(tries.map((row) => row.attempt)).toEqual([1, 2, 3]);
      expect(new Set(tries.map((row) => row.inputId)).size).toBe(1);
      expect((await mentionTurnsOf(fixture)).map((turn) => turn.state)).toEqual(
        ["no_decision", "no_decision", "decided"],
      );
      expect(await ledgerOf(fixture)).toHaveLength(3);
      // The mention is the last try's: a delete of it reaches that one.
      const [engaged] = await db
        .select({ turnId: schema.conversationEngagements.conversationTurnId })
        .from(schema.conversationEngagements)
        .where(eq(schema.conversationEngagements.agentId, fixture.agentId));
      expect(engaged?.turnId).toBe((await mentionTurnsOf(fixture))[2]?.id);
      await sendOutbox();
      const posts = postsIn("100.000100");
      expect(posts.map((post) => post.text)).toHaveLength(2);
      expect(posts[0]?.text).toBe(
        line(SLACK_NOTICE_MESSAGES.en.mentionRetrying),
      );
      expect(posts[1]?.text).toContain("Here it is.");
      expect(upIn("100.000100")).toEqual([posts[1]?.text ?? ""]);
      expect(statusesOf("100.000100")).toEqual(["processing", "active"]);
    });

    test("three tries that all fail: one retry line and one failure line, no fourth try, the thread active", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      const ended: Record<string, number>[] = [];
      for (let tried = 1; tried <= MENTION_TURN_ATTEMPTS; tried += 1) {
        const turn = await leased();
        const call = await callOn(turn);
        expect(call.outcome).toBe("ok");
        await call.settle();
        await report(turn, { outcome: "failed", reason: "runtime_failed" });
        ended.push(await endings());
        if (tried === 1) {
          await toldMeanwhile(
            "100.000100",
            line(SLACK_NOTICE_MESSAGES.en.mentionRetrying),
          );
        }
        await endings(
          new Date(Date.now() + MENTION_TURN_RETRY_DELAYS_MS[1] + 1),
        );
      }
      expect(ended.map((pass) => [pass.retried, pass.gaveUp])).toEqual([
        [1, 0],
        // The third try waits out its delay on a later pass.
        [0, 0],
        [0, 1],
      ]);
      // Nothing is left for a fourth.
      await endingsPastWait();
      expect(
        await queue().lease({
          runtimeId: RUNTIME,
          now: new Date(),
          leaseMs: CONVERSATION_TURN_LEASE_MS,
        }),
      ).toBeNull();
      expect((await triesOf(fixture)).map((row) => row.attempt)).toEqual([
        1, 2, 3,
      ]);
      expect(await ledgerOf(fixture)).toHaveLength(3);
      await sendOutbox();
      expect(postsIn("100.000100").map((post) => post.text)).toEqual([
        line(SLACK_NOTICE_MESSAGES.en.mentionRetrying),
        line(SLACK_NOTICE_MESSAGES.en.mentionFailed),
      ]);
      expect(upIn("100.000100")).toEqual([
        line(SLACK_NOTICE_MESSAGES.en.mentionFailed),
      ]);
      expect(statusesOf("100.000100")).toEqual(["processing", "active"]);
    });

    test("an engine failure is tried again 10 s after it ended, the next 30 s after, past three tries, and given up as gave_up_after_retries once its next try would come past 30 min from its first: one retry line and one failure line", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      const passes: [number, number][] = [];
      const passAfter = async (ms: number) => {
        const pass = await endings(new Date(Date.now() + ms));
        passes.push([pass.retried, pass.gaveUp]);
      };
      const failed = async () => {
        const turn = await leased();
        await report(turn, { outcome: "failed", reason: "engine_failed" });
        return turn;
      };
      await failed();
      await passAfter(9_000);
      await passAfter(10_001);
      await toldMeanwhile(
        "100.000100",
        line(SLACK_NOTICE_MESSAGES.en.mentionRetrying),
      );
      await failed();
      await passAfter(10_001);
      await passAfter(30_001);
      await failed();
      await passAfter(60_001);
      // The fourth try's next comes 2 min after it, 30 min since the first.
      const fourth = await leased();
      await olderBy(fourth.turn_id, 28 * 60_000);
      await report(fourth, { outcome: "failed", reason: "engine_failed" });
      await passAfter(120_001);

      expect(passes).toEqual([
        [0, 0],
        [1, 0],
        [0, 0],
        [1, 0],
        [1, 0],
        [0, 1],
      ]);
      expect((await triesOf(fixture)).map((row) => row.attempt)).toEqual([
        1, 2, 3, 4,
      ]);
      const ends = await db
        .select({ endReason: schema.conversationTurns.endReason })
        .from(schema.conversationTurns)
        .where(eq(schema.conversationTurns.agentId, fixture.agentId))
        .orderBy(asc(schema.conversationTurns.createdAt));
      expect(ends.map((turn) => turn.endReason)).toEqual([
        "engine_failed",
        "engine_failed",
        "engine_failed",
        "gave_up_after_retries",
      ]);
      expect(
        await queue().lease({
          runtimeId: RUNTIME,
          now: new Date(),
          leaseMs: CONVERSATION_TURN_LEASE_MS,
        }),
      ).toBeNull();
      await sendOutbox();
      expect(postsIn("100.000100").map((post) => post.text)).toEqual([
        line(SLACK_NOTICE_MESSAGES.en.mentionRetrying),
        line(SLACK_NOTICE_MESSAGES.en.mentionFailed),
      ]);
      expect(upIn("100.000100")).toEqual([
        line(SLACK_NOTICE_MESSAGES.en.mentionFailed),
      ]);
      expect(statusesOf("100.000100")).toEqual(["processing", "active"]);
    });

    test("a try a budget account refused is not tried again: the account's line alone, the thread active", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      const turn = await leased();
      // The proxy's grant refused its call on the agent's account.
      await db
        .update(schema.conversationTurnPermits)
        .set({ refusal: "budget" })
        .where(eq(schema.conversationTurnPermits.turnId, turn.turn_id));
      await report(turn, { outcome: "failed", reason: "runtime_failed" });
      expect(await endings()).toMatchObject({ budgetRefused: 1, retried: 0 });
      await endingsPastWait();
      expect(await mentionTurnsOf(fixture)).toHaveLength(1);
      slack.messages.length = 0;
      await sendOutbox();
      expect(postsIn("100.000100").map((post) => post.text)).toEqual([
        await datedLine(
          "The agent's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month (UTC), or sooner when a workspace owner raises the limit",
        ),
      ]);
      expect(statusesOf("100.000100")).toEqual(["processing", "active"]);
      // Unanswered: its kept input stays 7 days from that pass, for no try
      // after it.
      const kept = await taskOfTurn(turn.turn_id);
      expect(kept?.nonce).not.toBeNull();
      const left = (kept?.keptUntil?.getTime() ?? 0) - Date.now();
      expect(left).toBeGreaterThan(7 * 24 * 60 * 60_000 - 5 * 60_000);
      expect(left).toBeLessThanOrEqual(7 * 24 * 60 * 60_000);
    });

    // Holds the topic's one place with a call of another turn of it.
    const holdPlaces = async (turn: Awaited<ReturnType<typeof leased>>) => {
      const [row] = await db
        .select({
          workspaceId: schema.conversationTurns.workspaceId,
          agentId: schema.conversationTurns.agentId,
          conversationId: schema.conversationTurns.conversationId,
          topicId: schema.conversationTurns.topicId,
          requesterUserId: schema.conversationTurnPermits.requesterUserId,
        })
        .from(schema.conversationTurns)
        .innerJoin(
          schema.conversationTurnPermits,
          eq(
            schema.conversationTurnPermits.turnId,
            schema.conversationTurns.id,
          ),
        )
        .where(eq(schema.conversationTurns.id, turn.turn_id));
      if (row?.topicId == null || row.requesterUserId === null) {
        throw new Error("the try has no topic or person");
      }
      const calls = createPostgresConversationCalls(db);
      const held: { callId: ConversationCallId; exchangeId: string }[] = [];
      for (const topicId of [row.topicId]) {
        const turnId = conversationTurnIdSchema.parse(randomUUID());
        const token = `${CONVERSATION_TURN_PERMIT_TOKEN_PREFIX}${randomUUID()}`;
        const issued = await issueTurnPermit(db as never, {
          turnId,
          tokenHash: hashConversationCallToken(token),
          workspaceId: row.workspaceId,
          agentId: row.agentId,
          conversationId: row.conversationId,
          topicId,
          releaseId: null,
          connectionId: "main",
          path: "/v1/messages",
          model: turn.model,
          maxTokens: turn.call.max_tokens,
          maxRequestBytes: 4_096,
          callKey: conversationCallKeySchema.parse(`turn-${turnId}:m2`),
          ttlMs: 180_000,
        });
        if (issued.outcome !== "issued") throw new Error(issued.outcome);
        const callId = conversationCallIdSchema.parse(randomUUID());
        const exchangeId = randomUUID();
        const granted = await calls.authorizeTurnCallAtomic({
          tokenHash: hashConversationCallToken(token),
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
        if (granted.outcome !== "ok") throw new Error(granted.outcome);
        held.push({ callId, exchangeId });
      }
      return async () => {
        for (const { callId, exchangeId } of held) {
          await calls.settleAtomic({
            callId,
            exchangeId,
            usage: {
              model: turn.model,
              inputTokens: 10,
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
            priceFor: () => ({ costUsd: 0.0001, pricedBy: "table" }),
          });
        }
      };
    };

    test("a try refused its topic's place is written again once, uncounted; that try waits in the queue however long the place is held, never ended on the failure line, and is answered once it is free", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      // Handed out before the place was taken, so its call is refused.
      const first = await leased();
      const letGo = await holdPlaces(first);
      expect(await callOn(first)).toMatchObject({
        outcome: "concurrency_limited",
      });
      await report(first, { outcome: "failed", reason: "runtime_failed" });
      expect(
        await endings(new Date(Date.now() + MENTION_TURN_PLACE_RETRY_MS + 1)),
      ).toMatchObject({ retried: 1, gaveUp: 0 });
      // The next try is handed to no runtime while the place is held: at
      // once, past its take time, and past the five minutes a wait for a
      // place once ended at.
      for (const waitedMs of [0, 60_000, 6 * 60_000]) {
        const at = new Date(Date.now() + waitedMs);
        expect(
          await queue().lease({
            runtimeId: RUNTIME,
            now: at,
            leaseMs: CONVERSATION_TURN_LEASE_MS,
          }),
        ).toBeNull();
        expect(await endings(at)).toMatchObject({
          ended: 0,
          retried: 0,
          gaveUp: 0,
        });
      }
      expect(statusesOf("100.000100").at(-1)).toBe("processing");
      await letGo();
      const turn = await leased();
      const call = await callOn(turn);
      expect(call.outcome).toBe("ok");
      await call.settle();
      expect(await decide(turn, "Here it is.")).toMatchObject({
        outcome: "recorded",
      });
      await report(turn, {
        outcome: "completed",
        text: "Here it is.",
        decision: { tool: "reply", body: "Here it is.", reason: "asked" },
      });
      await endingsPastWait();
      expect((await triesOf(fixture)).map((row) => row.attempt)).toEqual([
        1, 2,
      ]);
      expect((await mentionTurnsOf(fixture)).at(-1)?.state).toBe("decided");
      slack.messages.length = 0;
      await sendOutbox();
      const posts = postsIn("100.000100").map((post) => post.text);
      expect(posts).not.toContain(line(SLACK_NOTICE_MESSAGES.en.mentionFailed));
      expect(posts.at(-1)).toContain("Here it is.");
      expect(statusesOf("100.000100").at(-1)).toBe("active");
    });

    test("a mention handed out within 10 s of coming in gets no waiting line: its answer alone", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      const start = Date.now();
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      expect(await endings(new Date(start + 5_000))).toMatchObject({
        waiting: 0,
      });
      await answer("Here it is.");
      expect(await endings(new Date(start + 12_000))).toMatchObject({
        waiting: 0,
        replied: 1,
      });
      slack.messages.length = 0;
      await sendOutbox();
      expect(postsIn("100.000100").map((post) => post.text)).toEqual([
        expect.stringContaining("Here it is."),
      ]);
    });

    test("a mention whose try waits past 10 s in its queue gets the waiting line once, however many passes, then its answer", async () => {
      await runtimeThere();
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      const start = await cameIn(fixture);
      expect(
        await endings(new Date(start + MENTION_TURN_WAIT_LINE_MS - 100)),
      ).toMatchObject({ waiting: 0 });
      // Two passes at once, then later ones: one line between them.
      const [one, two] = await Promise.all([
        endings(new Date(start + MENTION_TURN_WAIT_LINE_MS + 100)),
        endings(new Date(start + MENTION_TURN_WAIT_LINE_MS + 100)),
      ]);
      expect(one.waiting + two.waiting).toBe(1);
      await toldMeanwhile(
        "100.000100",
        line(SLACK_NOTICE_MESSAGES.en.mentionWaiting),
      );
      // Within its take time: no runtime asks here, so past its 30 min the
      // try ends untaken (M11); a held place's wait never ends (MR31's test).
      for (const waitedMs of [20_000, 25_000]) {
        expect(await endings(new Date(start + waitedMs))).toMatchObject({
          waiting: 0,
          ended: 0,
          retried: 0,
          gaveUp: 0,
        });
      }
      expect(statusesOf("100.000100").at(-1)).toBe("processing");
      await answer("Here it is.");
      await endingsPastWait();
      await sendOutbox();
      expect(postsIn("100.000100").map((post) => post.text)).toEqual([
        line(SLACK_NOTICE_MESSAGES.en.mentionWaiting),
        expect.stringContaining("Here it is."),
      ]);
      expect(upIn("100.000100")).toEqual([
        expect.stringContaining("Here it is."),
      ]);
      expect(statusesOf("100.000100").at(-1)).toBe("active");
    });

    test("two passes at once short of a mention's 10 s write no waiting line, and the next pass past it writes the one: late, never lost", async () => {
      await runtimeThere();
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      const start = await cameIn(fixture);
      // As passes that come when the try was queued later than their clock
      // took it to be: neither writes, and neither keeps the line from the
      // pass after them.
      const early = new Date(start + MENTION_TURN_WAIT_LINE_MS - 1);
      const [one, two] = await Promise.all([endings(early), endings(early)]);
      expect(one.waiting + two.waiting).toBe(0);
      expect(
        await endings(new Date(start + MENTION_TURN_WAIT_LINE_MS + 1)),
      ).toMatchObject({ waiting: 1 });
      expect(
        await endings(new Date(start + MENTION_TURN_WAIT_LINE_MS + 5_000)),
      ).toMatchObject({ waiting: 0 });
      slack.messages.length = 0;
      await sendOutbox();
      expect(postsIn("100.000100").map((post) => post.text)).toEqual([
        line(SLACK_NOTICE_MESSAGES.en.mentionWaiting),
      ]);
    });

    test("a try told it waits that then ends with no decision is tried again: the waiting line is no part of the try", async () => {
      await runtimeThere();
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      const start = await cameIn(fixture);
      expect(
        await endings(new Date(start + MENTION_TURN_WAIT_LINE_MS + 100)),
      ).toMatchObject({ waiting: 1 });
      await toldMeanwhile(
        "100.000100",
        line(SLACK_NOTICE_MESSAGES.en.mentionWaiting),
      );
      const turn = await leased();
      const call = await callOn(turn);
      expect(call.outcome).toBe("ok");
      await call.settle();
      await report(turn, { outcome: "failed", reason: "runtime_failed" });
      expect(await endings()).toMatchObject({ retried: 1, gaveUp: 0 });
      // The next try waits too, past its own 10 s: told it is tried again,
      // its thread hears no second line on the wait.
      expect(
        await endings(new Date(Date.now() + MENTION_TURN_WAIT_LINE_MS + 100)),
      ).toMatchObject({ waiting: 0 });
      slack.updates.length = 0;
      await sendOutbox();
      expect(postsIn("100.000100").map((post) => post.text)).toEqual([
        line(SLACK_NOTICE_MESSAGES.en.mentionWaiting),
      ]);
      expect(slack.updates.map((post) => post.text)).toEqual([
        line(SLACK_NOTICE_MESSAGES.en.mentionRetrying),
      ]);
    });

    // A second person of the workspace, linked to their Slack account.
    const linkSecond = async (
      fixture: Fixture,
      slackUserId: string,
      role: "owner" | "member",
    ) => {
      const userId = randomUUID();
      await db.insert(users).values({
        id: userId,
        email: `${userId}@example.invalid`,
        passwordHash: "argon2id$placeholder",
        displayName: "second",
      });
      await db
        .insert(memberships)
        .values({ workspaceId: fixture.workspaceId, userId, role });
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
    };
    const SECOND = "U0SECOND";
    // Each one turn's text alone, too long for one together.
    const LONG_BUILD = "b".repeat(9_000);
    const LONG_DOCS = "d".repeat(9_000);
    // Two people's mentions and a reply waiting behind a closed task's open
    // link, then the link's close lets them go at once (VL 2397 B).
    const releasedTogether = async (
      role: "owner" | "member" = "owner",
      long = false,
      beforeRelease: (fixture: Fixture) => Promise<void> = async () => {},
      releaseWith?: (fixture: Fixture) => ReturnType<typeof outboxHandler>,
    ) => {
      slack.messages.length = 0;
      const fixture = await agentInSlack("main", { rollout: "on" });
      await linkSecond(fixture, SECOND, role);
      const task = await openTask(fixture, "100.000100");
      const [opened] = await sessionsOf(fixture);
      expect(
        await schema.createPostgresTaskCloses(db).close({
          principal: { ownerId: opened?.ownerId ?? "" },
          sessionId: task,
          reason: "completed",
        }),
      ).toBe("closed");
      const { handle } = outboxHandler();
      const thread = { thread_ts: "100.000100" };
      const build = `<@${BOT_USER}> ${long ? LONG_BUILD : "check the build"}`;
      const docs = `<@${BOT_USER}> ${long ? LONG_DOCS : "and the docs"}`;
      await deliver(fixture, mention("100.000300", { ...thread, text: build }));
      await deliver(fixture, message("100.000300", { ...thread, text: build }));
      await deliver(
        fixture,
        mention("100.000400", { ...thread, user: SECOND, text: docs }),
      );
      await deliver(
        fixture,
        message("100.000400", { ...thread, user: SECOND, text: docs }),
      );
      await deliver(
        fixture,
        message("100.000500", {
          ...thread,
          user: SECOND,
          text: "the docs moved last week",
        }),
      );
      expect(await drain(handle)).toMatchObject({ deferred: 1 });
      await beforeRelease(fixture);
      expect(await closeLinks()).toBe(1);
      await dueNow();
      await drain((releaseWith?.(fixture) ?? { handle }).handle);
      return fixture;
    };
    const RELEASED_TEXT = slackBatchMessage(
      [
        { slackUserId: PERSON, text: "check the build", role: "request" },
        { slackUserId: SECOND, text: "and the docs", role: "request" },
        {
          slackUserId: SECOND,
          text: "the docs moved last week",
          role: "context",
        },
      ],
      "mentions",
    );
    const waitingEvents = (fixture: Fixture) =>
      db
        .select({ id: slackInboundEvents.id })
        .from(slackInboundEvents)
        .where(
          and(
            eq(slackInboundEvents.agentId, fixture.agentId),
            eq(slackInboundEvents.status, "received"),
          ),
        );
    const answerOnce = async (
      fixture: Fixture,
      turn: Awaited<ReturnType<typeof leased>>,
      turns = 2,
    ) => {
      const call = await callOn(turn);
      expect(call.outcome).toBe("ok");
      await call.settle();
      // In the thread both posted in, which Slack tells each of them of.
      const body = "For the build: it is green. For the docs: they are fixed.";
      expect(await decide(turn, body)).toMatchObject({ outcome: "recorded" });
      await report(turn, {
        outcome: "completed",
        text: body,
        decision: { tool: "reply", body, reason: "asked" },
      });
      await endingsPastWait();
      slack.messages.length = 0;
      await sendOutbox();
      const said = postsIn("100.000100").map((post) => post.text);
      expect(said.filter((text) => text.includes(body))).toHaveLength(1);
      expect(said.some((text) => text.includes(FAILED_LINE))).toBe(false);
      expect(
        said.some((text) =>
          text.includes(SLACK_NOTICE_MESSAGES.en.mentionFailed),
        ),
      ).toBe(false);
      // Each post's other event, looked at again, makes nothing more.
      expect(await waitingEvents(fixture)).toEqual([]);
      expect(await mentionTurnsOf(fixture)).toHaveLength(turns);
      // Both mentions are the answered try's, so neither is tried apart.
      const engaged = await db
        .select({
          ts: schema.conversationEngagements.ts,
          turnId: schema.conversationEngagements.conversationTurnId,
        })
        .from(schema.conversationEngagements)
        .where(eq(schema.conversationEngagements.agentId, fixture.agentId));
      expect(
        engaged
          .filter((row) => row.ts === "100.000300" || row.ts === "100.000400")
          .map((row) => row.turnId),
      ).toEqual([turn.turn_id, turn.turn_id]);
    };

    test("mentions and a reply a link's close lets go together are one turn of the first mention, in order under their posters, the second's author to be answered too (94S-2536 Q3)", async () => {
      const fixture = await releasedTogether();
      // The task's own turn, and one for all three posts.
      expect(await mentionTurnsOf(fixture)).toHaveLength(2);
      expect(await waitingEvents(fixture)).toEqual([]);
      const turn = await leased();
      expect(turn.input.text).toBe(RELEASED_TEXT);
      expect(RELEASED_TEXT).toContain("saying whose request each part answers");
      // The second mention is engaged by the same turn: no turn of its own.
      // As a reply, so the turn's mention its readers take is the first.
      const engaged = await db
        .select({
          ts: schema.conversationEngagements.ts,
          kind: schema.conversationEngagements.kind,
          turnId: schema.conversationEngagements.conversationTurnId,
        })
        .from(schema.conversationEngagements)
        .where(eq(schema.conversationEngagements.agentId, fixture.agentId));
      expect(
        engaged
          .filter((row) => row.ts === "100.000300" || row.ts === "100.000400")
          .map((row) => row.turnId),
      ).toEqual([turn.turn_id, turn.turn_id]);
      expect(
        engaged
          .filter((row) => row.ts === "100.000300" || row.ts === "100.000400")
          .map((row) => row.kind)
          .sort(),
      ).toEqual(["mention", "reply"]);
      await answerOnce(fixture, turn);
    });

    test("a released mention deleted before the answer is sent voids the answer, as the turn holds it among its sources, and a try again holds them too (94S-2536)", async () => {
      const fixture = await releasedTogether();
      const turn = await leased();
      const sourcesOf = async () =>
        (
          await db
            .select({ sources: schema.conversationTurns.sources })
            .from(schema.conversationTurns)
            .where(eq(schema.conversationTurns.agentId, fixture.agentId))
            .orderBy(schema.conversationTurns.createdAt)
        ).map((row) => JSON.stringify(row.sources));
      const [, held] = await sourcesOf();
      expect(held).toContain("100.000400");
      expect(held).toContain("100.000500");
      // A try that ends with text and no decision is tried again.
      await report(turn, { outcome: "completed", text: "hm" });
      expect(await endings()).toMatchObject({ retried: 1 });
      const again = await sourcesOf();
      expect(again).toHaveLength(3);
      expect(again[2]).toBe(held);
      const retry = await leased();
      const call = await callOn(retry);
      expect(call.outcome).toBe("ok");
      await call.settle();
      const body = "For the build: it is green. For the docs: they are fixed.";
      expect(await decide(retry, body)).toMatchObject({ outcome: "recorded" });
      await schema.createPostgresSlackSourceMarkStore(db).markDeleted({
        workspaceId: fixture.workspaceId,
        teamId: TEAM,
        channelId: CHANNEL,
        ts: "100.000400",
        at: new Date(),
      });
      await report(retry, {
        outcome: "completed",
        text: body,
        decision: { tool: "reply", body, reason: "asked" },
      });
      await endingsPastWait();
      slack.messages.length = 0;
      await sendOutbox();
      expect(
        postsIn("100.000100").filter((post) => post.text.includes(body)),
      ).toEqual([]);
      expect(
        (await conversationRepliesOf(fixture)).map((row) => row.status),
      ).toContain("voided_by_delete");
    });

    test("a released mention deleted after it was read, before the turn is written, leaves the first its turn without it, looked at again (94S-2536)", async () => {
      const fixture = await releasedTogether(
        "owner",
        false,
        // The post's one event: no other event of it looks at it again.
        async () => {
          await db.execute(
            sql`DELETE FROM slack_inbound_events WHERE event_type = 'message' AND status = 'received' AND payload -> 'event' ->> 'ts' = '100.000300'`,
          );
        },
        (fixture) =>
          handler(
            {
              followers: async (fence, limit) => {
                const rows = await createPostgresSlackInboundEventStore(
                  db,
                ).followers(fence, limit);
                await schema
                  .createPostgresSlackSourceMarkStore(db)
                  .markDeleted({
                    workspaceId: fixture.workspaceId,
                    teamId: TEAM,
                    channelId: CHANNEL,
                    ts: "100.000400",
                    at: new Date(),
                  });
                return rows;
              },
            },
            logger,
            undefined,
            LIMITS,
            undefined,
            createOutboxSlackNoticeSink(
              schema.createPostgresSlackOutboxStore(db),
            ),
          ),
      );
      for (let look = 0; look < 3; look += 1) {
        await dueNow();
        await drain(outboxHandler().handle);
      }
      expect(await waitingEvents(fixture)).toEqual([]);
      expect(await mentionTurnsOf(fixture)).toHaveLength(2);
      const turn = await leased();
      expect(turn.input.text).toBe(
        slackBatchMessage(
          [
            { slackUserId: PERSON, text: "check the build", role: "request" },
            {
              slackUserId: SECOND,
              text: "the docs moved last week",
              role: "context",
            },
          ],
          "mentions",
        ),
      );
    });

    test("two mentions in a thread whose work never closed are a turn each, not one (94S-2536 Q3)", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await linkSecond(fixture, SECOND, "owner");
      const thread = { thread_ts: "100.000100" };
      await deliver(
        fixture,
        mention("100.000300", {
          ...thread,
          text: `<@${BOT_USER}> check the build`,
        }),
      );
      await deliver(
        fixture,
        mention("100.000400", {
          ...thread,
          user: SECOND,
          text: `<@${BOT_USER}> and the docs`,
        }),
      );
      for (let look = 0; look < 3; look += 1) {
        await dueNow();
        await drain(outboxHandler().handle);
      }
      expect(await waitingEvents(fixture)).toEqual([]);
      expect(await mentionTurnsOf(fixture)).toHaveLength(2);
    });

    test("a released mention by someone who may not ask the agent goes with the first as context, not a request, and gets no refusal of its own (94S-2536 Q2)", async () => {
      const fixture = await releasedTogether("member", false, usedByItsTeam);
      const turn = await leased();
      expect(turn.input.text).toBe(
        slackBatchMessage(
          [
            { slackUserId: PERSON, text: "check the build", role: "request" },
            { slackUserId: SECOND, text: "and the docs", role: "context" },
            {
              slackUserId: SECOND,
              text: "the docs moved last week",
              role: "context",
            },
          ],
          "mentions",
        ),
      );
      await answerOnce(fixture, turn);
    });

    const mentionKindsOf = async (fixture: Fixture) =>
      (
        await db
          .select({ subject: schema.conversationTurns.slackSubject })
          .from(schema.conversationTurns)
          .where(eq(schema.conversationTurns.agentId, fixture.agentId))
          .orderBy(schema.conversationTurns.createdAt)
      ).map((row) => row.subject?.subject.surface?.slack_user_kind);

    test("a released mention and reply by a guest are not taken with the first mention: its turn stays its member's for the workspace's MCP servers, and the guest's posts make none", async () => {
      slack.users.set(SECOND, { isRestricted: true });
      try {
        const fixture = await releasedTogether();
        for (let look = 0; look < 3; look += 1) {
          await dueNow();
          await drain(outboxHandler().handle);
        }
        expect(await mentionTurnsOf(fixture)).toHaveLength(2);
        expect((await leased()).input.text).toBe("check the build");
        expect(await mentionKindsOf(fixture)).toEqual(["member", "member"]);
        expect(await waitingEvents(fixture)).toEqual([]);
      } finally {
        slack.users.delete(SECOND);
      }
    });

    test("a member's reply behind a post that waits is not taken with the first mention either: the turn stops at the first post it may not take", async () => {
      slack.users.set(SECOND, { isRestricted: true });
      try {
        const fixture = await releasedTogether("owner", false, (fixture) =>
          deliver(
            fixture,
            message("100.000550", {
              thread_ts: "100.000100",
              text: "the build log is attached",
            }),
          ).then(() => undefined),
        );
        const turn = await leased();
        expect(turn.input.text).toBe("check the build");
        expect(turn.input.text).not.toContain("the build log is attached");
        expect(await mentionTurnsOf(fixture)).toHaveLength(2);
      } finally {
        slack.users.delete(SECOND);
      }
    });

    test("a turn of mentions taken together is the first mention's author's request, whoever wrote the others", async () => {
      const fixture = await releasedTogether();
      const requesters = (
        await db
          .select({ subject: schema.conversationTurns.slackSubject })
          .from(schema.conversationTurns)
          .where(eq(schema.conversationTurns.agentId, fixture.agentId))
          .orderBy(schema.conversationTurns.createdAt)
      ).map((row) => ({
        slackUserId: row.subject?.slackUserId,
        userId: row.subject?.subject.principal?.id,
      }));
      // The task's own turn, then the one of all three posts.
      expect(requesters).toHaveLength(2);
      expect(requesters[1]?.slackUserId).toBe(PERSON);
      expect(requesters[1]?.userId).toBe(requesters[0]?.userId);
    });

    const toSecond = () =>
      ephemerals().filter((posted) => posted.userId === SECOND);
    const failedEvents = (fixture: Fixture) =>
      db
        .select({ id: slackInboundEvents.id })
        .from(slackInboundEvents)
        .where(
          and(
            eq(slackInboundEvents.agentId, fixture.agentId),
            eq(slackInboundEvents.status, "failed"),
          ),
        );
    // Every post of theirs tried until none waits: a thread's posts go one
    // at a time, each to its last try.
    const tryToTheEnd = async (fixture: Fixture) => {
      for (
        let look = 0;
        look <= 3 * SLACK_INBOUND_MAX_ATTEMPTS &&
        (await waitingEvents(fixture)).length > 0;
        look += 1
      ) {
        await dueNow();
        await drain(outboxHandler().handle);
      }
      expect(await waitingEvents(fixture)).toEqual([]);
    };

    test("a released mention and reply whose author Slack does not tell about are not taken with the first mention: they wait through their fourth try, end failed on the fifth, and their author is told once in the thread", async () => {
      slack.users.set(SECOND, { unread: "user_not_found" });
      try {
        const fixture = await releasedTogether();
        for (let look = 0; look < 3; look += 1) {
          await dueNow();
          await drain(outboxHandler().handle);
        }
        expect(await mentionTurnsOf(fixture)).toHaveLength(2);
        expect((await leased()).input.text).toBe("check the build");
        expect(await mentionKindsOf(fixture)).toEqual(["member", "member"]);
        expect(await waitingEvents(fixture)).toHaveLength(3);
        await sendOutbox();
        expect(toSecond()).toEqual([]);
        await tryToTheEnd(fixture);
        // The mention's two events; the reply behind them is let go once
        // they end.
        expect(await failedEvents(fixture)).toHaveLength(2);
        // Still closed: no turn of theirs.
        expect(await mentionTurnsOf(fixture)).toHaveLength(2);
        await sendOutbox();
        expect(toSecond()).toMatchObject([
          { userId: SECOND, threadTs: "100.000100" },
        ]);
        expect(toSecond()[0]?.text).toContain(
          SLACK_NOTICE_MESSAGES.en.authorUnconfirmed,
        );
        // Another post of theirs in the thread fails the same way, untold.
        await deliver(
          fixture,
          mention("100.000600", {
            thread_ts: "100.000100",
            user: SECOND,
            text: `<@${BOT_USER}> and again`,
          }),
        );
        await drain(outboxHandler().handle);
        await tryToTheEnd(fixture);
        expect(await failedEvents(fixture)).toHaveLength(3);
        await sendOutbox();
        expect(toSecond()).toHaveLength(1);
      } finally {
        slack.users.delete(SECOND);
      }
    });

    test("the line to an author Slack does not tell about goes to the thread when Slack will not show it to them alone", async () => {
      slack.users.set(SECOND, { unread: "user_not_found" });
      try {
        const fixture = await releasedTogether();
        await tryToTheEnd(fixture);
        const before = threadPosts().length;
        slack.failures.set("chat.postEphemeral", "user_not_in_channel");
        try {
          await sendOutbox();
        } finally {
          slack.failures.delete("chat.postEphemeral");
        }
        expect(toSecond()).toEqual([]);
        expect(
          threadPosts()
            .slice(before)
            .filter((post) =>
              post.text?.includes(SLACK_NOTICE_MESSAGES.en.authorUnconfirmed),
            ),
        ).toMatchObject([{ threadTs: "100.000100" }]);
      } finally {
        slack.users.delete(SECOND);
      }
    });

    test("a released mention Slack deleted before the link closed is not taken with the first: its own event ends it (94S-2536)", async () => {
      const fixture = await releasedTogether("owner", false, (fixture) =>
        schema
          .createPostgresSlackSourceMarkStore(db)
          .markDeleted({
            workspaceId: fixture.workspaceId,
            teamId: TEAM,
            channelId: CHANNEL,
            ts: "100.000400",
            at: new Date(),
          })
          .then(() => undefined),
      );
      expect(await waitingEvents(fixture)).toEqual([]);
      const turn = await leased();
      expect(turn.input.text).toBe(
        slackBatchMessage(
          [
            { slackUserId: PERSON, text: "check the build", role: "request" },
            {
              slackUserId: SECOND,
              text: "the docs moved last week",
              role: "context",
            },
          ],
          "mentions",
        ),
      );
      expect(await mentionTurnsOf(fixture)).toHaveLength(2);
    });

    test("released mentions too long for one turn together: the first is its own turn, the second its own after it (94S-2536)", async () => {
      const fixture = await releasedTogether("owner", true);
      // The task's, the first mention's, and the second's with the reply.
      expect(await mentionTurnsOf(fixture)).toHaveLength(3);
      expect(await waitingEvents(fixture)).toEqual([]);
      const first = await leased();
      expect(first.input.text).toBe(LONG_BUILD);
    });

    test("a mention's other event after its own turn took it is not taken again by the next mention (94S-2536)", async () => {
      slack.messages.length = 0;
      const fixture = await agentInSlack("main", { rollout: "on" });
      await linkSecond(fixture, SECOND, "owner");
      const { handle } = outboxHandler();
      const thread = { thread_ts: "100.000100" };
      const docs = `<@${BOT_USER}> and the docs`;
      await deliver(
        fixture,
        mention("100.000400", { ...thread, user: SECOND, text: docs }),
      );
      await drain(handle);
      await deliver(
        fixture,
        mention("100.000500", {
          ...thread,
          text: `<@${BOT_USER}> check the build`,
        }),
      );
      await deliver(
        fixture,
        message("100.000400", { ...thread, user: SECOND, text: docs }),
      );
      await drain(handle);
      expect(await mentionTurnsOf(fixture)).toHaveLength(2);
      expect(await waitingEvents(fixture)).toEqual([]);
      const own = await leased();
      expect(own.input.text).toBe("and the docs");
      expect(await decide(own, "Done.")).toMatchObject({ outcome: "recorded" });
      await report(own, {
        outcome: "completed",
        text: "Done.",
        decision: { tool: "reply", body: "Done.", reason: "asked" },
      });
      const next = await leased();
      expect(next.input.text).toBe("check the build");
    });

    test("VL B: a slow M1 call holding the topic's one place while two mentions are let go: they wait for the place and each is answered once (94S-2536)", async () => {
      const fixture = await releasedTogether();
      let turn = await leased();
      expect(turn.input.text).toBe(RELEASED_TEXT);
      // The M1 call of 25 seconds, as on VL's stack, holds the topic.
      const letGo = await holdPlaces(turn);
      // Handed out before the call began, so its own call is refused once.
      expect(await callOn(turn)).toMatchObject({
        outcome: "concurrency_limited",
      });
      await report(turn, { outcome: "failed", reason: "runtime_failed" });
      expect(
        await endings(new Date(Date.now() + MENTION_TURN_PLACE_RETRY_MS + 1)),
      ).toMatchObject({ retried: 1, gaveUp: 0 });
      // The next try waits in the queue for those 25 seconds: no runtime
      // is handed it, and nothing more is written.
      for (
        let waited = MENTION_TURN_PLACE_RETRY_MS;
        waited < 25_000;
        waited += MENTION_TURN_PLACE_RETRY_MS
      ) {
        const at = new Date(Date.now() + waited);
        expect(
          await queue().lease({
            runtimeId: RUNTIME,
            now: at,
            leaseMs: CONVERSATION_TURN_LEASE_MS,
          }),
        ).toBeNull();
        expect(await endings(at)).toMatchObject({ retried: 0, gaveUp: 0 });
      }
      await letGo();
      turn = await leased();
      expect(turn.input.text).toBe(RELEASED_TEXT);
      // The task's turn, the slow call's, and the two tries: the one
      // refused, the one answered.
      await answerOnce(fixture, turn, 4);
      expect((await triesOf(fixture)).at(-1)?.attempt).toBe(2);
    });

    test("a try a model of unknown price refused says so, and never that a raised limit lifts it", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      const turn = await leased();
      await db
        .update(schema.conversationTurnPermits)
        .set({ refusal: "budget", refusedBy: "unknown_price_tokens" })
        .where(eq(schema.conversationTurnPermits.turnId, turn.turn_id));
      await report(turn, { outcome: "failed", reason: "runtime_failed" });
      expect(await endings()).toMatchObject({ budgetRefused: 1, retried: 0 });
      await endingsPastWait();
      expect(await mentionTurnsOf(fixture)).toHaveLength(1);
      slack.messages.length = 0;
      await sendOutbox();
      const texts = postsIn("100.000100").map((post) => post.text);
      expect(texts).toEqual([
        await datedLine(SLACK_NOTICE_MESSAGES.en.unknownPriceTokens),
      ]);
      expect(texts[0]).not.toContain("raises the limit");
      expect(statusesOf("100.000100")).toEqual(["processing", "active"]);
    });

    // The agent's line naming both, as each language says it.
    const AGENT_LIMIT_AND_UNKNOWN_PRICE = {
      ko: "에이전트의 이번 달 예산 한도에 닿았고, 단가를 모르는 모델이거나 이번 달 이 예산에 비용을 셀 수 없는 호출이 있어 모델을 부르지 않았어요. 예산 한도와 뒤의 경우는 다음 달 1일(UTC)에 풀리고, 예산 한도는 그 전에 워크스페이스 오너가 올릴 수 있어요. 단가를 모르는 모델이면 단가를 아는 모델로 바꾸거나 워크스페이스 오너에게 문의해 주세요",
      ja: "エージェントの今月の予算上限に達し、さらに単価が分からないモデルか、今月この予算に費用を数えられない呼び出しがあったため、モデルを呼び出しませんでした。予算上限と後者は来月1日（UTC）に解除され、予算上限はそれより前にワークスペースオーナーが上げられます。単価が分からないモデルなら、単価が分かるモデルに替えるか、ワークスペースオーナーに問い合わせてください",
      en: "The agent's monthly budget limit was reached, and either the model has no known price or this budget had a call this month whose cost could not be counted, so the model was not called. The budget limit and the second case lift on the 1st of next month (UTC); a workspace owner can raise the budget limit sooner. If the model has no known price, switch to one with a known price or ask a workspace owner",
    } as const;

    // The card's language, else, the card following the user, the
    // requester's Werft language, else English (PM, 94S-2681).
    for (const [language, requester, locale] of [
      ["ko", "en", "ko"],
      ["ja", "ko", "ja"],
      [null, "ja", "ja"],
      [null, null, "en"],
    ] as const) {
      test(`a try its account's limit and a model of unknown price both refused names both, in the card's language ${language}, else the requester's ${requester} (${locale})`, async () => {
        const fixture = await agentInSlack("main", {
          rollout: "on",
          ...(language === null ? {} : { language }),
        });
        await db.update(users).set({ locale: requester });
        await deliver(fixture, mention("100.000100"));
        await drain(handler().handle);
        const turn = await leased();
        await db
          .update(schema.conversationTurnPermits)
          .set({
            refusal: "budget",
            refusedBy: "budget",
            unknownPriceToo: true,
          })
          .where(eq(schema.conversationTurnPermits.turnId, turn.turn_id));
        await report(turn, { outcome: "failed", reason: "runtime_failed" });
        expect(await endings()).toMatchObject({ budgetRefused: 1, retried: 0 });
        await endingsPastWait();
        slack.messages.length = 0;
        await sendOutbox();
        const texts = postsIn("100.000100").map((post) => post.text);
        expect(texts).toHaveLength(1);
        expect(
          texts[0]?.startsWith(
            await datedLine(AGENT_LIMIT_AND_UNKNOWN_PRICE[locale]),
          ),
        ).toBe(true);
      });
    }

    test("a try that left a Slack row is not tried again: the failure line at once, the thread active", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      const turn = await leased();
      await report(turn, { outcome: "failed", reason: "runtime_failed" });
      // Something of the try is on its way to Slack: trying it again could
      // say or do it twice.
      const [app] = await db
        .select({ id: schema.slackApps.id, appId: schema.slackApps.appId })
        .from(schema.slackApps)
        .where(eq(schema.slackApps.agentId, fixture.agentId));
      const [installation] = await db
        .select({ id: schema.slackInstallations.id })
        .from(schema.slackInstallations)
        .where(eq(schema.slackInstallations.appId, app?.appId ?? ""));
      if (app === undefined || installation === undefined) {
        throw new Error("no Slack app");
      }
      await schema.createPostgresSlackOutboxStore(db).enqueue({
        workspaceId: fixture.workspaceId,
        agentId: fixture.agentId,
        appId: app.id,
        installationId: installation.id,
        kind: "conversation_reply",
        channelId: CHANNEL,
        threadTs: "100.000100",
        surfaceUserId: null,
        sessionLinkId: null,
        sessionId: null,
        body: { text: "partly said" },
        dedupeKey: `went-out:${turn.turn_id}`,
        sources: null,
        conversationTurnId: turn.turn_id,
      });
      expect(await endings()).toMatchObject({ gaveUp: 1, retried: 0 });
      await endingsPastWait();
      expect(await mentionTurnsOf(fixture)).toHaveLength(1);
      slack.messages.length = 0;
      await sendOutbox();
      expect(postsIn("100.000100").map((post) => post.text)).toEqual([
        answerLine("partly said"),
        line(SLACK_NOTICE_MESSAGES.en.mentionFailed),
      ]);
      expect(statusesOf("100.000100")).toEqual(["processing", "active"]);
    });

    test("a try whose call is still out waits for its report, and past the wait ends on the failure line", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      const turn = await leased();
      expect((await callOn(turn)).outcome).toBe("ok");
      await report(turn, { outcome: "failed", reason: "time_limit" });
      // A try again now would be refused beside it: the topic takes one call.
      expect(await endings()).toMatchObject({ retried: 0, gaveUp: 0 });
      expect(statusesOf("100.000100")).toEqual(["processing"]);
      expect(
        await endings(
          new Date(Date.now() + MENTION_TURN_CALL_SETTLE_WAIT_MS + 1),
        ),
      ).toMatchObject({ retried: 0, gaveUp: 1 });
      expect(await mentionTurnsOf(fixture)).toHaveLength(1);
      slack.messages.length = 0;
      await sendOutbox();
      expect(postsIn("100.000100").map((post) => post.text)).toEqual([
        line(SLACK_NOTICE_MESSAGES.en.mentionFailed),
      ]);
      expect(statusesOf("100.000100")).toEqual(["processing", "active"]);
    });

    test("a try whose call reports within the wait is tried again", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      const turn = await leased();
      const call = await callOn(turn);
      await report(turn, { outcome: "failed", reason: "runtime_failed" });
      expect(await endings()).toMatchObject({ retried: 0, gaveUp: 0 });
      await call.settle();
      expect(await endings()).toMatchObject({ retried: 1 });
      expect((await callOn(await leased())).outcome).toBe("ok");
    });

    // How the lease of a runtime that died ends; each answers when.
    const diedUnderACall: [
      string,
      (turn: Awaited<ReturnType<typeof leased>>) => Promise<Date>,
    ][] = [
      [
        "its beats stopped",
        async (turn) => {
          const beatAt = new Date();
          expect(
            await queue().beat({
              runtimeId: RUNTIME,
              leases: [
                {
                  turnId: turn.turn_id,
                  leaseId: conversationTurnLeaseIdSchema.parse(turn.lease_id),
                },
              ],
              now: beatAt,
              beatLeaseMs: CONVERSATION_TURN_BEAT_LEASE_MS,
            }),
          ).toEqual({ lost: [], expired: [] });
          return new Date(beatAt.getTime() + CONVERSATION_TURN_BEAT_LEASE_MS);
        },
      ],
      [
        "a new runtime's first poll ended it",
        async () => {
          const endedAt = new Date();
          expect(
            await queue().endHeldByOthers({
              runtimeId: conversationRuntimeIdSchema.parse(randomUUID()),
              now: endedAt,
            }),
          ).toEqual([RUNTIME]);
          return endedAt;
        },
      ],
    ];
    for (const [how, dies] of diedUnderACall) {
      test(`a runtime that dies with its try's model call out, when ${how}: the try is tried again ten seconds after its lease ended, not waiting for the call and with no failure line, and the next try answers whatever the model reports late`, async () => {
        const fixture = await agentInSlack("main", { rollout: "on" });
        await deliver(fixture, mention("100.000100"));
        await drain(handler().handle);
        const dead = await leased();
        const call = await callOn(dead);
        expect(call.outcome).toBe("ok");

        const endedAt = await dies(dead);
        const gap = MENTION_TURN_OUTSIDE_RETRY.retryGaps[0];
        const past = (ms: number) => new Date(endedAt.getTime() + ms);
        expect(await endings(endedAt)).toMatchObject({ retried: 0, gaveUp: 0 });
        expect(await endings(past(gap - 1))).toMatchObject({
          retried: 0,
          gaveUp: 0,
        });
        // The call left flight with the lease: no wait for its report.
        expect(await endings(past(gap))).toMatchObject({
          retried: 1,
          gaveUp: 0,
        });
        await toldMeanwhile(
          "100.000100",
          line(SLACK_NOTICE_MESSAGES.en.mentionRetrying),
        );

        const next = await leased();
        expect(next.turn_id).not.toBe(dead.turn_id);
        const nextCall = await callOn(next);
        expect(nextCall.outcome).toBe("ok");
        // The model's answer to the dead try's call, after all of it.
        expect((await call.settle()).outcome).toBe("settled");
        await nextCall.settle();
        expect(await decide(next, "Here it is.")).toMatchObject({
          outcome: "recorded",
        });
        await report(next, {
          outcome: "completed",
          text: "Here it is.",
          decision: { tool: "reply", body: "Here it is.", reason: "asked" },
        });
        expect(
          await endings(past(gap + MENTION_TURN_CALL_SETTLE_WAIT_MS + 1)),
        ).toMatchObject({ retried: 0, gaveUp: 0 });

        expect((await triesOf(fixture)).map((row) => row.attempt)).toEqual([
          1, 2,
        ]);
        expect(
          (await mentionTurnsOf(fixture)).map((turn) => turn.state),
        ).toEqual(["no_decision", "decided"]);
        await sendOutbox();
        const posts = postsIn("100.000100").map((post) => post.text);
        expect(posts).toHaveLength(2);
        expect(posts[0]).toBe(line(SLACK_NOTICE_MESSAGES.en.mentionRetrying));
        expect(posts[1]).toContain("Here it is.");
        expect(upIn("100.000100")).toEqual(posts.slice(1));
        expect(statusesOf("100.000100")).toEqual(["processing", "active"]);
      });
    }

    test("a try whose engine failed with its model call still out waits for the call's report, and past the wait is tried again with no failure line: what the model and the failed try say late goes nowhere, and the call's report is cost alone, once", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      const failed = await leased();
      const call = await callOn(failed);
      expect(call.outcome).toBe("ok");
      await report(failed, { outcome: "failed", reason: "engine_failed" });
      const [ended] = await db
        .select({ at: schema.conversationTurnQueue.endedAt })
        .from(schema.conversationTurnQueue)
        .where(eq(schema.conversationTurnQueue.turnId, failed.turn_id));
      const endedAt = ended?.at;
      if (!endedAt) throw new Error("the try has not ended");
      const past = (ms: number) => new Date(endedAt.getTime() + ms);
      // The failed try's call, and the agent's account it is charged to.
      const charged = async () => {
        const { rows } = (await db.execute(sql`
          SELECT c.state AS call, r.state AS reservation,
            a.spent_cost_usd::float8 AS spent,
            a.reserved_cost_usd::float8 AS held
          FROM conversation_calls c
          JOIN budget_reservations r ON r.call_id = c.id::text
          JOIN budget_accounts a ON a.id = r.account_id
          WHERE c.conversation_turn_id = ${failed.turn_id}::uuid`)) as {
          rows: {
            call: string;
            reservation: string;
            spent: number;
            held: number;
          }[];
        };
        const [row] = rows;
        if (row === undefined || rows.length > 1) {
          throw new Error(`the try has ${rows.length} calls charged`);
        }
        return row;
      };
      const out = await charged();
      expect(out).toMatchObject({
        call: "in_flight",
        reservation: "reserved",
        spent: 0,
      });
      expect(out.held).toBeGreaterThan(0);

      // The engine's own gap is over, and the call may still be running.
      for (const ms of [
        MENTION_TURN_OUTSIDE_RETRY.retryGaps[0],
        MENTION_TURN_CALL_SETTLE_WAIT_MS - 1,
      ]) {
        expect(await endings(past(ms))).toMatchObject({
          retried: 0,
          gaveUp: 0,
        });
      }
      expect(await charged()).toEqual(out);
      expect(
        await endings(past(MENTION_TURN_CALL_SETTLE_WAIT_MS)),
      ).toMatchObject({ retried: 1, gaveUp: 0 });
      await toldMeanwhile(
        "100.000100",
        line(SLACK_NOTICE_MESSAGES.en.mentionRetrying),
      );
      // Out of flight, what it reserved still held.
      expect(await charged()).toEqual({ ...out, call: "timed_out" });

      const next = await leased();
      expect(next.turn_id).not.toBe(failed.turn_id);
      const nextCall = await callOn(next);
      expect(nextCall.outcome).toBe("ok");
      await nextCall.settle();
      expect((await call.settle()).outcome).toBe("settled");
      const settled = await charged();
      expect(settled).toMatchObject({
        call: "settled",
        reservation: "settled",
        held: 0,
      });
      expect(settled.spent).toBeCloseTo(0.002, 9);
      expect((await call.settle()).outcome).toBe("already_settled");
      expect(await charged()).toEqual(settled);

      expect((await decide(failed, "Too late.")).outcome).not.toBe("recorded");
      expect(await decide(next, "Here it is.")).toMatchObject({
        outcome: "recorded",
      });
      await report(next, {
        outcome: "completed",
        text: "Here it is.",
        decision: { tool: "reply", body: "Here it is.", reason: "asked" },
      });
      expect(
        await endings(past(2 * MENTION_TURN_CALL_SETTLE_WAIT_MS + 1)),
      ).toMatchObject({ retried: 0, gaveUp: 0 });

      expect((await triesOf(fixture)).map((row) => row.attempt)).toEqual([
        1, 2,
      ]);
      await sendOutbox();
      const posts = postsIn("100.000100").map((post) => post.text);
      expect(posts).toHaveLength(2);
      expect(posts[0]).toBe(line(SLACK_NOTICE_MESSAGES.en.mentionRetrying));
      expect(posts[1]).toContain("Here it is.");
      expect(upIn("100.000100")).toEqual(posts.slice(1));
      expect(statusesOf("100.000100")).toEqual(["processing", "active"]);
    });

    test("two passes at once write one next try and one retry line", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      await report(await leased(), {
        outcome: "failed",
        reason: "runtime_failed",
      });
      await Promise.all([endings(), endings()]);
      await endings();
      expect((await triesOf(fixture)).map((row) => row.attempt)).toEqual([
        1, 2,
      ]);
      slack.messages.length = 0;
      await sendOutbox();
      expect(postsIn("100.000100").map((post) => post.text)).toEqual([
        line(SLACK_NOTICE_MESSAGES.en.mentionRetrying),
      ]);
      expect(statusesOf("100.000100")).toEqual(["processing"]);
    });

    test("a try an emergency stop ended is not tried again and says nothing, the thread active", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      const turn = await leased();
      // As the channel's stop ends it: the turn without a decision, its queue
      // row ended on the stop.
      await db.execute(sql`
        UPDATE conversation_turns SET state = 'no_decision',
          ended_at = clock_timestamp()
        WHERE id = ${turn.turn_id}::uuid`);
      await db.execute(sql`
        UPDATE conversation_turn_queue SET state = 'ended',
          outcome = ${JSON.stringify({ outcome: "failed", reason: "emergency_stopped" })}::jsonb,
          ended_at = clock_timestamp(), turn_nonce = NULL, turn_ciphertext = NULL
        WHERE turn_id = ${turn.turn_id}::uuid`);
      expect(await endings()).toMatchObject({
        retried: 0,
        gaveUp: 0,
        budgetRefused: 0,
      });
      await endingsPastWait();
      expect(await mentionTurnsOf(fixture)).toHaveLength(1);
      slack.messages.length = 0;
      await sendOutbox();
      expect(postsIn("100.000100")).toEqual([]);
      expect(statusesOf("100.000100")).toEqual(["processing", "active"]);
    });

    test("a call that reports past the wait counts as one still out, whichever pass reads it", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      const turn = await leased();
      const call = await callOn(turn);
      await report(turn, { outcome: "failed", reason: "runtime_failed" });
      expect(await endings()).toMatchObject({ retried: 0, gaveUp: 0 });
      await call.settle();
      // Its report came 31 s after the try ended: a pass that reads it only
      // now ends on the failure line, as one that read it out would have.
      await db.execute(sql`
        UPDATE conversation_calls c
        SET ended_at = q.ended_at + interval '31 seconds'
        FROM conversation_turn_queue q
        WHERE q.turn_id = c.conversation_turn_id
          AND c.conversation_turn_id = ${turn.turn_id}::uuid`);
      expect(await endings()).toMatchObject({ retried: 0, gaveUp: 1 });
      expect(await mentionTurnsOf(fixture)).toHaveLength(1);
      slack.messages.length = 0;
      await sendOutbox();
      expect(postsIn("100.000100").map((post) => post.text)).toEqual([
        line(SLACK_NOTICE_MESSAGES.en.mentionFailed),
      ]);
    });

    test("a try whose kept input is gone ends on the failure line alone, with no retry line", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      const turn = await leased();
      await report(turn, { outcome: "failed", reason: "runtime_failed" });
      // As the sweep lets it go at its deadline.
      await db.execute(sql`
        UPDATE conversation_turn_queue
        SET turn_nonce = NULL, turn_ciphertext = NULL, input_kept_until = NULL
        WHERE turn_id = ${turn.turn_id}::uuid`);
      expect(await endings()).toMatchObject({ retried: 0, gaveUp: 1 });
      expect(await mentionTurnsOf(fixture)).toHaveLength(1);
      slack.messages.length = 0;
      await sendOutbox();
      expect(postsIn("100.000100").map((post) => post.text)).toEqual([
        line(SLACK_NOTICE_MESSAGES.en.mentionFailed),
      ]);
      expect(statusesOf("100.000100")).toEqual(["processing", "active"]);
    });

    test("a pass that read the mention before another wrote the next try ends on that try, with no failure line", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      const turn = await leased();
      await report(turn, { outcome: "failed", reason: "runtime_failed" });
      // Pass A writes the next try and lets the input go between pass B's
      // read of the mention and what B reads after it.
      let other: Promise<unknown> | undefined;
      const paused = new Proxy(db, {
        get(target, name, receiver) {
          if (name !== "execute") return Reflect.get(target, name, receiver);
          return async (query: Parameters<typeof db.execute>[0]) => {
            const rows = await target.execute(query);
            const chunks = (query as { queryChunks?: { value?: unknown }[] })
              .queryChunks;
            const text = (chunks ?? [])
              .map((chunk) =>
                Array.isArray(chunk.value) ? chunk.value.join("") : "",
              )
              .join("");
            if (
              other === undefined &&
              text.includes("q.input_id, q.attempt, e.team_id")
            ) {
              other = endings();
              await other;
            }
            return rows;
          };
        },
      });
      const b = await endings(undefined, 60_000, undefined, paused);
      expect(other).toBeDefined();
      expect(await other).toMatchObject({ retried: 1, gaveUp: 0 });
      // B finds the mention moved: the try is the other pass's, said once.
      expect(b).toMatchObject({ gaveUp: 0 });
      expect(await mentionTurnsOf(fixture)).toHaveLength(2);
      slack.messages.length = 0;
      await sendOutbox();
      expect(postsIn("100.000100").map((post) => post.text)).toEqual([
        line(SLACK_NOTICE_MESSAGES.en.mentionRetrying),
      ]);
    });

    test("a retry line that cannot be written leaves the next try queued", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      const turn = await leased();
      await report(turn, { outcome: "failed", reason: "runtime_failed" });
      await db.execute(sql`
        CREATE FUNCTION refuse_retry_line() RETURNS trigger AS $$
        BEGIN
          IF NEW.dedupe_key LIKE 'mention_retry_notice:%' THEN
            RAISE EXCEPTION 'retry line refused';
          END IF;
          RETURN NEW;
        END $$ LANGUAGE plpgsql`);
      await db.execute(sql`
        CREATE TRIGGER refuse_retry_line BEFORE INSERT ON slack_outbox
        FOR EACH ROW EXECUTE FUNCTION refuse_retry_line()`);
      try {
        expect(await endings()).toMatchObject({ retried: 1, gaveUp: 0 });
      } finally {
        await db.execute(sql`DROP TRIGGER refuse_retry_line ON slack_outbox`);
        await db.execute(sql`DROP FUNCTION refuse_retry_line()`);
      }
      const next = await leased();
      expect(next.turn_id).not.toBe(turn.turn_id);
      expect(await mentionTurnsOf(fixture)).toHaveLength(2);
    });

    test("a try an emergency stop ended before it was queued is not queued, and nothing follows it", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      const {
        lease_id: _lease,
        lease_expires_at: _expires,
        ...turn
      } = await leased();
      // As if the stop came between its permit and its queue row.
      await db.execute(sql`
        DELETE FROM conversation_turn_queue WHERE turn_id = ${turn.turn_id}::uuid`);
      await db.execute(sql`
        UPDATE conversation_turns SET state = 'no_decision',
          ended_at = clock_timestamp()
        WHERE id = ${turn.turn_id}::uuid`);
      expect(
        await queue().enqueue(turn, {
          inputId: turn.input.id as ConversationInputId,
          attempt: 1,
          priorityClass: "called" as const,
          requester: { kind: "user" as const, id: "U0QUEUE" },
          takeBy: new Date(Date.now() + 60_000),
        }),
      ).toBe("ended");
      expect(await queue().outcome(turn.turn_id, new Date())).toBeNull();
      expect(await endings(new Date(Date.now() + 10 * 60_000))).toMatchObject({
        retried: 0,
        gaveUp: 0,
        budgetRefused: 0,
      });
      expect(await mentionTurnsOf(fixture)).toHaveLength(1);
      slack.messages.length = 0;
      await sendOutbox();
      expect(postsIn("100.000100")).toEqual([]);
    });

    test("a try its runtime reported before an emergency stop is not tried again once the channel is on", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      await report(await leased(), {
        outcome: "failed",
        reason: "runtime_failed",
      });
      // Stopped before a pass ends the turn, then turned on again.
      const stopped = await createPostgresSurfaceBindingStore(db).emergencyStop(
        {
          principal: fixture.owner,
          workspaceId: fixture.workspaceId,
          agentId: fixture.agentId,
          bindingId: fixture.bindingId,
          reason: "test",
        },
      );
      expect(stopped.outcome).toBe("stopped");
      await db.execute(sql`
        UPDATE surface_bindings SET emergency_stopped_at = NULL,
          emergency_stopped_by = NULL, emergency_stop_reason = NULL
        WHERE id = ${fixture.bindingId}::uuid`);
      expect(await endings()).toMatchObject({ retried: 0, gaveUp: 0 });
      await endingsPastWait();
      expect(await mentionTurnsOf(fixture)).toHaveLength(1);
      slack.messages.length = 0;
      await sendOutbox();
      expect(postsIn("100.000100")).toEqual([]);
    });

    test("a try whose agent's rollout went off is not tried again and says nothing, the thread active", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      await report(await leased(), {
        outcome: "failed",
        reason: "runtime_failed",
      });
      await db.execute(sql`
        UPDATE agents SET conversation_rollout = 'off'
        WHERE id = ${fixture.agentId}::uuid`);
      expect(await endings()).toMatchObject({ retried: 0, gaveUp: 0 });
      await endingsPastWait();
      expect(await mentionTurnsOf(fixture)).toHaveLength(1);
      slack.messages.length = 0;
      await sendOutbox();
      expect(postsIn("100.000100")).toEqual([]);
      expect(statusesOf("100.000100")).toEqual(["processing", "active"]);
    });

    test("a try an emergency stop ended after a pass read its end says nothing once the channel is on", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      const turn = await leased();
      await report(turn, { outcome: "failed", reason: "runtime_failed" });
      // The stop lands (and the channel goes on again) after the pass read
      // the try's end and before it reads the try: as the stop leaves it.
      let stopped = false;
      const late = new Proxy(db, {
        get(target, name, receiver) {
          if (name !== "execute") return Reflect.get(target, name, receiver);
          return async (query: Parameters<typeof db.execute>[0]) => {
            const chunks = (query as { queryChunks?: { value?: unknown }[] })
              .queryChunks;
            const text = (chunks ?? [])
              .map((chunk) =>
                Array.isArray(chunk.value) ? chunk.value.join("") : "",
              )
              .join("");
            if (!stopped && text.includes("AS went_out")) {
              stopped = true;
              await target.execute(sql`
                UPDATE conversation_turn_queue
                SET outcome = ${JSON.stringify({ outcome: "failed", reason: "emergency_stopped" })}::jsonb,
                  turn_nonce = NULL, turn_ciphertext = NULL, input_kept_until = NULL
                WHERE turn_id = ${turn.turn_id}::uuid`);
            }
            return target.execute(query);
          };
        },
      });
      expect(await endings(undefined, 60_000, undefined, late)).toMatchObject({
        retried: 0,
        gaveUp: 0,
      });
      expect(stopped).toBe(true);
      expect(await mentionTurnsOf(fixture)).toHaveLength(1);
      slack.messages.length = 0;
      await sendOutbox();
      expect(postsIn("100.000100")).toEqual([]);
    });

    test("a try waiting out its delay when the channel is stopped is not tried again once it is on", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      await report(await leased(), {
        outcome: "failed",
        reason: "runtime_failed",
      });
      expect(await endings()).toMatchObject({ retried: 1 });
      await sendOutbox();
      await report(await leased(), {
        outcome: "failed",
        reason: "runtime_failed",
      });
      // The second try waits 10 s for the third.
      expect(await endings()).toMatchObject({ retried: 0, gaveUp: 0 });
      const stopped = await createPostgresSurfaceBindingStore(db).emergencyStop(
        {
          principal: fixture.owner,
          workspaceId: fixture.workspaceId,
          agentId: fixture.agentId,
          bindingId: fixture.bindingId,
          reason: "test",
        },
      );
      // The waiting try counts among the turns the stop ended.
      expect(stopped).toMatchObject({
        outcome: "stopped",
        stopped: { turns: 1 },
      });
      await db.execute(sql`
        UPDATE surface_bindings SET emergency_stopped_at = NULL,
          emergency_stopped_by = NULL, emergency_stop_reason = NULL
        WHERE id = ${fixture.bindingId}::uuid`);
      await endingsPastWait();
      expect((await triesOf(fixture)).map((row) => row.attempt)).toEqual([
        1, 2,
      ]);
      slack.messages.length = 0;
      await sendOutbox();
      expect(postsIn("100.000100")).toEqual([]);
    });

    test("a failure line not written before a stop says nothing once the channel is on", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      for (let tried = 1; tried < MENTION_TURN_ATTEMPTS; tried += 1) {
        await report(await leased(), {
          outcome: "failed",
          reason: "runtime_failed",
        });
        await endingsPastWait();
      }
      await sendOutbox();
      await report(await leased(), {
        outcome: "failed",
        reason: "runtime_failed",
      });
      await db.execute(sql`
        CREATE FUNCTION refuse_last_line() RETURNS trigger AS $$
        BEGIN
          IF NEW.dedupe_key LIKE 'conversation_reply:%' THEN
            RAISE EXCEPTION 'last line refused';
          END IF;
          RETURN NEW;
        END $$ LANGUAGE plpgsql`);
      await db.execute(sql`
        CREATE TRIGGER refuse_last_line BEFORE INSERT ON slack_outbox
        FOR EACH ROW EXECUTE FUNCTION refuse_last_line()`);
      try {
        expect(await endings()).toMatchObject({ gaveUp: 0 });
      } finally {
        await db.execute(sql`DROP TRIGGER refuse_last_line ON slack_outbox`);
        await db.execute(sql`DROP FUNCTION refuse_last_line()`);
      }
      const stopped = await createPostgresSurfaceBindingStore(db).emergencyStop(
        {
          principal: fixture.owner,
          workspaceId: fixture.workspaceId,
          agentId: fixture.agentId,
          bindingId: fixture.bindingId,
          reason: "test",
        },
      );
      expect(stopped.outcome).toBe("stopped");
      await db.execute(sql`
        UPDATE surface_bindings SET emergency_stopped_at = NULL,
          emergency_stopped_by = NULL, emergency_stop_reason = NULL
        WHERE id = ${fixture.bindingId}::uuid`);
      expect(await endings()).toMatchObject({ gaveUp: 0 });
      slack.messages.length = 0;
      await sendOutbox();
      expect(postsIn("100.000100")).toEqual([]);
    });

    test("an account's line written before its input could not go or be kept unanswered is counted", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      const turn = await leased();
      await db
        .update(schema.conversationTurnPermits)
        .set({ refusal: "budget" })
        .where(eq(schema.conversationTurnPermits.turnId, turn.turn_id));
      await report(turn, { outcome: "failed", reason: "runtime_failed" });
      await db.execute(sql`
        CREATE FUNCTION refuse_let_go() RETURNS trigger AS $$
        BEGIN
          IF (OLD.turn_ciphertext IS NOT NULL AND NEW.turn_ciphertext IS NULL)
            OR (OLD.input_unanswered_at IS NULL
              AND NEW.input_unanswered_at IS NOT NULL) THEN
            RAISE EXCEPTION 'let go refused';
          END IF;
          RETURN NEW;
        END $$ LANGUAGE plpgsql`);
      await db.execute(sql`
        CREATE TRIGGER refuse_let_go BEFORE UPDATE ON conversation_turn_queue
        FOR EACH ROW EXECUTE FUNCTION refuse_let_go()`);
      try {
        expect(await endings()).toMatchObject({ budgetRefused: 1 });
      } finally {
        await db.execute(
          sql`DROP TRIGGER refuse_let_go ON conversation_turn_queue`,
        );
        await db.execute(sql`DROP FUNCTION refuse_let_go()`);
      }
    });

    test("a stop of the same channel id in another Slack team leaves the failure line", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      for (let tried = 1; tried < MENTION_TURN_ATTEMPTS; tried += 1) {
        await report(await leased(), {
          outcome: "failed",
          reason: "runtime_failed",
        });
        await endingsPastWait();
      }
      await sendOutbox();
      await report(await leased(), {
        outcome: "failed",
        reason: "runtime_failed",
      });
      // Its line not written on the first pass: the try has ended.
      await db.execute(sql`
        CREATE FUNCTION refuse_last_line() RETURNS trigger AS $$
        BEGIN
          IF NEW.dedupe_key LIKE 'conversation_reply:%' THEN
            RAISE EXCEPTION 'last line refused';
          END IF;
          RETURN NEW;
        END $$ LANGUAGE plpgsql`);
      await db.execute(sql`
        CREATE TRIGGER refuse_last_line BEFORE INSERT ON slack_outbox
        FOR EACH ROW EXECUTE FUNCTION refuse_last_line()`);
      try {
        expect(await endings()).toMatchObject({ gaveUp: 0 });
      } finally {
        await db.execute(sql`DROP TRIGGER refuse_last_line ON slack_outbox`);
        await db.execute(sql`DROP FUNCTION refuse_last_line()`);
      }
      // The agent's install in another team, whose channel of the same id
      // was stopped after this try ended.
      const {
        rows: [mine],
      } = (await db.execute(sql`
          SELECT installation_id::text, slack_app_id::text, channel_id FROM slack_outbox
          WHERE agent_id = ${fixture.agentId}::uuid AND kind = 'conversation_reply'
          LIMIT 1`)) as unknown as {
        rows: {
          installation_id: string;
          slack_app_id: string;
          channel_id: string;
        }[];
      };
      const other = randomUUID();
      await db.execute(sql`
        INSERT INTO slack_installations
        SELECT (jsonb_populate_record(i, jsonb_build_object('id', ${other}::text,
          'team_id', 'T-ELSEWHERE'))).*
        FROM slack_installations i WHERE i.id = ${mine?.installation_id}::uuid`);
      await db.execute(sql`
        INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
          installation_id, kind, channel_id, thread_ts, body, dedupe_key)
        VALUES (${randomUUID()}::uuid, ${fixture.workspaceId}::uuid,
          ${fixture.agentId}::uuid, ${mine?.slack_app_id}::uuid, ${other}::uuid,
          'emergency_stop_notice', ${mine?.channel_id}, '', '{"text":"x"}'::jsonb,
          ${`emergency-stop:${randomUUID()}`})`);
      expect(await endings()).toMatchObject({ gaveUp: 1 });
    });

    test("a next try queued before its thread claim could not go is counted", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      await report(await leased(), {
        outcome: "failed",
        reason: "runtime_failed",
      });
      await db.execute(sql`
        CREATE FUNCTION refuse_release() RETURNS trigger AS $$
        BEGIN
          IF OLD.slack_status_claimed_at IS NOT NULL
            AND NEW.slack_status_claimed_at IS NULL
            AND EXISTS (SELECT 1 FROM conversation_turn_queue q
              WHERE q.turn_id = NEW.id AND q.attempt = 2) THEN
            RAISE EXCEPTION 'release refused';
          END IF;
          RETURN NEW;
        END $$ LANGUAGE plpgsql`);
      await db.execute(sql`
        CREATE TRIGGER refuse_release BEFORE UPDATE ON conversation_turns
        FOR EACH ROW EXECUTE FUNCTION refuse_release()`);
      try {
        expect(await endings()).toMatchObject({ retried: 1 });
      } finally {
        await db.execute(
          sql`DROP TRIGGER refuse_release ON conversation_turns`,
        );
        await db.execute(sql`DROP FUNCTION refuse_release()`);
      }
      expect(await mentionTurnsOf(fixture)).toHaveLength(2);
    });

    test("a failure line another pass wrote first is counted once", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      for (let tried = 1; tried < MENTION_TURN_ATTEMPTS; tried += 1) {
        await report(await leased(), {
          outcome: "failed",
          reason: "runtime_failed",
        });
        await endingsPastWait();
      }
      await sendOutbox();
      await report(await leased(), {
        outcome: "failed",
        reason: "runtime_failed",
      });
      let other: Awaited<ReturnType<typeof endings>> | undefined;
      const late = new Proxy(db, {
        get(target, name, receiver) {
          if (name !== "execute") return Reflect.get(target, name, receiver);
          return async (query: Parameters<typeof db.execute>[0]) => {
            const rows = await target.execute(query);
            const chunks = (query as { queryChunks?: { value?: unknown }[] })
              .queryChunks;
            const text = (chunks ?? [])
              .map((chunk) =>
                Array.isArray(chunk.value) ? chunk.value.join("") : "",
              )
              .join("");
            if (other === undefined && text.includes("AS went_out")) {
              other = await endings();
            }
            return rows;
          };
        },
      });
      const mine = await endings(undefined, 60_000, undefined, late);
      expect(other).toMatchObject({ gaveUp: 1 });
      expect(mine).toMatchObject({ gaveUp: 0, retried: 0 });
      slack.messages.length = 0;
      await sendOutbox();
      expect(postsIn("100.000100")).toHaveLength(1);
    });

    test("a try whose mention the next try holds is not counted again by a stop", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      await report(await leased(), {
        outcome: "failed",
        reason: "runtime_failed",
      });
      expect(await endings()).toMatchObject({ retried: 1 });
      // As if the pass had not let the first try's input go yet.
      await db.execute(sql`
        UPDATE conversation_turn_queue
        SET turn_nonce = decode('00', 'hex'), turn_ciphertext = decode('00', 'hex'),
          input_kept_until = now() + interval '1 minute'
        WHERE attempt = 1 AND turn_id IN (SELECT id FROM conversation_turns
          WHERE agent_id = ${fixture.agentId}::uuid)`);
      const stopped = await createPostgresSurfaceBindingStore(db).emergencyStop(
        {
          principal: fixture.owner,
          workspaceId: fixture.workspaceId,
          agentId: fixture.agentId,
          bindingId: fixture.bindingId,
          reason: "test",
        },
      );
      // The second try, queued; the first is already that try's.
      expect(stopped).toMatchObject({
        outcome: "stopped",
        stopped: { turns: 1 },
      });
    });

    test("a rollout turned off after the try was read is not tried again", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      await report(await leased(), {
        outcome: "failed",
        reason: "runtime_failed",
      });
      let turnedOff = false;
      const late = new Proxy(db, {
        get(target, name, receiver) {
          if (name !== "execute") return Reflect.get(target, name, receiver);
          return async (query: Parameters<typeof db.execute>[0]) => {
            const rows = await target.execute(query);
            const chunks = (query as { queryChunks?: { value?: unknown }[] })
              .queryChunks;
            const text = (chunks ?? [])
              .map((chunk) =>
                Array.isArray(chunk.value) ? chunk.value.join("") : "",
              )
              .join("");
            if (
              !turnedOff &&
              text.includes("a.conversation_rollout AS rollout")
            ) {
              turnedOff = true;
              await target.execute(sql`
                UPDATE agents SET conversation_rollout = 'off'
                WHERE id = ${fixture.agentId}::uuid`);
            }
            return rows;
          };
        },
      });
      expect(await endings(undefined, 60_000, undefined, late)).toMatchObject({
        retried: 0,
        gaveUp: 0,
      });
      expect(turnedOff).toBe(true);
      expect(await mentionTurnsOf(fixture)).toHaveLength(1);
      slack.messages.length = 0;
      await sendOutbox();
      expect(postsIn("100.000100")).toEqual([]);
    });

    test("a third try a stop ended after its runtime reported says nothing once the channel is on", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      for (let tried = 1; tried < MENTION_TURN_ATTEMPTS; tried += 1) {
        await report(await leased(), {
          outcome: "failed",
          reason: "runtime_failed",
        });
        await endingsPastWait();
      }
      await sendOutbox();
      await report(await leased(), {
        outcome: "failed",
        reason: "runtime_failed",
      });
      const stopped = await createPostgresSurfaceBindingStore(db).emergencyStop(
        {
          principal: fixture.owner,
          workspaceId: fixture.workspaceId,
          agentId: fixture.agentId,
          bindingId: fixture.bindingId,
          reason: "test",
        },
      );
      expect(stopped.outcome).toBe("stopped");
      await db.execute(sql`
        UPDATE surface_bindings SET emergency_stopped_at = NULL,
          emergency_stopped_by = NULL, emergency_stop_reason = NULL
        WHERE id = ${fixture.bindingId}::uuid`);
      expect(await endings()).toMatchObject({ retried: 0, gaveUp: 0 });
      expect((await triesOf(fixture)).map((row) => row.attempt)).toEqual([
        1, 2, 3,
      ]);
      slack.messages.length = 0;
      await sendOutbox();
      expect(postsIn("100.000100")).toEqual([]);
    });

    test("a pass that read the try's input before a stop and the channel on again writes no next try", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      await report(await leased(), {
        outcome: "failed",
        reason: "runtime_failed",
      });
      let stoppedOnce = false;
      const late = new Proxy(db, {
        get(target, name, receiver) {
          if (name !== "execute") return Reflect.get(target, name, receiver);
          return async (query: Parameters<typeof db.execute>[0]) => {
            const rows = await target.execute(query);
            const chunks = (query as { queryChunks?: { value?: unknown }[] })
              .queryChunks;
            const text = (chunks ?? [])
              .map((chunk) =>
                Array.isArray(chunk.value) ? chunk.value.join("") : "",
              )
              .join("");
            if (
              !stoppedOnce &&
              text.includes("a.conversation_rollout AS rollout")
            ) {
              stoppedOnce = true;
              const stopped = await createPostgresSurfaceBindingStore(
                target,
              ).emergencyStop({
                principal: fixture.owner,
                workspaceId: fixture.workspaceId,
                agentId: fixture.agentId,
                bindingId: fixture.bindingId,
                reason: "test",
              });
              if (stopped.outcome !== "stopped")
                throw new Error(stopped.outcome);
              await target.execute(sql`
                UPDATE surface_bindings SET emergency_stopped_at = NULL,
                  emergency_stopped_by = NULL, emergency_stop_reason = NULL
                WHERE id = ${fixture.bindingId}::uuid`);
            }
            return rows;
          };
        },
      });
      expect(await endings(undefined, 60_000, undefined, late)).toMatchObject({
        retried: 0,
        gaveUp: 0,
      });
      expect(stoppedOnce).toBe(true);
      expect(await mentionTurnsOf(fixture)).toHaveLength(1);
      slack.messages.length = 0;
      await sendOutbox();
      expect(postsIn("100.000100")).toEqual([]);
    });

    test("a pass that read the try's input before a stop and the queue forgot it writes no next try", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      const turn = await leased();
      await report(turn, { outcome: "failed", reason: "runtime_failed" });
      let forgot = false;
      const late = new Proxy(db, {
        get(target, name, receiver) {
          if (name !== "execute") return Reflect.get(target, name, receiver);
          return async (query: Parameters<typeof db.execute>[0]) => {
            const rows = await target.execute(query);
            const chunks = (query as { queryChunks?: { value?: unknown }[] })
              .queryChunks;
            const text = (chunks ?? [])
              .map((chunk) =>
                Array.isArray(chunk.value) ? chunk.value.join("") : "",
              )
              .join("");
            if (!forgot && text.includes("a.conversation_rollout AS rollout")) {
              forgot = true;
              // As the queue forgets an end ten minutes on: its outcome goes.
              await target.execute(sql`
                UPDATE conversation_turn_queue
                SET state = 'forgotten', outcome = NULL
                WHERE turn_id = ${turn.turn_id}::uuid`);
            }
            return rows;
          };
        },
      });
      expect(await endings(undefined, 60_000, undefined, late)).toMatchObject({
        retried: 0,
        gaveUp: 0,
      });
      expect(forgot).toBe(true);
      expect(await mentionTurnsOf(fixture)).toHaveLength(1);
    });

    test("a pass that chose the failure line before a stop says nothing once the channel is on", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      const turn = await leased();
      await report(turn, { outcome: "failed", reason: "runtime_failed" });
      // Something of the try is on its way: its pass gives up on it.
      const [app] = await db
        .select({ id: schema.slackApps.id, appId: schema.slackApps.appId })
        .from(schema.slackApps)
        .where(eq(schema.slackApps.agentId, fixture.agentId));
      const [installation] = await db
        .select({ id: schema.slackInstallations.id })
        .from(schema.slackInstallations)
        .where(eq(schema.slackInstallations.appId, app?.appId ?? ""));
      if (app === undefined || installation === undefined) {
        throw new Error("no Slack app");
      }
      await schema.createPostgresSlackOutboxStore(db).enqueue({
        workspaceId: fixture.workspaceId,
        agentId: fixture.agentId,
        appId: app.id,
        installationId: installation.id,
        kind: "conversation_reply",
        channelId: CHANNEL,
        threadTs: "100.000100",
        surfaceUserId: null,
        sessionLinkId: null,
        sessionId: null,
        body: { text: "partly said" },
        dedupeKey: `went-out:${turn.turn_id}`,
        sources: null,
        conversationTurnId: turn.turn_id,
      });
      // The stop and the channel on again land after the pass read the try.
      let stoppedOnce = false;
      const late = new Proxy(db, {
        get(target, name, receiver) {
          if (name !== "execute") return Reflect.get(target, name, receiver);
          return async (query: Parameters<typeof db.execute>[0]) => {
            const rows = await target.execute(query);
            const chunks = (query as { queryChunks?: { value?: unknown }[] })
              .queryChunks;
            const text = (chunks ?? [])
              .map((chunk) =>
                Array.isArray(chunk.value) ? chunk.value.join("") : "",
              )
              .join("");
            if (!stoppedOnce && text.includes("AS went_out")) {
              stoppedOnce = true;
              const stopped = await createPostgresSurfaceBindingStore(
                target,
              ).emergencyStop({
                principal: fixture.owner,
                workspaceId: fixture.workspaceId,
                agentId: fixture.agentId,
                bindingId: fixture.bindingId,
                reason: "test",
              });
              if (stopped.outcome !== "stopped")
                throw new Error(stopped.outcome);
              await target.execute(sql`
                UPDATE surface_bindings SET emergency_stopped_at = NULL,
                  emergency_stopped_by = NULL, emergency_stop_reason = NULL
                WHERE id = ${fixture.bindingId}::uuid`);
            }
            return rows;
          };
        },
      });
      // Not said, so not counted as said.
      expect(await endings(undefined, 60_000, undefined, late)).toMatchObject({
        gaveUp: 0,
        budgetRefused: 0,
      });
      expect(stoppedOnce).toBe(true);
      expect(await mentionTurnsOf(fixture)).toHaveLength(1);
      slack.messages.length = 0;
      await sendOutbox();
      expect(postsIn("100.000100")).toEqual([]);
    });

    test("a pass that read the try's input after another wrote its failure line writes no next try", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      const turn = await leased();
      await report(turn, { outcome: "failed", reason: "runtime_failed" });
      const [app] = await db
        .select({ id: schema.slackApps.id, appId: schema.slackApps.appId })
        .from(schema.slackApps)
        .where(eq(schema.slackApps.agentId, fixture.agentId));
      const [installation] = await db
        .select({ id: schema.slackInstallations.id })
        .from(schema.slackInstallations)
        .where(eq(schema.slackInstallations.appId, app?.appId ?? ""));
      if (app === undefined || installation === undefined) {
        throw new Error("no Slack app");
      }
      // Another pass, one that read another catalog, gives the try up and
      // writes its last line between this pass's read and its write.
      let toldOnce = false;
      const late = new Proxy(db, {
        get(target, name, receiver) {
          if (name !== "execute") return Reflect.get(target, name, receiver);
          return async (query: Parameters<typeof db.execute>[0]) => {
            const rows = await target.execute(query);
            const chunks = (query as { queryChunks?: { value?: unknown }[] })
              .queryChunks;
            const text = (chunks ?? [])
              .map((chunk) =>
                Array.isArray(chunk.value) ? chunk.value.join("") : "",
              )
              .join("");
            if (
              !toldOnce &&
              text.includes("a.conversation_rollout AS rollout")
            ) {
              toldOnce = true;
              await schema.createPostgresSlackOutboxStore(target).enqueue({
                workspaceId: fixture.workspaceId,
                agentId: fixture.agentId,
                appId: app.id,
                installationId: installation.id,
                kind: "conversation_reply",
                channelId: CHANNEL,
                threadTs: "100.000100",
                surfaceUserId: null,
                sessionLinkId: null,
                sessionId: null,
                body: { text: SLACK_NOTICE_MESSAGES.en.mentionFailed },
                dedupeKey: `conversation_reply:${turn.turn_id}`,
                sources: null,
                conversationTurnId: turn.turn_id,
              });
            }
            return rows;
          };
        },
      });
      expect(await endings(undefined, 60_000, undefined, late)).toMatchObject({
        retried: 0,
      });
      expect(toldOnce).toBe(true);
      expect(await mentionTurnsOf(fixture)).toHaveLength(1);
    });

    test("an untaken try sealed under another key ends, keeps nothing, and its thread hears the failure line", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      const [queued] = await mentionTurnsOf(fixture);
      if (queued === undefined) throw new Error("no turn");
      await db.execute(sql`
        UPDATE conversation_turn_queue SET turn_ciphertext = ${randomBytes(96)}
        WHERE turn_id = ${queued.id}::uuid`);
      // A runtime asks: the lease ends it untaken, long before its take
      // time, so it is no try that waited out its time.
      expect(
        await queue().lease({
          runtimeId: RUNTIME,
          now: new Date(),
          leaseMs: CONVERSATION_TURN_LEASE_MS,
        }),
      ).toBeNull();
      // Untaken, it is tried again by time: its input is found gone then.
      expect(await endings()).toMatchObject({ failed: 0, gaveUp: 0 });
      expect(
        await endings(
          new Date(Date.now() + MENTION_TURN_OUTSIDE_RETRY.retryGaps[0] + 1),
        ),
      ).toMatchObject({ failed: 0, gaveUp: 1 });
      const { rows } = (await db.execute(sql`
        SELECT state, turn_nonce IS NULL AS no_nonce, input_kept_until IS NULL AS not_kept
        FROM conversation_turn_queue WHERE turn_id = ${queued.id}::uuid`)) as {
        rows: { state: string; no_nonce: boolean; not_kept: boolean }[];
      };
      expect(rows).toEqual([
        { state: "ended", no_nonce: true, not_kept: true },
      ]);
      slack.messages.length = 0;
      await sendOutbox();
      expect(postsIn("100.000100").map((post) => post.text)).toEqual([
        line(SLACK_NOTICE_MESSAGES.en.mentionFailed),
      ]);
    });

    test("a mention deleted before its next try is written ends with nothing said", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      await report(await leased(), {
        outcome: "failed",
        reason: "runtime_failed",
      });
      // As a first try: a deleted mention is no turn, and says nothing.
      await schema.createPostgresSlackSourceMarkStore(db).markDeleted({
        workspaceId: fixture.workspaceId,
        teamId: TEAM,
        channelId: CHANNEL,
        ts: "100.000100",
        at: new Date(),
      });
      await endingsPastWait();
      expect(await mentionTurnsOf(fixture)).toHaveLength(1);
      slack.messages.length = 0;
      await sendOutbox();
      expect(postsIn("100.000100")).toEqual([]);
      expect(statusesOf("100.000100")).toEqual(["processing", "active"]);
    });

    test("a turn that ends while a newer one of its thread runs leaves the thread processing", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      const { handle } = handler();
      await deliver(fixture, mention("100.000100"));
      await drain(handle);
      const first = await leased();
      await deliver(
        fixture,
        mention("100.000300", { thread_ts: "100.000100" }),
      );
      await drain(handle);
      await quiet(first, "one");
      await endings();
      expect(statusesOf("100.000100")).toEqual(["processing", "processing"]);
      const second = await leased();
      await quiet(second, "two");
      await endings();
      await endings();
      expect(statusesOf("100.000100")).toEqual([
        "processing",
        "processing",
        "active",
      ]);
      expect(
        (await mentionTurnsOf(fixture)).every((turn) => turn.resetAt !== null),
      ).toBe(true);
    });

    test("a status Slack did not take is sent again on the next pass", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      await quiet(await leased(), "ok");
      slack.failures.set("agents.sessions.setStatus", "internal_error");
      await endings();
      expect((await mentionTurnsOf(fixture))[0]?.resetAt).toBeNull();
      slack.failures.clear();
      await endings();
      await endings();
      expect(statusesOf("100.000100")).toEqual(["processing", "active"]);
    });

    test("a pass that dies between its claim and Slack leaves the thread to a later pass, once the claim runs out", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      await quiet(await leased(), "ok");
      const [turn] = await mentionTurnsOf(fixture);
      // The dead pass's claim, with no status sent after it.
      expect(
        await createPostgresMentionTurnStatuses(db).claimReset(
          turn?.id as ConversationTurnId,
          60_000,
        ),
      ).toBe("send");
      await endings();
      expect(statusesOf("100.000100")).toEqual(["processing"]);
      expect((await mentionTurnsOf(fixture))[0]?.resetAt).toBeNull();
      await endings(undefined, 0);
      await endings(undefined, 0);
      expect(statusesOf("100.000100")).toEqual(["processing", "active"]);
    });

    test("two passes at once set the thread back once", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      await quiet(await leased(), "ok");
      await Promise.all([endings(), endings()]);
      expect(statusesOf("100.000100")).toEqual(["processing", "active"]);
    });

    test("the thread is processing before a runtime can take the turn", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      const queued = () =>
        db
          .select({ id: schema.conversationTurnQueue.turnId })
          .from(schema.conversationTurnQueue)
          .then((rows) => rows.length);
      const before = await queued();
      // Read once Slack has the status, its answer held until the read is in.
      const atStatus: number[] = [];
      slack.holds.set("agents.sessions.setStatus", async () => {
        atStatus.push(await queued());
      });
      try {
        await deliver(fixture, mention("100.000100"));
        await drain(handler().handle);
      } finally {
        slack.holds.delete("agents.sessions.setStatus");
      }
      expect(atStatus).toEqual([before]);
      expect(await queued()).toBe(before + 1);
      expect(statusesOf("100.000100")).toEqual(["processing"]);
    });

    test("a pass while the turn is being written leaves it to its writer, past its wait too", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      const late = new Date(
        Date.now() + PERSON_TURN_TAKE_MS + CONVERSATION_TURN_LEASE_MS + 1_000,
      );
      // A whole pass runs while the writer waits on Slack, between write and
      // queue: Slack's answer is held until the pass is over.
      const passes: unknown[] = [];
      slack.holds.set("agents.sessions.setStatus", async () => {
        passes.push(await endings(late));
      });
      try {
        await deliver(fixture, mention("100.000100"));
        await drain(handler().handle);
      } finally {
        slack.holds.delete("agents.sessions.setStatus");
      }
      expect(passes).toHaveLength(1);
      const [turn] = await mentionTurnsOf(fixture);
      expect(turn?.state).toBe("running");
      expect(
        await queue().outcome(turn?.id as ConversationTurnId, new Date()),
      ).toBe("pending");
      expect(statusesOf("100.000100")).toEqual(["processing"]);
    });

    test("a newer turn written while an older one's active is on its way is told processing again", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      const { handle } = handler();
      await deliver(fixture, mention("100.000100"));
      await drain(handle);
      await quiet(await leased(), "one");
      // The newer mention lands just after the older turn's claim.
      const store = createPostgresMentionTurnStatuses(db);
      const statuses: MentionTurnStatusStore = {
        ...store,
        async claimReset(turnId, claimMs) {
          const claim = await store.claimReset(turnId, claimMs);
          await deliver(
            fixture,
            mention("100.000300", { thread_ts: "100.000100" }),
          );
          await drain(handle);
          return claim;
        },
      };
      await endings(undefined, 60_000, statuses);
      expect(statusesOf("100.000100")).toEqual([
        "processing",
        "processing",
        "active",
        "processing",
      ]);
      await quiet(await leased(), "two");
      await endings();
      await endings();
      expect(statusesOf("100.000100")).toEqual([
        "processing",
        "processing",
        "active",
        "processing",
        "active",
      ]);
    });

    /**
     * The older turn's ending with a newer mention written just after its
     * claim, Slack refusing the "processing" said again after its `active`.
     */
    const corrective = (
      fixture: Fixture,
      handle: ReturnType<typeof handler>["handle"],
    ) => {
      const store = createPostgresMentionTurnStatuses(db);
      const statuses: MentionTurnStatusStore = {
        ...store,
        async claimReset(turnId, claimMs) {
          const claim = await store.claimReset(turnId, claimMs);
          await deliver(
            fixture,
            mention("100.000300", { thread_ts: "100.000100" }),
          );
          await drain(handle);
          return claim;
        },
        async confirmReset(turnId) {
          const left = await store.confirmReset(turnId);
          slack.failures.set("agents.sessions.setStatus", "internal_error");
          return left;
        },
      };
      return endings(undefined, 60_000, statuses).finally(() =>
        slack.failures.clear(),
      );
    };
    const threadsLeft = () => db.select().from(schema.mentionThreadStatuses);

    test("a newer turn's processing Slack did not take after an older one's active is sent again on the next pass", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      const { handle } = handler();
      await deliver(fixture, mention("100.000100"));
      await drain(handle);
      await quiet(await leased(), "one");
      await corrective(fixture, handle);
      expect(statusesOf("100.000100")).toEqual([
        "processing",
        "processing",
        "active",
      ]);
      await endings();
      await endings();
      expect(statusesOf("100.000100")).toEqual([
        "processing",
        "processing",
        "active",
        "processing",
      ]);
      expect(await threadsLeft()).toEqual([]);
      await quiet(await leased(), "two");
      await endings();
      await endings();
      expect(statusesOf("100.000100")).toEqual([
        "processing",
        "processing",
        "active",
        "processing",
        "active",
      ]);
    });

    test("a processing sent again that lands after the newer turn ended leaves the thread active", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      const { handle } = handler();
      await deliver(fixture, mention("100.000100"));
      await drain(handle);
      await quiet(await leased(), "one");
      await corrective(fixture, handle);
      // The retry reads "processing", then the newer turn ends and its
      // `active` reaches Slack before the retry's send.
      const store = createPostgresMentionTurnStatuses(db);
      const statuses: MentionTurnStatusStore = {
        ...store,
        async claimThreads(limit, claimMs) {
          const claimed = await store.claimThreads(limit, claimMs);
          await quiet(await leased(), "two");
          await endings();
          return claimed;
        },
      };
      await endings(undefined, 60_000, statuses);
      expect(statusesOf("100.000100")).toEqual([
        "processing",
        "processing",
        "active",
        "active",
        "processing",
      ]);
      await endings();
      await endings();
      expect(statusesOf("100.000100")).toEqual([
        "processing",
        "processing",
        "active",
        "active",
        "processing",
        "active",
      ]);
      expect(await threadsLeft()).toEqual([]);
    });

    test("a processing sent again while another pass sets the newer turn back leaves the thread active", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      const { handle } = handler();
      await deliver(fixture, mention("100.000100"));
      await drain(handle);
      await quiet(await leased(), "one");
      await corrective(fixture, handle);
      await quiet(await leased(), "two");
      // Another pass sends the newer turn's `active` after this one read
      // "processing", and marks it only after this one's send is in.
      const store = createPostgresMentionTurnStatuses(db);
      let confirm: () => Promise<unknown> = async () => {};
      const other: MentionTurnStatusStore = {
        ...store,
        async confirmReset(turnId) {
          confirm = () => store.confirmReset(turnId);
          return false;
        },
      };
      const statuses: MentionTurnStatusStore = {
        ...store,
        async due() {
          return [];
        },
        async claimThreads(limit, claimMs) {
          const claimed = await store.claimThreads(limit, claimMs);
          await endings(undefined, 60_000, other);
          return claimed;
        },
        async threadSent(thread, sent) {
          const done = await store.threadSent(thread, sent);
          await confirm();
          return done;
        },
      };
      await endings(undefined, 60_000, statuses);
      expect(statusesOf("100.000100")).toEqual([
        "processing",
        "processing",
        "active",
        "active",
        "processing",
      ]);
      await endings();
      await endings();
      expect(statusesOf("100.000100").at(-1)).toBe("active");
      expect(await threadsLeft()).toEqual([]);
    });

    /**
     * A pass that dies in its ending of the older turn, a newer mention
     * written just after its claim: past `setStatus`, Slack took the
     * `active` and nothing is marked; past `confirmReset`, it is marked;
     * past `releaseReset`, its claim was let go.
     * Nothing after runs.
     */
    const dies = (
      fixture: Fixture,
      handle: ReturnType<typeof handler>["handle"],
      past: "setStatus" | "confirmReset" | "releaseReset",
    ) => {
      const store = createPostgresMentionTurnStatuses(db);
      const statuses: MentionTurnStatusStore = {
        ...store,
        async claimReset(turnId, claimMs) {
          const claim = await store.claimReset(turnId, claimMs);
          await deliver(
            fixture,
            mention("100.000300", { thread_ts: "100.000100" }),
          );
          await drain(handle);
          return claim;
        },
        async confirmReset(turnId) {
          if (past === "confirmReset") await store.confirmReset(turnId);
          // As when Slack took the `active` but its answer failed.
          if (past === "releaseReset") await store.releaseReset(turnId);
          throw new Error("the pass died");
        },
        async claimThreads() {
          return [];
        },
      };
      return endings(undefined, 60_000, statuses);
    };

    test.each([
      ["once the older turn is marked set back", "confirmReset", 60_000],
      [
        "before the older turn is marked, once its claim runs out",
        "setStatus",
        0,
      ],
      ["after letting its claim go", "releaseReset", 60_000],
    ] as const)(
      "a pass that dies %s still has the newer turn told processing again",
      async (_, past, claimMs) => {
        const fixture = await agentInSlack("main", { rollout: "on" });
        const { handle } = handler();
        await deliver(fixture, mention("100.000100"));
        await drain(handle);
        await quiet(await leased(), "one");
        await dies(fixture, handle, past);
        expect(statusesOf("100.000100")).toEqual([
          "processing",
          "processing",
          "active",
        ]);
        await endings(undefined, claimMs);
        await endings(undefined, claimMs);
        expect(statusesOf("100.000100")).toEqual([
          "processing",
          "processing",
          "active",
          "processing",
        ]);
        expect(await threadsLeft()).toEqual([]);
        await quiet(await leased(), "two");
        await endings();
        await endings();
        expect(statusesOf("100.000100")).toEqual([
          "processing",
          "processing",
          "active",
          "processing",
          "active",
        ]);
        expect(
          (await mentionTurnsOf(fixture)).every(
            (turn) => turn.resetAt !== null,
          ),
        ).toBe(true);
      },
    );

    test("a thread left again while a pass sends it is not sent beside it, and ends as its turns say", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      const { handle } = handler();
      await deliver(fixture, mention("100.000100"));
      await drain(handle);
      await quiet(await leased(), "one");
      await corrective(fixture, handle);
      const [conversation] = await db
        .select({ id: schema.conversations.id })
        .from(schema.conversations)
        .where(eq(schema.conversations.agentId, fixture.agentId));
      // The records go while this pass holds the thread, read "processing";
      // another pass runs before its send.
      const store = createPostgresMentionTurnStatuses(db);
      const statuses: MentionTurnStatusStore = {
        ...store,
        async claimThreads(limit, claimMs) {
          const claimed = await store.claimThreads(limit, claimMs);
          await removeAllRecords(db, conversation?.id as ConversationId);
          await endings();
          return claimed;
        },
      };
      await endings(undefined, 60_000, statuses);
      expect(statusesOf("100.000100")).toEqual([
        "processing",
        "processing",
        "active",
        "processing",
      ]);
      await endings();
      await endings();
      expect(statusesOf("100.000100")).toEqual([
        "processing",
        "processing",
        "active",
        "processing",
        "active",
      ]);
      expect(await threadsLeft()).toEqual([]);
    });

    test("a delete of the conversation's records while its turn runs sets the thread back once", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, mention("100.000100"));
      await drain(handler().handle);
      const turn = await leased();
      const [conversation] = await db
        .select({ id: schema.conversations.id })
        .from(schema.conversations)
        .where(eq(schema.conversations.agentId, fixture.agentId));
      await removeAllRecords(db, conversation?.id as ConversationId);
      expect(await mentionTurnsOf(fixture)).toEqual([]);
      await endings();
      expect(statusesOf("100.000100")).toEqual(["processing", "active"]);
      // The turn's late report finds nothing to set back.
      await report(turn, { outcome: "completed", text: "late" });
      await endings();
      expect(statusesOf("100.000100")).toEqual(["processing", "active"]);
      expect(await threadsLeft()).toEqual([]);
    });

    test("rollout on: a mention longer than a turn's input is no turn, no status and no session", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      const { handle, notices } = handler();
      await deliver(
        fixture,
        mention("100.000100", {
          text: `<@${BOT_USER}> ${"a".repeat(CONVERSATION_TURN_TEXT_MAX + 1)}`,
        }),
      );
      await drain(handle);
      expect(await mentionTurnsOf(fixture)).toEqual([]);
      expect(await db.select().from(schema.conversationEngagements)).toEqual(
        [],
      );
      expect(await sessionsOf(fixture)).toEqual([]);
      expect(slack.statuses).toEqual([]);
      expect(notices).toEqual([]);
    });

    /** What unheard mentions must not leave: turns, model calls, reservations. */
    const chargesOf = async (fixture: Fixture) => ({
      turns: (await mentionTurnsOf(fixture)).length,
      calls: (
        await db
          .select({ id: schema.conversationCalls.id })
          .from(schema.conversationCalls)
          .where(eq(schema.conversationCalls.workspaceId, fixture.workspaceId))
      ).length,
      reservations: (
        await db
          .select({ id: schema.budgetReservations.callId })
          .from(schema.budgetReservations)
          .where(eq(schema.budgetReservations.workspaceId, fixture.workspaceId))
      ).length,
    });
    const NO_CHARGES = { turns: 0, calls: 0, reservations: 0 };
    const linesOf = (threadNotices: { threadTs: string; notice: unknown }[]) =>
      threadNotices
        .map(({ threadTs, notice }) => ({ threadTs, notice }))
        .sort((a, b) => Number(a.threadTs) - Number(b.threadTs));

    test("rollout on: where the channel listens to nothing, each person hears one line a UTC day in the thread, and no turn, call or session is made", async () => {
      const fixture = await agentInSlack("main", {
        rollout: "on",
        listen: "off",
      });
      const { handle, notices, threadNotices } = handler();
      // Three mentions one day: two top-level, one in the first's thread.
      await deliver(fixture, mention("100.000100"));
      await deliver(
        fixture,
        mention("100.000200", { thread_ts: "100.000100" }),
      );
      await deliver(fixture, mention("200.000100"));
      // Someone else that day, and the first person the next UTC day.
      await deliver(fixture, mention("300.000100", { user: "U0OTHER" }));
      await deliver(fixture, mention("86500.000100"));
      await drain(handle);
      const off = { message: "channelOff" };
      expect(linesOf(threadNotices)).toEqual([
        { threadTs: "100.000100", notice: off },
        { threadTs: "300.000100", notice: off },
        { threadTs: "86500.000100", notice: off },
      ]);
      expect(threadNotices.map((line) => line.sessionId)).toEqual([
        null,
        null,
        null,
      ]);
      expect(notices).toEqual([]);
      expect(await chargesOf(fixture)).toEqual(NO_CHARGES);
      expect(await sessionsOf(fixture)).toEqual([]);
      expect(slack.statuses).toEqual([]);
    });

    test("rollout on: a paused agent answers a mention with one line a day in the thread, no turn, and holds no unmentioned post", async () => {
      const fixture = await agentInSlack("main", {
        rollout: "on",
        listen: "free",
      });
      await db
        .update(agents)
        .set({ status: "paused" })
        .where(eq(agents.id, fixture.agentId));
      const { handle, notices, threadNotices } = handler();
      await deliver(fixture, mention("100.000100"));
      await deliver(fixture, mention("200.000100"));
      await deliver(fixture, message("300.000100"));
      await drain(handle);
      expect(linesOf(threadNotices)).toEqual([
        { threadTs: "100.000100", notice: { message: "agentInactive" } },
      ]);
      expect(notices).toEqual([]);
      expect(await chargesOf(fixture)).toEqual(NO_CHARGES);
      expect(await sessionsOf(fixture)).toEqual([]);
      expect(
        await db
          .select({ id: schema.conversationInputs.id })
          .from(schema.conversationInputs)
          .where(eq(schema.conversationInputs.agentId, fixture.agentId)),
      ).toEqual([]);
    });

    test("rollout on: a mention in a channel Slack now reports private waits for approval and gets no line in the thread", async () => {
      const fixture = await agentInSlack("main", {
        rollout: "on",
        listen: "off",
      });
      slack.channels.set(CHANNEL, { isPrivate: true });
      const { handle, notices, threadNotices } = handler();
      await deliver(fixture, mention("100.000100"));
      await drain(handle);
      expect(threadNotices).toEqual([]);
      expect(notices.map((notice) => notice.reason)).toEqual([
        "pending_approval",
      ]);
      const [row] = await db
        .select({ status: surfaceBindings.status })
        .from(surfaceBindings)
        .where(eq(surfaceBindings.id, fixture.bindingId));
      expect(row?.status).toBe("pending_approval");
      expect(await chargesOf(fixture)).toEqual(NO_CHARGES);
    });

    test("rollout on: someone from another organization gets no line, and a member still does", async () => {
      const fixture = await agentInSlack("main", {
        rollout: "on",
        listen: "off",
      });
      slack.users.set("U0STRANGER", { teamId: "T0OTHER", isStranger: true });
      // Slack Connect with no flag: only the team tells them apart.
      slack.users.set("U0SHARED", { teamId: "T0OTHER" });
      // The install's team, flagged external by Slack alone.
      slack.users.set("U0EXTERNAL", { isExternal: true });
      const { handle, notices, threadNotices } = handler();
      await deliver(fixture, mention("100.000100", { user: "U0STRANGER" }));
      await deliver(fixture, mention("150.000100", { user: "U0SHARED" }));
      await deliver(fixture, mention("160.000100", { user: "U0EXTERNAL" }));
      await deliver(fixture, mention("200.000100"));
      await drain(handle);
      expect(linesOf(threadNotices)).toEqual([
        { threadTs: "200.000100", notice: { message: "channelOff" } },
      ]);
      expect(notices).toEqual([]);
    });

    test("rollout on: a paused agent on a channel binding not in use says nothing", async () => {
      const fixture = await agentInSlack("main", {
        rollout: "on",
        mode: "off",
      });
      await db
        .update(agents)
        .set({ status: "paused" })
        .where(eq(agents.id, fixture.agentId));
      slack.channels.set(CHANNEL, { isPrivate: true });
      const { handle, notices, threadNotices } = handler();
      await deliver(fixture, mention("100.000100"));
      await drain(handle);
      expect(threadNotices).toEqual([]);
      expect(notices).toEqual([]);
      const [row] = await db
        .select({ status: surfaceBindings.status })
        .from(surfaceBindings)
        .where(eq(surfaceBindings.id, fixture.bindingId));
      expect(row?.status).toBe("ready");
    });

    test("rollout on: a mention written before the channel's approval gets no line; one after it does", async () => {
      const fixture = await agentInSlack("main", {
        rollout: "on",
        listen: "off",
      });
      const approvedAt = new Date();
      await db
        .update(surfaceBindings)
        .set({ approvedAt })
        .where(eq(surfaceBindings.id, fixture.bindingId));
      const after = `${Math.floor(approvedAt.getTime() / 1000) + 5}.000100`;
      const { handle, threadNotices } = handler();
      await deliver(fixture, mention("100.000100"));
      await deliver(fixture, mention(after));
      await drain(handle);
      expect(linesOf(threadNotices)).toEqual([
        { threadTs: after, notice: { message: "channelOff" } },
      ]);
    });

    test("rollout on: an agent with no manager row, marked ownerless 15 days ago, makes a mention a turn with no line and holds an unmentioned post", async () => {
      const fixture = await agentInSlack("main", {
        rollout: "on",
        listen: "free",
      });
      await adminless(fixture, 15);
      const { handle, notices, threadNotices } = handler();
      await deliver(fixture, mention("100.000100"));
      await deliver(fixture, message("300.000100"));
      await drain(handle);
      expect(await mentionTurnsOf(fixture)).toHaveLength(1);
      expect(threadNotices).toEqual([]);
      expect(notices).toEqual([]);
      expect(
        (
          await db
            .select({
              ts: schema.conversationInputs.slackTs,
              expiresAt: schema.conversationInputs.bufferExpiresAt,
            })
            .from(schema.conversationInputs)
            .where(eq(schema.conversationInputs.agentId, fixture.agentId))
        )
          .filter((row) => row.expiresAt !== null)
          .map((row) => row.ts),
      ).toEqual(["300.000100"]);
    });

    test("rollout on: a paused agent says nothing in a channel waiting for approval", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await createPostgresSurfaceBindingStore(db).requireApproval(
        fixture.bindingId,
      );
      await db
        .update(agents)
        .set({ status: "paused" })
        .where(eq(agents.id, fixture.agentId));
      const { handle, notices, threadNotices } = handler();
      await deliver(fixture, mention("100.000100"));
      await drain(handle);
      expect(threadNotices).toEqual([]);
      expect(notices).toEqual([]);
      expect(await chargesOf(fixture)).toEqual(NO_CHARGES);
    });

    /** The channel's binding no longer in use; the bot stays in it. */
    const unbind = (fixture: Fixture) =>
      db
        .update(surfaceBindings)
        .set({ status: "revoked", revokedAt: new Date() })
        .where(eq(surfaceBindings.id, fixture.bindingId));
    const unbound = (link?: string) => ({
      reason: "channel_unbound",
      notice: {
        message: "channelUnbound",
        ...(link === undefined ? {} : { link_url: link }),
      },
    });
    const told = (
      records: {
        reason: string;
        notice: unknown;
        threadTs: string;
        slackUserId: string;
      }[],
    ) =>
      records
        .map(({ reason, notice, threadTs, slackUserId }) => ({
          threadTs,
          slackUserId,
          reason,
          notice,
        }))
        .sort((a, b) => Number(a.threadTs) - Number(b.threadTs));
    // A mention outside a thread is told in the channel itself (thread ""),
    // so the day its once-a-day key ends with orders the lines.
    const toldDaily = (
      records: {
        reason: string;
        notice: unknown;
        threadTs: string;
        slackUserId: string;
        onceKey: string;
      }[],
    ) =>
      records
        .map(({ reason, notice, threadTs, slackUserId, onceKey }) => ({
          day: onceKey.slice(-10),
          threadTs,
          slackUserId,
          reason,
          notice,
        }))
        .sort((a, b) =>
          `${a.day}:${a.slackUserId}`.localeCompare(
            `${b.day}:${b.slackUserId}`,
          ),
        );

    for (const rollout of ["off", "shadow", "on"] as const) {
      test(`rollout ${rollout}: a mention in a channel with no binding tells its writer alone, once a UTC day per person, with no turn, call or session`, async () => {
        const fixture = await agentInSlack("main", { rollout });
        await unbind(fixture);
        const { handle, notices, threadNotices } = handler();
        await deliver(fixture, mention("100.000100"));
        // The same person again that day, in another thread and in a reply.
        await deliver(fixture, mention("200.000100"));
        await deliver(
          fixture,
          mention("200.000200", { thread_ts: "100.000100" }),
        );
        // Someone else that day, and the first person the next UTC day.
        await deliver(fixture, mention("300.000100", { user: "U0OTHER" }));
        await deliver(fixture, mention("86500.000100"));
        await drain(handle);
        expect(told(notices)).toEqual([
          { threadTs: "100.000100", slackUserId: PERSON, ...unbound() },
          { threadTs: "300.000100", slackUserId: "U0OTHER", ...unbound() },
          { threadTs: "86500.000100", slackUserId: PERSON, ...unbound() },
        ]);
        expect(threadNotices).toEqual([]);
        expect(await chargesOf(fixture)).toEqual(NO_CHARGES);
        expect(await sessionsOf(fixture)).toEqual([]);
        expect(slack.statuses).toEqual([]);
        // No decision is made of it: the line is not a refusal.
        expect(
          await db
            .select({ id: authzDecisions.id })
            .from(authzDecisions)
            .where(eq(authzDecisions.workspaceId, fixture.workspaceId)),
        ).toEqual([]);
      });
    }

    test("a mention in a channel with no binding links the agent list for a linked member alone, and names no agent or channel", async () => {
      const fixture = await agentInSlack("main", {
        rollout: "on",
        channelKind: "private_channel",
      });
      await unbind(fixture);
      slack.channels.set(CHANNEL, { isPrivate: true });
      const { handle, notices } = handler(undefined, logger, undefined, {
        ...LIMITS,
        CONSOLE_ORIGIN: "https://console.example",
      });
      await deliver(fixture, mention("100.000100", { channel_type: "group" }));
      await deliver(
        fixture,
        mention("200.000100", { channel_type: "group", user: "U0OTHER" }),
      );
      await drain(handle);
      expect(told(notices)).toEqual([
        {
          threadTs: "100.000100",
          slackUserId: PERSON,
          ...unbound("https://console.example/agents"),
        },
        { threadTs: "200.000100", slackUserId: "U0OTHER", ...unbound() },
      ]);
      for (const locale of ["ko", "ja", "en"] as const) {
        const text = SLACK_NOTICE_MESSAGES[locale].channelUnbound;
        for (const name of [CHANNEL, "notes", "Notes", fixture.agentId]) {
          expect(text).not.toContain(name);
        }
      }
      expect(await chargesOf(fixture)).toEqual(NO_CHARGES);
    });

    test("a mention in a channel with no binding tells no one from another organization", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await unbind(fixture);
      slack.users.set("U0STRANGER", { teamId: "T0OTHER", isStranger: true });
      slack.users.set("U0EXTERNAL", { isExternal: true });
      const { handle, notices } = handler();
      await deliver(fixture, mention("100.000100", { user: "U0STRANGER" }));
      await deliver(fixture, mention("150.000100", { user: "U0EXTERNAL" }));
      await deliver(fixture, mention("200.000100"));
      await drain(handle);
      expect(told(notices)).toEqual([
        { threadTs: "200.000100", slackUserId: PERSON, ...unbound() },
      ]);
    });

    test("rollout on: a mention in a bound channel is a turn as before, with no line", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      const { handle, notices, threadNotices } = handler();
      await deliver(fixture, mention("100.000100"));
      await drain(handle);
      expect(await mentionTurnsOf(fixture)).toHaveLength(1);
      expect(notices).toEqual([]);
      expect(threadNotices).toEqual([]);
    });

    test("rollout on: a mention in a channel waiting for approval tells its writer alone, once a UTC day", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await createPostgresSurfaceBindingStore(db).requireApproval(
        fixture.bindingId,
      );
      const { handle, notices, threadNotices } = handler();
      await deliver(fixture, mention("100.000100"));
      await deliver(fixture, mention("200.000100"));
      await deliver(fixture, mention("300.000100", { user: "U0OTHER" }));
      await deliver(fixture, mention("86500.000100"));
      // In a thread, the line stays in that thread.
      await deliver(
        fixture,
        mention("90000.000200", { thread_ts: "90000.000100", user: "U0OTHER" }),
      );
      await drain(handle);
      const waiting = {
        reason: "pending_approval",
        notice: { message: "pendingApproval" },
      };
      expect(toldDaily(notices)).toEqual([
        { day: "1970-01-01", threadTs: "", slackUserId: "U0OTHER", ...waiting },
        { day: "1970-01-01", threadTs: "", slackUserId: PERSON, ...waiting },
        {
          day: "1970-01-02",
          threadTs: "90000.000100",
          slackUserId: "U0OTHER",
          ...waiting,
        },
        { day: "1970-01-02", threadTs: "", slackUserId: PERSON, ...waiting },
      ]);
      expect(threadNotices).toEqual([]);
      expect(await chargesOf(fixture)).toEqual(NO_CHARGES);
    });

    test("a channel binding switched off on the web stays silent to a mention", async () => {
      const fixture = await agentInSlack("main", {
        rollout: "on",
        mode: "off",
      });
      const { handle, notices, threadNotices } = handler();
      await deliver(fixture, mention("100.000100"));
      await drain(handle);
      expect(notices).toEqual([]);
      expect(threadNotices).toEqual([]);
      expect(
        await db
          .select({ status: slackInboundEvents.status })
          .from(slackInboundEvents)
          .where(eq(slackInboundEvents.agentId, fixture.agentId)),
      ).toEqual([{ status: "processed" }]);
      expect(await chargesOf(fixture)).toEqual(NO_CHARGES);
      expect(await sessionsOf(fixture)).toEqual([]);
    });

    test("rollout on: a paused agent's channel Slack now reports private waits for approval and says nothing", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await db
        .update(agents)
        .set({ status: "paused" })
        .where(eq(agents.id, fixture.agentId));
      slack.channels.set(CHANNEL, { isPrivate: true });
      const { handle, notices, threadNotices } = handler();
      await deliver(fixture, mention("100.000100"));
      await drain(handle);
      const [row] = await db
        .select({ status: surfaceBindings.status })
        .from(surfaceBindings)
        .where(eq(surfaceBindings.id, fixture.bindingId));
      expect(row?.status).toBe("pending_approval");
      expect(notices).toEqual([]);
      expect(threadNotices).toEqual([]);
    });

    test("rollout on: a channel Slack now reports private tells a person waiting for approval once a UTC day, the next mention included", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      slack.channels.set(CHANNEL, { isPrivate: true });
      const { handle, notices, threadNotices } = handler();
      slack.users.set("U0STRANGER", { teamId: "T0OTHER", isStranger: true });
      // Someone from another organization finds the channel private and is
      // told nothing; the next mentions find it waiting.
      await deliver(fixture, mention("100.000100", { user: "U0STRANGER" }));
      await deliver(fixture, mention("150.000100"));
      await deliver(fixture, mention("200.000100"));
      await deliver(fixture, mention("86500.000100"));
      await drain(handle);
      const [row] = await db
        .select({ status: surfaceBindings.status })
        .from(surfaceBindings)
        .where(eq(surfaceBindings.id, fixture.bindingId));
      expect(row?.status).toBe("pending_approval");
      const waiting = {
        reason: "pending_approval",
        notice: { message: "pendingApproval" },
      };
      expect(toldDaily(notices)).toEqual([
        { day: "1970-01-01", threadTs: "", slackUserId: PERSON, ...waiting },
        { day: "1970-01-02", threadTs: "", slackUserId: PERSON, ...waiting },
      ]);
      expect(threadNotices).toEqual([]);
      expect(await chargesOf(fixture)).toEqual(NO_CHARGES);
    });

    for (const rollout of ["off", "shadow"] as const) {
      test(`rollout ${rollout}: a mention where the channel listens to nothing opens its session as before, with no line`, async () => {
        const fixture = await agentInSlack("main", { rollout, listen: "off" });
        const { handle, threadNotices } = handler();
        await deliver(fixture, mention("100.000100"));
        await drain(handle);
        expect(await sessionsOf(fixture)).toHaveLength(1);
        expect(await mentionTurnsOf(fixture)).toEqual([]);
        expect(threadNotices).toEqual([]);
      });
    }

    test("rollout on: a DM to a paused agent is no turn and gets the line its channel mention does", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await db
        .update(agents)
        .set({ status: "paused" })
        .where(eq(agents.id, fixture.agentId));
      const { handle, notices, threadNotices } = handler();
      await deliver(fixture, dmPost("100.000100"));
      await drain(handle);
      expect(await mentionTurnsOf(fixture)).toEqual([]);
      expect(linesOf(threadNotices)).toEqual([
        { threadTs: "100.000100", notice: { message: "agentInactive" } },
      ]);
      expect(notices).toEqual([]);
      // Back on, it takes the next one and none of those it missed.
      await db
        .update(agents)
        .set({ status: "active" })
        .where(eq(agents.id, fixture.agentId));
      await drain(handle);
      expect(await mentionTurnsOf(fixture)).toEqual([]);
      await deliver(fixture, dmPost("86500.000100"));
      await drain(handle);
      expect(await mentionTurnsOf(fixture)).toHaveLength(1);
    });

    test("[보안] rollout on: a DM from someone whose Slack or Werft account is off starts nothing", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      const { handle, notices, threadNotices } = handler();
      slack.users.set(PERSON, { deleted: true });
      await deliver(fixture, dmPost("100.000100"));
      expect(await drain(handle)).toMatchObject({ processed: 1 });
      expect([notices, threadNotices]).toEqual([[], []]);
      expect(await mentionTurnsOf(fixture)).toEqual([]);

      slack.users.set(PERSON, {});
      const otherOwner = randomUUID();
      await db.insert(users).values({
        id: otherOwner,
        email: `${otherOwner}@example.invalid`,
        passwordHash: "argon2id$placeholder",
        displayName: "other",
      });
      await db.insert(memberships).values({
        workspaceId: fixture.workspaceId,
        userId: otherOwner,
        role: "owner",
      });
      await db
        .update(users)
        .set({ disabledAt: new Date() })
        .where(eq(users.id, fixture.ownerId));
      await deliver(fixture, dmPost("100.000200"));
      expect(await drain(handle)).toMatchObject({ processed: 1 });
      expect(notices.map(({ reason, notice }) => ({ reason, notice }))).toEqual(
        [{ reason: "disabled", notice: { message: "noUseRight" } }],
      );
      expect(await mentionTurnsOf(fixture)).toEqual([]);
      expect(await sessionsOf(fixture)).toEqual([]);
    });

    const turnPlacesOf = (fixture: Fixture) =>
      db
        .select({
          conversationId: schema.conversationTurns.conversationId,
          topicId: schema.conversationTurns.topicId,
          kind: schema.conversations.kind,
          personUserId: schema.conversations.personUserId,
        })
        .from(schema.conversationTurns)
        .innerJoin(
          schema.conversations,
          eq(schema.conversations.id, schema.conversationTurns.conversationId),
        )
        .where(eq(schema.conversationTurns.agentId, fixture.agentId))
        .orderBy(asc(schema.conversationTurns.createdAt));

    test.each([
      ["typed", {}],
      // Run by hand, a task's post comes with no mark: as if typed.
      ["sent by a Slack task", { trigger_id: "Ft0TASK", workflow_id: "Wf0T" }],
    ])(
      "rollout on: a top-level DM (%s) is one turn of the DM's own talk, in the person's DM conversation, and no session",
      async (_how, marks) => {
        const fixture = await agentInSlack("main", { rollout: "on" });
        const { handle, notices } = handler();
        await deliver(fixture, dmPost("100.000100", marks));
        await drain(handle);
        const [turn, ...others] = await mentionTurnsOf(fixture);
        expect(others).toEqual([]);
        expect(turn).toMatchObject({
          state: "running",
          requesterKind: "user",
          requesterId: fixture.ownerId,
          threadTs: null,
        });
        expect(await turnPlacesOf(fixture)).toMatchObject([
          { kind: "dm", personUserId: fixture.ownerId },
        ]);
        expect(slack.statuses).toEqual([]);
        expect(await sessionsOf(fixture)).toEqual([]);
        expect(await links()).toEqual([]);
        expect(notices).toEqual([]);
      },
    );

    const withFile = { subtype: "file_share", files: [{ id: "F0PLAN" }] };

    test("rollout on: a DM with a file is one turn as its text alone is, its file named; so is one of a file alone", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      const { handle, notices } = handler();
      await deliver(fixture, dmPost("100.000100", withFile));
      await deliver(fixture, dmPost("100.000100", withFile));
      await drain(handle);
      expect(await mentionTurnsOf(fixture)).toHaveLength(1);
      const first = await leased();
      expect(first.input.text).toBe(
        "what changed this week\n\n\u{1F4CE} F0PLAN",
      );
      // The talk's next turn waits for the one before.
      await quiet(first, "hm");
      await endings();

      const alone = dmPost("100.000200", { ...withFile, text: "" });
      await deliver(fixture, alone);
      await deliver(fixture, alone);
      await drain(handle);
      expect(await mentionTurnsOf(fixture)).toHaveLength(2);
      expect((await leased()).input.text).toBe("\u{1F4CE} F0PLAN");
      expect(notices).toEqual([]);
    });

    test("rollout on: a mention with a file, which Slack sends as two events, is one turn, with no text too", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      const { handle } = handler();
      const both = async (ts: string, text: string) => {
        const post = { text, files: withFile.files };
        await deliver(fixture, message(ts, { ...post, subtype: "file_share" }));
        await deliver(fixture, mention(ts, post));
      };
      await both("100.000100", `<@${BOT_USER}> summarize this`);
      await drain(handle);
      expect(await mentionTurnsOf(fixture)).toHaveLength(1);
      expect((await leased()).input.text).toBe(
        "summarize this\n\n\u{1F4CE} F0PLAN",
      );
      await both("200.000100", `<@${BOT_USER}>`);
      await drain(handle);
      expect(await mentionTurnsOf(fixture)).toHaveLength(2);
      expect((await leased()).input.text).toBe("\u{1F4CE} F0PLAN");
    });

    test("a post with a file from someone who may not ask is refused as its text alone is, a file alone too", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      const { handle, notices } = handler();
      slack.users.set("U0GUEST", { isRestricted: true });
      slack.users.set("U0PARTNER", { teamId: "T0PARTNER" });
      const posts = [{}, withFile, { ...withFile, text: "" }];
      for (const user of ["U0GUEST", "U0PARTNER", "U0OTHER"]) {
        for (const [n, post] of posts.entries()) {
          await deliver(
            fixture,
            dmPost(`${n + 1}00.000100`, { ...post, user, channel: `D${user}` }),
          );
        }
      }
      await drain(handle);
      slack.users.delete("U0GUEST");
      slack.users.delete("U0PARTNER");
      expect(await mentionTurnsOf(fixture)).toEqual([]);
      expect(await sessionsOf(fixture)).toEqual([]);
      const [text, file, fileAlone] = posts.map((_, n) =>
        notices
          .filter(({ threadTs }) => threadTs === `${n + 1}00.000100`)
          .map(({ reason, slackUserId }) => `${slackUserId} ${reason}`)
          .sort(),
      );
      expect(text).toContain("U0GUEST guest_disabled");
      expect(file).toEqual(text);
      expect(fileAlone).toEqual(text);
    });

    test("rollout on: two top-level DMs of one person are two turns of one talk, and no session", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      const { handle } = handler();
      await deliver(fixture, dmPost("100.000100"));
      await deliver(fixture, dmPost("100.000200", { text: "and the budget" }));
      await drain(handle);
      expect(
        (await mentionTurnsOf(fixture)).map((turn) => turn.threadTs),
      ).toEqual([null, null]);
      const [first, second] = await turnPlacesOf(fixture);
      expect(first?.conversationId).toBe(second?.conversationId);
      expect(first?.topicId).toBe(second?.topicId);
      expect(await sessionsOf(fixture)).toEqual([]);
    });

    test("rollout on: a reply in a DM thread with no work is a turn of that thread's topic, not of the talk", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      const { handle } = handler();
      await deliver(fixture, dmPost("100.000100"));
      await deliver(fixture, dmPost("100.000300", { thread_ts: "100.000100" }));
      await drain(handle);
      await deliver(fixture, dmPost("100.000400", { thread_ts: "100.000100" }));
      await drain(handle);
      const [talk, reply, next, ...more] = await turnPlacesOf(fixture);
      expect(more).toEqual([]);
      expect(next).toBeDefined();
      expect(reply?.topicId).toBe(next?.topicId);
      expect(reply?.topicId).not.toBe(talk?.topicId);
      expect(await sessionsOf(fixture)).toEqual([]);
    });

    test("rollout on: a DM turn's permit and its model call are charged to the person who wrote it", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      // Another person than the agent's owner, so an owner's root would not
      // pass; a workspace owner, as a plain member has no right to ask.
      const memberId = randomUUID();
      await db.insert(users).values({
        id: memberId,
        email: `${memberId}@example.invalid`,
        displayName: "admin",
      });
      await db.insert(memberships).values({
        workspaceId: fixture.workspaceId,
        userId: memberId,
        role: "owner",
      });
      await db.insert(linkedAccounts).values({
        id: randomUUID(),
        workspaceId: fixture.workspaceId,
        userId: memberId,
        provider: "slack",
        externalTenant: TEAM,
        externalUserId: "U0MEMBER",
        verifiedVia: "slack_oidc",
        verifiedAt: new Date(),
      });
      await deliver(
        fixture,
        dmPost("100.000100", { channel: "D0MEMBER", user: "U0MEMBER" }),
      );
      await drain(handler().handle);
      expect(await turnPlacesOf(fixture)).toMatchObject([
        { kind: "dm", personUserId: memberId },
      ]);
      const taken = await leased();
      const [permit] = await db
        .select({
          rootKind: schema.conversationTurnPermits.rootKind,
          requesterUserId: schema.conversationTurnPermits.requesterUserId,
        })
        .from(schema.conversationTurnPermits)
        .where(eq(schema.conversationTurnPermits.turnId, taken.turn_id));
      expect(permit).toEqual({
        rootKind: "user",
        requesterUserId: memberId,
      });
      // The call the turn's model request asks for, as the proxy asks.
      const { auth } = taken.provider;
      if (auth.kind !== "egress_token") throw new Error(auth.kind);
      const granted = await createPostgresConversationCalls(
        db,
      ).authorizeTurnCallAtomic({
        tokenHash: hashConversationCallToken(auth.token),
        exchangeId: randomUUID(),
        callId: conversationCallIdSchema.parse(randomUUID()),
        reserveFor: () => ({
          reserve: conversationCallReserve({
            model: taken.model,
            maxTokens: taken.call.max_tokens,
            maxRequestBytes: 4_096,
          }),
          unmetered: false,
          pricedBy: "table",
        }),
      });
      expect(granted.outcome).toBe("ok");
      const calls = await db
        .select({
          rootKind: schema.conversationCalls.rootKind,
          requesterUserId: schema.conversationCalls.requesterUserId,
        })
        .from(schema.conversationCalls)
        .where(eq(schema.conversationCalls.agentId, fixture.agentId));
      expect(calls).toEqual([{ rootKind: "user", requesterUserId: memberId }]);
      // The runtime takes it: the DM is the instruction and the current post.
      expect(taken.input.text).toBe("what changed this week");
      const handed = await createTopicSessionChecks({
        progress: async () => ({ threadOnly: false, unseen: [] }),
        outsidersRead: async () => false,
        contexts: createPostgresTopicTurnContexts(db, async () => "internal"),
        turns: createPostgresConversationReadToolStore(db),
        instructions: () => Promise.resolve(""),
      }).handOut(taken, RUNTIME, true);
      expect(
        handed.fresh_input.text
          .split("\n")
          .filter((line) => line.startsWith("[now] ")),
      ).toEqual(["[now] what changed this week"]);
    });

    test("rollout on: a post in a DM thread bound to open work goes to its session, with no turn", async () => {
      const fixture = await agentInSlack("main", { rollout: "off" });
      const { handle } = handler();
      await deliver(fixture, dmPost("100.000100"));
      await drain(handle);
      await db
        .update(agents)
        .set({ conversationRollout: "on" })
        .where(eq(agents.id, fixture.agentId));
      await deliver(fixture, dmPost("100.000300", { thread_ts: "100.000100" }));
      await drain(handle);
      const [session, ...more] = await sessionsOf(fixture);
      expect(more).toEqual([]);
      expect((await turnsOf(session?.id)).map((turn) => turn.sequence)).toEqual(
        [1, 2],
      );
      expect(await mentionTurnsOf(fixture)).toEqual([]);
    });

    // The personal conversation setting machine: a DM while off.
    const dmsOff = (fixture: Fixture, dmEnabled: boolean) =>
      db
        .update(agents)
        .set({ dmEnabled })
        .where(eq(agents.id, fixture.agentId));
    const dmOffLines = (
      records: { threadTs: string; onceKey: string; notice: unknown }[],
    ) =>
      records.map(({ threadTs, onceKey, notice }) => ({
        day: onceKey.slice(-10),
        threadTs,
        notice,
      }));

    for (const rollout of ["on", "shadow", "off"] as const) {
      test(`one-to-one conversations off, rollout ${rollout}: a person's DM is no turn and no session, and is told once a day in their language`, async () => {
        const fixture = await agentInSlack("main", { rollout });
        await dmsOff(fixture, false);
        const { handle, notices, threadNotices } = handler();
        await deliver(fixture, dmPost("100.000100"));
        await deliver(fixture, dmPost("150.000100"));
        await deliver(fixture, dmPost("86500.000100"));
        await drain(handle);
        expect(await mentionTurnsOf(fixture)).toEqual([]);
        expect(await sessionsOf(fixture)).toEqual([]);
        expect(dmOffLines(threadNotices)).toEqual([
          {
            day: "1970-01-01",
            threadTs: "100.000100",
            notice: { message: "dmOff" },
          },
          {
            day: "1970-01-02",
            threadTs: "86500.000100",
            notice: { message: "dmOff" },
          },
        ]);
        expect(threadNotices.map((line) => line.readerSlackUserId)).toEqual([
          PERSON,
          PERSON,
        ]);
        expect(notices).toEqual([]);
      });
    }

    test("one-to-one conversations off: a reply in a DM thread bound to open work is not taken, the work keeps its turns, and the writer is told", async () => {
      const fixture = await agentInSlack("main", { rollout: "off" });
      const { handle, threadNotices } = handler();
      await deliver(fixture, dmPost("100.000100"));
      await drain(handle);
      await dmsOff(fixture, false);
      await deliver(fixture, dmPost("100.000300", { thread_ts: "100.000100" }));
      await drain(handle);
      const [session, ...more] = await sessionsOf(fixture);
      expect(more).toEqual([]);
      expect((await turnsOf(session?.id)).map((turn) => turn.sequence)).toEqual(
        [1],
      );
      expect(dmOffLines(threadNotices)).toEqual([
        {
          day: "1970-01-01",
          threadTs: "100.000100",
          notice: { message: "dmOff" },
        },
      ]);
    });

    test("one-to-one conversations off: a DM from someone of another organization is told nothing", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await dmsOff(fixture, false);
      slack.users.set("U0OUTSIDER", { teamId: "T0ELSEWHERE" });
      const { handle, notices, threadNotices } = handler();
      await deliver(fixture, dmPost("100.000100", { user: "U0OUTSIDER" }));
      await drain(handle);
      expect(await mentionTurnsOf(fixture)).toEqual([]);
      expect(await sessionsOf(fixture)).toEqual([]);
      expect(threadNotices).toEqual([]);
      expect(notices).toEqual([]);
    });

    test("one-to-one conversations on again: the next DM is a turn as before", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await dmsOff(fixture, false);
      const { handle, threadNotices } = handler();
      await deliver(fixture, dmPost("100.000100"));
      await drain(handle);
      await dmsOff(fixture, true);
      await deliver(fixture, dmPost("200.000100"));
      await drain(handle);
      expect(
        (await mentionTurnsOf(fixture)).map((turn) => turn.threadTs),
      ).toEqual([null]);
      expect(threadNotices).toHaveLength(1);
    });

    for (const rollout of ["off", "shadow"] as const) {
      test(`rollout ${rollout}: a DM opens its session as before, and no conversation turn`, async () => {
        const fixture = await agentInSlack("main", { rollout });
        await deliver(fixture, dmPost("100.000100"));
        await drain(handler().handle);
        expect(await sessionsOf(fixture)).toHaveLength(1);
        expect(await mentionTurnsOf(fixture)).toEqual([]);
        expect(slack.statuses).toEqual([]);
      });
    }

    for (const rollout of ["off", "shadow"] as const) {
      test(`rollout ${rollout}: a mention opens its session as before, and no conversation turn`, async () => {
        const fixture = await agentInSlack("main", { rollout });
        await deliver(fixture, mention("100.000100"));
        await drain(handler().handle);
        expect(await sessionsOf(fixture)).toHaveLength(1);
        expect(await mentionTurnsOf(fixture)).toEqual([]);
        expect(slack.statuses).toEqual([]);
      });
    }

    // The rollout switch machine: shadow → on → shadow
    // by the switch, as an owner changes it.
    test("rollout shadow → on → shadow: the mention turn not taken yet is cancelled, the next mention opens its session, and work opened before goes on", async () => {
      const fixture = await agentInSlack("main", { rollout: "shadow" });
      const { handle } = handler();
      const place = {
        workspaceId: fixture.workspaceId,
        agentId: fixture.agentId,
      };
      await deliver(fixture, mention("100.000100"));
      await drain(handle);
      const [work] = await sessionsOf(fixture);
      expect(work).toBeDefined();
      expect(
        await schema.setConversationRollout(db, {
          ...place,
          rollout: "on",
          by: { userId: fixture.ownerId },
        }),
      ).toMatchObject({ outcome: "changed", reportModesKept: 1 });
      // The work's thread keeps the mode it began with.
      expect((await links()).map((link) => link.reportMode)).toEqual([
        "per_step",
      ]);
      await deliver(fixture, mention("100.000300"));
      await drain(handle);
      const [turn] = await mentionTurnsOf(fixture);
      expect(turn).toMatchObject({ state: "running", threadTs: "100.000300" });
      expect(
        await queue().outcome(turn?.id as ConversationTurnId, new Date()),
      ).toBe("pending");
      expect(
        await schema.setConversationRollout(db, {
          ...place,
          rollout: "shadow",
          by: { userId: fixture.ownerId },
        }),
      ).toMatchObject({ outcome: "changed", cancelledTurns: 1 });
      expect(
        await queue().outcome(turn?.id as ConversationTurnId, new Date()),
      ).toEqual({ outcome: "failed", reason: "rollout_lowered" });
      expect((await mentionTurnsOf(fixture))[0]?.state).toBe("no_decision");
      // No runtime takes it.
      expect(
        await queue().lease({
          runtimeId: RUNTIME,
          now: new Date(),
          leaseMs: CONVERSATION_TURN_LEASE_MS,
        }),
      ).toBeNull();
      // The next mention takes the current path: its own session.
      await deliver(fixture, mention("100.000500"));
      await drain(handle);
      expect(await sessionsOf(fixture)).toHaveLength(2);
      expect(await mentionTurnsOf(fixture)).toHaveLength(1);
      // The work opened before takes its thread's reply as before.
      await deliver(
        fixture,
        message("100.000600", { thread_ts: "100.000100", text: "and more" }),
      );
      await drain(handle);
      expect((await turnsOf(work?.id)).map((row) => row.message).at(-1)).toBe(
        "and more",
      );
    });
  },
);
