import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  createSlackBotApi,
  SLACK_OUTBOX_MESSAGES,
  SLACK_RETRY_AFTER_MAX_MS,
  SLACK_WERFT_ICON_URL,
  SlackApiError,
} from "@werft-ai/chat-slack";
import {
  DEFAULT_SURFACE_CEILING,
  inBudgetTimeZone,
  SLACK_NOTICE_MESSAGES,
  slackLineText,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  attempts,
  createPostgresSlackOutboxStore,
  createPostgresSurfaceBindingStore,
  type Database,
  events,
  pendingRequests,
  sessionLinks,
  sessions,
  slackOutbox,
  surfaceBindings,
  turns,
} from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { settleSession } from "@werft-ai/db/testing/sessions";
import type { StoredSourceSet } from "@werft-ai/platform";
import { and, eq, sql } from "drizzle-orm";
import { drizzle as drizzlePostgres } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import { TEST_RUNTIMES } from "../testing/catalog.ts";
import { copyFirstTurn } from "../testing/copy-first-turn.ts";
import {
  seedSettings,
  settingsCatalog,
  settingsDocument,
} from "../testing/settings.ts";
import {
  agentInSlack,
  answersLookedUp,
  BOT_CREDENTIAL,
  CHANNEL,
  CONSOLE,
  db,
  ENGINES,
  endTurn,
  logged,
  mention,
  outboxPass,
  PERSON,
  posted,
  rows,
  STRANGER,
  sessionOf,
  slack,
  someBotsPost,
  TEAM,
  THREAD,
  TRANSACTION,
  text,
  toolUse,
  useDatabase,
  useSlack,
} from "./test-support/outbox-stack.ts";

useSlack({
  settleSession,
  seedSettings,
  settingsDocument,
  settingsCatalog,
  TEST_RUNTIMES,
  copyFirstTurn,
});

const UNCONFIRMED = slackLineText("ko", "answer.unconfirmed", {});

describe.each(ENGINES)("the Slack outbox on %s", (engine) => {
  useDatabase(engine);

  describe("what the engine said after its turn ended", () => {
    // Stored as the gateway stores it (the turn and attempt machine's T3 checkpoint): on the turn its
    // attempt ended last, past that turn's own events, marked after_turn, and
    // ended by a result.
    async function sayAfterTurn(
      sessionId: string,
      sequence: number,
      said: Record<string, unknown>[],
      mark: Record<string, unknown> | null = { after_turn: true },
    ) {
      const [turn] = await db
        .select({ id: turns.id, attemptId: turns.attemptId })
        .from(turns)
        .where(
          and(eq(turns.sessionId, sessionId), eq(turns.sequence, sequence)),
        );
      if (!turn?.attemptId) throw new Error("no ended turn");
      const [last] = await db
        .select({
          n: sql<number>`coalesce(max(${events.sourceSequence}), 0)::int`,
        })
        .from(events)
        .where(
          and(
            eq(events.sessionId, sessionId),
            eq(events.attemptId, turn.attemptId),
          ),
        );
      let sourceSequence = last?.n ?? 0;
      for (const block of said) {
        sourceSequence += 1;
        await db.insert(events).values({
          sessionId,
          turnId: turn.id,
          attemptId: turn.attemptId,
          sourceSequence,
          type: "assistant",
          payload: { type: "assistant", parent_tool_use_id: null, ...block },
          neutral: mark,
        });
      }
      sourceSequence += 1;
      await db.insert(events).values({
        sessionId,
        turnId: turn.id,
        attemptId: turn.attemptId,
        sourceSequence,
        type: "result",
        payload: { type: "result", subtype: "success" },
        neutral: mark,
      });
      return sourceSequence;
    }
    const followUps = async () =>
      (await rows()).filter((row) => row.dedupeKey.startsWith("after_turn:"));
    const line = SLACK_OUTBOX_MESSAGES.ko.afterTurn;

    test("goes once into the turn's thread, after its reply, under the line that says so", async () => {
      const fixture = await agentInSlack();
      await mention(fixture, THREAD);
      const sessionId = await sessionOf(fixture);
      await endTurn(sessionId, 1, "completed", [[text("Started the build.")]]);
      const result = await sayAfterTurn(sessionId, 1, [
        text("Checking."),
        toolUse,
        text("The build passed."),
      ]);

      // The turn's reply goes first; its follow-up waits for that send.
      expect(await outboxPass()).toMatchObject({ enqueued: 1, sent: 1 });
      expect(await outboxPass()).toMatchObject({ enqueued: 1, sent: 1 });
      expect(await outboxPass()).toMatchObject({ enqueued: 0, claimed: 0 });

      const [link] = await db.select().from(sessionLinks);
      expect(posted().map((message) => message.text)).toEqual([
        `Started the build.\n\n<${CONSOLE}/sessions/${sessionId}|${SLACK_OUTBOX_MESSAGES.ko.link}>`,
        `<@${PERSON}> ${line}\n\nThe build passed.\n\n<${CONSOLE}/sessions/${sessionId}|${SLACK_OUTBOX_MESSAGES.ko.link}>`,
      ]);
      expect(posted()[1]).toMatchObject({
        channelId: CHANNEL,
        threadTs: THREAD,
      });
      const [turn] = await db
        .select({ sources: turns.sources })
        .from(turns)
        .where(eq(turns.sessionId, sessionId));
      expect(await followUps()).toEqual([
        expect.objectContaining({
          kind: "reply",
          status: "sent",
          sessionId,
          sessionLinkId: link?.id,
          dedupeKey: `after_turn:${link?.id}:1:${result}`,
          sources: turn?.sources,
          body: expect.objectContaining({ mention_user_ids: [PERSON] }),
        }),
      ]);
    });

    test.each(["progress", "notify_only"] as const)(
      "goes once on a %s link too, after the turn's reply",
      async (reportMode) => {
        const fixture = await agentInSlack();
        await mention(fixture, THREAD);
        const sessionId = await sessionOf(fixture);
        await db.update(sessionLinks).set({ reportMode });
        await endTurn(sessionId, 1, "completed", [
          [text("Started the build.")],
        ]);
        await sayAfterTurn(sessionId, 1, [text("The build passed.")]);
        for (let pass = 0; pass < 4; pass += 1) await outboxPass();
        expect(await followUps()).toHaveLength(1);
        const said = posted().map((message) => message.text);
        const at = (words: string) =>
          said.flatMap((each, index) => (each.includes(words) ? [index] : []));
        const [reply, ...replies] = at("Started the build.");
        const [followUp, ...followUpsSent] = at("The build passed.");
        expect([replies, followUpsSent]).toEqual([[], []]);
        expect(followUp).toBeGreaterThan(reply ?? Number.NaN);
      },
    );

    test("waits while the turn's reply is unsent, and goes once it is", async () => {
      const fixture = await agentInSlack();
      await mention(fixture, THREAD);
      const sessionId = await sessionOf(fixture);
      await endTurn(sessionId, 1, "completed", [[text("first")]]);
      await sayAfterTurn(sessionId, 1, [text("later")]);
      // No token: the reply waits pending, and so does its follow-up.
      await outboxPass({ botToken: null });
      await outboxPass({ botToken: null });
      expect(await followUps()).toEqual([]);
      expect(
        await createPostgresSlackOutboxStore(db).afterTurnReplies(10),
      ).toEqual([]);

      await outboxPass();
      expect(await outboxPass()).toMatchObject({ enqueued: 1, sent: 1 });
      expect(posted().map((message) => message.text.split("\n\n")[0])).toEqual([
        "first",
        `<@${PERSON}> ${line}`,
      ]);
      expect(posted()[1]?.text.split("\n\n")[1]).toBe("later");
    });

    test("waits too while a reply comes after the turn's failure notice, and goes once it is sent", async () => {
      const fixture = await agentInSlack();
      await mention(fixture, THREAD);
      const sessionId = await sessionOf(fixture);
      await endTurn(sessionId, 1, "completed", [[text("first")]]);
      await outboxPass({ botToken: null });
      // As after an outcome_unknown turn's notice, confirmed completed later.
      const [reply] = await rows();
      if (!reply) throw new Error("no reply row");
      const { seq: _seq, ...copy } = reply;
      await db.insert(slackOutbox).values({
        ...copy,
        id: crypto.randomUUID(),
        dedupeKey: reply.dedupeKey.replace(/^reply:/, "failure:"),
        status: "failed",
      });
      await sayAfterTurn(sessionId, 1, [text("later")]);
      expect(
        await createPostgresSlackOutboxStore(db).afterTurnReplies(10),
      ).toEqual([]);

      await outboxPass();
      await outboxPass();
      expect(posted()).toHaveLength(2);
      expect(posted()[1]?.text.split("\n\n")[1]).toBe("later");
    });

    test("does not follow a notice shown to the requester alone", async () => {
      const fixture = await agentInSlack();
      await mention(fixture, THREAD);
      const sessionId = await sessionOf(fixture);
      await endTurn(sessionId, 1, "completed", [[text("first")]]);
      expect(await outboxPass()).toMatchObject({ sent: 1 });
      const [own] = await rows();
      if (!own) throw new Error("no reply row");
      await db
        .update(slackOutbox)
        .set({ kind: "notice", slackUserId: PERSON })
        .where(eq(slackOutbox.seq, own.seq));
      await sayAfterTurn(sessionId, 1, [text("later")]);
      await outboxPass();
      await outboxPass();
      expect(posted()).toHaveLength(1);
      expect(await followUps()).toEqual([]);
    });

    test("a closed session's link closes at once, and the follow-up it owed still goes", async () => {
      const fixture = await agentInSlack();
      await mention(fixture, THREAD);
      const sessionId = await sessionOf(fixture);
      await endTurn(sessionId, 1, "completed", [[text("first")]]);
      await outboxPass({ botToken: null });
      await sayAfterTurn(sessionId, 1, [text("later")]);
      await db
        .update(sessions)
        .set({ admissionState: "closed" })
        .where(eq(sessions.id, sessionId));
      const closedAt = async () =>
        (await db.select({ at: sessionLinks.closedAt }).from(sessionLinks))[0]
          ?.at ?? null;

      // Closed at once: a next mention in the thread opens a new session.
      await outboxPass({ botToken: null, closeLinks: true });
      expect(await closedAt()).not.toBeNull();
      await mention(fixture, "100.000300");
      const all = await db.select().from(sessionLinks);
      const old = all.find((link) => link.sessionId === sessionId);
      expect(all).toHaveLength(2);
      expect(all.find((link) => link !== old)).toMatchObject({
        closedAt: null,
      });
      await outboxPass({ closeLinks: true });
      await outboxPass({ closeLinks: true });
      expect(posted()).toHaveLength(2);
      expect(posted()[1]?.text.split("\n\n")[1]).toBe("later");
      // It goes on the old link, in the thread its reply went to.
      expect(await followUps()).toEqual([
        expect.objectContaining({
          status: "sent",
          sessionLinkId: old?.id,
          threadTs: (await rows()).find((row) =>
            row.dedupeKey.startsWith("reply:"),
          )?.threadTs,
        }),
      ]);
    });

    test("taken again, the same answer is one post; two answers are two, in order", async () => {
      const fixture = await agentInSlack();
      await mention(fixture, THREAD);
      const sessionId = await sessionOf(fixture);
      await endTurn(sessionId, 1, "completed", [[text("first")]]);
      expect(await outboxPass()).toMatchObject({ sent: 1 });
      await sayAfterTurn(sessionId, 1, [text("one")]);
      // Two passes at once read the same answer; the key keeps one row.
      await Promise.all([outboxPass(), outboxPass()]);
      await outboxPass();
      await sayAfterTurn(sessionId, 1, [text("two")]);
      await outboxPass();
      await outboxPass();

      expect(
        posted()
          .slice(1)
          .map((message) => message.text.split("\n\n")[1]),
      ).toEqual(["one", "two"]);
      expect((await followUps()).map((row) => row.status)).toEqual([
        "sent",
        "sent",
      ]);
    });

    test("a turn's own result, or one not marked after it, posts nothing", async () => {
      const fixture = await agentInSlack();
      await mention(fixture, THREAD);
      const sessionId = await sessionOf(fixture);
      await endTurn(sessionId, 1, "completed", [[text("first")]]);
      await sayAfterTurn(sessionId, 1, [text("not after")], null);
      await outboxPass();
      await outboxPass();
      expect(posted()).toHaveLength(1);
      expect(await followUps()).toEqual([]);
    });

    test("one with nothing to say holds no place ahead of a later answer", async () => {
      const fixture = await agentInSlack();
      await mention(fixture, THREAD);
      const sessionId = await sessionOf(fixture);
      await endTurn(sessionId, 1, "completed", [[text("first")]]);
      expect(await outboxPass()).toMatchObject({ sent: 1 });
      await sayAfterTurn(sessionId, 1, [text("Checking."), toolUse]);
      await sayAfterTurn(sessionId, 1, [text("   ")]);
      const answer = await sayAfterTurn(sessionId, 1, [text("Done.")]);

      // One row a pass: the two with nothing to say are paged past.
      await outboxPass({ batchSize: 1 });
      await outboxPass({ batchSize: 1 });
      expect(
        posted()
          .slice(1)
          .map((message) => message.text.split("\n\n")[1]),
      ).toEqual(["Done."]);
      expect((await followUps()).map((row) => row.dedupeKey)).toEqual([
        expect.stringMatching(new RegExp(`:1:${answer}$`)),
      ]);
    });

    test("reads what the engine said from the fields stored beside its payload, as the codec stores them", async () => {
      const fixture = await agentInSlack();
      await mention(fixture, THREAD);
      const sessionId = await sessionOf(fixture);
      await endTurn(sessionId, 1, "completed", [[text("first")]]);
      expect(await outboxPass()).toMatchObject({ sent: 1 });
      await sayAfterTurn(sessionId, 1, [text("Checking."), toolUse]);
      const answer = await sayAfterTurn(sessionId, 1, [text("Done.")]);
      for (const field of ["text", "tool_call"]) {
        await db.execute(sql`
          UPDATE events
          SET neutral = neutral || jsonb_build_object(${field}::text, payload -> ${field}::text),
            payload = payload - ${field}::text
          WHERE session_id = ${sessionId}::uuid
            AND payload -> ${field}::text IS NOT NULL
            AND neutral ->> 'after_turn' IS NOT NULL`);
      }

      expect(
        (await createPostgresSlackOutboxStore(db).afterTurnReplies(1)).map(
          (reply) => reply.resultSequence,
        ),
      ).toEqual([answer]);
      await outboxPass();
      expect(posted()[1]?.text.split("\n\n")[1]).toBe("Done.");
    });

    test("a follow-up whose reply another pass just sent still goes once its link has closed", async () => {
      const fixture = await agentInSlack();
      await mention(fixture, THREAD);
      const sessionId = await sessionOf(fixture);
      await endTurn(sessionId, 1, "completed", [[text("first")]]);
      await outboxPass({ botToken: null });
      await sayAfterTurn(sessionId, 1, [text("later")]);
      await db
        .update(sessions)
        .set({ admissionState: "closed" })
        .where(eq(sessions.id, sessionId));
      // Another pass sent the reply after this one looked for follow-ups.
      await db
        .update(slackOutbox)
        .set({ status: "sent", slackTs: "1792800010.000009" })
        .where(eq(slackOutbox.kind, "reply"));
      const outbox = createPostgresSlackOutboxStore(db);
      await outbox.advanceAnswered();
      expect(await outbox.closeFinishedLinks(10)).toBe(1);

      await outboxPass({ closeLinks: true });
      await outboxPass({ closeLinks: true });
      expect(posted().map((message) => message.text.split("\n\n")[1])).toEqual([
        "later",
      ]);
      const [link] = await db.select().from(sessionLinks);
      expect(link?.closedAt).not.toBeNull();
    });

    test("a channel's mode or rollout changed after its link closed brings no follow-up the link did not owe", async () => {
      const fixture = await agentInSlack();
      await db.update(surfaceBindings).set({ reportMode: "notify_only" });
      await mention(fixture, THREAD);
      const sessionId = await sessionOf(fixture);
      await endTurn(sessionId, 1, "completed", [[text("first")]]);
      await sayAfterTurn(sessionId, 1, [text("later")]);
      // As for an answer from before such threads took them.
      await db
        .update(sessionLinks)
        .set({ afterTurnSince: new Date(Date.now() + 60_000) });
      await db
        .update(sessions)
        .set({ admissionState: "closed" })
        .where(eq(sessions.id, sessionId));
      await outboxPass({ closeLinks: true });
      await outboxPass({ closeLinks: true });
      const [link] = await db.select().from(sessionLinks);
      expect(link?.closedAt).not.toBeNull();
      // It keeps the mode it closed under.
      expect(link?.reportMode).toBe("notify_only");
      expect(await followUps()).toEqual([]);

      await db.update(surfaceBindings).set({ reportMode: null });
      await db.execute(sql`UPDATE agents SET conversation_rollout = 'shadow'`);
      await outboxPass({ closeLinks: true });
      await db.update(surfaceBindings).set({ reportMode: "per_step" });
      await outboxPass({ closeLinks: true });
      expect(await followUps()).toEqual([]);
    });

    test("an answer stored after its link closed, or a link closed over a day ago, gets no follow-up", async () => {
      const fixture = await agentInSlack();
      await mention(fixture, THREAD);
      const sessionId = await sessionOf(fixture);
      await endTurn(sessionId, 1, "completed", [[text("first")]]);
      expect(await outboxPass()).toMatchObject({ sent: 1 });
      await sayAfterTurn(sessionId, 1, [text("before")]);
      // Stored two days ago, before a close over a day ago.
      await db
        .update(events)
        .set({ createdAt: new Date(Date.now() - 48 * 60 * 60 * 1000) })
        .where(eq(events.sessionId, sessionId));
      const dayAgo = new Date(Date.now() - 25 * 60 * 60 * 1000);
      await db
        .update(sessionLinks)
        .set({ closedAt: dayAgo, closedReason: "completed" });
      await outboxPass();
      expect(await followUps()).toEqual([]);
      // Nor does the link take one named for it once the day is over.
      const [reply] = await db
        .select()
        .from(slackOutbox)
        .where(eq(slackOutbox.kind, "reply"));
      const [link] = await db.select().from(sessionLinks);
      if (!reply || !link) throw new Error("no reply or link");
      const late = {
        workspaceId: reply.workspaceId,
        agentId: reply.agentId,
        appId: reply.slackAppId,
        installationId: reply.installationId,
        channelId: reply.channelId,
        threadTs: reply.threadTs,
        surfaceUserId: null,
        sessionId,
        sessionLinkId: link.id,
        body: { text: "late" },
        dedupeKey: `after_turn:${link.id}:1:999`,
      };
      const outbox = createPostgresSlackOutboxStore(db);
      expect(await outbox.enqueue({ ...late, kind: "reply" })).toBe(
        "link_closed",
      );

      // Said within the day, before a close just now.
      await db
        .update(events)
        .set({ createdAt: new Date(Date.now() - 60 * 60 * 1000) })
        .where(eq(events.sessionId, sessionId));
      await db
        .update(sessionLinks)
        .set({ closedAt: new Date(), closedReason: "completed" });
      // Within the day, the key is a follow-up's alone.
      expect(
        await outbox.enqueue({
          ...late,
          kind: "failure_notice",
          body: { tells: "outsideStopped", text: "late" },
        }),
      ).toBe("link_closed");
      await sayAfterTurn(sessionId, 1, [text("after")]);
      await outboxPass();
      await outboxPass();
      // Only the answer from before the close.
      expect(
        posted()
          .slice(1)
          .map((message) => message.text.split("\n\n")[1]),
      ).toEqual(["before"]);
    });

    test("a closed session's thread still gets every follow-up it owed, one a pass", async () => {
      const fixture = await agentInSlack();
      await mention(fixture, THREAD);
      const sessionId = await sessionOf(fixture);
      await endTurn(sessionId, 1, "completed", [[text("first")]]);
      expect(await outboxPass()).toMatchObject({ sent: 1 });
      await sayAfterTurn(sessionId, 1, [text("one")]);
      await sayAfterTurn(sessionId, 1, [text("two")]);
      await db
        .update(sessions)
        .set({ admissionState: "closed" })
        .where(eq(sessions.id, sessionId));

      for (let pass = 0; pass < 4; pass += 1) {
        await outboxPass({ batchSize: 1, closeLinks: true });
      }
      expect(
        posted()
          .slice(1)
          .map((message) => message.text.split("\n\n")[1]),
      ).toEqual(["one", "two"]);
      const [link] = await db.select().from(sessionLinks);
      expect(link?.closedAt).not.toBeNull();
    });

    test("a tool call it cannot read keeps the text beside it, as a reply reads it", async () => {
      const fixture = await agentInSlack();
      await mention(fixture, THREAD);
      const sessionId = await sessionOf(fixture);
      await endTurn(sessionId, 1, "completed", [[text("first")]]);
      expect(await outboxPass()).toMatchObject({ sent: 1 });
      await sayAfterTurn(sessionId, 1, [
        { text: "Done.", tool_call: { id: "t", input: null } },
      ]);
      await outboxPass();
      expect(posted()[1]?.text.split("\n\n")[1]).toBe("Done.");
    });

    test("text further back than a reply reads is none, so it holds no place ahead of a later answer", async () => {
      const fixture = await agentInSlack();
      await mention(fixture, THREAD);
      const sessionId = await sessionOf(fixture);
      await endTurn(sessionId, 1, "completed", [[text("first")]]);
      expect(await outboxPass()).toMatchObject({ sent: 1 });
      await sayAfterTurn(sessionId, 1, [
        text("Long ago."),
        ...Array.from({ length: 500 }, () => ({ thinking: "…" })),
      ]);
      const answer = await sayAfterTurn(sessionId, 1, [text("Done.")]);
      expect(
        (await createPostgresSlackOutboxStore(db).afterTurnReplies(1)).map(
          (reply) => reply.resultSequence,
        ),
      ).toEqual([answer]);
    });

    test("calls no one for a turn no person sent, not even who opened the thread", async () => {
      const fixture = await agentInSlack();
      await mention(fixture, THREAD);
      const sessionId = await sessionOf(fixture);
      await endTurn(sessionId, 1, "completed", [[text("first")]]);
      expect(await outboxPass()).toMatchObject({ sent: 1 });
      await db
        .update(turns)
        // An agent's turn: the old CASE on slack_bot alone named the opener.
        .set({ requesterKind: "agent", actorId: null })
        .where(eq(turns.sessionId, sessionId));
      await sayAfterTurn(sessionId, 1, [text("later")]);
      await outboxPass();
      await outboxPass();
      expect(posted()[1]?.text.split("\n\n")[0]).toBe(line);
      expect((await followUps())[0]?.body).not.toHaveProperty(
        "mention_user_ids",
      );
    });

    test("is never sent once the message the turn answers is deleted", async () => {
      const fixture = await agentInSlack();
      await mention(fixture, THREAD);
      const sessionId = await sessionOf(fixture);
      await endTurn(sessionId, 1, "completed", [[text("first")]]);
      expect(await outboxPass()).toMatchObject({ sent: 1 });
      await sayAfterTurn(sessionId, 1, [text("later")]);
      const [session] = await db
        .select({ workspaceId: sessions.workspaceId })
        .from(sessions)
        .where(eq(sessions.id, sessionId));
      await schema.createPostgresSlackSourceMarkStore(db).markDeleted({
        workspaceId: session?.workspaceId ?? "",
        teamId: TEAM,
        channelId: CHANNEL,
        ts: THREAD,
        at: new Date(),
      });

      expect(await outboxPass()).toMatchObject({ voided: 1, sent: 0 });
      expect(posted()).toHaveLength(1);
      expect(
        (await followUps()).map((row) => [row.status, row.errorCode]),
      ).toEqual([["voided_by_delete", "source_deleted"]]);
    });

    test("is not sent to a private channel waiting for approval, nor to a muted thread", async () => {
      const fixture = await agentInSlack();
      await mention(fixture, THREAD);
      const sessionId = await sessionOf(fixture);
      await endTurn(sessionId, 1, "completed", [[text("first")]]);
      expect(await outboxPass()).toMatchObject({ sent: 1 });
      await sayAfterTurn(sessionId, 1, [text("later")]);
      await db.update(surfaceBindings).set({
        surfaceKind: "private_channel",
        status: "pending_approval",
        home: false,
      });
      await outboxPass();
      await outboxPass();
      expect(posted()).toHaveLength(1);
      expect(
        (await followUps()).map((row) => [row.status, row.errorCode]),
      ).toEqual([["failed", "not_addressed"]]);

      await sayAfterTurn(sessionId, 1, [text("muted")]);
      await db.update(sessionLinks).set({ muted: true });
      expect(
        await createPostgresSlackOutboxStore(db).afterTurnReplies(10),
      ).toEqual([]);
      await outboxPass();
      expect(await followUps()).toHaveLength(1);
      expect(posted()).toHaveLength(1);
    });

    test("is found by the after-turn results' index, not a walk of each session's events", async () => {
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
      await createPostgresSlackOutboxStore(traced).afterTurnReplies(10);
      const { query, params } = JSON.parse(plans[0] ?? "{}");
      const client = await (
        db as unknown as { $client: Pool }
      ).$client.connect();
      try {
        await client.query("SET enable_seqscan = off");
        const { rows: plan } = await client.query(
          `EXPLAIN (COSTS OFF) ${query}`,
          params,
        );
        const text = plan.map((row) => row["QUERY PLAN"]).join("\n");
        expect(text).toContain("events_after_turn_result_idx");
        // Links closed lately, by when they closed: not every closed link.
        expect(text).toContain("session_links_recent_closed_idx");
      } finally {
        client.release(true);
      }
    });
  });

  test("a reply whose thread was muted or unlinked while it waited is not sent", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    await endTurn(await sessionOf(fixture), 1, "completed", [[text("hi")]]);
    await outboxPass({ botToken: null });
    // As `!mute` writes it.
    const [link] = await db.select().from(sessionLinks);
    if (link?.sessionId == null) throw new Error("no linked session");
    const links = schema.createPostgresSessionLinkStore(db);
    expect(
      await links.setMuted({ id: link.id, sessionId: link.sessionId }, true),
    ).toBe(true);

    expect(await outboxPass()).toMatchObject({ failed: 1, claimed: 0 });
    await outboxPass();
    expect(posted()).toEqual([]);
    expect((await rows())[0]).toMatchObject({
      status: "failed",
      errorCode: "not_addressed",
    });
  });

  test("a session cleanup notice goes to its thread once, muted as it is", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await endTurn(sessionId, 1, "completed", [[text("hi")]]);
    expect(await outboxPass()).toMatchObject({ sent: 1 });
    // The session ends, and 31 days go by with nothing said in its thread.
    await db
      .update(sessions)
      .set({ admissionState: "closed", status: "stopped" });
    const by = sql`interval '31 days'`;
    await db.execute(sql`
      UPDATE sessions SET created_at = created_at - ${by},
        last_turn_at = last_turn_at - ${by}`);
    await db.execute(sql`
      UPDATE turns SET created_at = created_at - ${by},
        started_at = started_at - ${by}, ended_at = ended_at - ${by}`);
    await db.execute(sql`
      UPDATE slack_inbound_events SET received_at = received_at - ${by}`);
    await db.execute(sql`
      UPDATE conversation_inputs SET received_at = received_at - ${by}`);
    await db.update(sessionLinks).set({ muted: true });

    expect(
      await schema.createPostgresSessionCleanup(db).apply(30),
    ).toMatchObject({ booked: 1 });
    expect(await outboxPass()).toMatchObject({ sent: 1, failed: 0 });
    expect(await outboxPass()).toMatchObject({ sent: 0 });

    expect(posted().map((message) => message.threadTs)).toEqual([
      THREAD,
      THREAD,
    ]);
    // The days unused, then when it is deleted, in any language.
    expect(posted()[1]?.text).toMatch(/(?<!\d)31(?!\d)[^<]*<!date\^\d+\^/);
    expect((await rows()).at(-1)).toMatchObject({
      kind: "failure_notice",
      status: "sent",
      dedupeKey: expect.stringMatching(/^session_cleanup_notice:/),
    });
    // Its notice is seen sent, and its days run from then.
    await db.execute(sql`
      UPDATE session_cleanup_sweep SET last_run_at = now() - interval '2 hours'`);
    await schema.createPostgresSessionCleanup(db).apply(30);
    const settled = (await db.execute(sql`
      SELECT slack_notice, purge_after > now() + interval '6 days' AS dated
      FROM session_cleanups WHERE session_id = ${sessionId}::uuid`)) as unknown as {
      rows: unknown[];
    };
    expect(settled.rows).toEqual([{ slack_notice: "sent", dated: true }]);
  });

  test("a closed link's turns are not answered; once enqueued, a reply still goes", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await endTurn(sessionId, 1, "completed", [[text("hi")]]);
    const close = (closedAt: Date | null) =>
      db.update(sessionLinks).set({
        closedAt,
        closedReason: closedAt === null ? null : "completed",
      });
    await close(new Date());
    expect(await outboxPass()).toMatchObject({ enqueued: 0, claimed: 0 });
    expect(posted()).toEqual([]);

    await close(null);
    await outboxPass({ botToken: null });
    await close(new Date());
    expect(await outboxPass()).toMatchObject({ enqueued: 0, sent: 1 });
    expect(posted()).toHaveLength(1);
  });

  test("a reply to a channel that is waiting for approval is not sent", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    await endTurn(await sessionOf(fixture), 1, "completed", [[text("hi")]]);
    await outboxPass({ botToken: null });
    await db.update(surfaceBindings).set({
      surfaceKind: "private_channel",
      status: "pending_approval",
      home: false,
    });

    expect(await outboxPass()).toMatchObject({ failed: 1, claimed: 0 });
    expect(posted()).toEqual([]);
    expect((await rows())[0]).toMatchObject({
      status: "failed",
      errorCode: "not_addressed",
    });
  });

  test("a person's own budget's refusals: each to them alone, the thread told only that it was not answered, none to a channel waiting for approval; never 'try again'", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    // The turn ends failed on the attempt its refused call ran in.
    const refused = async (sequence: number) => {
      await endTurn(sessionId, sequence, "failed");
      const [turn] = await db
        .select({ attemptId: turns.attemptId })
        .from(turns)
        .where(
          and(eq(turns.sessionId, sessionId), eq(turns.sequence, sequence)),
        );
      expect(
        await schema.recordBudgetAccountRefusal(db, {
          sessionId,
          attemptId: turn?.attemptId ?? "",
          turnId: String(sequence),
          owner: "user",
        }),
      ).toBe("recorded");
    };
    // The refusal names the day it lifts on: the 1st of the next UTC month.
    const next = (await db.execute(sql`
      SELECT (date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC')
        + interval '1 month')::date::text AS day`)) as unknown as {
      rows: { day: string }[];
    };
    const liftsOn = next.rows[0]?.day ?? "";
    const isBudgetLine = (text: string) =>
      Object.values(SLACK_NOTICE_MESSAGES).some((messages) =>
        text.startsWith(
          inBudgetTimeZone(messages.budgetAccountUser, "UTC", liftsOn),
        ),
      );

    await refused(1);
    await outboxPass();
    await outboxPass();
    expect(
      slack.messages.map((message) => [
        message.method,
        message.userId,
        isBudgetLine(message.text),
      ]),
    ).toEqual([
      ["chat.postMessage", null, false],
      ["chat.postEphemeral", PERSON, true],
    ]);

    await mention(fixture, "100.000200");
    await refused(2);
    await outboxPass();
    await outboxPass();
    expect(
      slack.messages.map((message) => [
        message.method,
        message.userId,
        isBudgetLine(message.text),
      ]),
    ).toEqual([
      ["chat.postMessage", null, false],
      ["chat.postEphemeral", PERSON, true],
      ["chat.postMessage", null, false],
      ["chat.postEphemeral", PERSON, true],
    ]);

    // A later refusal's ephemeral to a channel now waiting for approval
    // does not go: only the notice of no session that asks for approval may.
    await mention(fixture, "100.000300");
    await refused(3);
    await db.update(surfaceBindings).set({
      surfaceKind: "private_channel",
      status: "pending_approval",
      home: false,
    });
    await outboxPass();
    await outboxPass();
    expect(slack.messages).toHaveLength(4);
    expect(
      (await rows()).map((row) => [row.kind, row.status, row.errorCode]),
    ).toEqual([
      ["failure_notice", "sent", null],
      ["notice", "sent", null],
      ["failure_notice", "sent", null],
      ["notice", "sent", null],
      ["failure_notice", "failed", "not_addressed"],
      ["notice", "failed", "not_addressed"],
    ]);
  });

  test("a reply claimed before its channel began waiting for approval does not start sending", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    await endTurn(await sessionOf(fixture), 1, "completed", [[text("hi")]]);
    await outboxPass({ botToken: null });
    const outbox = createPostgresSlackOutboxStore(db);
    const [claim] = await outbox.claim({ limit: 10, leaseMs: 30_000 });
    if (!claim) throw new Error("nothing claimed");
    await db.update(surfaceBindings).set({
      surfaceKind: "private_channel",
      status: "pending_approval",
      home: false,
    });
    expect(await outbox.beginSend(claim)).toBe(false);
  });

  // The bot left the private channel: inactive, so nothing goes there.
  const leaveChannel = () =>
    db.update(surfaceBindings).set({
      surfaceKind: "private_channel",
      status: "left",
      home: false,
      approvedAt: null,
      approvedLifecycleUs: null,
    });

  test("a reply to a channel the bot left is not sent", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    await endTurn(await sessionOf(fixture), 1, "completed", [[text("hi")]]);
    await outboxPass({ botToken: null });
    await leaveChannel();

    expect(await outboxPass()).toMatchObject({ failed: 1, claimed: 0 });
    expect(posted()).toEqual([]);
    expect((await rows())[0]).toMatchObject({
      status: "failed",
      errorCode: "not_addressed",
    });
  });

  test("a reply claimed before the bot left its channel does not start sending", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    await endTurn(await sessionOf(fixture), 1, "completed", [[text("hi")]]);
    await outboxPass({ botToken: null });
    const outbox = createPostgresSlackOutboxStore(db);
    const [claim] = await outbox.claim({ limit: 10, leaseMs: 30_000 });
    if (!claim) throw new Error("nothing claimed");
    await leaveChannel();
    expect(await outbox.beginSend(claim)).toBe(false);
  });

  // Slack deleted the channel: inactive like a left one, whatever its kind.
  const deleteChannel = () =>
    db.update(surfaceBindings).set({
      status: "gone",
      home: false,
      approvedAt: null,
      approvedLifecycleUs: null,
    });

  test("a reply to a channel Slack deleted is not sent", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    await endTurn(await sessionOf(fixture), 1, "completed", [[text("hi")]]);
    await outboxPass({ botToken: null });
    await deleteChannel();

    expect(await outboxPass()).toMatchObject({ failed: 1, claimed: 0 });
    expect(posted()).toEqual([]);
    expect((await rows())[0]).toMatchObject({
      status: "failed",
      errorCode: "not_addressed",
    });
  });

  test("a reply claimed before its channel was deleted does not start sending", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    await endTurn(await sessionOf(fixture), 1, "completed", [[text("hi")]]);
    await outboxPass({ botToken: null });
    const outbox = createPostgresSlackOutboxStore(db);
    const [claim] = await outbox.claim({ limit: 10, leaseMs: 30_000 });
    if (!claim) throw new Error("nothing claimed");
    await deleteChannel();
    expect(await outbox.beginSend(claim)).toBe(false);
  });

  test("a thread's status is not set in a channel the bot left", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    await outboxPass();
    // The baseline: a status does go out while the bot is in the channel.
    expect(slack.statuses).toEqual([
      { channelId: CHANNEL, threadTs: THREAD, status: "processing" },
    ]);

    // The turn ends, so the status is due to change; the channel is left
    // before that change is sent.
    await endTurn(await sessionOf(fixture), 1, "completed", [[text("hi")]]);
    await leaveChannel();
    await outboxPass();
    expect(slack.statuses).toHaveLength(1);
  });

  test("a notice to a channel the bot left is not sent either, unlike one to a channel waiting for approval", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD, STRANGER);
    await leaveChannel();

    await outboxPass();
    await outboxPass();
    expect(slack.messages).toEqual([]);
    expect((await rows())[0]).toMatchObject({
      kind: "notice",
      status: "failed",
      errorCode: "not_addressed",
    });
  });

  test("rejecting a channel fails the replies still waiting for it, claimed or not", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    await endTurn(await sessionOf(fixture), 1, "completed", [[text("hi")]]);
    await outboxPass({ botToken: null });
    const [claimed] = await createPostgresSlackOutboxStore(db).claim({
      limit: 10,
      leaseMs: 30_000,
    });
    if (!claimed) throw new Error("nothing claimed");
    await db.update(surfaceBindings).set({
      surfaceKind: "private_channel",
      status: "pending_approval",
      home: false,
    });
    const [binding] = await db.select().from(surfaceBindings);
    const rejected = await createPostgresSurfaceBindingStore(db).reject({
      principal: fixture.owner,
      workspaceId: fixture.workspaceId,
      agentId: fixture.agentId,
      bindingId: fixture.bindingId,
      revision: binding?.revision ?? -1,
    });
    expect(rejected.outcome).toBe("resolved");
    expect((await rows())[0]).toMatchObject({
      status: "failed",
      errorCode: "not_addressed",
    });
    expect(posted()).toEqual([]);
  });

  test("a reply made after its channel was rejected is not sent", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    await db.update(surfaceBindings).set({
      surfaceKind: "private_channel",
      status: "pending_approval",
      home: false,
    });
    const [binding] = await db.select().from(surfaceBindings);
    const rejected = await createPostgresSurfaceBindingStore(db).reject({
      principal: fixture.owner,
      workspaceId: fixture.workspaceId,
      agentId: fixture.agentId,
      bindingId: fixture.bindingId,
      revision: binding?.revision ?? -1,
    });
    expect(rejected.outcome).toBe("resolved");
    const store = createPostgresSurfaceBindingStore(db);
    expect(
      await store.wasRejected(binding?.installationId ?? "", CHANNEL),
    ).toBe(true);
    expect(
      await store.wasRejected(binding?.installationId ?? "", "C0OTHER"),
    ).toBe(false);

    await endTurn(await sessionOf(fixture), 1, "completed", [[text("hi")]]);
    await outboxPass({ botToken: null });
    expect(await outboxPass()).toMatchObject({ claimed: 0 });
    expect(posted()).toEqual([]);
    expect((await rows())[0]).toMatchObject({
      status: "failed",
      errorCode: "not_addressed",
    });
  });

  test("a channel bound again after a rejection is no longer a rejected one", async () => {
    const fixture = await agentInSlack();
    await db.update(surfaceBindings).set({
      surfaceKind: "private_channel",
      status: "pending_approval",
      home: false,
    });
    const store = createPostgresSurfaceBindingStore(db);
    const [binding] = await db.select().from(surfaceBindings);
    const installationId = binding?.installationId ?? "";
    await store.reject({
      principal: fixture.owner,
      workspaceId: fixture.workspaceId,
      agentId: fixture.agentId,
      bindingId: fixture.bindingId,
      revision: binding?.revision ?? -1,
    });
    expect(await store.wasRejected(installationId, CHANNEL)).toBe(true);

    const rebound = await store.set({
      principal: fixture.owner,
      workspaceId: fixture.workspaceId,
      agentId: fixture.agentId,
      channelId: CHANNEL,
      channelKind: "private_channel",
      mode: "on",
      home: false,
      ceiling: DEFAULT_SURFACE_CEILING,
    });
    if (rebound.outcome !== "set") throw new Error(rebound.outcome);
    expect(rebound.binding.status).toBe("pending_approval");
    // Waiting, then approved, then unbound: the old rejection is history.
    expect(await store.wasRejected(installationId, CHANNEL)).toBe(false);
    const approved = await store.approve({
      principal: fixture.owner,
      workspaceId: fixture.workspaceId,
      agentId: fixture.agentId,
      bindingId: rebound.binding.id,
      revision: rebound.binding.revision,
    });
    expect(approved.outcome).toBe("resolved");
    await db
      .update(surfaceBindings)
      .set({ status: "revoked", revokedAt: new Date() })
      .where(eq(surfaceBindings.id, rebound.binding.id));
    expect(await store.wasRejected(installationId, CHANNEL)).toBe(false);
  });

  test("each request a turn waits on gets its own card once, with the buttons that settle it", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    const [session] = await db
      .select()
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    if (!session) throw new Error("no session");
    const attemptId = `att-${randomUUID()}`;
    await db.insert(attempts).values({
      id: attemptId,
      sessionId,
      executionId: `exec-${attemptId}`,
      leaseEpoch: session.leaseEpoch,
      executionGeneration: session.executionGeneration,
      authRevision: session.authRevision,
      state: "running",
      leaseExpiresAt: new Date(Date.now() + 60_000),
    });
    const [turn] = await db
      .update(turns)
      .set({ status: "needs_input", attemptId })
      .where(eq(turns.sessionId, sessionId))
      .returning({ id: turns.id });
    await outboxPass();
    expect(posted()).toEqual([]);

    const ask = (requestId: string, payload: Record<string, unknown>) =>
      db.insert(pendingRequests).values({
        requestId,
        sessionId,
        turnId: turn?.id ?? 0,
        attemptId,
        kind: payload.kind as string,
        payload,
        inputHash: "h",
        expiresAt: new Date(Date.now() + 60_000),
      });
    await ask("toolu:1", {
      kind: "permission",
      tool: "Bash",
      input: { command: "echo <@U0ALL> <!here>" },
    });
    await outboxPass();
    await outboxPass();
    const actionsOf = (message: { options: Record<string, string> }) =>
      (
        JSON.parse(message.options.blocks ?? "[]") as {
          type: string;
          elements?: { action_id?: string; value?: string }[];
        }[]
      )
        .filter((block) => block.type === "actions")
        .flatMap((block) => block.elements ?? []);
    expect(posted()).toHaveLength(1);
    const [card] = posted();
    if (!card) throw new Error("no card");
    expect(actionsOf(card).map((button) => button.action_id)).toEqual([
      "permission.allow",
      "permission.deny",
    ]);
    expect(JSON.parse(actionsOf(card)[0]?.value ?? "{}")).toEqual({
      s: sessionId,
      r: "toolu:1",
    });
    expect(card.options.blocks).toContain("rich_text_preformatted");
    expect(card.text).not.toContain("<!here>");
    const cardOf = () =>
      createPostgresSlackOutboxStore(db).promptCard({
        sessionId,
        requestId: "toolu:1",
        channelId: card.channelId,
        messageTs: card.ts,
      });
    const open = await cardOf();
    expect(open).toMatchObject({
      locale: "ko",
      deciderSlackUserId: null,
      display: { kind: "permission", tool: "Bash", state: "open" },
    });
    expect(open?.linkUrl).toStartWith(CONSOLE);
    expect(card.text).toContain(open?.linkUrl ?? "missing");
    // Who sees its session: with no share row, more than its person.
    expect(await db.select().from(schema.sessionShares)).toEqual([]);
    expect(open?.sessionShared).toBe(true);
    await db.insert(schema.sessionShares).values({
      sessionId,
      ownerId: fixture.workspaceId,
      workspaceId: fixture.workspaceId,
      scope: "private",
    });
    expect((await cardOf())?.sessionShared).toBe(false);
    await db.update(schema.sessionShares).set({ scope: "workspace" });
    expect((await cardOf())?.sessionShared).toBe(true);
    expect(
      await createPostgresSlackOutboxStore(db).promptCard({
        sessionId,
        requestId: "toolu:1",
        channelId: card.channelId,
        messageTs: "1.000000",
      }),
    ).toBeNull();
    expect((await rows()).map((row) => [row.kind, row.dedupeKey])).toEqual([
      [
        "input_notice",
        `prompt:${(await db.select().from(sessionLinks))[0]?.id}:toolu:1`,
      ],
    ]);
    // The turn is still going: its status line stays.
    expect(slack.statuses.map((status) => status.status)).not.toContain(
      "active",
    );

    await ask("toolu:2", {
      kind: "question",
      questions: [
        {
          question_id: "q1",
          prompt: "Which branch?",
          options: [
            { option_id: "main", label: "main" },
            { option_id: "dev", label: "dev" },
          ],
          multi_select: false,
          allow_free_text: false,
        },
      ],
    });
    await outboxPass();
    expect(posted()).toHaveLength(2);
    expect(
      actionsOf(posted()[1] ?? card).map((button) => button.action_id),
    ).toEqual(["question.option:0", "question.option:1"]);

    await ask("toolu:3", { kind: "permission", tool: "Read", input: null });
    await outboxPass({ botToken: null });
    await db
      .update(pendingRequests)
      .set({ resolvedAt: new Date() })
      .where(eq(pendingRequests.requestId, "toolu:3"));
    expect(await outboxPass()).toMatchObject({ failed: 1, claimed: 0 });
    expect(posted()).toHaveLength(2);
    expect(
      (await rows()).map((row) => [
        row.dedupeKey.split(":").at(-1),
        row.errorCode,
      ]),
    ).toEqual([
      ["1", null],
      ["2", null],
      ["3", "not_addressed"],
    ]);
  });

  test("a send Slack took but whose answer cannot be read is never resent", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    await endTurn(await sessionOf(fixture), 1, "completed", [[text("hi")]]);
    const live = createSlackBotApi({ apiUrl: slack.url });
    const garbled = {
      ...live,
      postMessage: async () => ({
        httpStatus: 200,
        retryAfterHeader: null,
        body: null,
      }),
    };
    expect(await outboxPass({ slack: garbled })).toMatchObject({
      uncertain: 1,
    });
    expect(await outboxPass()).toMatchObject({ claimed: 0 });
    expect(
      (await rows()).map((row) => [row.kind, row.status, row.errorCode]),
    ).toEqual([["reply", "uncertain", "unreadable_answer"]]);
  });

  test("a reply, and the notice that its send went uncertain, carry the sources of the turn they answer", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await endTurn(sessionId, 1, "completed", [[text("hi")]]);
    const [turn] = await db
      .select({ sources: turns.sources })
      .from(turns)
      .where(eq(turns.sessionId, sessionId));
    expect(turn?.sources).toMatchObject({
      direct: [{ team_id: TEAM, channel_id: CHANNEL, ts: THREAD }],
      inherited: [],
    });
    const live = createSlackBotApi({ apiUrl: slack.url });
    await outboxPass({
      slack: {
        ...live,
        postMessage: async () => ({
          httpStatus: 200,
          retryAfterHeader: null,
          body: null,
        }),
      },
    });
    await answersLookedUp([someBotsPost()]);
    await outboxPass();
    expect((await rows()).map((row) => [row.kind, row.sources])).toEqual([
      ["reply", (turn?.sources ?? null) as StoredSourceSet | null],
      ["failure_notice", (turn?.sources ?? null) as StoredSourceSet | null],
    ]);
  });

  test("a refusal reaches only the person who typed, once per thread", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD, STRANGER);
    await mention(fixture, "100.000200", STRANGER);
    await outboxPass();
    await outboxPass();
    expect(slack.messages).toEqual([
      {
        method: "chat.postEphemeral",
        channelId: CHANNEL,
        // A new mention in the channel: shown there, under no thread.
        threadTs: null,
        userId: STRANGER,
        // A stranger has no language of their own: English.
        text: `${SLACK_NOTICE_MESSAGES.en.connect}\n\n<${CONSOLE}/settings/linked-accounts|${SLACK_OUTBOX_MESSAGES.en.link}>`,
        ts: expect.any(String),
        // Werft's own line, grey, its link still a link inside it.
        options: {
          link_names: "false",
          username: "Werft · Notes",
          icon_url: SLACK_WERFT_ICON_URL,
          blocks: JSON.stringify([
            {
              type: "context",
              elements: [
                {
                  type: "mrkdwn",
                  text: `👉 ${SLACK_NOTICE_MESSAGES.en.connect}\n\n<${CONSOLE}/settings/linked-accounts|${SLACK_OUTBOX_MESSAGES.en.link}>`,
                  verbatim: true,
                },
              ],
            },
          ]),
        },
      },
    ]);
    const [row] = await rows();
    expect(row).toMatchObject({ kind: "notice", status: "sent" });
    // A refusal is no answer: the thread's status is the handler's to set.
    expect(slack.statuses).toEqual([]);
  });

  test("a 429 waits out a clamped Retry-After, then sends once", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    await endTurn(await sessionOf(fixture), 1, "completed", [[text("hi")]]);
    slack.rateLimit("chat.postMessage", 86_400);
    expect(await outboxPass()).toMatchObject({ retried: 1, sent: 0 });
    const [waiting] = await db
      .select({
        status: slackOutbox.status,
        errorCode: slackOutbox.errorCode,
        waitMs: sql<number>`extract(epoch from ${slackOutbox.nextAttemptAt} - now()) * 1000`,
      })
      .from(slackOutbox);
    expect(waiting).toMatchObject({
      status: "pending",
      errorCode: "ratelimited",
    });
    expect(Number(waiting?.waitMs)).toBeLessThanOrEqual(
      SLACK_RETRY_AFTER_MAX_MS,
    );
    expect(Number(waiting?.waitMs)).toBeGreaterThan(
      SLACK_RETRY_AFTER_MAX_MS - 60_000,
    );
    expect(await outboxPass()).toMatchObject({ claimed: 0 });

    // The channel's other rows wait as long.
    const { rows: blocks } = (await db.execute(
      sql`SELECT scope FROM slack_outbox_rate_blocks`,
    )) as unknown as { rows: { scope: string }[] };
    expect(blocks).toEqual([{ scope: `channel:${CHANNEL}` }]);

    await db.update(slackOutbox).set({ nextAttemptAt: sql`now()` });
    expect(await outboxPass()).toMatchObject({ claimed: 0 });
    await db.execute(
      sql`UPDATE slack_outbox_rate_blocks SET blocked_until = now() - interval '1 second'`,
    );
    expect(await outboxPass()).toMatchObject({ sent: 1 });
    expect(posted()).toHaveLength(1);
    // The rate-limited call was no attempt.
    expect((await rows())[0]).toMatchObject({ status: "sent", attempts: 1 });
  });

  // Every send re-reads the installation right before it goes.
  const revokingAfterClaim = () => {
    const store = createPostgresSlackOutboxStore(db);
    return {
      ...store,
      claim: async (input: Parameters<typeof store.claim>[0]) => {
        const claims = await store.claim(input);
        await db.execute(
          sql`UPDATE slack_installations SET status = 'revoked', revoked_at = now()`,
        );
        return claims;
      },
    };
  };

  test("a reply claimed before its installation is revoked is never sent", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    await endTurn(await sessionOf(fixture), 1, "completed", [[text("hi")]]);
    expect(await outboxPass({ outbox: revokingAfterClaim() })).toMatchObject({
      claimed: 1,
      sent: 0,
      lost: 1,
    });
    expect(posted()).toEqual([]);
    expect((await rows())[0]).toMatchObject({ status: "pending", attempts: 0 });
  });

  test("its retry after a 429 still is not sent once the installation is revoked", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    await endTurn(await sessionOf(fixture), 1, "completed", [[text("hi")]]);
    slack.rateLimit("chat.postMessage", 1);
    expect(await outboxPass()).toMatchObject({ retried: 1, sent: 0 });
    await db.update(slackOutbox).set({ nextAttemptAt: sql`now()` });
    await db.execute(
      sql`UPDATE slack_outbox_rate_blocks SET blocked_until = now() - interval '1 second'`,
    );
    expect(await outboxPass({ outbox: revokingAfterClaim() })).toMatchObject({
      claimed: 1,
      sent: 0,
      lost: 1,
    });
    expect(posted()).toEqual([]);
  });

  test("a 5xx whose body breaks off mid-read is uncertain, never resent", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    await endTurn(await sessionOf(fixture), 1, "completed", [[text("hi")]]);
    const live = createSlackBotApi({ apiUrl: slack.url });
    const broken = createSlackBotApi({
      apiUrl: slack.url,
      fetch: (async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new Error("connection reset"));
            },
          }),
          { status: 503 },
        )) as unknown as typeof fetch,
    });
    const slackApi = { ...live, postMessage: broken.postMessage };
    expect(await outboxPass({ slack: slackApi })).toMatchObject({
      uncertain: 1,
      retried: 0,
    });
    expect(
      (await rows()).map((row) => [row.kind, row.status, row.errorCode]),
    ).toEqual([["reply", "uncertain", "unreadable_answer"]]);
  });

  const TABLE_REPLY = [
    "저장소는 2개입니다.",
    "",
    "| 저장소 | 상태 |",
    "| --- | --- |",
    "| acme/web | 기본 저장소 |",
    "| acme/api | 붙일 수 있음 |",
  ].join("\n");

  test("a table block Slack refuses is sent again as the row list", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    await endTurn(await sessionOf(fixture), 1, "completed", [
      [text(TABLE_REPLY)],
    ]);
    slack.refusedBlockTypes.add("table");
    expect(await outboxPass()).toMatchObject({ sent: 1, failed: 0 });
    const messages = posted();
    expect(messages).toHaveLength(1);
    expect(messages[0]?.options.blocks).toBeUndefined();
    expect(messages[0]?.text).toContain("*acme/api* — 상태: 붙일 수 있음");
  });

  test("a transient error backs off and fails on the fifth attempt", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    await endTurn(await sessionOf(fixture), 1, "completed", [[text("hi")]]);
    slack.failures.set("chat.postMessage", "internal_error");
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      await outboxPass();
      const [row] = await db
        .select({
          status: slackOutbox.status,
          attempts: slackOutbox.attempts,
        })
        .from(slackOutbox);
      expect(row?.attempts).toBe(attempt);
      expect(row?.status).toBe(attempt < 5 ? "pending" : "failed");
      await db.update(slackOutbox).set({ nextAttemptAt: sql`now()` });
    }
    expect((await rows())[0]).toMatchObject({ errorCode: "internal_error" });
    expect(slack.statuses.at(-1)).toMatchObject({ status: "active" });
  });

  test("an error no retry clears fails the row at once", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    await endTurn(await sessionOf(fixture), 1, "completed", [[text("hi")]]);
    slack.failures.set("chat.postMessage", "not_in_channel");
    expect(await outboxPass()).toMatchObject({ failed: 1 });
    expect((await rows())[0]).toMatchObject({
      status: "failed",
      errorCode: "not_in_channel",
      attempts: 1,
    });
    // A failed row is not sent again, even once Slack would take it.
    slack.failures.clear();
    expect(await outboxPass()).toMatchObject({ sent: 0, failed: 0 });
    expect(posted()).toHaveLength(0);
    expect((await rows())[0]).toMatchObject({
      status: "failed",
      attempts: 1,
    });
  });

  /** A turn's answer whose pass died mid-send. */
  async function diedMidSend() {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await endTurn(sessionId, 1, "completed", [[text("hi")]]);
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
    expect(await outboxPass()).toMatchObject({ uncertain: 1, sent: 0 });
    return { sessionId, outbox, claim };
  }

  test("an answer whose send outlived its lease goes once: again when its thread lacks it, not when it is there", async () => {
    await diedMidSend();
    await answersLookedUp();
    expect(await outboxPass()).toMatchObject({ sent: 1 });
    expect(posted().map((message) => message.text)).toEqual([
      expect.stringContaining("hi"),
    ]);
    // Slack took that one too, and its word was lost.
    await db
      .update(slackOutbox)
      .set({ status: "uncertain", slackTs: null, errorCode: "timeout" });
    await answersLookedUp();
    expect(await outboxPass()).toMatchObject({ claimed: 0 });
    expect((await rows()).map((row) => [row.status, row.slackTs])).toEqual([
      ["sent", posted()[0]?.ts ?? "none"],
    ]);
  });

  test("a send that outlived its lease and may be in its thread is never resent, and the thread hears so", async () => {
    const { sessionId, outbox, claim } = await diedMidSend();
    await answersLookedUp([someBotsPost()]);
    expect(await outboxPass()).toMatchObject({ sent: 1 });
    expect(posted().map((message) => message.text)).toEqual([
      `${UNCONFIRMED}\n\n<${CONSOLE}/sessions/${sessionId}|${SLACK_OUTBOX_MESSAGES.ko.link}>`,
    ]);
    expect((await rows()).map((row) => [row.kind, row.status])).toEqual([
      ["reply", "uncertain"],
      ["failure_notice", "sent"],
    ]);
    expect(await outbox.settle(claim, { status: "sent", slackTs: "1.2" })).toBe(
      false,
    );
  });

  test("an uncertain reply a pass died before telling about is told once later", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    await endTurn(await sessionOf(fixture), 1, "completed", [[text("hi")]]);
    await outboxPass({ botToken: null });
    // As the look that could not tell leaves it, with no notice enqueued after.
    await db
      .update(slackOutbox)
      .set({ status: "uncertain", errorCode: "unconfirmed" });

    expect(await outboxPass()).toMatchObject({ sent: 1 });
    expect(await outboxPass()).toMatchObject({ claimed: 0 });
    expect(posted().map((message) => message.text)).toEqual([
      expect.stringContaining(UNCONFIRMED),
    ]);
    expect((await rows()).map((row) => [row.kind, row.status])).toEqual([
      ["reply", "uncertain"],
      ["failure_notice", "sent"],
    ]);
  });

  test("a pass that died after claiming but before sending leaves the row to be sent once", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    await endTurn(await sessionOf(fixture), 1, "completed", [[text("hi")]]);
    const outbox = createPostgresSlackOutboxStore(db);
    await outboxPass({ botToken: null });
    const [claim] = await outbox.claim({ limit: 10, leaseMs: 30_000 });
    if (!claim) throw new Error("nothing claimed");
    await db
      .update(slackOutbox)
      .set({ leaseExpiresAt: sql`now() - interval '1 second'` });

    expect(await outboxPass()).toMatchObject({ uncertain: 0, sent: 1 });
    expect(posted()).toHaveLength(1);
    expect(await outbox.beginSend(claim)).toBe(false);
  });

  test("claims that never reached Slack spend no attempts", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    await endTurn(await sessionOf(fixture), 1, "completed", [[text("hi")]]);
    const outbox = createPostgresSlackOutboxStore(db);
    await outboxPass({ botToken: null });
    for (let lapse = 0; lapse < 5; lapse += 1) {
      expect(await outbox.claim({ limit: 10, leaseMs: 30_000 })).toHaveLength(
        1,
      );
      await db
        .update(slackOutbox)
        .set({ leaseExpiresAt: sql`now() - interval '1 second'` });
    }
    slack.failures.set("chat.postMessage", "internal_error");
    expect(await outboxPass()).toMatchObject({ retried: 1, failed: 0 });
    expect((await rows())[0]).toMatchObject({
      status: "pending",
      attempts: 1,
    });
  });

  test("two passes at once send each row once", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    await endTurn(await sessionOf(fixture), 1, "completed", [[text("hi")]]);
    await outboxPass({ botToken: null });
    const results = await Promise.all([outboxPass(), outboxPass()]);
    expect(results.reduce((sum, result) => sum + result.sent, 0)).toBe(1);
    expect(posted()).toHaveLength(1);
  });

  test("a status Slack will not set leaves the answer sent", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    await endTurn(await sessionOf(fixture), 1, "completed", [[text("hi")]]);
    slack.failures.set("agents.sessions.setStatus", "not_authorized");
    expect(await outboxPass()).toMatchObject({ sent: 1 });
    expect((await rows())[0]).toMatchObject({ status: "sent" });
    expect(
      logged.some(
        (record) =>
          record.message === "Slack status not shown" &&
          record.level === "info",
      ),
    ).toBe(true);
  });

  test("without a master key rows wait unsent", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    await endTurn(await sessionOf(fixture), 1, "completed", [[text("hi")]]);
    expect(await outboxPass({ botToken: null })).toMatchObject({
      enqueued: 1,
      claimed: 0,
    });
    expect(posted()).toEqual([]);
    expect((await rows())[0]).toMatchObject({ status: "pending", attempts: 0 });
  });

  test("a bot token that will not load fails the row on the fifth attempt", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    await endTurn(await sessionOf(fixture), 1, "completed", [[text("hi")]]);
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      await outboxPass({ botToken: async () => null });
      expect((await rows())[0]).toMatchObject({
        status: attempt < 5 ? "pending" : "failed",
        errorCode: "no_bot_token",
        attempts: attempt,
      });
      await db.update(slackOutbox).set({ nextAttemptAt: sql`now()` });
    }
    expect(posted()).toEqual([]);
  });

  test("a send with no answer is uncertain; the bot token is in no log line or row", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    await endTurn(await sessionOf(fixture), 1, "completed", [[text("hi")]]);
    const down = createSlackBotApi({ apiUrl: "http://127.0.0.1:1/api" });
    expect(await outboxPass({ slack: down })).toMatchObject({ uncertain: 1 });
    expect(
      (await rows()).map((row) => [row.kind, row.status, row.errorCode]),
    ).toEqual([["reply", "uncertain", "unreachable"]]);
    await outboxPass();
    expect(posted()).toEqual([]);
    expect(JSON.stringify(logged)).not.toContain(BOT_CREDENTIAL);
    expect(JSON.stringify(await rows())).not.toContain(BOT_CREDENTIAL);
  });

  test("a reply whose send got no answer and that may be in its thread is never resent, and the thread hears so once", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await endTurn(sessionId, 1, "completed", [[text("hi")]]);
    const live = createSlackBotApi({ apiUrl: slack.url });
    let dropped = false;
    const flaky = {
      ...live,
      postMessage: (...args: Parameters<typeof live.postMessage>) => {
        if (dropped) return live.postMessage(...args);
        dropped = true;
        return Promise.reject(
          new SlackApiError("chat.postMessage", "timeout", false),
        );
      },
    };
    expect(await outboxPass({ slack: flaky })).toMatchObject({
      uncertain: 1,
      sent: 0,
    });
    await answersLookedUp([someBotsPost()]);
    await outboxPass();
    await outboxPass();
    expect(posted().map((message) => message.text)).toEqual([
      `${UNCONFIRMED}\n\n<${CONSOLE}/sessions/${sessionId}|${SLACK_OUTBOX_MESSAGES.ko.link}>`,
    ]);
    expect(
      (await rows()).map((row) => [row.kind, row.status, row.errorCode]),
    ).toEqual([
      ["reply", "uncertain", "unconfirmed"],
      ["failure_notice", "sent", null],
    ]);
    expect(JSON.stringify(logged)).not.toContain(BOT_CREDENTIAL);
    expect(JSON.stringify(await rows())).not.toContain(BOT_CREDENTIAL);
  });
});
