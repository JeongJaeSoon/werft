import { describe, expect, test } from "bun:test";
import { createHmac, randomUUID } from "node:crypto";
import {
  createOutboxSlackNoticeSink,
  createSlackBotApi,
  createSlackEventsService,
  SLACK_OUTBOX_MESSAGES,
} from "@werft-ai/chat-slack";
import { openSlackEventsGate } from "@werft-ai/chat-slack/testing/slack";
import {
  type ConversationId,
  type ConversationInputId,
  type ConversationTopicId,
  clientMessageIdSchema,
  SLACK_CUT_TURN_OUTSIDE,
  SLACK_NOTICE_MESSAGES,
  slackMirrorCorrelationIdSchema,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createPostgresAgentIdentityStore,
  createPostgresSlackAppStore,
  createPostgresSlackInboundEventStore,
  createPostgresSlackOutboxStore,
  createPostgresSurfaceBindingStore,
  type Database,
  linkedAccounts,
  memberships,
  sessionLinks,
  sessions,
  slackOutbox,
  turns,
  users,
} from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { settleSession } from "@werft-ai/db/testing/sessions";
import { searchPasses } from "@werft-ai/platform";
import { slackEventEnvelope } from "@werft-ai/testkit/fakes/slack";
import { and, eq, sql } from "drizzle-orm";
import { drizzle as drizzlePostgres } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import { eventNeutralizer } from "../api/neutral-fields.ts";
import { TEST_RUNTIMES } from "../testing/catalog.ts";
import { copyFirstTurn } from "../testing/copy-first-turn.ts";
import {
  seedSettings,
  settingsCatalog,
  settingsDocument,
} from "../testing/settings.ts";
import {
  APP_ID,
  addTurn,
  agentInSlack,
  answeredThrough,
  askFrom,
  CHANNEL,
  CONSOLE,
  db,
  ENGINES,
  endTurn,
  type Fixture,
  key,
  logger,
  mention,
  outboxPass,
  PERSON,
  posted,
  rows,
  STRANGER,
  sessionOf,
  slack,
  TEAM,
  THREAD,
  TRANSACTION,
  text,
  toolUse,
  turnsReadPerLink,
  useDatabase,
  useSlack,
  waitedToStart,
} from "./test-support/outbox-stack.ts";

useSlack({
  settleSession,
  seedSettings,
  settingsDocument,
  settingsCatalog,
  TEST_RUNTIMES,
  copyFirstTurn,
});

describe.each(ENGINES)("the Slack outbox on %s", (engine) => {
  useDatabase(engine);

  test("a completed turn answers once in its thread, escaped, with its link, and clears the status", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await endTurn(sessionId, 1, "completed", [
      [text("Let me look."), toolUse],
      [
        text(
          "Done: ping <!here>, <@U0ELSE> and <@U0OWNER>, but `<!here>` stays code.",
        ),
      ],
    ]);

    expect(await outboxPass()).toMatchObject({ enqueued: 1, sent: 1 });
    expect(await outboxPass()).toMatchObject({ enqueued: 0, claimed: 0 });

    expect(posted()).toEqual([
      {
        method: "chat.postMessage",
        channelId: CHANNEL,
        threadTs: THREAD,
        userId: null,
        // The group mention goes; the one in code stays escaped.
        text: `Done: ping, &lt;@U0ELSE&gt; and <@${PERSON}>, but \`&lt;!here&gt;\` stays code.\n\n<${CONSOLE}/sessions/${sessionId}|${SLACK_OUTBOX_MESSAGES.ko.link}>`,
        ts: expect.any(String),
        options: {
          // A task's answer goes under "agent [task]", the session's
          // title cut from the mention.
          username: "Notes [summarize the thread]",
          link_names: "false",
          unfurl_links: "false",
          unfurl_media: "false",
        },
      },
    ]);
    const [row, ...others] = await rows();
    expect(others).toEqual([]);
    const [link] = await db.select().from(sessionLinks);
    expect(row).toMatchObject({
      kind: "reply",
      sessionLinkId: link?.id,
      status: "sent",
      slackTs: posted()[0]?.ts,
      attempts: 1,
      claimToken: null,
      leaseExpiresAt: null,
    });
    expect(slack.statuses.at(-1)).toEqual({
      channelId: CHANNEL,
      threadTs: THREAD,
      status: "active",
    });
  });

  test("a reply stored before the neutral fields still answers with its text", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await endTurn(sessionId, 1, "completed", [
      [{ message: { content: [{ type: "text", text: "From before." }] } }],
    ]);
    const neutralize = eventNeutralizer(logger);
    expect(
      await outboxPass({
        outbox: createPostgresSlackOutboxStore(db, { neutralize }),
      }),
    ).toMatchObject({ enqueued: 1, sent: 1 });
    expect(posted()[0]?.text).toStartWith("From before.");
  });

  test("a turn that ended while the role was down for days still answers once", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    await endTurn(await sessionOf(fixture), 1, "completed", [[text("late")]]);
    await db
      .update(turns)
      .set({ endedAt: sql`now() - interval '3 days'` })
      .where(eq(turns.status, "completed"));
    expect(await outboxPass()).toMatchObject({ enqueued: 1, sent: 1 });
    expect(await outboxPass()).toMatchObject({ enqueued: 0 });
    expect(posted()).toHaveLength(1);
  });

  test("turns that started at the same instant answer in their thread's order", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    // Turn 3 gets the lower id: id order is not the thread's order.
    await addTurn(sessionId, 3);
    await addTurn(sessionId, 2);
    for (const sequence of [1, 2, 3]) {
      await endTurn(sessionId, sequence, "completed", [
        [text(`answer ${sequence}`)],
      ]);
    }

    expect(await outboxPass()).toMatchObject({ enqueued: 3, sent: 3 });
    expect(posted().map((message) => message.text.split("\n")[0])).toEqual([
      "answer 1",
      "answer 2",
      "answer 3",
    ]);
  });

  test("a turn still running holds the thread's mark, and answers once it ends", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await endTurn(sessionId, 1, "completed", [[text("answer 1")]]);
    await addTurn(sessionId, 2);
    expect(await outboxPass()).toMatchObject({ sent: 1 });
    expect(await outboxPass()).toMatchObject({ enqueued: 0 });
    expect(await answeredThrough()).toBe(1);

    await addTurn(sessionId, 3);
    await endTurn(sessionId, 3, "completed", [[text("answer 3")]]);
    expect(await outboxPass()).toMatchObject({ sent: 1 });
    expect(await outboxPass()).toMatchObject({ enqueued: 0 });
    expect(await answeredThrough()).toBe(1);

    await endTurn(sessionId, 2, "completed", [[text("answer 2")]]);
    expect(await outboxPass()).toMatchObject({ sent: 1 });
    await outboxPass();
    expect(await answeredThrough()).toBe(3);
    expect(posted().map((message) => message.text.split("\n")[0])).toEqual([
      "answer 1",
      "answer 3",
      "answer 2",
    ]);
  });

  test("a turn the platform queued, with no channel or actor, answers in the thread too", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await endTurn(sessionId, 1, "completed", [[text("pushing next turn")]]);
    // A push continuation or an approved push's follow-up turn.
    await addTurn(sessionId, 2);
    await db
      .update(turns)
      .set({ channel: null, actorId: null })
      .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 2)));
    await endTurn(sessionId, 2, "completed", [[text("PR opened")]]);

    await outboxPass();
    await outboxPass();
    expect(posted().map((message) => message.text.split("\n")[0])).toEqual([
      "pushing next turn",
      "PR opened",
    ]);
    expect(await answeredThrough()).toBe(2);
  });

  test("behind a turn holding the mark, answers past one pass's batch still go", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    // Turn 1 runs on; 2 to 14 end, more than a pass's batch of 10.
    for (let sequence = 2; sequence <= 14; sequence += 1) {
      await addTurn(sessionId, sequence);
      await endTurn(sessionId, sequence, "completed", [
        [text(`answer ${sequence}`)],
      ]);
    }
    for (let pass = 0; pass < 3; pass += 1) await outboxPass();
    expect(posted()).toHaveLength(13);
    expect(await answeredThrough()).toBe(0);
  });

  test("an unknown outcome later confirmed completed still answers", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await db
      .update(turns)
      .set({ status: "outcome_unknown", endedAt: new Date() })
      .where(eq(turns.sessionId, sessionId));
    expect(await outboxPass()).toMatchObject({ sent: 1 });
    await outboxPass();
    expect(await answeredThrough()).toBe(0);

    // An operator's confirm_completed.
    await endTurn(sessionId, 1, "completed", [[text("answer 1")]]);
    expect(await outboxPass()).toMatchObject({ sent: 1 });
    // No checkpoint yet, so the unknown turn's notice says how to start over.
    expect(posted().map((message) => message.text.split("\n")[0])).toEqual([
      SLACK_NOTICE_MESSAGES.ko.startFresh,
      "answer 1",
    ]);
  });

  test("an unknown outcome reported after its session closed says nothing of its own", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await db
      .update(turns)
      .set({ status: "outcome_unknown", endedAt: new Date() })
      .where(eq(turns.sessionId, sessionId));
    await db
      .update(sessions)
      .set({ admissionState: "closed", status: "stopped" })
      .where(eq(sessions.id, sessionId));
    expect(await outboxPass()).toMatchObject({ sent: 0 });
    expect(posted()).toEqual([]);
  });

  test("cancelled, interrupted and pre-link turns move the mark past them", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await endTurn(sessionId, 1, "completed", [[text("answer 1")]]);
    for (const sequence of [2, 3, 4, 5]) await addTurn(sessionId, sequence);
    for (const [sequence, status] of [
      [2, "cancelled"],
      [3, "interrupted"],
    ] as const) {
      await db
        .update(turns)
        .set({ status, endedAt: new Date() })
        .where(
          and(eq(turns.sessionId, sessionId), eq(turns.sequence, sequence)),
        );
    }
    await endTurn(sessionId, 4, "completed", [[text("before the link")]]);
    await db
      .update(turns)
      .set({ createdAt: sql`now() - interval '1 day'` })
      .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 4)));
    await endTurn(sessionId, 5, "completed", [[text("answer 5")]]);

    expect(await outboxPass()).toMatchObject({ sent: 2 });
    await outboxPass();
    expect(await answeredThrough()).toBe(5);
    expect(posted().map((message) => message.text.split("\n")[0])).toEqual([
      "answer 1",
      "answer 5",
    ]);
  });

  // Known order gap, left for later: a reply waiting out a backoff does not
  // hold back the next reply in its thread.
  test("a reply in backoff lets the thread's next reply go first", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await endTurn(sessionId, 1, "completed", [[text("answer 1")]]);
    slack.failures.set("chat.postMessage", "internal_error");
    expect(await outboxPass()).toMatchObject({ retried: 1 });
    slack.failures.clear();
    await addTurn(sessionId, 2);
    await endTurn(sessionId, 2, "completed", [[text("answer 2")]]);
    expect(await outboxPass()).toMatchObject({ sent: 1 });
    await db.update(slackOutbox).set({ nextAttemptAt: sql`now()` });
    expect(await outboxPass()).toMatchObject({ sent: 1 });
    expect(
      posted()
        .filter((message) => message.ts !== undefined)
        .map((message) => message.text.split("\n")[0]),
    ).toEqual(["answer 2", "answer 1"]);
  });

  test("the pass reads only linked sessions' turns and untold uncertain rows by index", async () => {
    if (engine !== "PostgreSQL") return;
    const plans: string[] = [];
    const traced = drizzlePostgres(
      (db as unknown as { $client: Pool }).$client,
      {
        schema: tables,
        logger: {
          logQuery: (query, params) => {
            if (TRANSACTION.test(query)) return;
            plans.push(JSON.stringify({ query, params }));
          },
        },
      },
    ) as unknown as Database;
    const outbox = createPostgresSlackOutboxStore(traced);
    await outbox.unansweredTurns(10);
    await outbox.unpostedInstructions(10);
    await outbox.untoldUncertain(10);
    const explainAs = async (captured: string | undefined, format: string) => {
      const { query, params } = JSON.parse(captured ?? "{}");
      const client = await (
        db as unknown as { $client: Pool }
      ).$client.connect();
      try {
        // Tables this small would be read whole; ask which index it would use.
        await client.query("SET enable_seqscan = off");
        const { rows } = await client.query(
          `EXPLAIN (COSTS OFF, FORMAT ${format}) ${query}`,
          params,
        );
        return rows;
      } finally {
        client.release(true);
      }
    };
    const explain = async (captured: string | undefined) =>
      (await explainAs(captured, "TEXT"))
        .map((row) => row["QUERY PLAN"])
        .join("\n");
    // Answers, then instructions.
    for (const captured of plans.slice(0, 2)) {
      const turnsPlan = await explain(captured);
      // The open turns found per link are fetched by id, or by the link's
      // session with the ids as a filter: the turns row width alone tips the
      // planner between the two. Neither reads turns outside linked sessions.
      const [{ "QUERY PLAN": json }] = await explainAs(captured, "JSON");
      expect(turnsReadPerLink(json[0].Plan)).toBe(true);
      expect(turnsPlan).not.toMatch(
        /Seq Scan on turns|Index Scan using turns_pkey on turns\s+Filter/,
      );
      // Ranged on the link and its mark, not a walk of the whole index.
      expect(turnsPlan).toMatch(
        /turns_session_sequence_uniq[\s\S]*Index Cond: \(\(session_id = [^)]+\) AND \(sequence > /,
      );
    }
    expect(await explain(plans.at(-1))).toContain("slack_outbox_uncertain_idx");
  });

  test("a web instruction goes to the thread once, under its sender's name and image, before its answer", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await endTurn(sessionId, 1, "completed", [[text("First.")]]);
    await outboxPass();
    slack.users.set(PERSON, { image48: "https://avatars.example/owner.png" });

    await askFrom(sessionId, 2, "web", "Add a test, <!here>", true);
    expect(await outboxPass()).toMatchObject({ enqueued: 1, sent: 1 });
    expect(await outboxPass()).toMatchObject({ enqueued: 0, claimed: 0 });
    await endTurn(sessionId, 2, "completed", [[text("Added.")]]);
    await outboxPass();

    const thread = posted().slice(1);
    expect(
      thread.map(({ threadTs, text, options }) => ({
        threadTs,
        text,
        username: options.username,
        icon_url: options.icon_url,
      })),
    ).toEqual([
      {
        threadTs: THREAD,
        // The name shows once, as the sender, not again in the text.
        // A group mention leaves even a person's instruction.
        text: "Add a test,",
        username: "owner (웹 콘솔)",
        icon_url: "https://avatars.example/owner.png",
      },
      {
        threadTs: THREAD,
        text: expect.stringMatching(/^Added\./),
        username: "Notes [summarize the thread]",
        icon_url: undefined,
      },
    ]);
    // As mock Slack serves it: the sender's name once, in the whole message.
    const served = (
      (await (
        await fetch(`${slack.url.replace(/\/api$/, "")}/fake/messages`)
      ).json()) as { messages: { text: string; options: object }[] }
    ).messages[1];
    expect(JSON.stringify(served).split("owner (웹 콘솔)")).toHaveLength(2);
    // Turn 1 came from Slack: it is already in the thread.
    expect(
      (await rows()).map(({ kind, dedupeKey }) => [kind, dedupeKey]),
    ).toEqual([
      ["reply", expect.stringMatching(/^reply:.*:1$/)],
      ["instruction", expect.stringMatching(/^instruction:.*:2$/)],
      ["reply", expect.stringMatching(/^reply:.*:2$/)],
    ]);
  });

  test("an answer that ended before its instruction went still follows it; a key no person made shows as API", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await endTurn(sessionId, 1, "completed", [[text("First.")]]);
    await outboxPass();

    await askFrom(sessionId, 2, "api", "Run the checks", false);
    await endTurn(sessionId, 2, "completed", [[text("Checks pass.")]]);
    // The answer is enqueued once its instruction has gone.
    expect(await outboxPass()).toMatchObject({ enqueued: 1, sent: 1 });
    expect(await outboxPass()).toMatchObject({ enqueued: 1, sent: 1 });

    expect(
      posted()
        .slice(1)
        .map(({ text, options }) => [text.split("\n")[0], options.username]),
    ).toEqual([
      ["Run the checks", "API"],
      [expect.stringMatching(/^Checks pass\./), "Notes [summarize the thread]"],
    ]);
  });

  test("an answer waits for its instruction when a pass's batch did not reach it", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await endTurn(sessionId, 1, "completed", [[text("First.")]]);
    await outboxPass();
    await askFrom(sessionId, 2, "web", "Second", true);
    await askFrom(sessionId, 3, "web", "Third", true);
    await endTurn(sessionId, 3, "completed", [[text("Third done.")]]);

    for (let pass = 0; pass < 3; pass += 1) {
      await outboxPass({ batchSize: 1 });
    }

    const sent = await rows();
    expect(
      sent.map(({ dedupeKey, status }) => [
        dedupeKey.replace(/:.*:/, ":"),
        status,
      ]),
    ).toEqual([
      ["reply:1", "sent"],
      ["instruction:2", "sent"],
      ["instruction:3", "sent"],
      ["reply:3", "sent"],
    ]);
    expect(sent.map((row) => row.slackTs)).toEqual(
      posted().map(({ ts }) => ts),
    );
  });

  test("an answer waits while its instruction backs off", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await endTurn(sessionId, 1, "completed", [[text("First.")]]);
    await outboxPass();
    await askFrom(sessionId, 2, "web", "Second", true);
    await endTurn(sessionId, 2, "completed", [[text("Second done.")]]);

    slack.failures.set("chat.postMessage", "internal_error");
    await outboxPass();
    slack.failures.clear();
    expect((await rows()).map(({ kind, status }) => [kind, status])).toEqual([
      ["reply", "sent"],
      ["instruction", "pending"],
    ]);

    await db
      .update(slackOutbox)
      .set({ nextAttemptAt: new Date() })
      .where(eq(slackOutbox.kind, "instruction"));
    await outboxPass();
    await outboxPass();
    expect(
      posted()
        .slice(1)
        .map(({ text }) => text.split("\n")[0]),
    ).toEqual(["Second", "Second done."]);
  });

  test("a failed turn gets one failure notice with its link", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await endTurn(sessionId, 1, "failed");
    await outboxPass();
    await outboxPass();
    expect(posted().map((message) => message.text)).toEqual([
      `${SLACK_NOTICE_MESSAGES.ko.failed}\n\n<${CONSOLE}/sessions/${sessionId}|${SLACK_OUTBOX_MESSAGES.ko.link}>`,
    ]);
    expect((await rows()).map((row) => row.kind)).toEqual(["failure_notice"]);
  });

  describe("a request that starts late", () => {
    const LATE = SLACK_NOTICE_MESSAGES.ko.startLate;
    const lines = () => posted().map(({ text }) => text.split("\n")[0]);
    const started = (sessionId: string) =>
      db
        .update(turns)
        .set({ status: "running", startedAt: sql`now()` })
        .where(eq(turns.sessionId, sessionId));
    const editsDue = async () => {
      await db
        .update(slackOutbox)
        .set({ nextAttemptAt: sql`now()`, settleNextAt: null });
      await db.execute(
        sql`UPDATE slack_outbox_rate_blocks SET blocked_until = now() - interval '1 second'`,
      );
    };

    test("is told in its thread once, past a minute, and the line goes once it starts", async () => {
      const fixture = await agentInSlack();
      await mention(fixture, THREAD);
      const sessionId = await sessionOf(fixture);
      const taken = slack.deletions.length;
      await waitedToStart(sessionId, 50);
      await outboxPass();
      expect(lines()).toEqual([]);

      await waitedToStart(sessionId, 61);
      await outboxPass();
      await outboxPass();
      expect(lines()).toEqual([LATE]);
      expect(slack.deletions.slice(taken)).toEqual([]);

      // Slack refuses the removal for now: it is asked again.
      await started(sessionId);
      slack.failures.set("chat.delete", "internal_error");
      await editsDue();
      await outboxPass();
      expect(slack.deletions.slice(taken)).toEqual([]);
      slack.failures.clear();
      await editsDue();
      await outboxPass();
      await editsDue();
      await outboxPass();
      expect(slack.deletions.slice(taken)).toEqual([
        { channelId: CHANNEL, ts: posted()[0]?.ts as string },
      ]);
      expect(lines()).toEqual([LATE]);
    });

    test("that starts before the line went is told nothing", async () => {
      const fixture = await agentInSlack();
      await mention(fixture, THREAD);
      const sessionId = await sessionOf(fixture);
      await waitedToStart(sessionId, 61);
      await outboxPass({ botToken: null });
      await started(sessionId);
      const taken = slack.deletions.length;
      await editsDue();
      await outboxPass();
      expect(lines()).toEqual([]);
      expect(slack.deletions).toHaveLength(taken);
    });

    test("leaves no such line in a thread muted since", async () => {
      const fixture = await agentInSlack();
      await mention(fixture, THREAD);
      const sessionId = await sessionOf(fixture);
      await waitedToStart(sessionId, 61);
      await outboxPass();
      const taken = slack.deletions.length;
      await db.update(sessionLinks).set({ muted: true });
      await started(sessionId);
      await editsDue();
      await outboxPass();
      expect(slack.deletions).toHaveLength(taken + 1);
    });
  });

  test("a turn that found no room ends with the no-room notice", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await endTurn(sessionId, 1, "failed");
    await db
      .update(turns)
      .set({ terminalReason: "no_capacity" })
      .where(eq(turns.sessionId, sessionId));
    await outboxPass();
    expect(posted().map((message) => message.text)).toEqual([
      `${SLACK_NOTICE_MESSAGES.ko.noCapacity}\n\n<${CONSOLE}/sessions/${sessionId}|${SLACK_OUTBOX_MESSAGES.ko.link}>`,
    ]);
  });

  test("a turn its worker's lost lease ended is told once, with the button that goes on from it", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await endTurn(sessionId, 1, "failed");
    await db
      .update(turns)
      .set({ terminalReason: "worker_ownership_lost" })
      .where(eq(turns.sessionId, sessionId));
    await outboxPass();
    await outboxPass();
    const sent = posted();
    expect(sent.map((message) => message.text)).toEqual([
      `${SLACK_NOTICE_MESSAGES.ko.ownershipLost} ${SLACK_CUT_TURN_OUTSIDE.ko.alone}\n\n<${CONSOLE}/sessions/${sessionId}|${SLACK_OUTBOX_MESSAGES.ko.link}>`,
    ]);
    // The blocks go to Slack as one JSON field.
    expect(
      String((sent[0] as { options?: { blocks?: string } }).options?.blocks),
    ).toContain('"action_id":"turn.continue"');
    expect(JSON.stringify(sent[0])).not.toContain(
      SLACK_NOTICE_MESSAGES.ko.failed,
    );
    expect(
      (await rows()).map((row) => [row.kind, row.status, row.dedupeKey]),
    ).toEqual([
      ["failure_notice", "sent", expect.stringMatching(/^failure:.+:1$/)],
    ]);
  });

  test("a resume that found no room says the session stays paused", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await endTurn(sessionId, 1, "failed");
    await db
      .update(turns)
      .set({ terminalReason: "no_capacity" })
      .where(eq(turns.sessionId, sessionId));
    await db
      .update(sessions)
      .set({ admissionState: "paused" })
      .where(eq(sessions.id, sessionId));
    await outboxPass();
    expect(posted().map((message) => message.text)).toEqual([
      `${SLACK_NOTICE_MESSAGES.ko.noCapacityPaused}\n\n<${CONSOLE}/sessions/${sessionId}|${SLACK_OUTBOX_MESSAGES.ko.link}>`,
    ]);
  });

  test("a person with no saved language reads English", async () => {
    const fixture = await agentInSlack();
    await db.update(users).set({ locale: null });
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await endTurn(sessionId, 1, "failed");
    await outboxPass();
    expect(posted().map((message) => message.text)).toEqual([
      `${SLACK_NOTICE_MESSAGES.en.failed}\n\n<${CONSOLE}/sessions/${sessionId}|${SLACK_OUTBOX_MESSAGES.en.link}>`,
    ]);
  });

  test("a thread reads in the language of whoever started the session", async () => {
    const fixture = await agentInSlack();
    // The fixture's one user, the person who mentions the agent.
    await db.update(users).set({ locale: "en" });
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await endTurn(sessionId, 1, "failed");
    await outboxPass();
    await askFrom(sessionId, 2, "web", "Try again", true);
    await outboxPass();
    await db.update(users).set({ locale: "ja" });
    await askFrom(sessionId, 3, "web", "Once more", true);
    await outboxPass();
    expect(posted().map((message) => message.text)).toEqual([
      `We couldn't process the request right now. Try again shortly\n\n<${CONSOLE}/sessions/${sessionId}|Open on the web>`,
      "Try again",
      "Once more",
    ]);
    expect(posted()[2]?.options.username).toBe("owner (Webコンソール)");
    expect(posted()[1]?.options.username).toBe("owner (Web console)");

    const [row] = await rows();
    expect(row?.body).toMatchObject({ locale: "en" });
  });

  test("a refusal's reader is the user their Slack account is linked to", async () => {
    const fixture = await agentInSlack();
    const outbox = createPostgresSlackOutboxStore(db);
    const reader = (slackUserId: string) =>
      outbox.readerLocale({
        workspaceId: fixture.workspaceId,
        teamId: TEAM,
        surfaceUserId: slackUserId,
      });
    await db.update(users).set({ locale: null });
    expect(await reader(PERSON)).toBeNull();
    await db.update(users).set({ locale: "ja" });
    expect(await reader(PERSON)).toBe("ja");
    expect(await reader(STRANGER)).toBeNull();
    await db.update(linkedAccounts).set({ status: "stale" });
    expect(await reader(PERSON)).toBe("ja");
    await db.update(linkedAccounts).set({
      status: "revoked",
      revokedAt: new Date(),
      revokedReason: "unlinked",
    });
    expect(await reader(PERSON)).toBeNull();
    expect(
      await outbox.readerLocale({
        workspaceId: randomUUID(),
        teamId: TEAM,
        surfaceUserId: PERSON,
      }),
    ).toBeNull();
  });

  test.each(["ko", "ja", "en"] as const)(
    "a stop's thread lines read in the %s of the person who stopped",
    async (locale) => {
      const fixture = await agentInSlack();
      await db.update(users).set({ locale });
      const [installation] = await db
        .select({ id: schema.slackInstallations.id })
        .from(schema.slackInstallations)
        .where(eq(schema.slackInstallations.workspaceId, fixture.workspaceId));
      if (!installation) throw new Error("no installation");
      const sink = createOutboxSlackNoticeSink(
        createPostgresSlackOutboxStore(db),
      );
      const messages = ["sessionStopped", "taskStoppedBeforeStart"] as const;
      for (const [index, message] of messages.entries()) {
        await sink.recordInThread({
          workspaceId: fixture.workspaceId,
          agentId: fixture.agentId,
          installationId: installation.id,
          slackAppId: fixture.slackAppId,
          teamId: TEAM,
          channelId: CHANNEL,
          threadTs: THREAD,
          sessionId: null,
          sessionLinkId: null,
          notice: { message },
          onceKey: `stop:${index}`,
          readerSlackUserId: PERSON,
        });
      }
      expect(
        (await rows()).map((row) => [row.kind, row.slackUserId, row.body]),
      ).toEqual(
        messages.map((message) => [
          "failure_notice",
          null,
          {
            tells: message,
            text: SLACK_NOTICE_MESSAGES[locale][message],
            locale,
            under_stop: "goes",
          },
        ]),
      );
    },
  );

  test("a failure notice whose send outlived its lease still clears the status", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    await endTurn(await sessionOf(fixture), 1, "failed");
    const outbox = createPostgresSlackOutboxStore(db);
    await outboxPass({ botToken: null });
    const [claim] = await outbox.claim({ limit: 10, leaseMs: 30_000 });
    if (!claim) throw new Error("nothing claimed");
    expect(await outbox.beginSend(claim)).toMatchObject({
      agentName: "Notes",
    });
    await db
      .update(slackOutbox)
      .set({ leaseExpiresAt: sql`now() - interval '1 second'` });
    slack.statuses.length = 0;

    expect(await outboxPass()).toMatchObject({ uncertain: 1, claimed: 0 });
    expect(posted()).toEqual([]);
    expect(slack.statuses).toEqual([
      { channelId: CHANNEL, threadTs: THREAD, status: "active" },
    ]);
  });

  describe("a deleted source", () => {
    const workspaceOf = async (sessionId: string) => {
      const [session] = await db
        .select({ workspaceId: sessions.workspaceId })
        .from(sessions)
        .where(eq(sessions.id, sessionId));
      return session?.workspaceId ?? "";
    };
    const marks = () => schema.createPostgresSlackSourceMarkStore(db);
    const statuses = async () =>
      (await rows())
        .filter((row) => row.kind === "reply")
        .map((row) => [row.status, row.errorCode]);

    test("a reply waiting in the outbox is never sent once the message it answers is deleted", async () => {
      const fixture = await agentInSlack();
      await mention(fixture, THREAD);
      const sessionId = await sessionOf(fixture);
      await endTurn(sessionId, 1, "completed", [[text("hi")]]);
      await outboxPass({ botToken: null });
      expect(await statuses()).toEqual([["pending", null]]);
      await marks().markDeleted({
        workspaceId: await workspaceOf(sessionId),
        teamId: TEAM,
        channelId: CHANNEL,
        ts: THREAD,
        at: new Date(),
      });

      expect(await outboxPass()).toMatchObject({ voided: 1, sent: 0 });
      expect(posted()).toEqual([]);
      expect(await statuses()).toEqual([
        ["voided_by_delete", "source_deleted"],
      ]);
      // Settled: a later pass neither sends it nor tells the thread.
      expect(await outboxPass()).toMatchObject({ claimed: 0, voided: 0 });
      expect(posted()).toEqual([]);
    });

    test("a reply sent before the delete stays as it went; the next turn's reply, inheriting the message, is voided", async () => {
      const fixture = await agentInSlack();
      await mention(fixture, THREAD);
      const sessionId = await sessionOf(fixture);
      await endTurn(sessionId, 1, "completed", [[text("first")]]);
      expect(await outboxPass()).toMatchObject({ sent: 1 });
      await mention(fixture, "100.000200");
      await endTurn(sessionId, 2, "completed", [[text("second")]]);
      await outboxPass({ botToken: null });
      const before = posted().length;
      await marks().markDeleted({
        workspaceId: await workspaceOf(sessionId),
        teamId: TEAM,
        channelId: CHANNEL,
        ts: THREAD,
        at: new Date(),
      });

      expect(await outboxPass()).toMatchObject({ voided: 1, sent: 0 });
      expect(posted()).toHaveLength(before);
      expect(await statuses()).toEqual([
        ["sent", null],
        ["voided_by_delete", "source_deleted"],
      ]);
    });

    test("an overflowed set is judged by its own turn and those before, not by a later turn's message", async () => {
      const fixture = await agentInSlack();
      await mention(fixture, THREAD);
      const sessionId = await sessionOf(fixture);
      await endTurn(sessionId, 1, "completed", [[text("first")]]);
      // Turn 2 is in before turn 1's reply is written.
      await mention(fixture, "100.000200");
      await outboxPass({ botToken: null });
      // As a session past the set's key limit stores them.
      await db.execute(sql`
        UPDATE turns SET sources = sources || '{"overflow": true}'::jsonb
        WHERE session_id = ${sessionId}::uuid`);
      await db.execute(sql`
        UPDATE slack_outbox SET sources = sources || '{"overflow": true}'::jsonb`);
      const [reply] = await rows();
      expect(reply).toMatchObject({ kind: "reply", sourcesTurn: 1 });
      await marks().markDeleted({
        workspaceId: await workspaceOf(sessionId),
        teamId: TEAM,
        channelId: CHANNEL,
        ts: "100.000200",
        at: new Date(),
      });

      // Turn 1's reply, and the word that turn 2 was stopped.
      expect(await outboxPass()).toMatchObject({ sent: 2, voided: 0 });
      expect(await statuses()).toEqual([["sent", null]]);
      expect(
        (await rows())
          .filter((row) => row.kind !== "reply")
          .map((row) => [
            row.kind,
            row.status,
            Object.values(SLACK_NOTICE_MESSAGES).some(
              (said) => said.outsideSourceDeleted === row.body.text,
            ),
          ]),
      ).toEqual([["failure_notice", "sent", true]]);
    });

    test("an overflowed set is still judged by an earlier turn's message it no longer lists", async () => {
      const fixture = await agentInSlack();
      await mention(fixture, THREAD);
      const sessionId = await sessionOf(fixture);
      await endTurn(sessionId, 1, "completed", [[text("first")]]);
      await mention(fixture, "100.000200");
      await endTurn(sessionId, 2, "completed", [[text("second")]]);
      await outboxPass({ botToken: null });
      // Past the key limit the set keeps its first keys: here, none of turn 1.
      await db.execute(sql`
        UPDATE slack_outbox
        SET sources = jsonb_build_object('direct', sources->'direct',
          'inherited', '[]'::jsonb, 'overflow', true)`);
      await marks().markDeleted({
        workspaceId: await workspaceOf(sessionId),
        teamId: TEAM,
        channelId: CHANNEL,
        ts: THREAD,
        at: new Date(),
      });

      expect(await outboxPass()).toMatchObject({ voided: 2, sent: 0 });
      expect(posted()).toEqual([]);
      expect(await statuses()).toEqual([
        ["voided_by_delete", "source_deleted"],
        ["voided_by_delete", "source_deleted"],
      ]);
    });

    test("an edit of the message holds back no reply", async () => {
      const fixture = await agentInSlack();
      await mention(fixture, THREAD);
      const sessionId = await sessionOf(fixture);
      await endTurn(sessionId, 1, "completed", [[text("hi")]]);
      await outboxPass({ botToken: null });
      await marks().markEdited({
        workspaceId: await workspaceOf(sessionId),
        teamId: TEAM,
        channelId: CHANNEL,
        ts: THREAD,
        at: new Date(),
      });

      expect(await outboxPass()).toMatchObject({ sent: 1, voided: 0 });
      expect(await statuses()).toEqual([["sent", null]]);
    });

    test.skipIf(engine === "PGlite")(
      "a send waits for a delete under way and is voided by it",
      async () => {
        const fixture = await agentInSlack();
        await mention(fixture, THREAD);
        const sessionId = await sessionOf(fixture);
        await endTurn(sessionId, 1, "completed", [[text("hi")]]);
        const outbox = createPostgresSlackOutboxStore(db);
        await outboxPass({ botToken: null });
        const [claim] = await outbox.claim({ limit: 10, leaseMs: 30_000 });
        if (!claim) throw new Error("nothing claimed");
        const mark = {
          workspaceId: await workspaceOf(sessionId),
          teamId: TEAM,
          channelId: CHANNEL,
          ts: THREAD,
        };
        let held!: () => void;
        const hold = new Promise<void>((resolve) => {
          held = resolve;
        });
        let release!: () => void;
        const released = new Promise<void>((resolve) => {
          release = resolve;
        });
        // A delete's transaction as markDeleted runs it, kept open.
        const deleting = db.transaction(async (tx) => {
          await tx.execute(schema.lockSlackSourceMark(mark));
          await tx.execute(sql`
            INSERT INTO deleted_sources (workspace_id, team_id, channel_id, ts, deleted_at)
            VALUES (${mark.workspaceId}::uuid, ${TEAM}, ${CHANNEL}, ${THREAD}, now())`);
          held();
          await released;
        });
        await hold;
        const begun = outbox.beginSend(claim);
        expect(
          await Promise.race([
            begun.then(() => "begun"),
            Bun.sleep(300).then(() => "waiting"),
          ]),
        ).toBe("waiting");
        release();
        await deleting;
        expect(await begun).toBe("voided_by_delete");
        expect(await statuses()).toEqual([
          ["voided_by_delete", "source_deleted"],
        ]);
      },
    );
  });

  describe("a web input's Slack mirror", () => {
    const ECHO_SECRET = "echo-signing-secret";
    const outbox = () => createPostgresSlackOutboxStore(db);
    const conversations = () => schema.createPostgresConversationStore(db);
    const query = async <Row>(statement: ReturnType<typeof sql>) =>
      ((await db.execute(statement)) as unknown as { rows: Row[] }).rows;

    const ownerOf = async () => {
      const [row] = await db
        .select({ userId: linkedAccounts.userId })
        .from(linkedAccounts)
        .where(eq(linkedAccounts.externalUserId, PERSON));
      if (!row) throw new Error("no linked owner");
      return row.userId;
    };

    async function channelConversation(fixture: Fixture) {
      return conversations().findOrCreateConversation({
        kind: "channel",
        workspaceId: fixture.workspaceId,
        agentId: fixture.agentId,
        teamId: TEAM,
        channelId: CHANNEL,
      });
    }

    async function webInput(
      fixture: Fixture,
      options: {
        topicId?: ConversationTopicId | null;
        conversationId?: ConversationId;
        requester?: string;
      } = {},
    ) {
      const conversationId =
        options.conversationId ?? (await channelConversation(fixture)).id;
      const taken = await schema
        .createPostgresConversationInputStore(db)
        .takeWebInput({
          workspaceId: fixture.workspaceId,
          agentId: fixture.agentId,
          requesterUserId: options.requester ?? (await ownerOf()),
          conversationId,
          topicId: options.topicId ?? null,
          clientMessageId: clientMessageIdSchema.parse(randomUUID()),
          body: "ship the report",
        });
      if (taken.outcome !== "taken") throw new Error(taken.outcome);
      return taken.receipt;
    }

    type InputRow = {
      id: string;
      topic_id: string;
      seq: number;
      slack_team_id: string | null;
      slack_channel_id: string | null;
      slack_ts: string | null;
      turn_id: string | null;
    };
    const inputsOf = (agentId: string) =>
      query<InputRow>(sql`
        SELECT id::text, topic_id::text, seq, slack_team_id, slack_channel_id,
          slack_ts, turn_id::text
        FROM conversation_inputs WHERE agent_id = ${agentId}::uuid
        ORDER BY topic_id, seq`);
    const topicOf = async (topicId: string) => {
      const [topic] = await query<{
        slack_team_id: string | null;
        slack_channel_id: string | null;
        slack_thread_ts: string | null;
      }>(sql`
        SELECT slack_team_id, slack_channel_id, slack_thread_ts
        FROM conversation_topics WHERE id = ${topicId}::uuid`);
      return topic;
    };
    const mirrors = async () =>
      (await rows()).filter((row) => row.kind === "input_mirror");

    /** An event through the events gate, as Slack would send it. */
    async function viaGate(fixture: Fixture, event: Record<string, unknown>) {
      const gate = createSlackEventsService({
        gate: openSlackEventsGate,
        signingSecrets: {
          known: () => false,
          forAgent: async () => ({
            workspaceId: fixture.workspaceId,
            slackAppId: fixture.slackAppId,
            appId: APP_ID,
            signingSecret: ECHO_SECRET,
          }),
        },
        inbox: createPostgresSlackInboundEventStore(db),
        apps: createPostgresSlackAppStore(db, key),
        identities: createPostgresAgentIdentityStore(db),
        installs: schema.createPostgresSlackInstallStore(db),
        bindings: createPostgresSurfaceBindingStore(db),
        sourceMarks: schema.createPostgresSlackSourceMarkStore(db),
        mirrorEchoes: createPostgresSlackOutboxStore(db),
        people: schema.createPostgresSlackPeopleKindStore(db),
        searchPasses: searchPasses(key),
      });
      const rawBody = new TextEncoder().encode(
        JSON.stringify(
          slackEventEnvelope({ appId: APP_ID, teamId: TEAM, event }),
        ),
      );
      const timestamp = String(Math.floor(Date.now() / 1000));
      const signature = `v0=${createHmac("sha256", ECHO_SECRET)
        .update(`v0:${timestamp}:`)
        .update(rawBody)
        .digest("hex")}`;
      return gate.receive({
        agentId: fixture.agentId,
        rawBody,
        timestamp,
        signature,
      });
    }

    // What Slack sends back for a post the outbox made under a sender's name.
    const echoOf = (ts: string, threadTs?: string) => ({
      type: "message",
      subtype: "bot_message",
      channel: CHANNEL,
      ts,
      ...(threadTs === undefined ? {} : { thread_ts: threadTs }),
      bot_id: "B0OWN",
      app_id: APP_ID,
      username: `owner (${SLACK_OUTBOX_MESSAGES.ko.web})`,
      text: "ship the report",
    });

    const dropReasons = async (workspaceId: string) =>
      (
        await db
          .select({ dropReason: schema.slackInboundEvents.dropReason })
          .from(schema.slackInboundEvents)
          .where(eq(schema.slackInboundEvents.workspaceId, workspaceId))
      ).map((row) => row.dropReason);

    test("before: a web console instruction's echo is dropped at the gate as the app's own and makes no turn", async () => {
      const fixture = await agentInSlack();
      const answer = await viaGate(fixture, echoOf("100.000150", THREAD));
      expect(answer).toMatchObject({ result: "recorded", status: "dropped" });
      expect(await dropReasons(fixture.workspaceId)).toEqual(["own_bot_user"]);
      expect(await db.select().from(turns)).toEqual([]);
      expect(await inputsOf(fixture.agentId)).toEqual([]);
    });

    test("a web input opening a topic is posted at the top of the channel; its ts becomes the input's alias and the topic's", async () => {
      const fixture = await agentInSlack();
      const receipt = await webInput(fixture);
      expect(await topicOf(receipt.topicId)).toEqual({
        slack_team_id: null,
        slack_channel_id: null,
        slack_thread_ts: null,
      });

      expect(await outboxPass()).toMatchObject({ enqueued: 1, sent: 1 });
      const [mirror] = await mirrors();
      if (!mirror?.slackTs) throw new Error("no mirror sent");
      expect(mirror).toMatchObject({
        status: "sent",
        inputId: receipt.inputId,
        channelId: CHANNEL,
        threadTs: "",
        sessionId: null,
        sources: { direct: [{ input_id: receipt.inputId }], inherited: [] },
      });
      expect(posted()).toEqual([
        expect.objectContaining({
          channelId: CHANNEL,
          threadTs: null,
          ts: mirror.slackTs,
          options: expect.objectContaining({
            username: `owner (${SLACK_OUTBOX_MESSAGES.ko.web})`,
          }),
        }),
      ]);
      expect(await inputsOf(fixture.agentId)).toEqual([
        expect.objectContaining({
          id: receipt.inputId,
          seq: 1,
          slack_team_id: TEAM,
          slack_channel_id: CHANNEL,
          slack_ts: mirror.slackTs,
          turn_id: null,
        }),
      ]);
      expect(await topicOf(receipt.topicId)).toEqual({
        slack_team_id: TEAM,
        slack_channel_id: CHANNEL,
        slack_thread_ts: mirror.slackTs,
      });

      // Slack sends the post back: dropped at the gate, no new input or turn.
      const answer = await viaGate(fixture, echoOf(mirror.slackTs));
      expect(answer).toMatchObject({ status: "dropped" });
      expect(await dropReasons(fixture.workspaceId)).toEqual(["own_bot_user"]);
      expect(await inputsOf(fixture.agentId)).toHaveLength(1);
      expect(await db.select().from(turns)).toEqual([]);
      // Mirrored once: a later pass finds nothing owed.
      expect(await outboxPass()).toMatchObject({ enqueued: 0, sent: 0 });
      expect(posted()).toHaveLength(1);
    });

    test("a person's reply in the mirror's thread is taken as the topic's next input", async () => {
      const fixture = await agentInSlack();
      const receipt = await webInput(fixture);
      await outboxPass();
      const [mirror] = await mirrors();
      if (!mirror?.slackTs) throw new Error("no mirror sent");

      await mention(fixture, "100.000900", PERSON, {
        thread_ts: mirror.slackTs,
      });

      const taken = await inputsOf(fixture.agentId);
      expect(taken).toHaveLength(2);
      expect(taken[1]).toMatchObject({
        topic_id: receipt.topicId,
        seq: 2,
        slack_ts: "100.000900",
      });
      expect(taken[1]?.turn_id).not.toBeNull();
    });

    // Until web inputs open turns, the mirror's thread has no session, and
    // an unmentioned reply there is a stray reply like any other.
    test("an unmentioned reply in the mirror's thread is not taken yet", async () => {
      const fixture = await agentInSlack();
      await webInput(fixture);
      await outboxPass();
      const [mirror] = await mirrors();
      if (!mirror?.slackTs) throw new Error("no mirror sent");

      await mention(fixture, "100.000901", PERSON, {
        type: "message",
        channel_type: "channel",
        thread_ts: mirror.slackTs,
        text: "follow up without a mention",
      });

      expect(await inputsOf(fixture.agentId)).toHaveLength(1);
      expect(await db.select().from(turns)).toEqual([]);
    });

    test("a topic's second web input waits for the first's post, then goes into the thread it opened", async () => {
      const fixture = await agentInSlack();
      const first = await webInput(fixture);
      const second = await webInput(fixture, { topicId: first.topicId });
      expect(second).toMatchObject({ topicId: first.topicId, seq: 2 });

      await outboxPass({ botToken: null });
      expect((await mirrors()).map((row) => row.inputId)).toEqual([
        first.inputId,
      ]);
      await outboxPass();
      await outboxPass();
      const [opened, inThread] = await mirrors();
      expect(opened).toMatchObject({ inputId: first.inputId, threadTs: "" });
      expect(inThread).toMatchObject({
        inputId: second.inputId,
        threadTs: opened?.slackTs,
        status: "sent",
      });
      const [, secondRow] = await inputsOf(fixture.agentId);
      expect(secondRow?.slack_ts).toBe(inThread?.slackTs ?? "");
      // The topic keeps the thread the first post opened.
      expect((await topicOf(first.topicId))?.slack_thread_ts).toBe(
        opened?.slackTs ?? "",
      );
    });

    test("a web input in a topic Slack opened goes into that thread and leaves the topic's alias", async () => {
      const fixture = await agentInSlack();
      await mention(fixture, THREAD);
      const [slackInput] = await inputsOf(fixture.agentId);
      if (!slackInput) throw new Error("no Slack input");
      const receipt = await webInput(fixture, {
        topicId: slackInput.topic_id as ConversationTopicId,
      });
      expect(receipt.seq).toBe(2);

      await outboxPass();
      const [mirror] = await mirrors();
      expect(mirror).toMatchObject({ threadTs: THREAD, status: "sent" });
      expect(await topicOf(slackInput.topic_id)).toEqual({
        slack_team_id: TEAM,
        slack_channel_id: CHANNEL,
        slack_thread_ts: THREAD,
      });
      expect((await inputsOf(fixture.agentId))[1]?.slack_ts).toBe(
        mirror?.slackTs ?? "",
      );
    });

    test("a DM web input goes to the D channel of that person's own placed topic, never another person's", async () => {
      const fixture = await agentInSlack();
      const owner = await ownerOf();
      const other = randomUUID();
      await db.insert(users).values({
        id: other,
        email: `${other}@example.invalid`,
        passwordHash: "argon2id$placeholder",
        displayName: "other",
      });
      await db.insert(memberships).values({
        workspaceId: fixture.workspaceId,
        userId: other,
        role: "member",
      });
      const dmOf = (personUserId: string) =>
        conversations().findOrCreateConversation({
          kind: "dm",
          workspaceId: fixture.workspaceId,
          agentId: fixture.agentId,
          personUserId,
        });
      const otherDm = await dmOf(other);
      await conversations().findOrCreateThreadTopic(otherDm.id, {
        teamId: TEAM,
        channelId: "D0OTHER",
        threadTs: "100.000310",
      });
      const ownerDm = await dmOf(owner);
      const receipt = await webInput(fixture, {
        conversationId: ownerDm.id,
      });
      expect(receipt.slackMirror).toBe("pending");
      // No placed topic of the owner's: the owner's own DM is to be opened,
      // never the other person's channel.
      expect(await outbox().unmirroredInputs(10)).toEqual([
        expect.objectContaining({
          inputId: receipt.inputId,
          place: "open_dm",
          dmUserId: PERSON,
        }),
      ]);

      await conversations().findOrCreateThreadTopic(ownerDm.id, {
        teamId: TEAM,
        channelId: "D0OWNER",
        threadTs: "100.000320",
      });
      expect(await outbox().unmirroredInputs(10)).toEqual([
        expect.objectContaining({
          inputId: receipt.inputId,
          place: "known",
          channelId: "D0OWNER",
          threadTs: "",
          senderSlackUserId: PERSON,
        }),
      ]);
    });

    const ownerDmOf = async (fixture: Fixture) =>
      conversations().findOrCreateConversation({
        kind: "dm",
        workspaceId: fixture.workspaceId,
        agentId: fixture.agentId,
        personUserId: await ownerOf(),
      });
    const mirrorOf = async (inputId: string) =>
      (await mirrors()).filter((row) => row.inputId === inputId);
    const mirrorStateOf = async (inputId: string) =>
      (
        await query<{ slack_mirror: string }>(sql`
          SELECT slack_mirror FROM conversation_inputs
          WHERE id = ${inputId}::uuid`)
      )[0]?.slack_mirror;

    test("only when the person wrote first from the web: their first web message opens the app's DM with them (im:write) and goes to its top", async () => {
      const fixture = await agentInSlack();
      const receipt = await webInput(fixture, {
        conversationId: (await ownerDmOf(fixture)).id,
      });

      await outboxPass();
      const dmChannel = `D${PERSON.slice(1)}`;
      const [mirror, ...more] = await mirrorOf(receipt.inputId);
      expect(more).toEqual([]);
      expect(mirror).toMatchObject({
        channelId: dmChannel,
        threadTs: "",
        status: "sent",
      });
      // The post placed the talk, so the next message needs no open; it is the
      // DM itself, not the post's thread.
      expect(await topicOf(receipt.topicId)).toMatchObject({
        slack_team_id: TEAM,
        slack_channel_id: dmChannel,
        slack_thread_ts: null,
      });
    });

    test("an install without im:write leaves the person's web message on the web (not_target) and opens no DM", async () => {
      const fixture = await agentInSlack();
      await db.execute(sql`
        UPDATE slack_apps SET bot_scopes = array_remove(bot_scopes, 'im:write')
        WHERE id = ${fixture.slackAppId}::uuid`);
      const receipt = await webInput(fixture, {
        conversationId: (await ownerDmOf(fixture)).id,
      });
      expect(receipt.slackMirror).toBe("pending");

      await outboxPass();
      expect(await mirrorOf(receipt.inputId)).toEqual([]);
      expect(await mirrorStateOf(receipt.inputId)).toBe("not_target");
    });

    test("while the agent's Slack DM is turned off, a web DM message is not mirrored, nor later once it is on again; a new one then is", async () => {
      const fixture = await agentInSlack();
      const [install] = await query<{ id: string }>(sql`
        SELECT i.id::text FROM slack_installations i
        JOIN slack_apps a ON a.app_id = i.app_id
        WHERE a.id = ${fixture.slackAppId}::uuid`);
      await createPostgresSurfaceBindingStore(db).ensureDmBinding(
        install?.id ?? "",
      );
      const setDm = (mode: "on" | "off") =>
        db.execute(sql`
          UPDATE agents SET dm_enabled = ${mode === "on"}
          WHERE id = (SELECT agent_id FROM slack_apps
            WHERE id = ${fixture.slackAppId}::uuid)`);
      const dm = await ownerDmOf(fixture);
      await setDm("off");
      const held = await webInput(fixture, { conversationId: dm.id });

      await outboxPass();
      expect(await mirrorOf(held.inputId)).toEqual([]);
      expect(await mirrorStateOf(held.inputId)).toBe("not_target");

      await setDm("on");
      const after = await webInput(fixture, { conversationId: dm.id });
      await outboxPass();
      expect(await mirrorOf(held.inputId)).toEqual([]);
      expect(await mirrorOf(after.inputId)).toEqual([
        expect.objectContaining({ status: "sent", threadTs: "" }),
      ]);
    });

    describe("and the delete check", () => {
      const marks = () => schema.createPostgresSlackSourceMarkStore(db);
      // A row standing for anything whose sources hold the web input.
      const enqueueFromInput = (
        fixture: Fixture,
        inputId: string,
        dedupeKey: string,
      ) =>
        outbox().enqueue({
          workspaceId: fixture.workspaceId,
          agentId: fixture.agentId,
          appId: fixture.slackAppId,
          installationId: mirrorsInstallation,
          kind: "reply",
          channelId: CHANNEL,
          threadTs: "100.000100",
          surfaceUserId: null,
          sessionId: null,
          sessionLinkId: null,
          body: { text: "done" },
          dedupeKey,
          sources: {
            direct: [{ input_id: inputId as ConversationInputId }],
            inherited: [],
          },
        });
      let mirrorsInstallation = "";
      const installationOf = async () => {
        const [row] = await db
          .select({ id: schema.slackInstallations.id })
          .from(schema.slackInstallations)
          .where(eq(schema.slackInstallations.appId, APP_ID));
        mirrorsInstallation = row?.id ?? "";
      };
      const statusOf = async (dedupeKey: string) =>
        (await rows()).find((row) => row.dedupeKey === dedupeKey)?.status;

      test("a row from a web input is not held back by deletes before the input has its alias", async () => {
        const fixture = await agentInSlack();
        await installationOf();
        const receipt = await webInput(fixture);
        await marks().markDeleted({
          workspaceId: fixture.workspaceId,
          teamId: TEAM,
          channelId: CHANNEL,
          ts: "100.000100",
          at: new Date(),
        });
        await outboxPass({ botToken: null });
        await enqueueFromInput(fixture, receipt.inputId, "from-input:1");
        // Sent alone, ahead of the mirror: the mirror's own alias is not
        // known yet, so nothing deleted in Slack is this input.
        await db.execute(sql`
          UPDATE slack_outbox SET next_attempt_at = now() + interval '1 hour'
          WHERE kind = 'input_mirror'`);
        expect(await outboxPass()).toMatchObject({ sent: 1, voided: 0 });
        expect(await statusOf("from-input:1")).toBe("sent");
      });

      test("once the mirror gave the input its alias, deleting that post voids the rows from the input", async () => {
        const fixture = await agentInSlack();
        await installationOf();
        const receipt = await webInput(fixture);
        await outboxPass();
        const [mirror] = await mirrors();
        if (!mirror?.slackTs) throw new Error("no mirror sent");
        await enqueueFromInput(fixture, receipt.inputId, "from-input:2");
        await marks().markDeleted({
          workspaceId: fixture.workspaceId,
          teamId: TEAM,
          channelId: CHANNEL,
          ts: mirror.slackTs,
          at: new Date(),
        });

        expect(await outboxPass()).toMatchObject({ voided: 1, sent: 0 });
        expect(await statusOf("from-input:2")).toBe("voided_by_delete");
      });

      test("once the mirror gave the input its alias, deleting that post stops a session whose turn names only the input", async () => {
        const fixture = await agentInSlack();
        await installationOf();
        await mention(fixture, THREAD);
        const [turn] = await db.select().from(turns);
        if (!turn) throw new Error("no turn");
        const receipt = await webInput(fixture);
        await db
          .update(turns)
          .set({
            sources: { direct: [{ input_id: receipt.inputId }], inherited: [] },
          })
          .where(eq(turns.id, turn.id));
        await outboxPass();
        const [mirror] = await mirrors();
        if (!mirror?.slackTs) throw new Error("no mirror sent");
        const deletedAt = async () =>
          (
            await db
              .select({ at: sessions.sourceDeletedAt })
              .from(sessions)
              .where(eq(sessions.id, turn.sessionId))
          )[0]?.at ?? null;
        expect(await deletedAt()).toBeNull();

        await marks().markDeleted({
          workspaceId: fixture.workspaceId,
          teamId: TEAM,
          channelId: CHANNEL,
          ts: mirror.slackTs,
          at: new Date(),
        });

        expect(await deletedAt()).not.toBeNull();
      });

      test("a delete Slack sent before the post was recorded is the input's as soon as the alias is written", async () => {
        const fixture = await agentInSlack();
        await installationOf();
        const receipt = await webInput(fixture);
        await outboxPass({ botToken: null });
        const [claim] = await outbox().claim({ limit: 10, leaseMs: 30_000 });
        if (!claim) throw new Error("nothing claimed");
        expect(await outbox().beginSend(claim)).toMatchObject({
          agentName: "Notes",
        });
        const ts = "100.000777";
        await marks().markDeleted({
          workspaceId: fixture.workspaceId,
          teamId: TEAM,
          channelId: CHANNEL,
          ts,
          at: new Date(),
        });
        expect(
          await outbox().settle(claim, { status: "sent", slackTs: ts }),
        ).toBe(true);
        // A mark of a message nothing names is purged; the alias names it.
        expect(
          await schema.purgeUnknownSlackSourceMarks(db, {
            limit: 10,
            dryRun: false,
            retentionMs: 0,
          }),
        ).toEqual({ deleted: 0, edited: 0 });
        await enqueueFromInput(fixture, receipt.inputId, "from-input:3");
        expect(await outboxPass()).toMatchObject({ voided: 1, sent: 0 });
        expect(await statusOf("from-input:3")).toBe("voided_by_delete");
      });
    });

    test("a mirror whose thread a reply already made a topic of links the input and leaves the topics apart", async () => {
      const fixture = await agentInSlack();
      const receipt = await webInput(fixture);
      await outboxPass({ botToken: null });
      const [claim] = await outbox().claim({ limit: 10, leaseMs: 30_000 });
      if (!claim) throw new Error("nothing claimed");
      expect(await outbox().beginSend(claim)).toMatchObject({
        agentName: "Notes",
      });
      const ts = "100.000555";
      const conversation = await channelConversation(fixture);
      const replyTopic = await conversations().findOrCreateThreadTopic(
        conversation.id,
        { teamId: TEAM, channelId: CHANNEL, threadTs: ts },
      );

      expect(
        await outbox().settle(claim, { status: "sent", slackTs: ts }),
      ).toBe("topic_alias_taken");
      expect((await inputsOf(fixture.agentId))[0]).toMatchObject({
        id: receipt.inputId,
        slack_ts: ts,
      });
      expect((await topicOf(receipt.topicId))?.slack_thread_ts).toBeNull();
      expect((await topicOf(replyTopic.id))?.slack_thread_ts).toBe(ts);
      expect((await mirrors())[0]).toMatchObject({
        status: "sent",
        slackTs: ts,
      });
    });

    test.skipIf(engine === "PGlite")(
      "the post's record and its echo arriving at once leave one input and one alias",
      async () => {
        const fixture = await agentInSlack();
        const receipt = await webInput(fixture);
        await outboxPass({ botToken: null });
        const [claim] = await outbox().claim({ limit: 10, leaseMs: 30_000 });
        if (!claim) throw new Error("nothing claimed");
        expect(await outbox().beginSend(claim)).toMatchObject({
          agentName: "Notes",
        });
        const ts = "100.000666";
        let held!: () => void;
        const hold = new Promise<void>((resolve) => {
          held = resolve;
        });
        let release!: () => void;
        const released = new Promise<void>((resolve) => {
          release = resolve;
        });
        // A delete check reading the input, kept open: the record waits
        // with its post known and not yet written.
        const reading = db.transaction(async (tx) => {
          await tx.execute(sql`
            SELECT 1 FROM conversation_inputs
            WHERE id = ${receipt.inputId}::uuid FOR SHARE`);
          held();
          await released;
        });
        await hold;
        const recording = outbox().settle(claim, {
          status: "sent",
          slackTs: ts,
        });
        // The echo before the ts is saved, and Slack's retry of it after.
        const early = await viaGate(fixture, echoOf(ts));
        expect(
          await Promise.race([
            recording.then(() => "recorded"),
            Bun.sleep(300).then(() => "waiting"),
          ]),
        ).toBe("waiting");
        release();
        await reading;
        const [settled, late] = await Promise.all([
          recording,
          viaGate(fixture, echoOf(ts)),
        ]);
        expect(settled).toBe(true);
        expect(early).toMatchObject({ status: "dropped" });
        expect(late).toMatchObject({ status: "dropped" });
        expect(await inputsOf(fixture.agentId)).toEqual([
          expect.objectContaining({ id: receipt.inputId, slack_ts: ts }),
        ]);
        expect(
          await query<{ n: number }>(sql`
            SELECT count(*)::int AS n FROM conversation_inputs
            WHERE slack_team_id = ${TEAM} AND slack_channel_id = ${CHANNEL}
              AND slack_ts = ${ts}`),
        ).toEqual([{ n: 1 }]);
        expect((await topicOf(receipt.topicId))?.slack_thread_ts).toBe(ts);
        expect(await db.select().from(turns)).toEqual([]);
      },
    );

    describe("and the hold before its post (94S-2007)", () => {
      let installationId = "";
      const installed = async () => {
        const [row] = await db
          .select({ id: schema.slackInstallations.id })
          .from(schema.slackInstallations)
          .where(eq(schema.slackInstallations.appId, APP_ID));
        installationId = row?.id ?? "";
      };
      // A row bound for the input's mirror thread: no turn makes one yet.
      const held = (fixture: Fixture, inputId: string, dedupeKey: string) =>
        outbox().enqueue({
          workspaceId: fixture.workspaceId,
          agentId: fixture.agentId,
          appId: fixture.slackAppId,
          installationId,
          kind: "reply",
          channelId: CHANNEL,
          threadTs: "",
          surfaceUserId: null,
          sessionId: null,
          sessionLinkId: null,
          body: { text: "held answer" },
          dedupeKey,
          heldForInputId: inputId as ConversationInputId,
        });
      const rowOf = async (dedupeKey: string) =>
        (await rows()).find((row) => row.dedupeKey === dedupeKey);
      const mirrorState = async (inputId: string) =>
        (
          await query<{ slack_mirror: string }>(sql`
            SELECT slack_mirror FROM conversation_inputs
            WHERE id = ${inputId}::uuid`)
        )[0]?.slack_mirror;
      // Slack took the send, but its answer could not be read.
      const unreadable = async () => ({
        httpStatus: 200,
        retryAfterHeader: null,
        body: null,
      });
      const garbled = () => ({
        ...createSlackBotApi({ apiUrl: slack.url }),
        postMessage: unreadable,
      });
      const echoNaming = (ts: string, correlationId: string) => ({
        ...echoOf(ts),
        metadata: {
          event_type: "werft_input_mirror",
          event_payload: { correlation_id: correlationId },
        },
      });

      test("a row bound for the mirror's thread waits for the post, then goes into the thread it opened", async () => {
        const fixture = await agentInSlack();
        await installed();
        const receipt = await webInput(fixture);
        await outboxPass({ botToken: null });
        expect(await held(fixture, receipt.inputId, "held:1")).toBe("enqueued");
        expect(await rowOf("held:1")).toMatchObject({
          status: "pending",
          threadTs: "",
          heldForInputId: receipt.inputId,
        });
        await outboxPass({ botToken: null });
        expect(posted()).toEqual([]);

        await outboxPass();
        await outboxPass();
        const [mirror] = await mirrors();
        if (!mirror?.slackTs) throw new Error("no mirror sent");
        expect(await rowOf("held:1")).toMatchObject({
          status: "sent",
          channelId: CHANNEL,
          threadTs: mirror.slackTs,
          heldForInputId: null,
        });
        expect(
          posted().map((message) => [message.text, message.threadTs]),
        ).toEqual([
          ["ship the report", null],
          ["held answer", mirror.slackTs],
        ]);
        // The mirror's post named its request in its metadata; nothing else.
        expect(JSON.parse(posted()[0]?.options.metadata ?? "null")).toEqual({
          event_type: "werft_input_mirror",
          event_payload: { correlation_id: mirror.correlationId },
        });
        expect(posted()[1]?.options).not.toHaveProperty("metadata");
      });

      test("a row enqueued once the thread is known goes there at once", async () => {
        const fixture = await agentInSlack();
        await installed();
        const receipt = await webInput(fixture);
        await outboxPass();
        const [mirror] = await mirrors();
        if (!mirror?.slackTs) throw new Error("no mirror sent");
        await held(fixture, receipt.inputId, "held:2");
        expect(await rowOf("held:2")).toMatchObject({
          threadTs: mirror.slackTs,
          heldForInputId: null,
        });
      });

      test("an uncertain mirror sends nothing held, opens no thread, and the input reads unconfirmed", async () => {
        const fixture = await agentInSlack();
        await installed();
        const clientMessageId = clientMessageIdSchema.parse(randomUUID());
        const take = async () =>
          schema.createPostgresConversationInputStore(db).takeWebInput({
            workspaceId: fixture.workspaceId,
            agentId: fixture.agentId,
            requesterUserId: await ownerOf(),
            conversationId: (await channelConversation(fixture)).id,
            topicId: null,
            clientMessageId,
            body: "ship the report",
          });
        const taken = await take();
        if (taken.outcome !== "taken") throw new Error(taken.outcome);
        const receipt = taken.receipt;
        expect(receipt.slackMirror).toBe("pending");
        await held(fixture, receipt.inputId, "held:3");

        expect(await outboxPass({ slack: garbled() })).toMatchObject({
          uncertain: 1,
        });
        expect(await mirrors()).toEqual([
          expect.objectContaining({
            status: "uncertain",
            errorCode: "unreadable_answer",
          }),
        ]);
        expect(await mirrorState(receipt.inputId)).toBe("unconfirmed");
        // Reading the input again shows it.
        expect(await take()).toMatchObject({
          outcome: "replayed",
          receipt: { inputId: receipt.inputId, slackMirror: "unconfirmed" },
        });

        // The topic's next input waits on it too: no thread of its own.
        await webInput(fixture, { topicId: receipt.topicId });
        await outboxPass();
        await outboxPass();
        expect(posted()).toEqual([]);
        expect(await mirrors()).toHaveLength(1);
        expect(await rowOf("held:3")).toMatchObject({
          status: "pending",
          heldForInputId: receipt.inputId,
        });
        expect((await topicOf(receipt.topicId))?.slack_thread_ts).toBeNull();
      });

      test("an echo names its mirror only by correlation id: of two posts with the same text, the uncertain one is linked", async () => {
        const fixture = await agentInSlack();
        await installed();
        const first = await webInput(fixture);
        const second = await webInput(fixture);
        const live = createSlackBotApi({ apiUrl: slack.url });
        let calls = 0;
        await outboxPass({
          slack: {
            ...live,
            postMessage: (...args: Parameters<typeof live.postMessage>) => {
              calls += 1;
              return calls === 1 ? unreadable() : live.postMessage(...args);
            },
          },
        });
        const lost = (await mirrors()).find(
          (row) => row.inputId === first.inputId,
        );
        const sent = (await mirrors()).find(
          (row) => row.inputId === second.inputId,
        );
        if (!lost?.correlationId || !sent?.correlationId || !sent.slackTs) {
          throw new Error("mirrors missing");
        }
        expect([lost.status, sent.status]).toEqual(["uncertain", "sent"]);
        expect(lost.correlationId).not.toBe(sent.correlationId);
        await held(fixture, first.inputId, "held:4");

        // The other post's own echo, and a post of the same text without
        // metadata, name nothing uncertain.
        await viaGate(fixture, echoNaming(sent.slackTs, sent.correlationId));
        await viaGate(fixture, echoOf("100.000777"));
        expect(await mirrorState(first.inputId)).toBe("unconfirmed");
        expect(
          (await inputsOf(fixture.agentId)).find(
            (row) => row.id === first.inputId,
          )?.slack_ts,
        ).toBeNull();

        const answer = await viaGate(
          fixture,
          echoNaming("100.000700", lost.correlationId),
        );
        expect(answer).toMatchObject({ status: "dropped" });
        expect(
          (await mirrors()).find((row) => row.id === lost.id),
        ).toMatchObject({ status: "sent", slackTs: "100.000700" });
        expect(await mirrorState(first.inputId)).toBe("pending");
        expect(
          (await inputsOf(fixture.agentId)).find(
            (row) => row.id === first.inputId,
          ),
        ).toMatchObject({ slack_ts: "100.000700" });
        expect((await topicOf(first.topicId))?.slack_thread_ts).toBe(
          "100.000700",
        );
        expect(await rowOf("held:4")).toMatchObject({
          threadTs: "100.000700",
          heldForInputId: null,
        });
        // Each echo was dropped as the app's own and kept only its id.
        const kept = await db
          .select({ fields: schema.slackInboundEvents.dropFields })
          .from(schema.slackInboundEvents)
          .where(
            eq(schema.slackInboundEvents.workspaceId, fixture.workspaceId),
          );
        expect(kept).toHaveLength(3);
        expect(kept.map((row) => row.fields?.metadata ?? null)).toEqual(
          expect.arrayContaining([
            {
              event_type: "werft_input_mirror",
              correlation_id: sent.correlationId,
            },
            null,
            {
              event_type: "werft_input_mirror",
              correlation_id: lost.correlationId,
            },
          ]),
        );
        expect(await inputsOf(fixture.agentId)).toHaveLength(2);
        expect(await db.select().from(turns)).toEqual([]);
      });

      test("no candidate, or two, links nothing", async () => {
        const fixture = await agentInSlack();
        await installed();
        const first = await webInput(fixture);
        const second = await webInput(fixture);
        await outboxPass({ slack: garbled() });
        const [a, b] = await mirrors();
        if (!a?.correlationId || !b?.correlationId) throw new Error("no rows");
        expect(
          await outbox().matchMirrorEcho({
            workspaceId: fixture.workspaceId,
            slackAppId: fixture.slackAppId,
            correlationId: slackMirrorCorrelationIdSchema.parse(randomUUID()),
            channelId: CHANNEL,
            ts: "100.000801",
          }),
        ).toBe("no_candidate");
        // Only a fault could give two rows one id; they are not guessed at.
        await db.execute(sql`
          UPDATE slack_outbox SET correlation_id = ${a.correlationId}::uuid
          WHERE id = ${b.id}::uuid`);
        await viaGate(fixture, echoNaming("100.000802", a.correlationId));
        expect(
          await outbox().matchMirrorEcho({
            workspaceId: fixture.workspaceId,
            slackAppId: fixture.slackAppId,
            correlationId: a.correlationId,
            channelId: CHANNEL,
            ts: "100.000802",
          }),
        ).toBe("ambiguous");
        expect((await mirrors()).map((row) => row.status)).toEqual([
          "uncertain",
          "uncertain",
        ]);
        for (const input of [first, second]) {
          expect(await mirrorState(input.inputId)).toBe("unconfirmed");
        }
        expect(
          (await inputsOf(fixture.agentId)).map((row) => row.slack_ts),
        ).toEqual([null, null]);
      });

      test("sending again is a person's call: the same input, a new correlation id, once", async () => {
        const fixture = await agentInSlack();
        await installed();
        const owner = await ownerOf();
        const conversationId = (await channelConversation(fixture)).id;
        const receipt = await webInput(fixture);
        await held(fixture, receipt.inputId, "held:6");
        await outboxPass({ slack: garbled() });
        // Left alone, nothing sends it again.
        await outboxPass();
        await outboxPass();
        expect(await mirrors()).toHaveLength(1);
        expect(posted()).toEqual([]);

        const inputs = schema.createPostgresConversationInputStore(db);
        const resend = (requesterUserId: string) =>
          inputs.resendMirror({
            workspaceId: fixture.workspaceId,
            agentId: fixture.agentId,
            requesterUserId,
            conversationId,
            inputId: receipt.inputId,
          });
        expect(await resend(randomUUID())).toBe("not_found");
        // A suspended account sends nothing again. Another owner keeps the
        // workspace a live one while it is suspended.
        const keeper = randomUUID();
        await db.insert(users).values({
          id: keeper,
          email: `${keeper}@example.invalid`,
          passwordHash: "argon2id$placeholder",
          displayName: "keeper",
        });
        await db.insert(memberships).values({
          workspaceId: fixture.workspaceId,
          userId: keeper,
          role: "owner",
        });
        await db.execute(
          sql`UPDATE users SET disabled_at = now() WHERE id = ${owner}::uuid`,
        );
        expect(await resend(owner)).toBe("not_found");
        await db.execute(
          sql`UPDATE users SET disabled_at = NULL WHERE id = ${owner}::uuid`,
        );
        expect(await resend(owner)).toBe("enqueued");
        expect(await resend(owner)).toBe("not_unconfirmed");
        const [lost, again] = await mirrors();
        if (!lost || !again?.correlationId) throw new Error("no new mirror");
        expect(again).toMatchObject({
          status: "pending",
          inputId: receipt.inputId,
          channelId: lost.channelId,
          threadTs: lost.threadTs,
          body: lost.body,
          dedupeKey: `input_mirror:${receipt.inputId}:${again.correlationId}`,
        });
        expect(again.correlationId).not.toBe(lost.correlationId);
        expect(await inputsOf(fixture.agentId)).toHaveLength(1);
        expect(await mirrorState(receipt.inputId)).toBe("pending");

        await outboxPass();
        await outboxPass();
        const sent = (await mirrors())[1];
        if (!sent?.slackTs) throw new Error("not sent again");
        expect(lost).toMatchObject({ status: "uncertain" });
        expect(await inputsOf(fixture.agentId)).toEqual([
          expect.objectContaining({
            id: receipt.inputId,
            slack_ts: sent.slackTs,
          }),
        ]);
        expect(
          posted().map((message) => [message.text, message.threadTs]),
        ).toEqual([
          ["ship the report", null],
          ["held answer", sent.slackTs],
        ]);
      });

      test("rows held past the limit close unsent, and the input reads unconfirmed", async () => {
        const fixture = await agentInSlack();
        await installed();
        const receipt = await webInput(fixture);
        await outboxPass({ botToken: null });
        await held(fixture, receipt.inputId, "held:7");
        await held(fixture, receipt.inputId, "held:7b");
        await db.execute(sql`
          UPDATE slack_outbox SET created_at = now() - interval '2 hours'
          WHERE dedupe_key = 'held:7'`);
        expect(await outboxPass({ botToken: null })).toMatchObject({
          heldClosed: 1,
        });
        expect(await rowOf("held:7")).toMatchObject({
          status: "failed",
          errorCode: "input_unplaced",
        });
        expect(await mirrorState(receipt.inputId)).toBe("unconfirmed");
        // A hold that cannot be read closes none, however old the row; the
        // next pass that reads one does.
        await db.execute(sql`
          UPDATE slack_outbox SET created_at = now() - interval '2 days'
          WHERE dedupe_key = 'held:7b'`);
        expect(
          await outboxPass({ botToken: null, inputHoldMs: null }),
        ).toMatchObject({ heldClosed: 0 });
        // A shorter limit set for the role closes the newer row too.
        expect(
          await outboxPass({ botToken: null, inputHoldMs: 1 }),
        ).toMatchObject({ heldClosed: 1 });

        // The mirror itself still goes; what closed stays closed.
        await outboxPass();
        const [mirror] = await mirrors();
        expect(mirror).toMatchObject({ status: "sent" });
        expect(await mirrorState(receipt.inputId)).toBe("pending");
        expect((await rowOf("held:7"))?.status).toBe("failed");
        expect((await rowOf("held:7b"))?.status).toBe("failed");
        expect(posted().map((message) => message.text)).toEqual([
          "ship the report",
        ]);
      });

      test("a mirror Slack refused for good closes its held rows; none goes to a new thread", async () => {
        const fixture = await agentInSlack();
        await installed();
        const receipt = await webInput(fixture);
        await held(fixture, receipt.inputId, "held:8");
        slack.failures.set("chat.postMessage", "msg_too_long");
        await outboxPass();
        expect(await mirrors()).toEqual([
          expect.objectContaining({ status: "failed" }),
        ]);
        expect(await rowOf("held:8")).toMatchObject({
          status: "failed",
          errorCode: "input_unplaced",
        });
        // A row enqueued after the failure closes at once; it does not
        // wait out the limit.
        expect(await held(fixture, receipt.inputId, "held:8b")).toBe(
          "enqueued",
        );
        expect(await rowOf("held:8b")).toMatchObject({
          status: "failed",
          errorCode: "input_unplaced",
        });
        slack.failures.clear();
        await outboxPass();
        expect(posted()).toEqual([]);
      });

      test("a mirror closed as no longer addressed closes its held rows too", async () => {
        const fixture = await agentInSlack();
        await installed();
        const receipt = await webInput(fixture);
        await outboxPass({ botToken: null });
        await held(fixture, receipt.inputId, "held:10");
        await db.execute(
          sql`UPDATE slack_installations SET status = 'revoked', revoked_at = now()`,
        );
        await outboxPass();
        expect(await mirrors()).toEqual([
          expect.objectContaining({
            status: "failed",
            errorCode: "not_addressed",
          }),
        ]);
        expect(await rowOf("held:10")).toMatchObject({
          status: "failed",
          errorCode: "input_unplaced",
        });
        expect(posted()).toEqual([]);
      });

      test("an echo that comes before Slack's answer to the send still links its mirror", async () => {
        const fixture = await agentInSlack();
        await installed();
        const receipt = await webInput(fixture);
        await held(fixture, receipt.inputId, "held:9");
        const echoes: string[] = [];
        const pass = await outboxPass({
          slack: {
            ...createSlackBotApi({ apiUrl: slack.url }),
            // The mirror is still sending when its echo reaches the gate.
            postMessage: async (token, input) => {
              const correlationId =
                input.metadata?.event_payload.correlation_id;
              if (correlationId === undefined) {
                return createSlackBotApi({ apiUrl: slack.url }).postMessage(
                  token,
                  input,
                );
              }
              echoes.push(correlationId);
              await viaGate(fixture, echoNaming("100.000900", correlationId));
              return unreadable();
            },
          },
        });
        expect(echoes).toHaveLength(1);
        // Its own settle finds the row already taken by the echo; the row
        // it freed may go in the same pass.
        expect(pass).toMatchObject({ lost: 1, uncertain: 0 });
        expect(await mirrors()).toEqual([
          expect.objectContaining({
            status: "sent",
            slackTs: "100.000900",
            correlationId: echoes[0],
          }),
        ]);
        expect(await mirrorState(receipt.inputId)).toBe("pending");
        expect(await rowOf("held:9")).toMatchObject({
          threadTs: "100.000900",
          heldForInputId: null,
        });
        await outboxPass();
        expect(
          posted().map((message) => [message.text, message.threadTs]),
        ).toEqual([["held answer", "100.000900"]]);
      });
    });
  });
});
