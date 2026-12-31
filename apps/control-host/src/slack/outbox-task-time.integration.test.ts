import {
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { createHmac, randomUUID } from "node:crypto";
import {
  createOutboxSlackNoticeSink,
  createSlackEventsService,
  drainSlackInbox,
  slackConversationKey,
  slackReactionDedupeKey,
} from "@werft-ai/chat-slack";
import { openSlackEventsGate } from "@werft-ai/chat-slack/testing/slack";
import {
  SLACK_NOTICE_MESSAGES,
  slackWerftWord,
  TASK_CLOSING_DEFAULT,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  attempts,
  createPostgresAgentIdentityStore,
  createPostgresSlackAppStore,
  createPostgresSlackInboundEventStore,
  createPostgresSlackOutboxStore,
  createPostgresSurfaceBindingStore,
  events,
  pendingRequests,
  sessionLinks,
  sessions,
  slackApps,
  slackOutbox,
  surfaceBindings,
  turns,
} from "@werft-ai/db";
import { settleSession } from "@werft-ai/db/testing/sessions";
import {
  SURFACE_PROGRESS_EDIT_INTERVAL_MS,
  SURFACE_REACTION_MAX_ATTEMPTS,
  searchPasses,
} from "@werft-ai/platform";
import { slackEventEnvelope } from "@werft-ai/testkit/fakes/slack";
import { and, asc, eq, sql } from "drizzle-orm";
import { TEST_RUNTIMES } from "../testing/catalog.ts";
import { copyFirstTurn } from "../testing/copy-first-turn.ts";
import {
  seedSettings,
  settingsCatalog,
  settingsDocument,
} from "../testing/settings.ts";
import { slackSessionHandler } from "./main.ts";
import {
  APP_ID,
  agentInSlack,
  BOT_USER,
  CHANNEL,
  db,
  ENGINES,
  ENVIRONMENT,
  endTurn,
  type Fixture,
  key,
  logger,
  mention,
  outboxPass,
  PERSON,
  posted,
  refreshedSlackCatalog,
  sessionOf,
  slack,
  TEAM,
  THREAD,
  takeEventNumber,
  text,
  useDatabase,
  useSlack,
  werftWord,
} from "./test-support/outbox-stack.ts";

useSlack({
  settleSession,
  seedSettings,
  settingsDocument,
  settingsCatalog,
  TEST_RUNTIMES,
  copyFirstTurn,
});

setDefaultTimeout(40_000); // TEMP slow runner

describe.each(ENGINES)("a reaction on %s", (engine) => {
  useDatabase(engine);

  beforeEach(() => {
    slack.reactions.length = 0;
  });

  // The 👀 on the mention that opened the thread.
  async function react(channelId = CHANNEL) {
    const [link] = await db.select().from(sessionLinks);
    const [app] = await db.select({ id: slackApps.id }).from(slackApps);
    if (!link?.sessionId || !app) throw new Error("no link");
    return createPostgresSlackOutboxStore(db).enqueue({
      workspaceId: link.workspaceId,
      agentId: link.agentId,
      appId: app.id,
      installationId: link.installationId,
      kind: "reaction",
      channelId,
      threadTs: THREAD,
      surfaceUserId: null,
      sessionId: link.sessionId,
      sessionLinkId: link.id,
      body: { text: "" },
      dedupeKey: slackReactionDedupeKey({
        teamId: TEAM,
        channelId,
        ts: THREAD,
      }),
    });
  }

  const reactionRows = () =>
    db
      .select({
        status: slackOutbox.status,
        errorCode: slackOutbox.errorCode,
        slackTs: slackOutbox.slackTs,
        attempts: slackOutbox.attempts,
      })
      .from(slackOutbox)
      .where(eq(slackOutbox.kind, "reaction"));

  const reactionCalls = () =>
    slack.calls.filter((call) => call.method === "reactions.add").length;

  test("two rows for one message leave one, and it puts one 👀 on it, posting nothing", async () => {
    await mention(await agentInSlack(), THREAD);
    expect(await react()).toBe("enqueued");
    expect(await react()).toBe("duplicate");
    const posts = posted().length;
    expect(await outboxPass()).toMatchObject({ sent: 1 });
    expect(slack.reactions).toEqual([
      { appId: APP_ID, channelId: CHANNEL, ts: THREAD, name: "eyes" },
    ]);
    expect(await reactionRows()).toEqual([
      { status: "sent", errorCode: null, slackTs: THREAD, attempts: 1 },
    ]);
    expect(posted().length).toBe(posts);
    expect(await outboxPass()).toMatchObject({ claimed: 0 });
  });

  test("a person's id is never a reaction's channel", async () => {
    await mention(await agentInSlack(), THREAD);
    await expect(react(PERSON)).rejects.toThrow(/Slack user/);
    expect(await reactionRows()).toEqual([]);
  });

  test("a 👀 Slack already holds is sent, not a failure", async () => {
    await mention(await agentInSlack(), THREAD);
    slack.reactions.push({
      appId: APP_ID,
      channelId: CHANNEL,
      ts: THREAD,
      name: "eyes",
    });
    await react();
    expect(await outboxPass()).toMatchObject({ sent: 1, failed: 0 });
    expect(await reactionRows()).toEqual([
      { status: "sent", errorCode: null, slackTs: THREAD, attempts: 1 },
    ]);
    expect(slack.reactions).toHaveLength(1);
  });

  test("a send that outlived its lease is asked again, not left uncertain, and puts one 👀", async () => {
    await mention(await agentInSlack(), THREAD);
    await react();
    const outbox = createPostgresSlackOutboxStore(db);
    const [claim] = await outbox.claim({ limit: 10, leaseMs: 30_000 });
    if (claim?.kind !== "reaction") throw new Error("no reaction claimed");
    expect(await outbox.beginSend(claim)).not.toBe(false);
    // The pass died mid-send; Slack may hold the reaction.
    slack.reactions.push({
      appId: APP_ID,
      channelId: CHANNEL,
      ts: THREAD,
      name: "eyes",
    });
    await db
      .update(slackOutbox)
      .set({ leaseExpiresAt: sql`now() - interval '1 second'` });

    expect(await outboxPass()).toMatchObject({ uncertain: 0, sent: 1 });
    expect(await reactionRows()).toEqual([
      { status: "sent", errorCode: null, slackTs: THREAD, attempts: 2 },
    ]);
    expect(slack.reactions).toHaveLength(1);
  });

  test("a reaction whose lease ran out on its last send is uncertain", async () => {
    await mention(await agentInSlack(), THREAD);
    await react();
    await db
      .update(slackOutbox)
      .set({
        status: "sending",
        claimToken: randomUUID(),
        leaseExpiresAt: sql`now() - interval '1 second'`,
        attempts: SURFACE_REACTION_MAX_ATTEMPTS,
      })
      .where(eq(slackOutbox.kind, "reaction"));
    expect(await outboxPass()).toMatchObject({ uncertain: 1, claimed: 0 });
    expect(await reactionRows()).toEqual([
      {
        status: "uncertain",
        errorCode: "lease_expired",
        slackTs: null,
        attempts: SURFACE_REACTION_MAX_ATTEMPTS,
      },
    ]);
  });

  test("missing_scope ends the row at once, and it is never asked again", async () => {
    await mention(await agentInSlack(), THREAD);
    slack.failures.set("reactions.add", "missing_scope");
    await react();
    const calls = reactionCalls();
    expect(await outboxPass()).toMatchObject({ failed: 1, retried: 0 });
    expect(reactionCalls()).toBe(calls + 1);
    expect(await reactionRows()).toEqual([
      {
        status: "failed",
        errorCode: "missing_scope",
        slackTs: null,
        attempts: 1,
      },
    ]);
    slack.failures.delete("reactions.add");
    await db
      .update(slackOutbox)
      .set({ nextAttemptAt: sql`now()` })
      .where(eq(slackOutbox.kind, "reaction"));
    expect(await outboxPass()).toMatchObject({ claimed: 0 });
    expect(reactionCalls()).toBe(calls + 1);
    expect(slack.reactions).toEqual([]);
  });
});

describe.each(ENGINES)("a progress message on %s", (engine) => {
  useDatabase(engine);

  const KEY = "progress-1";

  // Update `n` of the progress message in the mention's thread.
  async function progress(n: number | string, value: string) {
    const [link] = await db.select().from(sessionLinks);
    const [app] = await db.select({ id: slackApps.id }).from(slackApps);
    if (!link?.sessionId || !app) throw new Error("no link");
    return createPostgresSlackOutboxStore(db).enqueue({
      workspaceId: link.workspaceId,
      agentId: link.agentId,
      appId: app.id,
      installationId: link.installationId,
      kind: "progress",
      channelId: link.channelId,
      threadTs: link.threadId,
      surfaceUserId: null,
      sessionId: link.sessionId,
      sessionLinkId: link.id,
      body: { text: value },
      dedupeKey: `progress:${KEY}:${n}`,
      progressKey: KEY,
    });
  }

  // As if the interval since the last send, or a Retry-After, ran out.
  // Rate limits a 429 set are over by then too.
  const intervalOver = async () => {
    await db
      .update(slackOutbox)
      .set({ nextAttemptAt: sql`now()` })
      .where(eq(slackOutbox.kind, "progress"));
    await db.execute(
      sql`UPDATE slack_outbox_rate_blocks SET blocked_until = now() - interval '1 second'`,
    );
  };

  const progressRows = () =>
    db
      .select({
        status: slackOutbox.status,
        errorCode: slackOutbox.errorCode,
        slackTs: slackOutbox.slackTs,
        progressTs: slackOutbox.progressTs,
        text: sql<string>`${slackOutbox.body}->>'text'`,
      })
      .from(slackOutbox)
      .where(eq(slackOutbox.kind, "progress"))
      .orderBy(asc(slackOutbox.seq));

  const waitMsOf = async (n: number) => {
    const [row] = await db
      .select({
        waitMs: sql<number>`extract(epoch from ${slackOutbox.nextAttemptAt} - now()) * 1000`,
      })
      .from(slackOutbox)
      .where(eq(slackOutbox.dedupeKey, `progress:${KEY}:${n}`));
    return Number(row?.waitMs);
  };

  // A pass, and whether update `n` then waits `ms` from a moment inside it:
  // true or false alike at any runner speed.
  const passWaiting = async (n: number, ms: number) => {
    const dbNow = async () => {
      const { rows } = (await db.execute(
        sql`SELECT now()::text AS at`,
      )) as unknown as { rows: { at: string }[] };
      return sql`${rows[0]?.at}::timestamptz`;
    };
    const before = await dbNow();
    const pass = await outboxPass();
    const after = await dbNow();
    await Bun.sleep(3_000); // TEMP slow runner
    const wait = sql`make_interval(secs => ${ms / 1000})`;
    const [row] = await db
      .select({
        waits: sql<boolean>`${slackOutbox.nextAttemptAt} BETWEEN ${before} + ${wait} AND ${after} + ${wait}`,
      })
      .from(slackOutbox)
      .where(eq(slackOutbox.dedupeKey, `progress:${KEY}:${n}`));
    return { ...pass, waits: row?.waits };
  };

  beforeEach(() => {
    slack.updates.length = 0;
  });

  test("five updates inside the interval: one post, then one edit with the last", async () => {
    await mention(await agentInSlack(), THREAD);
    expect(await progress(1, "step 1")).toBe("enqueued");
    expect(
      await passWaiting(1, SURFACE_PROGRESS_EDIT_INTERVAL_MS),
    ).toMatchObject({ sent: 1, waits: true });
    // Stretched, so the updates below land inside it however long they take.
    await db
      .update(slackOutbox)
      .set({ nextAttemptAt: sql`now() + interval '1 hour'` })
      .where(eq(slackOutbox.dedupeKey, `progress:${KEY}:1`));
    await Bun.sleep(7_500); // TEMP slow runner
    for (const n of [2, 3, 4, 5]) {
      expect(await progress(n, `step ${n}`)).toBe("enqueued");
      expect(await outboxPass()).toMatchObject({ claimed: 0 });
    }

    await intervalOver();
    expect(await outboxPass()).toMatchObject({ sent: 1 });
    await intervalOver();
    expect(await outboxPass()).toMatchObject({ claimed: 0 });
    const [post, ...more] = posted();
    if (!post) throw new Error("no post");
    expect(more).toEqual([]);
    expect(post).toMatchObject({ threadTs: THREAD, text: "step 1" });
    expect(slack.updates).toEqual([
      { channelId: CHANNEL, ts: post.ts, text: "step 5", blocks: undefined },
    ]);
    const superseded = (n: number) => ({
      status: "failed" as const,
      errorCode: "superseded",
      slackTs: null,
      progressTs: null,
      text: `step ${n}`,
    });
    expect(await progressRows()).toEqual([
      {
        status: "sent",
        errorCode: null,
        slackTs: post.ts,
        progressTs: null,
        text: "step 1",
      },
      superseded(2),
      superseded(3),
      superseded(4),
      {
        status: "sent",
        errorCode: null,
        slackTs: post.ts,
        progressTs: post.ts,
        text: "step 5",
      },
    ]);
  });

  test("a rate-limited edit waits out its Retry-After, and the update that overtakes it waits too", async () => {
    await mention(await agentInSlack(), THREAD);
    await progress(1, "step 1");
    await outboxPass();
    await progress(2, "step 2");
    await intervalOver();
    slack.rateLimit("chat.update", 30);
    expect(await passWaiting(2, 30_000)).toMatchObject({
      retried: 1,
      sent: 0,
      waits: true,
    });

    await progress(3, "step 3");
    expect(await outboxPass()).toMatchObject({ claimed: 0 });
    expect(slack.updates).toEqual([]);
    expect((await progressRows())[1]).toMatchObject({
      status: "failed",
      errorCode: "superseded",
    });

    await intervalOver();
    expect(await outboxPass()).toMatchObject({ sent: 1 });
    const [post] = posted();
    if (!post) throw new Error("no post");
    expect(slack.updates).toEqual([
      {
        channelId: CHANNEL,
        ts: post.ts,
        text: "step 3",
        blocks: undefined,
      },
    ]);
  });

  test("a person's stop is shown at once, and still waits out a Retry-After", async () => {
    await mention(await agentInSlack(), THREAD);
    await progress(1, "step 1");
    await outboxPass();
    await progress("stopped:1", "stopped");
    expect(await outboxPass()).toMatchObject({ sent: 1 });
    expect(slack.updates.map(({ text }) => text)).toEqual(["stopped"]);

    await progress(2, "step 2");
    await intervalOver();
    slack.rateLimit("chat.update", 30);
    expect(await outboxPass()).toMatchObject({ retried: 1 });
    await progress("stopped:2", "stopped again");
    expect(await outboxPass()).toMatchObject({ claimed: 0 });
    expect(slack.updates).toHaveLength(1);
    await intervalOver();
    expect(await outboxPass()).toMatchObject({ sent: 1 });
    expect(slack.updates.at(-1)?.text).toBe("stopped again");
  });

  test("a Retry-After shorter than the interval still waits the interval", async () => {
    await mention(await agentInSlack(), THREAD);
    await progress(1, "step 1");
    await outboxPass();
    await progress(2, "step 2");
    await intervalOver();
    slack.rateLimit("chat.update", 1);
    expect(
      await passWaiting(2, SURFACE_PROGRESS_EDIT_INTERVAL_MS),
    ).toMatchObject({ retried: 1, waits: true });
  });

  test("a post Slack never confirmed stops the message: no second post", async () => {
    await mention(await agentInSlack(), THREAD);
    await progress(1, "step 1");
    // As if its send outlived its lease.
    await db
      .update(slackOutbox)
      .set({ status: "uncertain", errorCode: "lease_expired" })
      .where(eq(slackOutbox.kind, "progress"));
    await progress(2, "step 2");
    expect(await outboxPass()).toMatchObject({ claimed: 0 });
    expect(posted()).toEqual([]);
    expect((await progressRows())[1]).toMatchObject({
      status: "failed",
      errorCode: "progress_stopped",
    });
  });

  test("a claim made beside another pass's is checked again when its send begins", async () => {
    await mention(await agentInSlack(), THREAD);
    await progress(1, "step 1");
    await progress(2, "step 2");
    // Both claimed, as two passes may when one's snapshot predates step 2.
    const claimed = await db
      .update(slackOutbox)
      .set({
        claimToken: sql`gen_random_uuid()`,
        leaseExpiresAt: sql`now() + interval '1 minute'`,
      })
      .where(eq(slackOutbox.kind, "progress"))
      .returning({ id: slackOutbox.id, claimToken: slackOutbox.claimToken })
      .then((rows) =>
        rows.map(({ id, claimToken }) => ({
          id,
          claimToken: claimToken ?? "",
        })),
      );
    const store = createPostgresSlackOutboxStore(db);
    const fenceOf = async (n: number) => {
      const [row] = await db
        .select({ id: slackOutbox.id })
        .from(slackOutbox)
        .where(eq(slackOutbox.dedupeKey, `progress:${KEY}:${n}`));
      const fence = claimed.find((claim) => claim.id === row?.id);
      if (!fence) throw new Error("no claim");
      return fence;
    };
    const fences = [await fenceOf(1), await fenceOf(2)];
    // At once: on PostgreSQL two connections, the second waiting on the first.
    const [one, two] = await Promise.all(
      fences.map((fence) => store.beginSend(fence)),
    );
    expect(one).toBe(false);
    expect(two).toMatchObject({ progress: { ts: null, reposted: false } });
    expect(
      (await progressRows()).map(({ status, errorCode }) => [
        status,
        errorCode,
      ]),
    ).toEqual([
      ["failed", "superseded"],
      ["sending", null],
    ]);
  });

  test("a progress message waits out the whole of a long Retry-After", async () => {
    await mention(await agentInSlack(), THREAD);
    await progress(1, "step 1");
    await outboxPass();
    await progress(2, "step 2");
    await intervalOver();
    slack.rateLimit("chat.update", 600);
    expect(await outboxPass()).toMatchObject({ retried: 1 });
    expect(await waitMsOf(2)).toBeGreaterThan(590_000);
  });

  test("an update 429ed after many attempts still waits, never failed, and the last one goes", async () => {
    await mention(await agentInSlack(), THREAD);
    await progress(1, "step 1");
    await outboxPass();
    await progress(2, "step 2");
    await intervalOver();
    // More claims spent than any row gets for other errors.
    await db
      .update(slackOutbox)
      .set({ attempts: 20 })
      .where(eq(slackOutbox.dedupeKey, `progress:${KEY}:2`));
    slack.rateLimit("chat.update", 600);
    expect(await outboxPass()).toMatchObject({ retried: 1, failed: 0 });
    expect((await progressRows())[1]).toMatchObject({
      status: "pending",
      errorCode: "ratelimited_edit",
    });
    expect(await waitMsOf(2)).toBeGreaterThan(590_000);
    await progress(3, "step 3");
    expect(await outboxPass()).toMatchObject({ claimed: 0 });
    await intervalOver();
    expect(await outboxPass()).toMatchObject({ sent: 1 });
    expect(slack.updates.map(({ text }) => text)).toEqual(["step 3"]);
  });

  test("an edit that fails for good still spaces the next one", async () => {
    await mention(await agentInSlack(), THREAD);
    await progress(1, "step 1");
    await outboxPass();
    await progress(2, "step 2");
    await intervalOver();
    slack.failures.set("chat.update", "msg_too_long");
    expect(
      await passWaiting(2, SURFACE_PROGRESS_EDIT_INTERVAL_MS),
    ).toMatchObject({ failed: 1, waits: true });
    // Stretched, so the update below lands inside it however long it takes.
    await db
      .update(slackOutbox)
      .set({ nextAttemptAt: sql`now() + interval '1 hour'` })
      .where(eq(slackOutbox.dedupeKey, `progress:${KEY}:2`));
    slack.failures.delete("chat.update");
    await progress(3, "step 3");
    expect(await outboxPass()).toMatchObject({ claimed: 0 });
  });

  test("a post Slack keeps but takes no edit of stops the message, posted once", async () => {
    await mention(await agentInSlack(), THREAD);
    await progress(1, "step 1");
    await outboxPass();
    slack.failures.set("chat.update", "edit_window_closed");
    await progress(2, "step 2");
    await intervalOver();
    expect(await outboxPass()).toMatchObject({ failed: 1, sent: 0 });
    expect(posted()).toHaveLength(1);
    expect((await progressRows())[1]).toMatchObject({
      status: "failed",
      errorCode: "progress_stopped",
    });
  });

  test("another installation's message of the same key is another message", async () => {
    await mention(await agentInSlack(), THREAD);
    await progress(1, "step 1");
    const [row] = await db
      .select()
      .from(slackOutbox)
      .where(eq(slackOutbox.kind, "progress"));
    if (!row) throw new Error("no row");
    // Newer, of an installation the pass closes unsent.
    await createPostgresSlackOutboxStore(db).enqueue({
      workspaceId: row.workspaceId,
      agentId: row.agentId,
      appId: row.slackAppId,
      installationId: randomUUID(),
      kind: "progress",
      channelId: row.channelId,
      threadTs: row.threadTs,
      surfaceUserId: null,
      sessionId: null,
      sessionLinkId: null,
      body: { text: "elsewhere" },
      dedupeKey: `progress:${KEY}:elsewhere`,
      progressKey: KEY,
    });
    expect(await outboxPass()).toMatchObject({ sent: 1 });
    expect(posted().map((message) => message.text)).toEqual(["step 1"]);
  });

  test("an edit that found no post, its new post 429ed, holds the channel's posts, and the install's edits only for the edit's own spacing", async () => {
    await mention(await agentInSlack(), THREAD);
    await progress(1, "step 1");
    await outboxPass();
    slack.failures.set("chat.update", "message_not_found");
    slack.rateLimit("chat.postMessage", 30);
    await progress(2, "step 2");
    await intervalOver();
    expect(await outboxPass()).toMatchObject({ retried: 1, sent: 0 });
    expect((await progressRows())[1]).toMatchObject({
      status: "pending",
      errorCode: "ratelimited",
    });
    // Past the edit's own pace on chat.update, only the channel is held.
    const { rows: blocks } = (await db.execute(
      sql`SELECT scope FROM slack_outbox_rate_blocks WHERE blocked_until > now() + interval '5 seconds'`,
    )) as unknown as { rows: { scope: string }[] };
    expect(blocks).toEqual([{ scope: `channel:${CHANNEL}` }]);
    slack.failures.delete("chat.update");
  });

  test("an edit of a deleted post puts the message up again once; later updates edit the new post", async () => {
    await mention(await agentInSlack(), THREAD);
    await progress(1, "step 1");
    await outboxPass();
    slack.failures.set("chat.update", "message_not_found");
    await progress(2, "step 2");
    await intervalOver();
    expect(await outboxPass()).toMatchObject({ sent: 1 });
    const [first, again, ...more] = posted();
    if (!first || !again) throw new Error("no posts");
    expect(more).toEqual([]);
    expect(again).toMatchObject({ threadTs: THREAD, text: "step 2" });
    expect(again.ts).not.toBe(first.ts);

    slack.failures.delete("chat.update");
    await progress(3, "step 3");
    await intervalOver();
    expect(await outboxPass()).toMatchObject({ sent: 1 });
    expect(posted()).toHaveLength(2);
    expect(slack.updates).toEqual([
      { channelId: CHANNEL, ts: again.ts, text: "step 3", blocks: undefined },
    ]);
    expect(
      (await progressRows()).map(({ slackTs, progressTs }) => ({
        slackTs,
        progressTs,
      })),
    ).toEqual([
      { slackTs: first.ts, progressTs: null },
      { slackTs: again.ts, progressTs: first.ts },
      { slackTs: again.ts, progressTs: again.ts },
    ]);
  });

  test("a post lost again stops the message; the thread's reports still go", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    await progress(1, "step 1");
    await outboxPass();
    slack.failures.set("chat.update", "message_not_found");
    await progress(2, "step 2");
    await intervalOver();
    await outboxPass();
    await progress(3, "step 3");
    await intervalOver();
    expect(await outboxPass()).toMatchObject({ failed: 1, sent: 0 });
    await progress(4, "step 4");
    await intervalOver();
    expect(await outboxPass()).toMatchObject({ claimed: 0 });
    expect(posted()).toHaveLength(2);
    expect(
      (await progressRows()).map(({ status, errorCode }) => [
        status,
        errorCode,
      ]),
    ).toEqual([
      ["sent", null],
      ["sent", null],
      ["failed", "progress_stopped"],
      ["failed", "progress_stopped"],
    ]);

    await endTurn(await sessionOf(fixture), 1, "completed", [[text("done")]]);
    expect(await outboxPass()).toMatchObject({ enqueued: 1, sent: 1 });
    expect(posted().map((message) => message.text.split("\n")[0])).toEqual([
      "step 1",
      "step 2",
      "done",
    ]);
  });

  test("a closed link takes no new update; the last one in before the close still goes", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    await progress(1, "step 1");
    await progress(2, "step 2");
    // The pass that closes the link sends what came in before it.
    const sessionId = await sessionOf(fixture);
    await endTurn(sessionId, 1, "completed", [[text("done")]]);
    await db
      .update(sessions)
      .set({ admissionState: "closed", status: "stopped" })
      .where(eq(sessions.id, sessionId));
    expect(await outboxPass({ closeLinks: true })).toMatchObject({
      linksClosed: 1,
      sent: 2,
    });
    expect(await progress(3, "step 3")).toBe("link_closed");
    await intervalOver();
    expect(await outboxPass({ closeLinks: true })).toMatchObject({
      claimed: 0,
    });
    expect(posted().map((message) => message.text.split("\n")[0])).toEqual([
      "step 2",
      "done",
    ]);
    expect(slack.updates).toEqual([]);
    expect(
      (await progressRows()).map(({ status, errorCode }) => [
        status,
        errorCode,
      ]),
    ).toEqual([
      ["failed", "superseded"],
      ["sent", null],
    ]);
  });
});

// A task its time rules close. The clock is moved by moving the
// rows' own times back; the rules read the database clock.
describe.each(ENGINES)("a task's time rules on %s", (engine) => {
  useDatabase(engine);

  const intervalOver = async () => {
    await db
      .update(slackOutbox)
      .set({ nextAttemptAt: sql`now()` })
      .where(eq(slackOutbox.kind, "progress"));
    await db.execute(
      sql`UPDATE slack_outbox_rate_blocks SET blocked_until = now() - interval '1 second'`,
    );
  };

  let fixture: Fixture;

  /** A session in its thread, its progress message up, its one turn done. */
  const sessionInThread = async (
    closing: typeof TASK_CLOSING_DEFAULT | null,
  ) => {
    fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await db
      .update(sessions)
      .set({ taskClosing: closing })
      .where(eq(sessions.id, sessionId));
    await db.update(sessionLinks).set({ reportMode: "progress" });
    await db
      .update(turns)
      .set({ status: "running" })
      .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 1)));
    await outboxPass({ closeLinks: true });
    await endTurn(sessionId, 1, "completed", [[text("Done.")]]);
    await intervalOver();
    await outboxPass({ closeLinks: true });
    slack.updates.length = 0;
    return sessionId;
  };

  const daysPass = (sessionId: string, days: number) =>
    db.execute(sql`
      WITH moved AS (
        UPDATE turns SET created_at = created_at - make_interval(days => ${days}),
          started_at = started_at - make_interval(days => ${days}),
          ended_at = ended_at - make_interval(days => ${days})
        WHERE session_id = ${sessionId}::uuid RETURNING 1)
      , inputs AS (
        UPDATE conversation_inputs i
        SET received_at = received_at - make_interval(days => ${days})
        FROM session_links l
        JOIN conversation_topics tp ON tp.agent_id = l.agent_id
          AND tp.slack_channel_id = l.channel_id
          AND tp.slack_thread_ts = l.thread_id
        WHERE l.session_id = ${sessionId}::uuid AND i.topic_id = tp.id
        RETURNING 1)
      , events AS (
        UPDATE slack_inbound_events e
        SET received_at = received_at - make_interval(days => ${days})
        FROM session_links l
        WHERE l.session_id = ${sessionId}::uuid AND e.agent_id = l.agent_id
        RETURNING 1)
      UPDATE sessions SET created_at = created_at - make_interval(days => ${days}),
        last_turn_at = last_turn_at - make_interval(days => ${days})
      WHERE id = ${sessionId}::uuid`);

  /** A pass of the time rules: the tasks it set aside and closed. */
  const closeIdle = async () => {
    const applied = await schema
      .createPostgresTaskCloses(db)
      .applyTimeRules(50);
    return applied.dormant + applied.closed;
  };

  const dormantOf = async (sessionId: string) =>
    (
      await db
        .select({ since: sessions.dormantSince })
        .from(sessions)
        .where(eq(sessions.id, sessionId))
    )[0]?.since != null;

  const stateOf = async (sessionId: string) =>
    (
      await db
        .select({
          admission: sessions.admissionState,
          reason: sessions.taskClosedReason,
        })
        .from(sessions)
        .where(eq(sessions.id, sessionId))
    )[0];

  const lastWords = async () => {
    for (let pass = 0; pass < 3; pass += 1) {
      await intervalOver();
      await outboxPass({ closeLinks: true });
    }
    return slack.updates.map(({ text }) => text.split("\n")[0]);
  };

  test("14 days without input: it is set aside, open, its link kept, and a mention in its thread runs its next turn in the same session", async () => {
    const sessionId = await sessionInThread(TASK_CLOSING_DEFAULT);
    await daysPass(sessionId, 13);
    expect(await closeIdle()).toBe(0);
    await daysPass(sessionId, 1);
    expect(await closeIdle()).toBe(1);
    expect(await stateOf(sessionId)).toEqual({
      admission: "active",
      reason: null,
    });
    expect(await dormantOf(sessionId)).toBe(true);
    // Set aside, its thread is told nothing.
    const before = posted().length;
    expect(await lastWords()).toEqual([]);
    expect(posted()).toHaveLength(before);
    const links = () =>
      db
        .select({
          id: sessionLinks.id,
          sessionId: sessionLinks.sessionId,
          closedAt: sessionLinks.closedAt,
        })
        .from(sessionLinks);
    const kept = await links();
    expect(kept).toEqual([
      { id: expect.any(String), sessionId, closedAt: null },
    ]);
    expect(await closeIdle()).toBe(0);

    await mention(fixture, "1792900300.000001");
    const sequences = (
      await db
        .select({ sequence: turns.sequence })
        .from(turns)
        .where(eq(turns.sessionId, sessionId))
    ).map(({ sequence }) => sequence);
    expect(sequences.sort()).toEqual([1, 2]);
    expect(await dormantOf(sessionId)).toBe(false);
    expect(await links()).toEqual(kept);
  });

  test.each([
    ["its turn's outcome unknown", true, false],
    ["after a restore failure, no turn unknown", false, false],
    ["no turn unknown, its events archived before the report", false, true],
  ] as const)(
    "14 days left to a recovery decision no person made (%s): it closes as abandoned, posts nothing, and its progress message says only that it closed",
    async (_, unknown, archived) => {
      const sessionId = await sessionInThread(TASK_CLOSING_DEFAULT);
      if (unknown) {
        await db
          .update(turns)
          .set({ status: "outcome_unknown", outcomeUnknown: true })
          .where(eq(turns.sessionId, sessionId));
      }
      await db
        .update(sessions)
        .set({
          admissionState: "recovery_required",
          status: "failed",
          executionId: null,
        })
        .where(eq(sessions.id, sessionId));
      await daysPass(sessionId, 13);
      expect(await closeIdle()).toBe(0);
      await lastWords();
      slack.updates.length = 0;
      const before = posted().length;
      await daysPass(sessionId, 1);
      expect(await closeIdle()).toBe(1);
      expect(await stateOf(sessionId)).toEqual({
        admission: "closed",
        reason: "abandoned",
      });
      // Archival takes the system's recovery decision out of the table.
      if (archived) {
        await db.delete(events).where(eq(events.sessionId, sessionId));
      }
      // The line that asked for the decision says there is none to make.
      const asked = SLACK_NOTICE_MESSAGES.ko.needsPersonRecovery;
      expect(await lastWords()).toEqual([
        expect.stringContaining(werftWord("closed")),
        expect.stringContaining(asked),
      ]);
      const redrawn = slack.updates.filter(({ text }) => text.includes(asked));
      expect(redrawn).toHaveLength(1);
      expect(redrawn[0]?.text).toContain(slackWerftWord("ko", "over"));
      expect(JSON.stringify(redrawn)).not.toContain('"button"');
      expect(posted()).toHaveLength(before);
      const [link] = await db
        .select({ closedReason: sessionLinks.closedReason })
        .from(sessionLinks);
      expect(link).toEqual({ closedReason: "abandoned" });
    },
  );

  test.each([
    ["", { unread: false, note: false }],
    [", a file unread and a note written", { unread: true, note: true }],
  ])(
    "closed for want of a decision with its progress message gone from Slack%s: nothing is posted in its place",
    async (_told, told) => {
      const sessionId = await sessionInThread(TASK_CLOSING_DEFAULT);
      if (told.unread) {
        await db.execute(sql`UPDATE slack_post_authors
        SET files = '[{"id":"F0UNREAD1","name":"a.txt"}]'::jsonb
        WHERE ts = ${THREAD}`);
        await schema
          .createPostgresSessionFiles(db)
          .noteUnread(sessionId, "F0UNREAD1", "too_large");
      }
      if (told.note) {
        await db.execute(sql`INSERT INTO session_progress_notes
          (session_id, turn_sequence, now)
        VALUES (${sessionId}::uuid, 1, 'Reading the log.')`);
      }
      await db
        .update(sessions)
        .set({
          admissionState: "recovery_required",
          status: "failed",
          executionId: null,
        })
        .where(eq(sessions.id, sessionId));
      await lastWords();
      const before = posted().length;
      await daysPass(sessionId, 14);
      expect(await closeIdle()).toBe(1);
      slack.failures.set("chat.update", "message_not_found");
      await lastWords();
      expect(posted()).toHaveLength(before);
      const closing = await db
        .select({ row: slackOutbox.dedupeKey })
        .from(slackOutbox)
        .where(sql`${slackOutbox.dedupeKey} LIKE '%:abandoned%'`);
      expect(
        closing.map(({ row }) => row.replace(/^.*:abandoned/, "")),
      ).toEqual([`${told.unread ? "^1" : ""}${told.note ? "~1" : ""}`]);
    },
  );

  test("a reply held for M1's judgment in its thread keeps it open, though no turn took it yet", async () => {
    const sessionId = await sessionInThread(TASK_CLOSING_DEFAULT);
    await daysPass(sessionId, 15);
    // The reply's topic, as the thread's first held reply makes it.
    const [link] = await db
      .select({
        workspaceId: sessionLinks.workspaceId,
        agentId: sessionLinks.agentId,
        channelId: sessionLinks.channelId,
        threadId: sessionLinks.threadId,
        teamId: schema.slackInstallations.teamId,
        conversationId: sessions.parentConversationId,
      })
      .from(sessionLinks)
      .innerJoin(
        schema.slackInstallations,
        eq(schema.slackInstallations.id, sessionLinks.installationId),
      )
      .innerJoin(sessions, eq(sessions.id, sessionLinks.sessionId))
      .where(eq(sessionLinks.sessionId, sessionId));
    if (link?.conversationId == null) throw new Error("no thread");
    const topic = randomUUID();
    await db.execute(sql`
      INSERT INTO conversation_topics (id, workspace_id, agent_id,
        conversation_id, conversation_kind, slack_team_id, slack_channel_id,
        slack_thread_ts)
      VALUES (${topic}::uuid, ${link.workspaceId}::uuid, ${link.agentId}::uuid,
        ${link.conversationId}::uuid, 'channel', ${link.teamId},
        ${link.channelId}, ${link.threadId})
      ON CONFLICT DO NOTHING`);
    await db.execute(sql`
      INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id,
        seq, slack_team_id, slack_channel_id, slack_ts, requester_kind,
        requester_id, body, buffer_expires_at)
      SELECT ${randomUUID()}::uuid, ${link.workspaceId}::uuid,
        ${link.agentId}::uuid, tp.id,
        coalesce((SELECT max(seq) FROM conversation_inputs WHERE topic_id = tp.id), 0) + 1,
        ${link.teamId}, ${link.channelId}, '1792900000.000001', 'slack_user',
        'U0MOCK', 'one more thing', now() + interval '10 minutes'
      FROM conversation_topics tp
      WHERE tp.agent_id = ${link.agentId}::uuid
        AND tp.slack_channel_id = ${link.channelId}
        AND tp.slack_thread_ts = ${link.threadId}`);
    expect(await closeIdle()).toBe(0);
    expect(await stateOf(sessionId)).toEqual({
      admission: "active",
      reason: null,
    });
  });

  /** A post of the task's thread the inbox records, not yet handed on. */
  const postInThread = async (
    eventId: string,
    extra: Record<string, unknown> = {},
  ) => {
    const event = {
      type: "message",
      channel: CHANNEL,
      user: PERSON,
      ts: `1792900000.${String(takeEventNumber()).padStart(6, "0")}`,
      thread_ts: THREAD,
      text: "one more thing",
      ...extra,
    };
    await createPostgresSlackInboundEventStore(db).record({
      workspaceId: fixture.workspaceId,
      agentId: fixture.agentId,
      slackAppId: fixture.slackAppId,
      teamId: TEAM,
      appId: APP_ID,
      eventId,
      eventType: event.type,
      eventSubtype: null,
      eventTime: new Date(),
      status: "received",
      payload: { type: "event_callback", event_id: eventId, event },
      conversationKey: slackConversationKey(fixture.slackAppId, event),
    });
  };

  const eventsAge = (days: number) =>
    db.execute(sql`
      UPDATE slack_inbound_events
      SET received_at = received_at - make_interval(days => ${days})
      WHERE agent_id = ${fixture.agentId}::uuid`);

  test("a person's post the inbox has yet to hand on keeps it open until it is older than the idle days", async () => {
    const sessionId = await sessionInThread(TASK_CLOSING_DEFAULT);
    await daysPass(sessionId, 15);
    await postInThread("EvOutWaiting");
    expect(await closeIdle()).toBe(0);
    expect(await stateOf(sessionId)).toEqual({
      admission: "active",
      reason: null,
    });
    await eventsAge(15);
    expect(await closeIdle()).toBe(1);
  });

  test("a person's post M1 kept quiet starts its clock again once the inbox settled it, its payload and held input gone", async () => {
    const sessionId = await sessionInThread(TASK_CLOSING_DEFAULT);
    await daysPass(sessionId, 15);
    await postInThread("EvOutQuiet");
    // What the inbox leaves of a reply kept quiet (bound-replies.ts,
    // slack-inbound-events.ts complete): no held input, no payload.
    await db.execute(sql`
      UPDATE slack_inbound_events SET status = 'processed', payload = NULL
      WHERE event_id = 'EvOutQuiet'`);
    expect(await closeIdle()).toBe(0);
    expect(await stateOf(sessionId)).toEqual({
      admission: "active",
      reason: null,
    });
    // The clock starts from the post: 13 days on it is still open, 14 closes it.
    await eventsAge(13);
    expect(await closeIdle()).toBe(0);
    await eventsAge(1);
    expect(await closeIdle()).toBe(1);
  });

  test("an allowed bot's post the inbox has yet to hand on does not start its clock again", async () => {
    const sessionId = await sessionInThread(TASK_CLOSING_DEFAULT);
    await daysPass(sessionId, 15);
    await postInThread("EvOutBot", { user: "UOTHERBOT", bot_id: "BOTHER" });
    const [row] = await db
      .select({ fromBot: schema.slackInboundEvents.fromBot })
      .from(schema.slackInboundEvents)
      .where(eq(schema.slackInboundEvents.eventId, "EvOutBot"));
    expect(row).toEqual({ fromBot: true });
    expect(await closeIdle()).toBe(1);
  });

  test("a bot's post the inbox dropped keeps no thread and does not start its clock again", async () => {
    const sessionId = await sessionInThread(TASK_CLOSING_DEFAULT);
    await daysPass(sessionId, 15);
    await createPostgresSlackInboundEventStore(db).record({
      workspaceId: fixture.workspaceId,
      agentId: fixture.agentId,
      slackAppId: fixture.slackAppId,
      teamId: TEAM,
      appId: APP_ID,
      eventId: "EvOutDropped",
      eventType: "message",
      eventSubtype: null,
      eventTime: new Date(),
      status: "dropped",
      dropReason: "own_bot_user",
      dropFields: {},
    });
    expect(await closeIdle()).toBe(1);
  });

  test("a post an image before from_bot recorded is read as a person's", async () => {
    const sessionId = await sessionInThread(TASK_CLOSING_DEFAULT);
    await daysPass(sessionId, 15);
    await postInThread("EvOutOld", { user: "UOTHERBOT", bot_id: "BOTHER" });
    await db.execute(sql`
      UPDATE slack_inbound_events SET from_bot = NULL, status = 'processed',
        payload = NULL
      WHERE event_id = 'EvOutOld'`);
    expect(await closeIdle()).toBe(0);
  });

  test("an allowed bot's mention that runs a turn counts as the agent's work, the eighth in a row as the first", async () => {
    const sessionId = await sessionInThread(TASK_CLOSING_DEFAULT);
    await db.execute(sql`
      UPDATE agents SET slack_allowed_bot_user_ids = ARRAY['UOTHERBOT']
      WHERE id = ${fixture.agentId}::uuid`);
    const turnCount = async () =>
      (
        await db
          .select({ id: turns.id })
          .from(turns)
          .where(eq(turns.sessionId, sessionId))
      ).length;
    const botTurn = async (n: number) => {
      await mention(
        fixture,
        `1792900100.${String(n).padStart(6, "0")}`,
        "UOTHERBOT",
        {
          bot_id: "BOTHER",
        },
      );
      const sequence = await turnCount();
      await db
        .update(turns)
        .set({ status: "running" })
        .where(
          and(eq(turns.sessionId, sessionId), eq(turns.sequence, sequence)),
        );
      // The reply differs per turn so the bot talk is no same shape three times.
      await endTurn(sessionId, sequence, "completed", [[text(`ok ${n}`)]]);
    };
    slack.users.set("UOTHERBOT", { isBot: true });
    await daysPass(sessionId, 15);
    await botTurn(1);
    expect(await turnCount()).toBe(2);
    expect(await closeIdle()).toBe(0);
    for (let n = 2; n <= 7; n += 1) await botTurn(n);
    expect(await turnCount()).toBe(8);
    // No count stops it: the eighth runs as the first did. The clock stays,
    // as bot talk with no person and no progress for 30 minutes waits.
    await botTurn(8);
    expect(await turnCount()).toBe(9);
    expect(await closeIdle()).toBe(0);
    slack.users.delete("UOTHERBOT");
  });

  const ECHO_SECRET = "echo-signing-secret";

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

  const drainInbox = async () => {
    await drainSlackInbox({
      inbox: createPostgresSlackInboundEventStore(db),
      handler: slackSessionHandler({
        catalog: await refreshedSlackCatalog(),
        db,
        pool: {
          connect: () => {
            throw new Error("no session control is asked of this role");
          },
        },
        environment: ENVIRONMENT,
        logger,
        secretKey: key,
        leaseMs: 30_000,
        notices: createOutboxSlackNoticeSink(
          createPostgresSlackOutboxStore(db),
        ),
        slackApiUrl: slack.url,
      }),
      logger,
      concurrency: 4,
      leaseMs: 30_000,
      deadline: Date.now() + 10_000,
    });
  };

  // A push, a merge or a deployment is asked for as the tool's call.
  test.each(["question", "permission"] as const)(
    "no emoji put on the agent's %s card answers it",
    async (kind) => {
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
      await db.insert(pendingRequests).values({
        requestId: `req_${randomUUID()}`,
        sessionId,
        turnId: turn?.id ?? 0,
        attemptId,
        kind,
        payload:
          kind === "question"
            ? {
                kind,
                questions: [
                  {
                    question_id: "q0",
                    prompt: "Ship it?",
                    options: [
                      { option_id: "q0o0", label: "Yes" },
                      { option_id: "q0o1", label: "No" },
                    ],
                    multi_select: false,
                    allow_free_text: true,
                  },
                ],
              }
            : { kind, tool: "Bash", input: { command: "git status" } },
        inputHash: "a".repeat(64),
        expiresAt: new Date(Date.now() + 60_000),
      });
      const waiting = () =>
        db
          .select({
            answer: pendingRequests.answer,
            resolvedAt: pendingRequests.resolvedAt,
          })
          .from(pendingRequests);
      await outboxPass();
      await outboxPass();
      const card = posted().find((one) =>
        (one.options.blocks ?? "").includes(`"${kind}.`),
      );
      if (card === undefined)
        throw new Error(`no card went up: ${JSON.stringify(posted())}`);
      for (const reaction of [
        "+1",
        "-1",
        "white_check_mark",
        "robot_face",
        "mag",
        "memo",
        "bell",
      ]) {
        await viaGate(fixture, {
          type: "reaction_added",
          user: PERSON,
          reaction,
          item: { type: "message", channel: CHANNEL, ts: card.ts },
          item_user: BOT_USER,
          event_ts: `${Math.floor(Date.now() / 1000)}.000100`,
        });
      }
      await drainInbox();
      expect(await waiting()).toEqual([{ answer: null, resolvedAt: null }]);
      expect(await db.select({ id: turns.id }).from(turns)).toHaveLength(1);
    },
  );

  test("a person's mention in a channel waiting for approval counts, its receipt keeping no text and its task no turn", async () => {
    const sessionId = await sessionInThread(TASK_CLOSING_DEFAULT);
    await db.update(surfaceBindings).set({
      surfaceKind: "private_channel",
      status: "pending_approval",
      home: false,
    });
    await daysPass(sessionId, 15);
    const turnCount = async () =>
      (
        await db
          .select({ id: turns.id })
          .from(turns)
          .where(eq(turns.sessionId, sessionId))
      ).length;
    const before = await turnCount();
    const since = new Date();
    await viaGate(fixture, {
      type: "app_mention",
      channel: CHANNEL,
      user: PERSON,
      ts: "1792900200.000001",
      thread_ts: THREAD,
      event_ts: "1792900200.000001",
      text: `<@${BOT_USER}> the plan nobody approved`,
    });
    const receipt = async () =>
      await db
        .select({
          fromBot: schema.slackInboundEvents.fromBot,
          keyed: sql<boolean>`${schema.slackInboundEvents.conversationKey} IS NOT NULL`,
          text: sql<
            string | null
          >`${schema.slackInboundEvents.payload} -> 'event' ->> 'text'`,
        })
        .from(schema.slackInboundEvents)
        .where(
          sql`${schema.slackInboundEvents.eventType} = 'app_mention' AND ${schema.slackInboundEvents.receivedAt} >= ${since.toISOString()}::timestamptz`,
        );
    expect(await receipt()).toEqual([
      { fromBot: false, keyed: true, text: `<@${BOT_USER}>` },
    ]);
    expect(await closeIdle()).toBe(0);
    await drainInbox();
    expect(await turnCount()).toBe(before);
    expect(await receipt()).toEqual([
      { fromBot: false, keyed: true, text: null },
    ]);
    expect(await closeIdle()).toBe(0);
    expect(await stateOf(sessionId)).toEqual({
      admission: "active",
      reason: null,
    });
  });
  test("a session from before tasks stays open however long it sits", async () => {
    const sessionId = await sessionInThread(null);
    await daysPass(sessionId, 60);
    expect(await closeIdle()).toBe(0);
    expect(await stateOf(sessionId)).toEqual({
      admission: "active",
      reason: null,
    });
    expect(await lastWords()).toEqual([]);
  });
});
