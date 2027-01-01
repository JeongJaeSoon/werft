import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import {
  BOT_TALK_HELD_MORE_LINE,
  createAskMenuPress,
  createOutboxSlackNoticeSink,
  createSlackAudienceCache,
  createSlackBotApi,
  createSlackChannelSharingReader,
  withEditedText,
  withHeldReplies,
} from "@werft-ai/chat-slack";
import {
  type ConversationInputId,
  type ConversationTurnId,
  conversationTopicIdSchema,
  DEFAULT_SURFACE_CEILING,
  SLACK_ASK_MENU_CALLBACKS,
  SLACK_NOTICE_MESSAGES,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  agents,
  authzDecisions,
  createDatabaseIdentityReader,
  createPostgresAgentIdentityStore,
  createPostgresConversationStore,
  createPostgresGitHubMcpStore,
  createPostgresSecretStore,
  createPostgresSessionFiles,
  createPostgresSessionLinkStore,
  createPostgresSessionReader,
  createPostgresSessionShareStore,
  createPostgresSlackAppStore,
  createPostgresSlackInboundEventStore,
  createPostgresSurfaceBindingStore,
  endShadowDays,
  linkedAccounts,
  memberships,
  providerConnections,
  registerSlackInstallation,
  sessionLinks,
  sessionShares,
  sessions,
  slackInboundEvents,
  slackInstallations,
  surfaceBindings,
  turns,
  users,
  verifySlackInstallation,
  workspaces,
} from "@werft-ai/db";
import {
  allowGuests,
  withGuestUseOpen,
} from "@werft-ai/db/testing/linked-slack";
import { createLogger } from "@werft-ai/observability";
import {
  createAuthorizationPolicy,
  createSurfaceBindingService,
  type SessionCatalog,
  type StoredSourceSet,
  type SurfaceInboundClaim,
} from "@werft-ai/platform";
import { asc, eq, sql } from "drizzle-orm";
import { slackInbox } from "./pass/inbox.ts";
import {
  APP_ID,
  adminless,
  admissionOfSession,
  agentInSlack,
  allowBots,
  BOT_USER,
  botMention,
  CHANNEL,
  claimAll,
  claimSideBySide,
  db,
  deliver,
  drain,
  ENGINES,
  eventCounter,
  type Fixture,
  handler,
  inboxDrops,
  inboxStatuses,
  inputsOf,
  key,
  LIMITS,
  lifecycleTs,
  links,
  logger,
  mention,
  message,
  OTHER_APP_ID,
  PERSON,
  REVIEW_BOT,
  runTurn,
  sessionsOf,
  shareAsMade,
  shortLease,
  slack,
  TEAM,
  turnIdsOf,
  turnsOf,
  useDatabase,
  usedByItsTeam,
  useSlack,
} from "./test-support/slack-thread-work.ts";

useSlack();

/** The root post again, as the message event Slack sends beside the mention. */
const rootMessage = (ts: string) =>
  message(ts, { text: `<@${BOT_USER}> summarize the thread` });

const engagementsOf = (fixture: Fixture) =>
  db
    .select({
      channelId: schema.conversationEngagements.channelId,
      ts: schema.conversationEngagements.ts,
      kind: schema.conversationEngagements.kind,
      sessionId: schema.conversationEngagements.sessionId,
    })
    .from(schema.conversationEngagements)
    .where(eq(schema.conversationEngagements.agentId, fixture.agentId))
    .orderBy(asc(schema.conversationEngagements.ts));

/**
 * Leaves the turn of the post at `ts` as an image that took the input only
 * on the inbox row's completion left it after dying: no input, no
 * engagement, and no input named in any source key.
 */
async function forgetSlackInput(ts: string) {
  await db
    .delete(schema.conversationInputs)
    .where(eq(schema.conversationInputs.slackTs, ts));
  await db
    .delete(schema.conversationEngagements)
    .where(eq(schema.conversationEngagements.ts, ts));
  type Key = { ts?: string; input_id?: string };
  const unnamed = (keys: Key[]) =>
    keys.map(({ input_id, ...key }) =>
      key.ts === ts || input_id === undefined ? key : { ...key, input_id },
    );
  for (const turn of await db
    .select({ id: turns.id, sources: turns.sources })
    .from(turns)) {
    const set = turn.sources as { direct: Key[]; inherited: Key[] } | null;
    if (set === null) continue;
    await db
      .update(turns)
      .set({
        sources: {
          ...set,
          direct: unnamed(set.direct),
          inherited: unnamed(set.inherited),
        } as typeof turn.sources,
      })
      .where(eq(turns.id, turn.id));
  }
}

// Another input's charge, landing between this input's storage check and
// its commit: the commit-time check refuses it.
async function chargeAfterTheCheck() {
  await db.execute(
    sql.raw(`CREATE FUNCTION test_late_charge() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        UPDATE storage_usage SET bytes = bytes + ${LIMITS.STORAGE_LIMIT_BYTES} WHERE scope = 'installation';
        RETURN NEW;
      END $$`),
  );
  await db.execute(
    sql.raw(`CREATE TRIGGER test_late_charge BEFORE INSERT ON turns
        FOR EACH ROW EXECUTE FUNCTION test_late_charge()`),
  );
}

/** The thread's link as a pass that died right after reserving it left it. */
async function reserveThread(fixture: Fixture) {
  const [installation] = await db.select().from(slackInstallations);
  const [binding] = await db.select().from(surfaceBindings);
  await createPostgresSessionLinkStore(db).reserve({
    workspaceId: fixture.workspaceId,
    installationId: installation?.id ?? "",
    surfaceBindingId: binding?.id ?? "",
    surfaceRef: `${CHANNEL}:100.000100`,
    channelId: CHANNEL,
    threadId: "100.000100",
    openedByTs: "100.000100",
    agentId: fixture.agentId,
    releaseId: fixture.releaseId,
    createdBy: fixture.ownerId,
  });
}

describe.each(ENGINES)("Slack thread sessions on %s", (engine) => {
  useDatabase(engine);

  test("a mention opens the thread's session; its next post, unmentioned, is turn 2", async () => {
    const fixture = await agentInSlack();
    const { handle, notices } = handler();
    await deliver(fixture, mention("100.000100"));
    await deliver(fixture, message("100.000200", { thread_ts: "100.000100" }));
    expect(await drain(handle)).toMatchObject({ processed: 2 });

    const [session, ...others] = await sessionsOf(fixture);
    expect(others).toEqual([]);
    expect(session).toMatchObject({
      agentReleaseId: fixture.releaseId,
      createdByUserId: fixture.ownerId,
      channel: "slack",
    });
    // Made with the session: the channel's main conversation is its parent.
    const [parent, ...more] = await db.select().from(schema.conversations);
    expect(more).toEqual([]);
    expect(parent).toMatchObject({ kind: "channel", channelId: CHANNEL });
    expect(session?.parentConversationId).toBe(parent?.id ?? "");
    const by = fixture.ownerId;
    expect(await turnsOf(session?.id)).toEqual([
      { sequence: 1, message: "summarize the thread", actorId: by },
      { sequence: 2, message: "and the next step", actorId: by },
    ]);
    const [link] = await links();
    expect(link).toMatchObject({
      sessionId: session?.id,
      surfaceRef: `${CHANNEL}:100.000100`,
      channelId: CHANNEL,
      threadId: "100.000100",
      openedByTs: "100.000100",
      releaseId: fixture.releaseId,
      createdBy: fixture.ownerId,
    });
    const allowed = await db
      .select({ linkedAccountId: authzDecisions.linkedAccountId })
      .from(authzDecisions)
      .where(eq(authzDecisions.outcome, "allow"));
    const [account] = await db.select().from(linkedAccounts);
    expect(allowed.map((row) => row.linkedAccountId)).toEqual(
      Array(4).fill(account?.id ?? ""),
    );
    const [installation] = await db.select().from(slackInstallations);
    const slackLink = {
      method: "slack_link",
      installation_id: installation?.id,
      linked_account_id: account?.id,
      linked_account_revision: account?.revision,
      slack_user_kind: "member",
    };
    expect(
      await db
        .select({
          kind: turns.requesterKind,
          id: turns.requesterId,
          auth: turns.requesterAuth,
        })
        .from(turns)
        .orderBy(turns.sequence),
    ).toEqual([
      { kind: "user", id: by, auth: slackLink },
      { kind: "user", id: by, auth: slackLink },
    ]);
    // The handler sends no status itself: each turn's insert marks the
    // thread due for the outbox pass's status writer.
    expect(slack.statuses).toEqual([]);
    const { rows: due } = (await db.execute(
      sql`SELECT session_link_id, dirty_rev > sent_rev AS due FROM slack_thread_status`,
    )) as unknown as { rows: { session_link_id: string; due: boolean }[] };
    expect(due).toEqual([{ session_link_id: link?.id ?? "", due: true }]);
    expect(notices).toEqual([]);
  });

  test("each turn keeps its event row's traceparent as its trace context; a row recorded with none makes a turn with none", async () => {
    const fixture = await agentInSlack();
    const { handle } = handler();
    const traceparent = () =>
      `00-${randomBytes(16).toString("hex")}-${randomBytes(8).toString("hex")}-01`;
    const opening = traceparent();
    const third = traceparent();
    await deliver(fixture, mention("100.000100"), { traceContext: opening });
    // An older image's row: no trace context.
    await deliver(fixture, message("100.000200", { thread_ts: "100.000100" }));
    await deliver(fixture, message("100.000300", { thread_ts: "100.000100" }), {
      traceContext: third,
    });
    expect(await drain(handle)).toMatchObject({ processed: 3 });

    const [session] = await sessionsOf(fixture);
    expect(
      await db
        .select({ sequence: turns.sequence, traceContext: turns.traceContext })
        .from(turns)
        .where(eq(turns.sessionId, session?.id ?? ""))
        .orderBy(asc(turns.sequence)),
    ).toEqual([
      { sequence: 1, traceContext: opening },
      { sequence: 2, traceContext: null },
      { sequence: 3, traceContext: third },
    ]);
  });

  test("a mention asks Slack conversations.info once: the channel's kind and whether it is shared come in one answer, and the binding records it", async () => {
    const fixture = await agentInSlack();
    const { handle } = handler();
    const before = slack.calls.length;
    await deliver(fixture, mention("100.000100"));
    expect(await drain(handle)).toMatchObject({ processed: 1 });
    expect(
      slack.calls
        .slice(before)
        .filter((call) => call.method === "conversations.info"),
    ).toHaveLength(1);
    const [binding] = await db
      .select({
        shared: surfaceBindings.externalShared,
        at: surfaceBindings.externalSharedAt,
      })
      .from(surfaceBindings);
    expect(binding?.shared).toBe(false);
    expect(binding?.at).not.toBeNull();
  });

  test("a mention's conversations.info goes out through the fetch the role gives the handler", async () => {
    const fixture = await agentInSlack();
    const sent: string[] = [];
    const through = ((url: string, init?: RequestInit) => {
      sent.push(url);
      return fetch(url, init);
    }) as typeof fetch;
    const { handle } = handler(
      undefined,
      logger,
      undefined,
      LIMITS,
      undefined,
      undefined,
      undefined,
      through,
    );
    await deliver(fixture, mention("100.000100"));
    expect(await drain(handle)).toMatchObject({ processed: 1 });
    expect(
      sent.filter((url) => url === `${slack.url}/conversations.info`),
    ).toHaveLength(1);
  });

  test("a turn's input has the bot's mention cut first, then Slack's escapes read once", async () => {
    const fixture = await agentInSlack();
    const { handle } = handler();
    await deliver(
      fixture,
      mention("100.000100", {
        text: `<@${BOT_USER}> run &amp;&amp; echo &lt;@${BOT_USER}&gt; &amp;lt;`,
      }),
    );
    expect(await drain(handle)).toMatchObject({ processed: 1 });
    const [session] = await sessionsOf(fixture);
    expect((await turnsOf(session?.id)).map((turn) => turn.message)).toEqual([
      `run && echo <@${BOT_USER}> &lt;`,
    ]);
  });

  test("the files of a mention and of a reply in its thread are their turns', one with no text too", async () => {
    const fixture = await agentInSlack();
    const { handle } = handler();
    const png = { id: "F1", name: "error.png" };
    const log = { id: "F2", name: "app.log" };
    await deliver(
      fixture,
      mention("100.000100", { text: `<@${BOT_USER}>`, files: [png] }),
    );
    await deliver(
      fixture,
      message("100.000200", {
        subtype: "file_share",
        thread_ts: "100.000100",
        text: "and this",
        files: [log],
      }),
    );
    await drain(handle);
    const [session, ...others] = await sessionsOf(fixture);
    expect(others).toEqual([]);
    const said = (await turnsOf(session?.id)).map((turn) => turn.message);
    expect(said).toEqual([
      "\u{1F4CE} error.png",
      "and this\n\n\u{1F4CE} app.log",
    ]);
    expect(
      await createPostgresSessionFiles(db).upToTurn(session?.id ?? "", 2),
    ).toEqual([png, { ...log, this_turn: true }]);
  });

  test("a file of someone from another organization is named, and is no file of the session", async () => {
    const fixture = await agentInSlack();
    slack.users.set("U0OTHERORG", { teamId: "T0OTHERORG" });
    const { handle } = handler();
    await deliver(fixture, mention("100.000100"));
    await deliver(
      fixture,
      message("100.000200", {
        user: "U0OTHERORG",
        subtype: "file_share",
        thread_ts: "100.000100",
        text: "see",
        files: [{ id: "F1", name: "theirs.pdf" }],
      }),
    );
    await drain(handle);
    const [session] = await sessionsOf(fixture);
    const files = createPostgresSessionFiles(db);
    expect(await files.kept(session?.id ?? "")).toEqual(new Set());
    expect((await files.reader(session?.id ?? "", "F1"))?.held).not.toBeNull();
  });

  test("[보안] a guest's file comes with their message only where that is read", async () => {
    const fixture = await agentInSlack();
    const { handle } = handler();
    await deliver(fixture, mention("100.000100"));
    await drain(handle);
    const [session] = await sessionsOf(fixture);
    const kept = () => createPostgresSessionFiles(db).kept(session?.id ?? "");
    const theirs = (ts: string, id: string) =>
      mention(ts, {
        thread_ts: "100.000100",
        files: [{ id, name: "plan.xlsx" }],
      });
    await allowGuests(db, fixture.workspaceId, true);
    // The person who linked their account, a guest from here on.
    slack.users.set(PERSON, { isRestricted: true });
    try {
      await deliver(fixture, theirs("100.000200", "F0OFF"));
      await drain(handle);
      expect(await turnsOf(session?.id)).toHaveLength(1);
      expect(await kept()).toEqual(new Set());
      await withGuestUseOpen(async () => {
        await deliver(fixture, theirs("100.000300", "F0ON"));
        await drain(handle);
      });
      expect(await turnsOf(session?.id)).toHaveLength(2);
      expect(await kept()).toEqual(new Set(["F0ON"]));
    } finally {
      slack.users.delete(PERSON);
    }
  });

  test("another thread is another session", async () => {
    const fixture = await agentInSlack();
    const { handle } = handler();
    await deliver(fixture, mention("100.000100"));
    await deliver(fixture, mention("200.000100"));
    await drain(handle);
    expect(await sessionsOf(fixture)).toHaveLength(2);
    const threads = (await links()).map((link) => link.threadId).sort();
    expect(threads).toEqual(["100.000100", "200.000100"]);
  });

  test("app_mention and message of one post make one turn, root or reply", async () => {
    const fixture = await agentInSlack();
    const { handle } = handler();
    await deliver(fixture, mention("100.000100"));
    await deliver(fixture, rootMessage("100.000100"));
    const reply = message("100.000300", {
      thread_ts: "100.000100",
      text: `<@${BOT_USER}> more`,
    });
    await deliver(fixture, reply);
    await deliver(fixture, { ...reply, type: "app_mention" });
    await drain(handle);
    const [session, ...others] = await sessionsOf(fixture);
    expect(others).toEqual([]);
    const said = (await turnsOf(session?.id)).map((turn) => turn.message);
    expect(said).toEqual(["summarize the thread", "more"]);
  });

  test.each([
    ["message first", true],
    ["app_mention first", false],
  ])(
    "a top-level mention's message and app_mention, %s, leave two processed inbox rows and one input",
    async (_, messageFirst) => {
      const fixture = await agentInSlack();
      const { handle } = handler();
      // As measured on Slack: one ts; the message event carries channel_type,
      // the mention does not.
      const events = [rootMessage("100.000100"), mention("100.000100")];
      for (const event of messageFirst ? events : events.reverse()) {
        await deliver(fixture, event);
      }
      expect(await drain(handle)).toMatchObject({ processed: 2 });
      expect(await inboxStatuses()).toEqual(["processed", "processed"]);
      const [session, ...others] = await sessionsOf(fixture);
      expect(others).toEqual([]);
      const turnIds = await turnIdsOf(session?.id);
      expect(turnIds).toHaveLength(1);
      expect(await inputsOf(fixture)).toEqual([
        {
          topicId: expect.any(String),
          seq: 1,
          channelId: CHANNEL,
          ts: "100.000100",
          requesterKind: "user",
          requesterId: fixture.ownerId,
          turnId: turnIds[0] ?? 0,
        },
      ]);
      const [topic] = await db.select().from(schema.conversationTopics);
      expect(topic).toMatchObject({
        agentId: fixture.agentId,
        slackTeamId: TEAM,
        slackChannelId: CHANNEL,
        slackThreadTs: "100.000100",
      });
    },
  );

  test("Slack sending one event again leaves one input", async () => {
    const fixture = await agentInSlack();
    expect(await deliver(fixture, mention("100.000100"))).toBe("recorded");
    const again = await deliver(fixture, mention("100.000100"), {
      eventId: `Ev${eventCounter}`,
    });
    expect(again).toBe("duplicate");
    await drain(handler().handle);
    expect(await inputsOf(fixture)).toHaveLength(1);
  });

  test("replies are numbered per topic in the order they were taken, not by ts", async () => {
    const fixture = await agentInSlack();
    const { handle } = handler();
    const reply = (ts: string, thread: string) =>
      message(ts, { thread_ts: thread, text: `<@${BOT_USER}> ${ts}` });
    await deliver(fixture, mention("100.000100"));
    await deliver(fixture, mention("200.000100"));
    await drain(handle);
    await deliver(fixture, reply("100.000300", "100.000100"));
    await drain(handle);
    // Older by ts, taken last.
    await deliver(fixture, reply("100.000200", "100.000100"));
    await drain(handle);
    const inputs = await inputsOf(fixture);
    const byTopic = new Map<string, typeof inputs>();
    for (const input of inputs) {
      byTopic.set(input.topicId, [
        ...(byTopic.get(input.topicId) ?? []),
        input,
      ]);
    }
    // Each input names the turn its own message became: the second
    // thread's first turn is no turn of the first thread's session.
    const madeOf = new Map<number | null, string | null>(
      (
        await db
          .select({ id: turns.id, slackMessage: turns.slackMessage })
          .from(turns)
      ).map((turn) => [turn.id, turn.slackMessage?.ts ?? null]),
    );
    expect(inputs.map((input) => madeOf.get(input.turnId) ?? null)).toEqual(
      inputs.map((input) => input.ts),
    );
    expect(
      [...byTopic.values()]
        .map((rows) => rows.map((row) => [row.seq, row.ts]))
        .sort((a, b) => String(a[0]?.[1]).localeCompare(String(b[0]?.[1]))),
    ).toEqual([
      [
        [1, "100.000100"],
        [2, "100.000300"],
        [3, "100.000200"],
      ],
      [[1, "200.000100"]],
    ]);
  });

  test("two posts of one topic taken at once get different numbers", async () => {
    const fixture = await agentInSlack();
    const { handle } = handler();
    await deliver(fixture, mention("100.000100"));
    await drain(handle);
    for (const ts of ["100.000200", "100.000300", "100.000400"]) {
      await deliver(
        fixture,
        message(ts, { thread_ts: "100.000100", text: `<@${BOT_USER}> ${ts}` }),
      );
    }
    const claims = await claimSideBySide(30_000);
    expect(claims).toHaveLength(3);
    const inbox = createPostgresSlackInboundEventStore(db);
    const receipts = await Promise.all(claims.map((claim) => handle(claim)));
    const done = await Promise.all(
      claims.map((claim, i) => inbox.complete(claim, receipts[i] ?? undefined)),
    );
    expect(done).toEqual([true, true, true]);
    const seqs = (await inputsOf(fixture)).map((input) => input.seq);
    expect(seqs).toEqual([1, 2, 3, 4]);
  });

  test("a pass that died after the turn and before the receipt leaves one input once retried", async () => {
    const fixture = await agentInSlack();
    await deliver(fixture, mention("100.000100"));
    const [claim] = await claimAll(30_000);
    if (claim === undefined) throw new Error("nothing claimed");
    // The turn is taken; the pass dies before its row completes.
    await handler(shortLease).handle(claim);
    // The turn's transaction took the input with it.
    expect(await inputsOf(fixture)).toHaveLength(1);
    await Bun.sleep(100);
    expect(await drain(handler().handle)).toMatchObject({ processed: 1 });
    const [session] = await sessionsOf(fixture);
    const turnIds = await turnIdsOf(session?.id);
    expect(turnIds).toHaveLength(1);
    expect(
      (await inputsOf(fixture)).map((input) => [input.seq, input.turnId]),
    ).toEqual([[1, turnIds[0] ?? 0]]);
    // The retry finds the turn taken and still knows the post opened it.
    expect(await engagementsOf(fixture)).toEqual([
      {
        channelId: CHANNEL,
        ts: "100.000100",
        kind: "mention",
        sessionId: session?.id ?? "",
      },
    ]);
  });

  test("a pass that died after the turn leaves the turn's input, though the install was revoked before the retry", async () => {
    const fixture = await agentInSlack();
    await deliver(fixture, mention("100.000100"));
    const [claim] = await claimAll(30_000);
    if (claim === undefined) throw new Error("nothing claimed");
    // The turn is taken; the pass dies before its row completes.
    await handler(shortLease).handle(claim);
    await db
      .update(slackInstallations)
      .set({ status: "revoked", revokedAt: new Date() })
      .where(eq(slackInstallations.appId, APP_ID));
    await Bun.sleep(100);
    // The retry drops the event before any handler runs.
    expect(await drain(handler().handle)).toMatchObject({ dropped: 1 });
    expect(await inboxStatuses()).toEqual(["dropped"]);
    const [session] = await sessionsOf(fixture);
    const turnIds = await turnIdsOf(session?.id);
    expect(turnIds).toHaveLength(1);
    expect(
      (await inputsOf(fixture)).map((input) => [
        input.seq,
        input.ts,
        input.requesterId,
        input.turnId,
      ]),
    ).toEqual([[1, "100.000100", fixture.ownerId, turnIds[0] ?? 0]]);
    expect(
      (await engagementsOf(fixture)).map((row) => [row.ts, row.kind]),
    ).toEqual([["100.000100", "mention"]]);
  });

  test("a retry after the turn takes its input as the turn's, though the person was unlinked meanwhile", async () => {
    const fixture = await agentInSlack();
    const { handle, notices } = handler();
    await deliver(fixture, mention("100.000100"));
    await drain(handle);
    await deliver(
      fixture,
      message("100.000200", {
        thread_ts: "100.000100",
        text: `<@${BOT_USER}> again`,
      }),
    );
    const [claim] = await claimAll(30_000);
    if (claim === undefined) throw new Error("nothing claimed");
    await handler(shortLease).handle(claim);
    await db.delete(linkedAccounts);
    await Bun.sleep(100);
    expect(await drain(handle)).toMatchObject({ processed: 1 });
    const [session] = await sessionsOf(fixture);
    const turnIds = await turnIdsOf(session?.id);
    expect(turnIds).toHaveLength(2);
    expect(await inputsOf(fixture)).toMatchObject([
      { seq: 1, ts: "100.000100" },
      {
        seq: 2,
        ts: "100.000200",
        requesterKind: "user",
        requesterId: fixture.ownerId,
        turnId: turnIds[1],
      },
    ]);
    expect(
      (await engagementsOf(fixture)).map((row) => [row.ts, row.kind]),
    ).toEqual([
      ["100.000100", "mention"],
      ["100.000200", "bound"],
    ]);
    expect(notices).toEqual([]);
  });

  test("a retry of a turn an older image took without its input takes the input as the turn's, though the person was unlinked meanwhile", async () => {
    const fixture = await agentInSlack();
    const { handle, notices } = handler();
    await deliver(fixture, mention("100.000100"));
    await drain(handle);
    await deliver(
      fixture,
      message("100.000200", {
        thread_ts: "100.000100",
        text: `<@${BOT_USER}> again`,
      }),
    );
    const [claim] = await claimAll(30_000);
    if (claim === undefined) throw new Error("nothing claimed");
    await handler(shortLease).handle(claim);
    await forgetSlackInput("100.000200");
    expect(await inputsOf(fixture)).toHaveLength(1);
    await db.delete(linkedAccounts);
    await Bun.sleep(100);
    expect(await drain(handle)).toMatchObject({ processed: 1 });
    const [session] = await sessionsOf(fixture);
    const turnIds = await turnIdsOf(session?.id);
    expect(turnIds).toHaveLength(2);
    expect(await inputsOf(fixture)).toMatchObject([
      { seq: 1, ts: "100.000100" },
      {
        seq: 2,
        ts: "100.000200",
        requesterKind: "user",
        requesterId: fixture.ownerId,
        turnId: turnIds[1],
      },
    ]);
    expect(
      (await engagementsOf(fixture)).map((row) => [row.ts, row.kind]),
    ).toEqual([
      ["100.000100", "mention"],
      ["100.000200", "bound"],
    ]);
    // The retry names the input in the turn's source key again.
    const [input] = await db
      .select({ id: schema.conversationInputs.id })
      .from(schema.conversationInputs)
      .where(eq(schema.conversationInputs.slackTs, "100.000200"));
    const [second] = await db
      .select({ sources: turns.sources })
      .from(turns)
      .where(eq(turns.id, turnIds[1] ?? 0));
    expect(
      (second?.sources as { direct: { input_id?: string }[] } | null)?.direct[0]
        ?.input_id,
    ).toBe(input?.id ?? "missing");
    expect(notices).toEqual([]);
  });

  test("a retry after the session was made but never linked links it and takes the input", async () => {
    const fixture = await agentInSlack();
    await deliver(fixture, mention("100.000100"));
    const [claim] = await claimAll(30_000);
    if (claim === undefined) throw new Error("nothing claimed");
    await handler(shortLease).handle(claim);
    // As if the pass died between createSession and attachSession.
    await db.update(sessionLinks).set({ sessionId: null });
    await Bun.sleep(100);
    expect(await drain(handler().handle)).toMatchObject({ processed: 1 });
    const [session] = await sessionsOf(fixture);
    const [linked] = await db
      .select({ sessionId: sessionLinks.sessionId })
      .from(sessionLinks);
    expect(linked?.sessionId).toBe(session?.id ?? "missing");
    expect(await inputsOf(fixture)).toHaveLength(1);
  });

  test("a receipt whose own post another turn took already ends its row with nothing written, not a pass that throws each time (94S-2536)", async () => {
    const fixture = await agentInSlack();
    await deliver(fixture, mention("100.000100"));
    await deliver(fixture, mention("200.000100"));
    await drain(handler().handle);
    const second = (await links()).find((row) => row.threadId === "200.000100");
    const [first] = await db
      .select({ id: schema.conversationTopics.id })
      .from(schema.conversationTopics)
      .where(eq(schema.conversationTopics.slackThreadTs, "100.000100"));
    if (!second?.sessionId || first === undefined) throw new Error("no task");
    // The first post's other event, and a receipt an older image's pass
    // could hand its completion: that post, as the second session's turn.
    await deliver(fixture, message("100.000100"));
    const [claim] = await claimAll(30_000);
    if (claim === undefined) throw new Error("nothing claimed");
    const inbox = createPostgresSlackInboundEventStore(db);
    expect(
      await inbox.complete(claim, {
        topicId: conversationTopicIdSchema.parse(first.id),
        channelId: CHANNEL,
        ts: "100.000100",
        turn: { sessionId: second.sessionId, sequence: 1 },
        engagement: "mention",
      }),
    ).toBe(true);
    expect(await inboxStatuses()).toEqual(Array(3).fill("processed"));
    expect(await inputsOf(fixture)).toHaveLength(2);
  });

  test("a row that lost its lease completes nothing; its turn's input stands", async () => {
    const fixture = await agentInSlack();
    await deliver(fixture, mention("100.000100"));
    const [claim] = await claimAll(30_000);
    if (claim === undefined) throw new Error("nothing claimed");
    const receipt = await handler(shortLease).handle(claim);
    await Bun.sleep(100);
    await claimAll(30_000);
    const inbox = createPostgresSlackInboundEventStore(db);
    expect(await inbox.complete(claim, receipt ?? undefined)).toBe(false);
    expect(await inputsOf(fixture)).toHaveLength(1);
  });

  for (const place of ["channel", "DM"] as const) {
    test(`work that stopped before its first answer goes on with the next post of its ${place} thread, with no mention, and not with one of a person who may not ask it`, async () => {
      const fixture = await agentInSlack();
      const { handle } = handler();
      const thread = "100.000100";
      const dm =
        place === "DM" ? { channel: "D0OWNER", channel_type: "im" } : {};
      await deliver(
        fixture,
        place === "DM" ? message(thread, dm) : mention(thread),
      );
      await drain(handle);
      const [session] = await sessionsOf(fixture);
      await runTurn(session?.id ?? "", "failed");
      const asked = await turnsOf(session?.id);
      expect(asked).toHaveLength(1);
      expect(await admissionOfSession(session?.id)).toBe("recovery_required");

      if (place === "channel") {
        await deliver(
          fixture,
          message("100.000200", { thread_ts: thread, user: "U0STRANGER" }),
        );
        await drain(handle);
        expect(await turnsOf(session?.id)).toEqual(asked);
        expect(await admissionOfSession(session?.id)).toBe("recovery_required");
      }

      await deliver(
        fixture,
        message("100.000300", {
          ...dm,
          thread_ts: thread,
          text: "please try again",
        }),
      );
      expect(await drain(handle)).toMatchObject({ processed: 1 });
      expect(await sessionsOf(fixture)).toHaveLength(1);
      expect(await turnsOf(session?.id)).toEqual([
        ...asked,
        {
          sequence: 2,
          message: "please try again",
          actorId: fixture.ownerId,
        },
      ]);
      expect(await admissionOfSession(session?.id)).toBe("active");

      // Its answer says so in the thread, the one that failed does not.
      await runTurn(session?.id ?? "", "completed");
      const owed = await schema
        .createPostgresSlackOutboxStore(db)
        .unansweredTurns(10);
      expect(
        owed.map(({ state, startedOver }) => [state, startedOver]),
      ).toEqual([
        ["failed", undefined],
        ["completed", { outsideUnknown: true }],
      ]);
    });
  }

  test("a DM is taken into the person's DM conversation", async () => {
    const fixture = await agentInSlack();
    await deliver(fixture, {
      type: "message",
      channel: "D0OWNER",
      channel_type: "im",
      user: PERSON,
      ts: "100.000100",
      text: "hello",
    });
    await drain(handler().handle);
    expect(await inputsOf(fixture)).toMatchObject([
      {
        seq: 1,
        channelId: "D0OWNER",
        requesterKind: "user",
        requesterId: fixture.ownerId,
      },
    ]);
    const [conversation] = await db.select().from(schema.conversations);
    expect(conversation).toMatchObject({
      kind: "dm",
      personUserId: fixture.ownerId,
    });
    const [session] = await sessionsOf(fixture);
    expect(session?.parentConversationId).toBe(conversation?.id ?? "");
  });

  test("a DM thread opened again by another member is the opener's DM, not the link creator's", async () => {
    const fixture = await agentInSlack();
    const { handle } = handler();
    const dm = {
      type: "message",
      channel: "D0OWNER",
      channel_type: "im",
      user: PERSON,
      text: "hello",
    };
    // The first DM makes the DM binding the second thread's link names.
    await deliver(fixture, { ...dm, ts: "100.000100" });
    await drain(handle);
    // Another member reserved the second thread; its first post gave out
    // before it made a session.
    const other = randomUUID();
    await db.insert(schema.users).values({
      id: other,
      email: `${other}@example.invalid`,
      displayName: "other",
    });
    await db.insert(schema.memberships).values({
      workspaceId: fixture.workspaceId,
      userId: other,
      role: "member",
    });
    const [installation] = await db.select().from(slackInstallations);
    const [binding] = await db
      .select()
      .from(surfaceBindings)
      .where(eq(surfaceBindings.surfaceKind, "dm"));
    await createPostgresSessionLinkStore(db).reserve({
      workspaceId: fixture.workspaceId,
      installationId: installation?.id ?? "",
      surfaceBindingId: binding?.id ?? "",
      surfaceRef: "D0OWNER:200.000100",
      channelId: "D0OWNER",
      threadId: "200.000100",
      openedByTs: "200.000050",
      agentId: fixture.agentId,
      releaseId: fixture.releaseId,
      createdBy: other,
    });
    await deliver(fixture, {
      ...dm,
      ts: "200.000200",
      thread_ts: "200.000100",
    });
    await drain(handle);

    const [link] = await db
      .select()
      .from(schema.sessionLinks)
      .where(eq(schema.sessionLinks.threadId, "200.000100"));
    expect(link?.createdBy).toBe(other);
    const [session] = await db
      .select()
      .from(sessions)
      .where(eq(sessions.id, link?.sessionId ?? randomUUID()));
    expect(session?.createdByUserId).toBe(fixture.ownerId);
    const [parent] = await db
      .select()
      .from(schema.conversations)
      .where(
        eq(
          schema.conversations.id,
          session?.parentConversationId ?? randomUUID(),
        ),
      );
    // The parent and the input's topic are in the one conversation.
    expect(parent).toMatchObject({ kind: "dm", personUserId: fixture.ownerId });
    const [topic] = await db
      .select()
      .from(schema.conversationTopics)
      .where(eq(schema.conversationTopics.slackThreadTs, "200.000100"));
    expect(topic?.conversationId).toBe(parent?.id ?? "");
  });

  test("a mention's turn and its thread's next one hold their inputs as sources, the next inheriting the first", async () => {
    const fixture = await agentInSlack();
    await deliver(fixture, mention("100.000100"));
    await deliver(fixture, message("100.000200", { thread_ts: "100.000100" }));
    expect(await drain(handler().handle)).toMatchObject({ processed: 2 });
    const { rows: inputs } = (await db.execute(
      sql`SELECT id, slack_ts FROM conversation_inputs ORDER BY seq`,
    )) as unknown as { rows: { id: ConversationInputId; slack_ts: string }[] };
    const key = (index: number) => ({
      input_id: inputs[index]?.id,
      team_id: TEAM,
      channel_id: CHANNEL,
      ts: inputs[index]?.slack_ts,
    });
    expect(inputs.map((row) => row.slack_ts)).toEqual([
      "100.000100",
      "100.000200",
    ]);
    const [session] = await sessionsOf(fixture);
    expect(
      await db
        .select({ sources: turns.sources })
        .from(turns)
        .where(eq(turns.sessionId, session?.id ?? ""))
        .orderBy(turns.sequence),
    ).toEqual([
      { sources: { direct: [key(0)], inherited: [] } },
      { sources: { direct: [key(1)], inherited: [key(0)] } },
    ]);
  });

  test("a delete mark of a message taken as an input outlives the unknown-mark purge", async () => {
    const fixture = await agentInSlack();
    await deliver(fixture, mention("100.000100"));
    await drain(handler().handle);
    const marks = schema.createPostgresSlackSourceMarkStore(db);
    const at = new Date();
    for (const ts of ["100.000100", "100.000900"]) {
      await marks.markDeleted({
        workspaceId: fixture.workspaceId,
        teamId: TEAM,
        channelId: CHANNEL,
        ts,
        at,
      });
    }
    await Bun.sleep(5);
    expect(
      await schema.purgeUnknownSlackSourceMarks(db, {
        limit: 10,
        dryRun: false,
        retentionMs: 1,
      }),
    ).toEqual({ deleted: 1, edited: 0 });
    const left = await db.execute(sql`SELECT ts FROM deleted_sources`);
    expect(
      (left as unknown as { rows: { ts: string }[] }).rows.map((row) => row.ts),
    ).toEqual(["100.000100"]);
  });

  test("a mention leaves one engagement as a mention of its session; the thread's next posts are bound to it, mentioned or not", async () => {
    const fixture = await agentInSlack();
    const { handle } = handler();
    await deliver(fixture, mention("100.000100"));
    // The mention's own message event, and Slack sending the reply again.
    await deliver(fixture, rootMessage("100.000100"));
    await deliver(fixture, message("100.000200", { thread_ts: "100.000100" }));
    const again = message("100.000300", {
      thread_ts: "100.000100",
      text: `<@${BOT_USER}> more`,
    });
    await deliver(fixture, again);
    await deliver(fixture, { ...again, type: "app_mention" });
    expect(await drain(handle)).toMatchObject({ processed: 5 });
    const [session] = await sessionsOf(fixture);
    const sessionId = session?.id ?? "";
    expect(await engagementsOf(fixture)).toEqual([
      { channelId: CHANNEL, ts: "100.000100", kind: "mention", sessionId },
      { channelId: CHANNEL, ts: "100.000200", kind: "bound", sessionId },
      { channelId: CHANNEL, ts: "100.000300", kind: "bound", sessionId },
    ]);
  });

  test("a session an unmentioned top-level post opens is a reply; a DM's is a mention", async () => {
    const fixture = await agentInSlack("main", { mentionOnly: false });
    const { handle } = handler();
    await deliver(fixture, message("100.000100"));
    await deliver(fixture, message("100.000200", { thread_ts: "100.000100" }));
    await deliver(fixture, {
      type: "message",
      channel: "D0OWNER",
      channel_type: "im",
      user: PERSON,
      ts: "200.000100",
      text: "hello",
    });
    await drain(handle);
    expect(
      (await engagementsOf(fixture)).map((row) => [row.ts, row.kind]),
    ).toEqual([
      ["100.000100", "reply"],
      ["100.000200", "bound"],
      ["200.000100", "mention"],
    ]);
  });

  test("a refused or ignored post leaves no engagement", async () => {
    const fixture = await agentInSlack();
    await deliver(fixture, mention("100.000100", { user: "U0STRANGER" }));
    await deliver(fixture, message("200.000100"));
    await deliver(fixture, message("300.000200", { thread_ts: "300.000100" }));
    await drain(handler().handle);
    expect(await engagementsOf(fixture)).toEqual([]);
  });

  test("an engagement keeps no text, thread or link, and names a session or a conversation turn, exactly one", async () => {
    const columns = await db.execute(
      sql`SELECT column_name FROM information_schema.columns
        WHERE table_name = 'conversation_engagements' ORDER BY ordinal_position`,
    );
    expect(
      (columns as unknown as { rows: { column_name: string }[] }).rows.map(
        (row) => row.column_name,
      ),
    ).toEqual([
      "workspace_id",
      "agent_id",
      "team_id",
      "channel_id",
      "ts",
      "kind",
      "session_id",
      "conversation_turn_id",
      "created_at",
    ]);
    const fixture = await agentInSlack();
    await deliver(fixture, mention("100.000100"));
    await drain(handler().handle);
    const [session] = await sessionsOf(fixture);
    const insert = async (ts: string, target: Record<string, string | null>) =>
      await db.insert(schema.conversationEngagements).values({
        workspaceId: fixture.workspaceId,
        agentId: fixture.agentId,
        teamId: TEAM,
        channelId: CHANNEL,
        ts,
        kind: "bound",
        sessionId: null,
        conversationTurnId: null,
        ...target,
      });
    const conversation = await createPostgresConversationStore(
      db,
    ).findOrCreateConversation({
      kind: "channel",
      workspaceId: fixture.workspaceId,
      agentId: fixture.agentId,
      teamId: TEAM,
      channelId: CHANNEL,
    });
    const turnId = randomUUID();
    await db.insert(schema.conversationTurns).values({
      id: turnId as ConversationTurnId,
      workspaceId: fixture.workspaceId,
      agentId: fixture.agentId,
      conversationId: conversation.id,
      origin: "m2",
      state: "running",
      requesterKind: "slack_user",
      requesterId: "U0ASKER",
    });
    await expect(insert("100.000700", {})).rejects.toThrow();
    // A turn the table does not have.
    await expect(
      insert("100.000750", { conversationTurnId: randomUUID() }),
    ).rejects.toThrow();
    await expect(
      insert("100.000800", {
        sessionId: session?.id ?? "",
        conversationTurnId: turnId,
      }),
    ).rejects.toThrow();
    await insert("100.000900", { conversationTurnId: turnId });
    expect((await engagementsOf(fixture)).map((row) => row.ts)).toEqual([
      "100.000100",
      "100.000900",
    ]);
  });

  test("a delete mark of a message an engagement points at outlives the unknown-mark purge", async () => {
    const fixture = await agentInSlack();
    await deliver(fixture, mention("100.000100"));
    await drain(handler().handle);
    // The engagement alone points at the message now.
    await db.delete(schema.conversationInputs);
    const marks = schema.createPostgresSlackSourceMarkStore(db);
    for (const ts of ["100.000100", "100.000900"]) {
      await marks.markDeleted({
        workspaceId: fixture.workspaceId,
        teamId: TEAM,
        channelId: CHANNEL,
        ts,
        at: new Date(),
      });
    }
    await Bun.sleep(5);
    expect(
      await schema.purgeUnknownSlackSourceMarks(db, {
        limit: 10,
        dryRun: false,
        retentionMs: 1,
      }),
    ).toEqual({ deleted: 1, edited: 0 });
    const left = await db.execute(sql`SELECT ts FROM deleted_sources`);
    expect(
      (left as unknown as { rows: { ts: string }[] }).rows.map((row) => row.ts),
    ).toEqual(["100.000100"]);
  });

  test("a mention deleted before its turn goes in makes no session, and says nothing in Slack", async () => {
    const fixture = await agentInSlack();
    const { handle, notices, threadNotices } = handler();
    await deliver(fixture, mention("100.000100"));
    await schema.createPostgresSlackSourceMarkStore(db).markDeleted({
      workspaceId: fixture.workspaceId,
      teamId: TEAM,
      channelId: CHANNEL,
      ts: "100.000100",
      at: new Date(),
    });
    expect(await drain(handle)).toMatchObject({ processed: 1 });
    expect(await inboxStatuses()).toEqual(["processed"]);
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(await inputsOf(fixture)).toEqual([]);
    expect(notices).toEqual([]);
    expect(threadNotices).toEqual([]);
  });

  test("a thread whose first message was deleted takes no next turn; an edit of it holds nothing back", async () => {
    const fixture = await agentInSlack();
    const { handle, notices, threadNotices } = handler();
    await deliver(fixture, mention("100.000100"));
    await drain(handle);
    const [session] = await sessionsOf(fixture);
    const marks = schema.createPostgresSlackSourceMarkStore(db);
    const place = {
      workspaceId: fixture.workspaceId,
      teamId: TEAM,
      channelId: CHANNEL,
    };
    // Before: an edit of the first message leaves the thread going on.
    await marks.markEdited({ ...place, ts: "100.000100", at: new Date() });
    await deliver(fixture, message("100.000200", { thread_ts: "100.000100" }));
    await drain(handle);
    expect((await turnsOf(session?.id)).map((t) => t.sequence)).toEqual([1, 2]);
    // After: its delete stops the next one, which inherits it.
    await marks.markDeleted({ ...place, ts: "100.000100", at: new Date() });
    await deliver(fixture, message("100.000300", { thread_ts: "100.000100" }));
    await drain(handle);
    expect((await turnsOf(session?.id)).map((t) => t.sequence)).toEqual([1, 2]);
    expect((await inputsOf(fixture)).map((input) => input.ts)).toEqual([
      "100.000100",
      "100.000200",
    ]);
    expect(notices).toEqual([]);
    expect(threadNotices).toEqual([]);
  });

  test("a refused post takes no input", async () => {
    const fixture = await agentInSlack();
    await deliver(fixture, mention("100.000100", { user: "U0STRANGER" }));
    await drain(handler().handle);
    expect(await inboxStatuses()).toEqual(["processed"]);
    expect(await inputsOf(fixture)).toEqual([]);
  });

  test("an unlinked person gets no session and one notice per thread", async () => {
    const fixture = await agentInSlack();
    const { handle, notices } = handler();
    const stranger = { user: "U0STRANGER" };
    await deliver(fixture, mention("100.000100", stranger));
    await deliver(
      fixture,
      mention("100.000200", { ...stranger, thread_ts: "100.000100" }),
    );
    await drain(handle);
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(await links()).toEqual([]);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      workspaceId: fixture.workspaceId,
      agentId: fixture.agentId,
      slackAppId: fixture.slackAppId,
      teamId: TEAM,
      channelId: CHANNEL,
      threadTs: "100.000100",
      slackUserId: "U0STRANGER",
      reason: "unlinked",
    });
    expect(notices[0]?.notice.message).toBe("connect");
    expect(await inboxStatuses()).toEqual(["processed", "processed"]);
  });

  test("a release with a repository opens the thread's session on it", async () => {
    const fixture = await agentInSlack("main", {
      repositoryId: "notes-repo",
    });
    const { handle, notices } = handler();
    await deliver(fixture, mention("100.000100"));
    await drain(handle);
    expect(notices).toEqual([]);
    const opened = await sessionsOf(fixture);
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({
      repositoryId: "notes-repo",
      repoUrl: "https://github.com/acme/notes",
      agentReleaseId: fixture.releaseId,
    });
  });

  test("an agent with no active release says so in the thread", async () => {
    const fixture = await agentInSlack("main", { activate: false });
    const { handle, notices } = handler();
    await deliver(fixture, mention("100.000100"));
    await drain(handle);
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      reason: "no_active_release",
      notice: { message: "noActiveRelease" },
    });
    expect(await inboxStatuses()).toEqual(["processed"]);
  });

  test("an agent with no manager row, marked ownerless 15 days ago, opens the thread's session", async () => {
    const fixture = await agentInSlack("main");
    await adminless(fixture, 15);
    const { handle, notices } = handler();
    await deliver(fixture, mention("100.000100"));
    await drain(handle);
    expect(notices).toEqual([]);
    expect(await sessionsOf(fixture)).toHaveLength(1);
    expect(await inboxStatuses()).toEqual(["processed"]);
  });

  test("a mention the storage limit refuses at commit ends dropped, opens nothing and tells the requester once", async () => {
    const fixture = await agentInSlack();
    await chargeAfterTheCheck();
    const { handle, notices, threadNotices } = handler();
    await deliver(fixture, mention("100.000100"));
    expect(await drain(handle)).toMatchObject({ dropped: 1, retried: 0 });
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      channelId: CHANNEL,
      threadTs: "100.000100",
      slackUserId: PERSON,
      reason: "STORAGE_LIMIT_EXCEEDED",
      notice: { message: "storageLimit" },
    });
    expect(threadNotices).toEqual([]);
    expect(await inboxDrops()).toEqual([
      { status: "dropped", dropReason: "storage_limit_exceeded" },
    ]);
    // Nothing is left to claim, so the item is never tried again.
    expect(await claimAll(30_000)).toEqual([]);
  });

  test("a thread post the storage limit refuses at commit adds no turn and ends dropped", async () => {
    const fixture = await agentInSlack();
    const { handle, notices } = handler();
    await deliver(fixture, mention("100.000100"));
    expect(await drain(handle)).toMatchObject({ processed: 1 });
    await chargeAfterTheCheck();
    await deliver(fixture, message("100.000200", { thread_ts: "100.000100" }));
    expect(await drain(handle)).toMatchObject({ dropped: 1, retried: 0 });
    const [session] = await sessionsOf(fixture);
    expect((await turnsOf(session?.id)).map((turn) => turn.sequence)).toEqual([
      1,
    ]);
    expect(notices.map((held) => held.notice)).toEqual([
      { message: "storageLimit" },
    ]);
    expect(await inboxDrops()).toEqual([
      { status: "processed", dropReason: null },
      { status: "dropped", dropReason: "storage_limit_exceeded" },
    ]);
  });

  test("a DM the storage limit refuses is told in its thread, not ephemerally", async () => {
    const fixture = await agentInSlack();
    await chargeAfterTheCheck();
    const { handle, notices, threadNotices } = handler();
    await deliver(fixture, {
      type: "message",
      channel: "D0OWNER",
      channel_type: "im",
      user: PERSON,
      text: "hello",
      ts: "100.000100",
    });
    expect(await drain(handle)).toMatchObject({ dropped: 1, retried: 0 });
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(notices).toEqual([]);
    expect(threadNotices).toHaveLength(1);
    expect(threadNotices[0]).toMatchObject({
      channelId: "D0OWNER",
      threadTs: "100.000100",
      notice: { message: "storageLimit" },
    });
    expect(await inboxDrops()).toEqual([
      { status: "dropped", dropReason: "storage_limit_exceeded" },
    ]);
  });

  test("a linked member outside the managing team is refused before the agent's release state", async () => {
    const fixture = await agentInSlack("main", { activate: false });
    const outsiderId = randomUUID();
    await db.insert(users).values({
      id: outsiderId,
      email: `${outsiderId}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName: "outsider",
    });
    await db.insert(memberships).values({
      workspaceId: fixture.workspaceId,
      userId: outsiderId,
      role: "member",
    });
    await db.insert(linkedAccounts).values({
      id: randomUUID(),
      workspaceId: fixture.workspaceId,
      userId: outsiderId,
      provider: "slack",
      externalTenant: TEAM,
      externalUserId: "U0OUTSIDER",
      verifiedVia: "slack_oidc",
      verifiedAt: new Date(),
    });
    const { handle, notices } = handler();
    await deliver(fixture, mention("100.000100", { user: "U0OUTSIDER" }));
    await drain(handle);
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(notices).toHaveLength(1);
    // Unpublished, the agent is not there for them at all; the notice reads
    // as for a missing right either way.
    expect(notices[0]?.reason).toBe("agent_private");
    expect(notices[0]?.notice.message).toBe("noRequestRight");
  });

  test("an unlinked person on an agent with no active release gets the link prompt", async () => {
    const fixture = await agentInSlack("main", { activate: false });
    const { handle, notices } = handler();
    await deliver(fixture, mention("100.000100", { user: "U0STRANGER" }));
    await drain(handle);
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(notices).toHaveLength(1);
    expect(notices[0]?.reason).toBe("unlinked");
    expect(notices[0]?.notice.message).toBe("connect");
  });

  test("a release whose connection left the catalog says so in the thread", async () => {
    const fixture = await agentInSlack("retired", {
      releasedUnder: (loaded) => ({
        ...loaded,
        connections: {
          ...loaded.connections,
          retired: loaded.connections
            .main as SessionCatalog["connections"][string],
        },
      }),
    });
    const { handle, notices } = handler();
    await deliver(fixture, mention("100.000100"));
    await drain(handle);
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      reason: "release_unavailable",
      notice: { message: "releaseUnavailable" },
    });
    expect(await inboxStatuses()).toEqual(["processed"]);
  });

  test("a mention of an agent with a budget of 0 opens no session and tells only the caller why; the first mention after a budget is set runs", async () => {
    const fixture = await agentInSlack("main");
    const budget = (costUsd: number) =>
      db
        .update(schema.budgetLimits)
        .set({ costUsd })
        .where(eq(schema.budgetLimits.subjectId, fixture.agentId));
    await budget(0);
    const { handle, notices, threadNotices } = handler();
    await deliver(fixture, mention("100.000100"));
    await drain(handle);
    // A second pass finds the event done and says nothing again.
    await drain(handle);
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      reason: "agent_budget_zero",
      notice: { message: "agentBudgetZeroAdmin" },
    });
    expect(threadNotices).toEqual([]);

    await budget(5);
    await deliver(fixture, mention("100.000200"));
    await drain(handle);
    expect(await sessionsOf(fixture)).toHaveLength(1);
    expect(notices).toHaveLength(1);
  });

  test("in a channel another organization shares, a budget of 0 is told as the agent being unavailable, with no reason", async () => {
    const fixture = await agentInSlack("main");
    await db
      .update(schema.budgetLimits)
      .set({ costUsd: 0 })
      .where(eq(schema.budgetLimits.subjectId, fixture.agentId));
    // Only Slack says so: the refusal reads what this mention made it answer.
    slack.channels.set(CHANNEL, { isExtShared: true });
    const { handle, notices } = handler();
    await deliver(fixture, mention("100.000100"));
    await drain(handle);
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(notices.map(({ notice }) => notice)).toEqual([
      { message: "agentUnavailable" },
    ]);
  });

  test("a reply in a thread whose connection the operator disabled since is still queued; the claim holds it", async () => {
    const fixture = await agentInSlack("main");
    const { handle, notices } = handler();
    await deliver(fixture, mention("100.000100"));
    await drain(handle);
    await db
      .update(providerConnections)
      .set({ disabledAt: new Date(), disabledBy: fixture.ownerId })
      .where(eq(providerConnections.id, "main"));
    await deliver(
      fixture,
      message("100.000300", { thread_ts: "100.000100", text: "more" }),
    );
    await drain(handle);
    const [session, ...others] = await sessionsOf(fixture);
    expect(others).toEqual([]);
    expect((await turnsOf(session?.id)).map((turn) => turn.message)).toEqual([
      "summarize the thread",
      "more",
    ]);
    expect(notices).toEqual([]);
  });

  test("a release whose connection the operator disabled says so in the thread", async () => {
    const fixture = await agentInSlack("main");
    await db
      .update(providerConnections)
      .set({ disabledAt: new Date(), disabledBy: fixture.ownerId })
      .where(eq(providerConnections.id, "main"));
    const { handle, notices } = handler();
    await deliver(fixture, mention("100.000100"));
    await drain(handle);
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      reason: "release_unavailable",
      notice: { message: "releaseUnavailable" },
    });
    expect(await inboxStatuses()).toEqual(["processed"]);
  });

  test("a release whose repository left the catalog, with no GitHub App in the workspace, posts the thread a card for a workspace owner", async () => {
    const fixture = await agentInSlack("main", {
      repositoryId: "old-repo",
      releasedUnder: (loaded) => ({
        ...loaded,
        repositories: {
          ...loaded.repositories,
          "old-repo": loaded.repositories[
            "notes-repo"
          ] as SessionCatalog["repositories"][string],
        },
      }),
    });
    const { handle, notices, threadNotices } = handler(
      undefined,
      logger,
      undefined,
      { ...LIMITS, CONSOLE_ORIGIN: "https://console.example" },
    );
    await deliver(fixture, mention("100.000100"));
    await deliver(fixture, mention("100.000200", { thread_ts: "100.000100" }));
    await drain(handle);
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(notices).toEqual([]);
    // Once in the thread, however often it is asked.
    expect(threadNotices).toHaveLength(1);
    expect(threadNotices[0]).toMatchObject({
      threadTs: "100.000100",
      notice: {
        message: "githubAppMissing",
        link_url:
          "https://console.example/settings/workspace/integrations/github",
      },
      connectCard: true,
    });
  });

  test("an agent whose GitHub settings cannot be read says so in the thread, with its GitHub tab", async () => {
    const fixture = await agentInSlack("main");
    await db.insert(schema.agentGitHubSettings).values({
      agentId: fixture.agentId,
      workspaceId: fixture.workspaceId,
      repositories: [],
      features: { unreadable: true } as never,
      actionsAllow: [],
    });
    const { handle, notices, threadNotices } = handler(
      undefined,
      logger,
      undefined,
      { ...LIMITS, CONSOLE_ORIGIN: "https://console.example" },
    );
    await deliver(fixture, mention("100.000100"));
    await drain(handle);
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(notices).toEqual([]);
    expect(threadNotices).toHaveLength(1);
    expect(threadNotices[0]).toMatchObject({
      threadTs: "100.000100",
      notice: {
        message: "githubSetupUnknown",
        link_url: `https://console.example/agents/${fixture.agentId}?tab=github`,
      },
      connectCard: true,
    });
  });

  test("unmentioned posts outside a linked thread and the bot's own or edited posts are ignored", async () => {
    const fixture = await agentInSlack();
    const { handle, notices } = handler();
    await deliver(fixture, message("100.000100"));
    await deliver(fixture, message("100.000200", { thread_ts: "100.000100" }));
    await deliver(fixture, mention("300.000100", { user: BOT_USER }));
    await deliver(fixture, mention("300.000200", { bot_id: "B0OTHER" }));
    await deliver(fixture, rootMessage("300.000300"));
    await deliver(
      fixture,
      message("300.000400", { subtype: "message_changed" }),
    );
    await deliver(
      fixture,
      message("300.000500", { subtype: "message_deleted" }),
    );
    await drain(handle);
    const opened = await links();
    expect(opened.map((link) => link.threadId)).toEqual(["300.000300"]);
    expect(notices).toEqual([]);
    expect(await inboxStatuses()).toEqual(Array(7).fill("processed"));
  });

  test("an agent not waiting for a mention opens a session on an unmentioned top-level post, not on a stray reply", async () => {
    const fixture = await agentInSlack("main", { mentionOnly: false });
    const { handle, notices } = handler();
    await deliver(fixture, message("100.000100"));
    await deliver(fixture, message("100.000200", { thread_ts: "100.000100" }));
    await deliver(fixture, message("200.000200", { thread_ts: "200.000100" }));
    // Someone not linked who did not ask the agent is not told anything.
    await deliver(fixture, message("300.000100", { user: "U0STRANGER" }));
    await deliver(fixture, message("400.000100", { bot_id: "B0OTHER" }));
    await deliver(
      fixture,
      message("500.000100", { subtype: "message_changed" }),
    );
    await drain(handle);
    expect((await links()).map((link) => link.threadId)).toEqual([
      "100.000100",
    ]);
    const [session, ...others] = await sessionsOf(fixture);
    expect(others).toEqual([]);
    expect((await turnsOf(session?.id)).map((turn) => turn.message)).toEqual([
      "and the next step",
      "and the next step",
    ]);
    expect(notices).toEqual([]);
  });

  // The switch on, a mention is the table's (the mention turns block below)
  // and opens no session; unmentioned posts open nothing either (the
  // judgment buffer block below holds them).
  for (const listen of ["off", "free"] as const) {
    test(`a channel listening ${listen}, its agent switched on, opens no session on a mention, its thread or another post`, async () => {
      const fixture = await agentInSlack("main", { listen, rollout: "on" });
      const { handle, notices } = handler();
      await deliver(fixture, mention("100.000100"));
      await deliver(
        fixture,
        message("100.000200", { thread_ts: "100.000100" }),
      );
      await deliver(fixture, message("200.000100"));
      await deliver(
        fixture,
        message("200.000200", { thread_ts: "200.000100" }),
      );
      await drain(handle);
      expect(await links()).toEqual([]);
      expect(await sessionsOf(fixture)).toEqual([]);
      // Listening off, the mention is not heard; the thread gets one line.
      const conversationTurns = await db
        .select({ id: schema.conversationTurns.id })
        .from(schema.conversationTurns)
        .where(eq(schema.conversationTurns.agentId, fixture.agentId));
      expect(conversationTurns).toHaveLength(listen === "off" ? 0 : 1);
      expect(notices).toEqual([]);
    });
  }

  test("with the switch off, an agent not waiting for a mention still opens a session on an unmentioned top-level post in a channel listening off", async () => {
    const fixture = await agentInSlack("main", {
      mentionOnly: false,
      listen: "off",
      rollout: "off",
    });
    const { handle } = handler();
    await deliver(fixture, message("100.000100"));
    await drain(handle);
    expect((await links()).map((link) => link.threadId)).toEqual([
      "100.000100",
    ]);
  });

  test("an unused channel takes no unmentioned post", async () => {
    const fixture = await agentInSlack("main", {
      mode: "off",
      mentionOnly: false,
    });
    const { handle, notices } = handler();
    await deliver(fixture, message("100.000100"));
    await drain(handle);
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(notices).toEqual([]);
  });

  test("a bot's reply in a linked thread is no turn", async () => {
    const fixture = await agentInSlack();
    const { handle } = handler();
    const inThread = { thread_ts: "100.000100" };
    await deliver(fixture, mention("100.000100"));
    await deliver(
      fixture,
      message("100.000200", { ...inThread, user: BOT_USER }),
    );
    await deliver(
      fixture,
      message("100.000300", { ...inThread, bot_id: "B0X" }),
    );
    await drain(handle);
    const [session] = await sessionsOf(fixture);
    expect(await turnsOf(session?.id)).toHaveLength(1);
  });

  test("another team's event opens nothing", async () => {
    const fixture = await agentInSlack();
    const { handle, notices } = handler();
    await deliver(fixture, mention("100.000100"), { teamId: "T0ELSE" });
    await drain(handle);
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(notices).toEqual([]);
  });

  test("a DM opens a private session on the DM binding it makes", async () => {
    const fixture = await agentInSlack();
    const { handle } = handler();
    await deliver(fixture, {
      type: "message",
      channel: "D0OWNER",
      channel_type: "im",
      user: PERSON,
      ts: "100.000100",
      text: "hello",
    });
    await drain(handle);
    const [session, ...others] = await sessionsOf(fixture);
    expect(others).toEqual([]);
    expect(
      await db
        .select({ scope: sessionShares.scope, ownerId: sessionShares.ownerId })
        .from(sessionShares)
        .where(eq(sessionShares.sessionId, session?.id ?? "")),
    ).toEqual([{ scope: "private", ownerId: fixture.workspaceId }]);
    const dm = await db
      .select()
      .from(surfaceBindings)
      .where(eq(surfaceBindings.surfaceKind, "dm"));
    expect(dm).toHaveLength(1);
    expect(dm[0]).toMatchObject({ mode: "on", externalSurfaceId: null });
  });

  test("concurrent first DMs make one DM binding", async () => {
    const fixture = await agentInSlack();
    const [installation] = await db.select().from(slackInstallations);
    const store = createPostgresSurfaceBindingStore(db);
    const made = await Promise.all(
      Array.from({ length: 5 }, () =>
        store.ensureDmBinding(installation?.id ?? ""),
      ),
    );
    expect(new Set(made.map((binding) => binding?.id)).size).toBe(1);
    const rows = await db
      .select()
      .from(surfaceBindings)
      .where(eq(surfaceBindings.agentId, fixture.agentId));
    expect(rows).toHaveLength(2);
  });

  // A channel made private or public whose conversion message never came.
  const scopesOf = async (fixture: Fixture) =>
    (
      await db
        .select({ scope: sessionShares.scope })
        .from(sessions)
        .leftJoin(sessionShares, eq(sessionShares.sessionId, sessions.id))
        .where(eq(sessions.workspaceId, fixture.workspaceId))
        .orderBy(asc(sessions.createdAt))
    ).map((row) => row.scope ?? "workspace");
  const shareReceipts = async () =>
    (
      await db
        .select({ result: schema.receipts.result })
        .from(schema.receipts)
        .where(eq(schema.receipts.operation, "share_session"))
    ).map((row) => row.result);
  const bindingOf = async () => (await db.select().from(surfaceBindings))[0];
  const turnCount = async () => (await db.select().from(turns)).length;
  const afterApproval = (seconds: number) =>
    `${Math.floor(Date.now() / 1000) + seconds}.000100`;

  /** Two threads' sessions in the channel, the second narrowed to its creator. */
  async function twoSessions(
    fixture: Fixture,
    handle: ReturnType<typeof handler>["handle"],
  ) {
    await deliver(fixture, mention(afterApproval(60)));
    await deliver(fixture, mention(afterApproval(61)));
    await drain(handle);
    const [, narrowed] = await sessionsOf(fixture);
    await db
      .insert(sessionShares)
      .values({
        sessionId: narrowed?.id ?? "",
        ownerId: narrowed?.ownerId ?? "",
        workspaceId: fixture.workspaceId,
        scope: "private",
      })
      .onConflictDoUpdate({
        target: sessionShares.sessionId,
        set: { scope: "private" },
      });
  }

  async function privateChannelWithSessions() {
    const fixture = await agentInSlack("main", {
      channelKind: "private_channel",
    });
    slack.channels.set(CHANNEL, { isPrivate: true });
    await createPostgresSurfaceBindingStore(db).approve({
      principal: fixture.owner,
      workspaceId: fixture.workspaceId,
      agentId: fixture.agentId,
      bindingId: fixture.bindingId,
      revision: 1,
    });
    const view = handler();
    await twoSessions(fixture, view.handle);
    expect(await scopesOf(fixture)).toEqual(["private_channel", "private"]);
    return { fixture, ...view };
  }

  test.each([
    ["an app_mention", (ts: string) => mention(ts)],
    [
      "a message of a private channel",
      (ts: string) => ({ ...rootMessage(ts), channel_type: "group" }),
    ],
  ])(
    "a channel found private by %s moves its sessions, and that message waits for approval",
    async (_name, event) => {
      const fixture = await agentInSlack();
      const { handle, notices } = handler();
      await twoSessions(fixture, handle);
      expect(await scopesOf(fixture)).toEqual(["workspace", "private"]);
      slack.channels.set(CHANNEL, { isPrivate: true });
      await deliver(fixture, event(afterApproval(62)), {
        eventId: "EvFoundPrivate",
      });
      const [claim] = await claimAll(30_000);
      if (claim === undefined) throw new Error("nothing claimed");
      await handle(claim);

      expect(await bindingOf()).toMatchObject({
        status: "pending_approval",
        surfaceKind: "private_channel",
      });
      expect(await scopesOf(fixture)).toEqual(["private_channel", "private"]);
      const receipts = await shareReceipts();
      expect(receipts).toEqual([
        {
          scope: "private_channel",
          previous_scope: "workspace",
          reason: "slack_message_channel_kind",
          no_install: false,
          people_losing: null,
          event_id: "EvFoundPrivate",
          by: "slack_event",
        },
      ]);
      expect(notices.map((notice) => notice.notice)).toEqual([
        { message: "pendingApproval" },
      ]);
      expect(await turnCount()).toBe(2);

      // The inbox handing the event over again moves nothing more.
      await handle(claim);
      expect(await shareReceipts()).toEqual(receipts);
      expect(await scopesOf(fixture)).toEqual(["private_channel", "private"]);
    },
  );

  // A write the database drops reads as a share changed while it was moved.
  test.each([
    [1, "is taken by a second move", "private_channel", 1, 0],
    [2, "leaves the event to be tried again", "workspace", 0, 1],
  ])(
    "a session left out %d time(s) %s",
    async (times, _name, scope, processed, retried) => {
      const fixture = await agentInSlack();
      const { handle } = handler();
      await deliver(fixture, mention("100.000100"));
      await drain(handle);
      await db.execute(sql`CREATE SEQUENCE dropped_moves`);
      await db.execute(
        sql.raw(`CREATE FUNCTION drop_moves() RETURNS trigger
          LANGUAGE plpgsql AS $$
          BEGIN
            IF NEW.scope = 'private_channel'
              AND nextval('dropped_moves') <= ${times} THEN RETURN NULL;
            END IF;
            RETURN NEW;
          END $$`),
      );
      await db.execute(sql`CREATE TRIGGER drop_moves BEFORE INSERT
        ON session_shares FOR EACH ROW EXECUTE FUNCTION drop_moves()`);
      slack.channels.set(CHANNEL, { isPrivate: true });
      await deliver(fixture, mention("200.000100"));

      expect(await drain(handle)).toMatchObject({ processed, retried });
      expect(await scopesOf(fixture)).toEqual([scope]);
    },
  );

  const PUBLIC_POSTS = [
    ["an app_mention", (ts: string) => mention(ts)],
    [
      "a message of a public channel",
      (ts: string) => ({ ...rootMessage(ts), channel_type: "channel" }),
    ],
  ] as const;

  test.each(PUBLIC_POSTS)(
    "a channel found public by %s moves its sessions back, and takes that message",
    async (_name, event) => {
      const { fixture, handle, notices } = await privateChannelWithSessions();
      slack.channels.set(CHANNEL, { isPrivate: false });
      await deliver(fixture, event(afterApproval(62)));
      await drain(handle);

      expect(await bindingOf()).toMatchObject({
        status: "ready",
        surfaceKind: "public_channel",
      });
      expect(await scopesOf(fixture)).toEqual([
        "workspace",
        "private",
        "workspace",
      ]);
      expect(await turnCount()).toBe(3);
      expect(notices).toEqual([]);
    },
  );

  test.each(PUBLIC_POSTS)(
    "with no bot token left to ask Slack with, a channel %s calls public stays private and refuses it",
    async (_name, event) => {
      const { fixture, handle, notices } = await privateChannelWithSessions();
      slack.channels.set(CHANNEL, { isPrivate: false });
      // Removed after the handler read it for the post.
      slack.holds.set("users.info", () =>
        createPostgresSecretStore(db, key).delete({
          workspaceId: fixture.workspaceId,
          owner: { kind: "slack_app", id: fixture.slackAppId },
          purpose: "slack_bot_token",
        }),
      );
      await deliver(fixture, event(afterApproval(62)));
      await drain(handle);
      slack.holds.delete("users.info");

      expect(await bindingOf()).toMatchObject({
        status: "ready",
        surfaceKind: "private_channel",
      });
      expect(await scopesOf(fixture)).toEqual(["private_channel", "private"]);
      expect(await turnCount()).toBe(2);
      expect(notices.map((notice) => notice.reason)).toEqual([
        "channel_kind_mismatch",
      ]);
    },
  );

  test("a post that calls a private channel public does not widen it when Slack says private, and is refused", async () => {
    const { fixture, handle, notices } = await privateChannelWithSessions();
    await deliver(fixture, {
      ...rootMessage(afterApproval(62)),
      channel_type: "channel",
    });
    await drain(handle);

    expect(await bindingOf()).toMatchObject({
      status: "ready",
      surfaceKind: "private_channel",
    });
    expect(await scopesOf(fixture)).toEqual(["private_channel", "private"]);
    expect(await shareReceipts()).toEqual([]);
    expect(await turnCount()).toBe(2);
    expect(notices.map((notice) => notice.reason)).toEqual([
      "channel_kind_mismatch",
    ]);
  });

  test("a message of a private channel whose kind Slack cannot be asked about leaves the binding and is tried again", async () => {
    const fixture = await agentInSlack();
    const { handle, notices } = handler();
    slack.failures.set("conversations.info", "internal_error");
    await deliver(fixture, {
      ...rootMessage("100.000100"),
      channel_type: "group",
    });

    expect(await drain(handle)).toMatchObject({ processed: 0, retried: 1 });
    expect(await bindingOf()).toMatchObject({
      status: "ready",
      surfaceKind: "public_channel",
    });
    expect(await inboxStatuses()).toEqual(["received"]);
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(notices).toEqual([]);
  });

  test("unmentioned thread talk whose channel kind Slack cannot be asked about is tried again", async () => {
    const fixture = await agentInSlack();
    const { handle, notices } = handler();
    slack.failures.set("conversations.info", "internal_error");
    await deliver(
      fixture,
      message("100.000200", { thread_ts: "100.000100", channel_type: "group" }),
    );

    expect(await drain(handle)).toMatchObject({ processed: 0, retried: 1 });
    expect(await bindingOf()).toMatchObject({
      status: "ready",
      surfaceKind: "public_channel",
    });
    expect(await inboxStatuses()).toEqual(["received"]);
    expect(notices).toEqual([]);
  });

  test("with no bot token left to ask Slack with, a group post still sends the public binding to approval and its session to the channel", async () => {
    const fixture = await agentInSlack();
    const { handle } = handler();
    await deliver(fixture, mention("100.000100"));
    await drain(handle);
    expect(await scopesOf(fixture)).toEqual(["workspace"]);
    await createPostgresSecretStore(db, key).delete({
      workspaceId: fixture.workspaceId,
      owner: { kind: "slack_app", id: fixture.slackAppId },
      purpose: "slack_bot_token",
    });
    await deliver(
      fixture,
      message("200.000200", { thread_ts: "200.000100", channel_type: "group" }),
    );
    await drain(handle);

    expect(await bindingOf()).toMatchObject({
      status: "pending_approval",
      surfaceKind: "private_channel",
    });
    expect(await scopesOf(fixture)).toEqual(["private_channel"]);
  });

  test("a public channel Slack now reports as private waits for approval and answers nothing", async () => {
    const fixture = await agentInSlack();
    const { handle, notices } = handler();
    slack.channels.set(CHANNEL, { isPrivate: true });
    await deliver(fixture, {
      ...rootMessage("100.000100"),
      channel_type: "group",
    });
    await drain(handle);
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(notices.map((notice) => notice.reason)).toEqual([
      "pending_approval",
    ]);
    expect(notices[0]?.notice).toEqual({ message: "pendingApproval" });
    const [row] = await db.select().from(surfaceBindings);
    expect(row).toMatchObject({
      status: "pending_approval",
      surfaceKind: "private_channel",
      home: false,
      revision: 2,
    });
    const [receipt] = await db
      .select()
      .from(schema.receipts)
      .where(eq(schema.receipts.operation, "request_surface_binding"));
    expect(receipt?.actor).toMatchObject({
      principal: { kind: "installation" },
      actor_user_id: null,
    });
  });

  test("unmentioned talk in a channel that is private now still sends the public binding to approval, thread reply or not", async () => {
    const fixture = await agentInSlack();
    const { handle, notices } = handler();
    slack.channels.set(CHANNEL, { isPrivate: true });
    await deliver(
      fixture,
      message("100.000200", { thread_ts: "100.000100", channel_type: "group" }),
    );
    await drain(handle);
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(notices).toEqual([]);
    const [row] = await db.select().from(surfaceBindings);
    expect(row).toMatchObject({
      status: "pending_approval",
      surfaceKind: "private_channel",
    });
  });

  test("a mention in a channel Slack now reports private waits for approval and answers nothing", async () => {
    const fixture = await agentInSlack();
    const { handle, notices } = handler();
    slack.channels.set(CHANNEL, { isPrivate: true });
    await deliver(fixture, mention("100.000100"));
    await drain(handle);
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(notices.map((notice) => notice.reason)).toEqual([
      "pending_approval",
    ]);
    const [row] = await db.select().from(surfaceBindings);
    expect(row?.status).toBe("pending_approval");
  });

  test("a private channel saved from the console waits: a mention and a thread reply get one notice and no session", async () => {
    const fixture = await agentInSlack("main", {
      channelKind: "private_channel",
    });
    const { handle, notices } = handler();
    await deliver(fixture, mention("100.000100"));
    await deliver(fixture, mention("100.000200", { thread_ts: "100.000100" }));
    await drain(handle);
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(await links()).toEqual([]);
    expect(notices.map((notice) => notice.reason)).toEqual([
      "pending_approval",
    ]);
    expect(notices[0]?.notice).toEqual({ message: "pendingApproval" });
  });

  test("a private channel waiting for approval tells a mention outside a thread in the channel, and one in a thread in that thread", async () => {
    const fixture = await agentInSlack("main", {
      channelKind: "private_channel",
    });
    const { handle, notices } = handler();
    await deliver(fixture, mention("100.000100"));
    await deliver(fixture, mention("200.000200", { thread_ts: "200.000100" }));
    await drain(handle);
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(
      notices
        .map(({ reason, notice, threadTs, slackUserId }) => ({
          reason,
          notice,
          threadTs,
          slackUserId,
        }))
        .sort((a, b) => a.threadTs.localeCompare(b.threadTs)),
    ).toEqual([
      {
        reason: "pending_approval",
        notice: { message: "pendingApproval" },
        threadTs: "",
        slackUserId: PERSON,
      },
      {
        reason: "pending_approval",
        notice: { message: "pendingApproval" },
        threadTs: "200.000100",
        slackUserId: PERSON,
      },
    ]);
  });

  test("talk in a channel waiting for approval is not answered and not told", async () => {
    const fixture = await agentInSlack("main", {
      channelKind: "private_channel",
      mentionOnly: false,
    });
    const { handle, notices } = handler();
    await deliver(fixture, message("100.000100"));
    await drain(handle);
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(notices).toEqual([]);
  });

  test("after approval a new mention is answered, one sent before it is not", async () => {
    const fixture = await agentInSlack("main", {
      channelKind: "private_channel",
    });
    const { handle, notices } = handler();
    slack.channels.set(CHANNEL, { isPrivate: true });
    const sentWhileWaiting = `${Math.floor(Date.now() / 1000) - 60}.000100`;
    await deliver(fixture, mention(sentWhileWaiting));
    await drain(handle);
    expect(notices.map((notice) => notice.reason)).toEqual([
      "pending_approval",
    ]);

    const approved = await createPostgresSurfaceBindingStore(db).approve({
      principal: fixture.owner,
      workspaceId: fixture.workspaceId,
      agentId: fixture.agentId,
      bindingId: fixture.bindingId,
      revision: 1,
    });
    expect(approved.outcome).toBe("resolved");

    await deliver(
      fixture,
      mention(sentWhileWaiting, { thread_ts: undefined }),
      {
        thread: false,
      },
    );
    await drain(handle);
    expect(await sessionsOf(fixture)).toEqual([]);

    const fresh = `${Math.floor(Date.now() / 1000) + 60}.000100`;
    await deliver(fixture, mention(fresh));
    await drain(handle);
    expect(await sessionsOf(fixture)).toHaveLength(1);
  });

  // Slack sends a private channel's events with channel_type "C" too
  // (measured): the binding's kind, read from Slack, decides the scope.
  test("a mention in an approved private channel opens a private_channel session no API key reads", async () => {
    const fixture = await agentInSlack("main", {
      channelKind: "private_channel",
    });
    const { handle } = handler();
    slack.channels.set(CHANNEL, { isPrivate: true });
    const approved = await createPostgresSurfaceBindingStore(db).approve({
      principal: fixture.owner,
      workspaceId: fixture.workspaceId,
      agentId: fixture.agentId,
      bindingId: fixture.bindingId,
      revision: 1,
    });
    expect(approved.outcome).toBe("resolved");
    const fresh = `${Math.floor(Date.now() / 1000) + 60}.000100`;
    await deliver(fixture, mention(fresh, { channel_type: "C" }));
    await drain(handle);
    const [session, ...others] = await sessionsOf(fixture);
    expect(others).toEqual([]);
    const id = session?.id ?? "";
    expect(
      await db
        .select({ scope: sessionShares.scope })
        .from(sessionShares)
        .where(eq(sessionShares.sessionId, id)),
    ).toEqual([{ scope: "private_channel" }]);
    // The scope came with the session, not from attaching its link: one made
    // unscoped is the workspace's until its thread learns it.
    expect(await shareAsMade(id)).toEqual([
      { scope: "private_channel", sameTransaction: true },
    ]);
    const shares = createPostgresSessionShareStore(db);
    const [place, ...more] = await shares.privateChannels(
      fixture.workspaceId,
      id,
    );
    expect(more).toEqual([]);
    expect(place).toMatchObject({
      agentId: fixture.agentId,
      channelId: CHANNEL,
    });
    const [creator] = await db
      .select({ userId: sessions.createdByUserId })
      .from(sessions)
      .where(eq(sessions.id, id));
    // A personal key of the person who asked, and the agent's own key.
    expect(
      await shares.visibleTo(fixture.workspaceId, id, {
        userId: creator?.userId ?? null,
        apiKeyId: randomUUID(),
        agentIds: [fixture.agentId],
        privateChannels: [place?.conversationId ?? ""],
      }),
    ).toBe(false);
    expect(
      await shares.visibleTo(fixture.workspaceId, id, {
        userId: null,
        apiKeyId: randomUUID(),
        keyAgentId: fixture.agentId,
        agentIds: [fixture.agentId],
        privateChannels: [place?.conversationId ?? ""],
      }),
    ).toBe(false);
    // The person who asked, a member now, sees it as a member does.
    expect(
      await shares.visibleTo(fixture.workspaceId, id, {
        userId: creator?.userId ?? null,
        apiKeyId: null,
        agentIds: [fixture.agentId],
        privateChannels: [place?.conversationId ?? ""],
      }),
    ).toBe(true);
    expect(
      await shares.visibleTo(fixture.workspaceId, id, {
        userId: creator?.userId ?? null,
        apiKeyId: null,
        agentIds: [fixture.agentId],
      }),
    ).toBe(false);
  });

  test("the bot removed from an approved private channel leaves it inactive and silent; invited again it waits for a new approval before it answers", async () => {
    const fixture = await agentInSlack("main", {
      channelKind: "private_channel",
    });
    const { handle, notices } = handler();
    slack.channels.set(CHANNEL, { isPrivate: true });
    const store = createPostgresSurfaceBindingStore(db);
    const approveAt = (revision: number) =>
      store.approve({
        principal: fixture.owner,
        workspaceId: fixture.workspaceId,
        agentId: fixture.agentId,
        bindingId: fixture.bindingId,
        revision,
      });
    expect((await approveAt(1)).outcome).toBe("resolved");
    const stateOf = async () => {
      const [row] = await db.select().from(surfaceBindings);
      return row;
    };
    expect(await stateOf()).toMatchObject({ status: "ready", revision: 2 });

    await deliver(
      fixture,
      {
        type: "member_left_channel",
        user: BOT_USER,
        channel: CHANNEL,
        channel_type: "G",
        event_ts: lifecycleTs(60),
      },
      { thread: false },
    );
    await drain(handle);
    expect(await stateOf()).toMatchObject({
      status: "left",
      membership: "awaiting_invite",
      approvedAt: null,
      revision: 3,
    });

    // Inactive: a mention opens nothing and is not answered, not even told.
    await deliver(fixture, mention(`${Math.floor(Date.now() / 1000)}.000100`));
    await drain(handle);
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(notices).toEqual([]);
    // A left channel is not approvable: nothing waits to be approved.
    expect((await approveAt(3)).outcome).toBe("conflict");

    await deliver(
      fixture,
      {
        type: "member_joined_channel",
        user: BOT_USER,
        channel: CHANNEL,
        channel_type: "G",
        event_ts: lifecycleTs(120),
      },
      { thread: false },
    );
    await drain(handle);
    expect(await stateOf()).toMatchObject({
      status: "pending_approval",
      membership: "joined",
      revision: 4,
    });

    await deliver(fixture, mention(`${Math.floor(Date.now() / 1000)}.000100`));
    await drain(handle);
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(notices.map((notice) => notice.reason)).toEqual([
      "pending_approval",
    ]);

    expect((await approveAt(4)).outcome).toBe("resolved");
    await deliver(
      fixture,
      mention(`${Math.floor(Date.now() / 1000) + 60}.000100`),
    );
    await drain(handle);
    expect(await sessionsOf(fixture)).toHaveLength(1);
  });

  test("a mention queued before the bot left is dropped as channel_left when it is taken, not processed", async () => {
    const fixture = await agentInSlack("main", {
      channelKind: "private_channel",
    });
    const { handle, notices } = handler();
    slack.channels.set(CHANNEL, { isPrivate: true });
    const store = createPostgresSurfaceBindingStore(db);
    const approved = await store.approve({
      principal: fixture.owner,
      workspaceId: fixture.workspaceId,
      agentId: fixture.agentId,
      bindingId: fixture.bindingId,
      revision: 1,
    });
    expect(approved.outcome).toBe("resolved");
    const [bound] = await db.select().from(surfaceBindings);

    // Queued while the channel is in use; the leave lands before the drain.
    await deliver(fixture, mention(`${Math.floor(Date.now() / 1000)}.000100`));
    expect(
      await store.botLeft(
        bound?.installationId ?? "",
        CHANNEL,
        (Math.floor(Date.now() / 1000) + 60) * 1_000_000,
      ),
    ).toBe(true);
    await drain(handle);

    expect(await sessionsOf(fixture)).toEqual([]);
    expect(notices).toEqual([]);
    const [event] = await db
      .select({
        status: slackInboundEvents.status,
        dropReason: slackInboundEvents.dropReason,
      })
      .from(slackInboundEvents);
    expect(event).toEqual({ status: "dropped", dropReason: "channel_left" });
  });

  test("a re-invite handled before the older leave still ends in a new approval, with no answer meanwhile", async () => {
    const fixture = await agentInSlack("main", {
      channelKind: "private_channel",
    });
    const { handle } = handler();
    slack.channels.set(CHANNEL, { isPrivate: true });
    const approved = await createPostgresSurfaceBindingStore(db).approve({
      principal: fixture.owner,
      workspaceId: fixture.workspaceId,
      agentId: fixture.agentId,
      bindingId: fixture.bindingId,
      revision: 1,
    });
    expect(approved.outcome).toBe("resolved");
    await createPostgresSurfaceBindingStore(db).setMembership(
      fixture.bindingId,
      { state: "joined", error: null },
    );
    // The bot was in the channel when the approval was given; the re-invite
    // is handled before the leave that preceded it.
    await deliver(
      fixture,
      {
        type: "member_joined_channel",
        user: BOT_USER,
        channel: CHANNEL,
        event_ts: lifecycleTs(120),
      },
      { thread: false },
    );
    await drain(handle);
    const [rejoined] = await db.select().from(surfaceBindings);
    expect(rejoined).toMatchObject({
      status: "pending_approval",
      approvedAt: null,
    });
    // A mention before the late leave arrives is not answered either.
    await deliver(fixture, mention(`${Math.floor(Date.now() / 1000)}.000100`));
    await drain(handle);
    expect(await sessionsOf(fixture)).toEqual([]);
    await deliver(
      fixture,
      {
        type: "member_left_channel",
        user: BOT_USER,
        channel: CHANNEL,
        event_ts: lifecycleTs(60),
      },
      { thread: false },
    );
    await drain(handle);
    const [row] = await db.select().from(surfaceBindings);
    expect(row).toMatchObject({
      status: "pending_approval",
      membership: "joined",
      approvedAt: null,
    });
    expect(await inboxStatuses()).toEqual([
      "processed",
      "processed",
      "processed",
    ]);
    expect(await sessionsOf(fixture)).toEqual([]);
  });

  test("a leave the approval already knew of, arriving late, leaves the approval standing", async () => {
    const fixture = await agentInSlack("main", {
      channelKind: "private_channel",
    });
    const { handle } = handler();
    slack.channels.set(CHANNEL, { isPrivate: true });
    // The invite the owner approved was noted at 1700000200 before approving.
    await deliver(
      fixture,
      {
        type: "member_joined_channel",
        user: BOT_USER,
        channel: CHANNEL,
        event_ts: "1700000200.000100",
      },
      { thread: false },
    );
    await drain(handle);
    const approved = await createPostgresSurfaceBindingStore(db).approve({
      principal: fixture.owner,
      workspaceId: fixture.workspaceId,
      agentId: fixture.agentId,
      bindingId: fixture.bindingId,
      revision: 1,
    });
    expect(approved.outcome).toBe("resolved");
    await deliver(
      fixture,
      {
        type: "member_left_channel",
        user: BOT_USER,
        channel: CHANNEL,
        event_ts: "1700000100.000100",
      },
      { thread: false },
    );
    await drain(handle);
    const [row] = await db.select().from(surfaceBindings);
    expect(row).toMatchObject({ status: "ready" });
  });

  test("another member leaving a private channel changes nothing", async () => {
    const fixture = await agentInSlack("main", {
      channelKind: "private_channel",
    });
    const { handle } = handler();
    const approved = await createPostgresSurfaceBindingStore(db).approve({
      principal: fixture.owner,
      workspaceId: fixture.workspaceId,
      agentId: fixture.agentId,
      bindingId: fixture.bindingId,
      revision: 1,
    });
    expect(approved.outcome).toBe("resolved");
    await deliver(
      fixture,
      { type: "member_left_channel", user: PERSON, channel: CHANNEL },
      { thread: false },
    );
    await drain(handle);
    const [row] = await db.select().from(surfaceBindings);
    expect(row).toMatchObject({ status: "ready", revision: 2 });
  });

  test("a bot invited to an unbound private channel binds it waiting for approval, whatever channel_type says", async () => {
    const fixture = await agentInSlack();
    const { handle, notices } = handler();
    slack.channels.set("G0NEWSECRET", { isPrivate: true });
    await deliver(
      fixture,
      {
        type: "member_joined_channel",
        user: BOT_USER,
        channel: "G0NEWSECRET",
        channel_type: "C",
      },
      { thread: false },
    );
    await drain(handle);
    const rows = await db
      .select()
      .from(surfaceBindings)
      .where(eq(surfaceBindings.externalSurfaceId, "G0NEWSECRET"));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: "pending_approval",
      surfaceKind: "private_channel",
      membership: "joined",
      home: false,
    });
    const requests = await db
      .select()
      .from(schema.receipts)
      .where(eq(schema.receipts.operation, "request_surface_binding"));
    expect(requests).toHaveLength(1);
    expect(notices).toEqual([]);
  });

  test("a bot invited to a public channel still binds it ready at once", async () => {
    const fixture = await agentInSlack();
    const { handle } = handler();
    slack.channels.set("C0NEWOPEN", { isPrivate: false });
    await deliver(
      fixture,
      {
        type: "member_joined_channel",
        user: BOT_USER,
        channel: "C0NEWOPEN",
        channel_type: "G",
      },
      { thread: false },
    );
    await drain(handle);
    const [row] = await db
      .select()
      .from(surfaceBindings)
      .where(eq(surfaceBindings.externalSurfaceId, "C0NEWOPEN"));
    expect(row).toMatchObject({
      status: "ready",
      surfaceKind: "public_channel",
      membership: "joined",
    });
  });

  test("an invite whose kind Slack cannot be asked about binds nothing and is tried again", async () => {
    const fixture = await agentInSlack();
    const { handle } = handler();
    slack.failures.set("conversations.info", "internal_error");
    await deliver(
      fixture,
      {
        type: "member_joined_channel",
        user: BOT_USER,
        channel: "G0UNREAD",
        channel_type: "C",
      },
      { thread: false },
    );
    await drain(handle);
    expect(
      await db
        .select()
        .from(surfaceBindings)
        .where(eq(surfaceBindings.externalSurfaceId, "G0UNREAD")),
    ).toEqual([]);
    expect(await inboxStatuses()).toEqual(["received"]);
  });

  test("a decision that fails is tried again, with no notice", async () => {
    const fixture = await agentInSlack();
    const { handle, notices } = handler();
    await db.execute(
      sql`ALTER TABLE authz_decisions RENAME TO authz_decisions_away`,
    );
    await deliver(fixture, mention("100.000100"));
    await drain(handle);
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(notices).toEqual([]);
    expect(await inboxStatuses()).toEqual(["received"]);
  });

  test("a thread status Slack refuses or fails on stops nothing", async () => {
    const fixture = await agentInSlack();
    const { handle } = handler();
    slack.failures.set("agents.sessions.setStatus", "not_authorized");
    await deliver(fixture, mention("100.000100"));
    await drain(handle);
    slack.failures.set("agents.sessions.setStatus", "internal_error");
    await deliver(fixture, mention("200.000100"));
    await drain(handle);
    expect(await sessionsOf(fixture)).toHaveLength(2);
    expect(await inboxStatuses()).toEqual(["processed", "processed"]);
  });

  test("each turn keeps the Slack message it came from and its permalink, read back on the turn and the session", async () => {
    const fixture = await agentInSlack();
    const { handle } = handler();
    await deliver(fixture, mention("100.000100"));
    await deliver(fixture, message("100.000200", { thread_ts: "100.000100" }));
    await drain(handle);
    const [session] = await sessionsOf(fixture);
    const stored = await db
      .select({ slackMessage: turns.slackMessage })
      .from(turns)
      .where(eq(turns.sessionId, session?.id ?? ""))
      .orderBy(asc(turns.sequence));
    const archive = `https://${TEAM.toLowerCase()}.slack.com/archives/${CHANNEL}`;
    expect(stored.map((row) => row.slackMessage)).toEqual([
      {
        team_id: TEAM,
        channel_id: CHANNEL,
        ts: "100.000100",
        thread_ts: null,
        permalink: `${archive}/p100000100`,
      },
      {
        team_id: TEAM,
        channel_id: CHANNEL,
        ts: "100.000200",
        thread_ts: "100.000100",
        // The fake knows no threads: a reply links like a root post.
        permalink: `${archive}/p100000200`,
      },
    ]);

    const reader = createPostgresSessionReader(db);
    const owner = session?.ownerId ?? "";
    const listed = await reader.listTurns(owner, session?.id ?? "", {
      limit: 10,
    });
    expect(listed?.items.map((turn) => turn.slack_permalink)).toEqual([
      `${archive}/p100000100`,
      `${archive}/p100000200`,
    ]);
    expect(
      (await reader.getSession(owner, session?.id ?? ""))?.slack_permalink,
    ).toBe(`${archive}/p100000100`);
  });

  test("a permalink Slack refuses leaves the turn without one and opens the session all the same", async () => {
    const fixture = await agentInSlack();
    const { handle } = handler();
    slack.failures.set("chat.getPermalink", "channel_not_found");
    await deliver(fixture, mention("100.000100"));
    await drain(handle);
    const [session] = await sessionsOf(fixture);
    const [turn] = await db
      .select({ slackMessage: turns.slackMessage })
      .from(turns)
      .where(eq(turns.sessionId, session?.id ?? ""));
    expect(turn?.slackMessage).toEqual({
      team_id: TEAM,
      channel_id: CHANNEL,
      ts: "100.000100",
      thread_ts: null,
      permalink: null,
    });
    expect(
      (
        await createPostgresSessionReader(db).getSession(
          session?.ownerId ?? "",
          session?.id ?? "",
        )
      )?.slack_permalink,
    ).toBeNull();
    expect(await inboxStatuses()).toEqual(["processed"]);
  });

  test("concurrent first posts of one thread make one session", async () => {
    const fixture = await agentInSlack();
    const { handle } = handler();
    await deliver(fixture, mention("100.000100"));
    await deliver(fixture, rootMessage("100.000100"));
    const claims = await claimSideBySide(30_000);
    expect(claims).toHaveLength(2);
    await Promise.all(claims.map((claim) => handle(claim)));
    const [session, ...others] = await sessionsOf(fixture);
    expect(others).toEqual([]);
    expect(await turnsOf(session?.id)).toHaveLength(1);
    expect(await links()).toHaveLength(1);
  });

  test("a pass that died after reserving the thread leaves one session once retried", async () => {
    const fixture = await agentInSlack();
    await deliver(fixture, mention("100.000100"));
    const [claim] = await claimAll(1);
    expect(claim).toBeDefined();
    await reserveThread(fixture);
    await Bun.sleep(20);
    await drain(handler().handle);
    const [session, ...others] = await sessionsOf(fixture);
    expect(others).toEqual([]);
    const [link] = await links();
    expect(link?.sessionId).toBe(session?.id ?? "");
  });

  test("a session made before its link knew it stays the thread's one session", async () => {
    const fixture = await agentInSlack();
    const { handle } = handler();
    await deliver(fixture, mention("100.000100"));
    await drain(handle);
    await db.update(sessionLinks).set({ sessionId: null });
    await deliver(fixture, message("100.000200", { thread_ts: "100.000100" }));
    await drain(handle);
    const [session, ...others] = await sessionsOf(fixture);
    expect(others).toEqual([]);
    const said = (await turnsOf(session?.id)).map((turn) => turn.message);
    expect(said).toEqual(["summarize the thread", "and the next step"]);
    const [link] = await links();
    expect(link?.sessionId).toBe(session?.id ?? "");
  });

  test("a post that opens the thread in place of its spent first post is one turn, however often it comes", async () => {
    const fixture = await agentInSlack();
    const { handle } = handler();
    await reserveThread(fixture);
    const reply = message("100.000200", {
      thread_ts: "100.000100",
      text: `<@${BOT_USER}> more`,
    });
    await deliver(fixture, reply);
    await drain(handle);
    await deliver(fixture, { ...reply, type: "app_mention" });
    await drain(handle);
    const [session, ...others] = await sessionsOf(fixture);
    expect(others).toEqual([]);
    const said = (await turnsOf(session?.id)).map((turn) => turn.message);
    expect(said).toEqual(["more"]);
    const [link] = await links();
    expect(link).toMatchObject({
      sessionId: session?.id,
      openedByTs: "100.000200",
    });
  });

  test("a lease lost before the effects makes nothing; so does an uninstall since the claim", async () => {
    const fixture = await agentInSlack();
    await deliver(fixture, mention("100.000100"));
    const [expired] = await claimAll(1);
    await Bun.sleep(20);
    await expect(
      handler().handle(expired as SurfaceInboundClaim),
    ).rejects.toThrow("lease lost");
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(await links()).toEqual([]);

    const inbox = createPostgresSlackInboundEventStore(db);
    const revoking = handler({
      async renew(fence, leaseMs) {
        await db
          .update(slackInstallations)
          .set({ status: "revoked", revokedAt: new Date() })
          .where(eq(slackInstallations.appId, APP_ID));
        return inbox.renew(fence, leaseMs);
      },
    });
    const [held] = await claimAll(30_000);
    await expect(
      revoking.handle(held as SurfaceInboundClaim),
    ).rejects.toMatchObject({ reason: "installation_revoked" });
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(await links()).toEqual([]);
  });
});

// The judgment buffer (a0/D2): an unmentioned post the switched-on agent
// hears is held with its text, then removed whole. Each row of the table is
// one path a held row takes: held, edited, deleted, dropped, expired.
describe.each(ENGINES)("Slack judgment buffer on %s", (engine) => {
  useDatabase(engine);

  const bufferOf = (fixture: Fixture) =>
    db
      .select({
        ts: schema.conversationInputs.slackTs,
        body: schema.conversationInputs.body,
        requesterKind: schema.conversationInputs.requesterKind,
        requesterId: schema.conversationInputs.requesterId,
        turnId: schema.conversationInputs.turnId,
        expiresAt: schema.conversationInputs.bufferExpiresAt,
      })
      .from(schema.conversationInputs)
      .where(eq(schema.conversationInputs.agentId, fixture.agentId))
      .orderBy(asc(schema.conversationInputs.slackTs));
  const heldTs = async (fixture: Fixture) =>
    (await bufferOf(fixture))
      .filter((row) => row.expiresAt !== null)
      .map((row) => row.ts);
  const topicCount = async () =>
    (await db.select().from(schema.conversationTopics)).length;
  const installationId = async () =>
    (await db.select().from(slackInstallations))[0]?.id ?? "";
  const mark = (fixture: Fixture, ts: string, at = new Date()) => ({
    workspaceId: fixture.workspaceId,
    teamId: TEAM,
    channelId: CHANNEL,
    ts,
    at,
  });
  const purge = (now?: Date) =>
    schema.purgeJudgmentBuffer(db, {
      limit: 100,
      dryRun: false,
      ...(now === undefined ? {} : { now }),
    });

  for (const rollout of ["off", "shadow", "on"] as const) {
    test(`with the switch ${rollout}, a top-level post and a reply in a thread the agent is not in are ${rollout === "off" ? "not held, as before" : "held"}`, async () => {
      const fixture = await agentInSlack("main", { rollout });
      const { handle, notices } = handler();
      await deliver(fixture, message("100.000100"));
      await deliver(
        fixture,
        message("200.000200", { thread_ts: "200.000100" }),
      );
      await drain(handle);
      const held = await bufferOf(fixture);
      if (rollout === "off") {
        expect(held).toEqual([]);
      } else {
        expect(held.map((row) => row.ts)).toEqual(["100.000100", "200.000200"]);
        for (const row of held) {
          expect(row.body).toBe("and the next step");
          expect(row.requesterKind).toBe("slack_user");
          expect(row.requesterId).toBe(PERSON);
          expect(row.turnId).toBeNull();
          expect(row.expiresAt).not.toBeNull();
        }
      }
      expect(await sessionsOf(fixture)).toEqual([]);
      expect(notices).toEqual([]);
      // The inbox keeps no text of a held post either.
      const payloads = await db
        .select({ payload: slackInboundEvents.payload })
        .from(slackInboundEvents);
      expect(payloads.map((row) => row.payload)).toEqual([null, null]);
    });
  }

  test("a post with a file nobody called the agent in is held as its text is, its files named; a file alone is neither held nor told", async () => {
    const fixture = await agentInSlack("main", { rollout: "on" });
    const { handle, notices, threadNotices } = handler();
    const file = { subtype: "file_share", files: [{ id: "F1" }, { id: "F2" }] };
    await deliver(fixture, message("100.000100", file));
    await deliver(
      fixture,
      message("200.000200", { ...file, thread_ts: "200.000100" }),
    );
    await deliver(fixture, message("300.000100", { ...file, text: "" }));
    await drain(handle);
    const body = "and the next step\n\n\u{1F4CE} F1, F2";
    expect(
      (await bufferOf(fixture)).map(({ ts, body }) => ({ ts, body })),
    ).toEqual([
      { ts: "100.000100", body },
      { ts: "200.000200", body },
    ]);
    expect(notices).toEqual([]);
    expect(threadNotices).toEqual([]);
  });

  test("a row left under the removed buffer limit key is ignored: every held post stays", async () => {
    const fixture = await agentInSlack("main", { rollout: "shadow" });
    expect(
      await schema
        .createPostgresInstallationConfigStore(db)
        .importValue("judgment_buffer_limit_per_channel", 2),
    ).toBe(true);
    const inbox = slackInbox(db, { info: () => {}, warn: () => {} }, key);
    const { handle } = handler();
    for (const ts of ["100.000100", "100.000200", "100.000300"]) {
      await deliver(fixture, message(ts));
    }
    await drain(handle, inbox);
    expect(await heldTs(fixture)).toEqual([
      "100.000100",
      "100.000200",
      "100.000300",
    ]);
  });

  test("switched on, a mention is a conversation turn, not a session, and is not held", async () => {
    const fixture = await agentInSlack("main", { rollout: "on" });
    const { handle } = handler();
    await deliver(fixture, mention("100.000100"));
    await drain(handle);
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(await heldTs(fixture)).toEqual([]);
  });

  // Where the switch is on, what the channel's binding says decides.
  const heard: [string, Parameters<typeof agentInSlack>[1], boolean][] = [
    ["free", { rollout: "on", listen: "free" }, true],
    ["mention", { rollout: "on", listen: "mention" }, false],
    ["listen off", { rollout: "on", listen: "off" }, false],
    ["mode off", { rollout: "on", mode: "off" }, false],
    // The current path does not take it, as the switch is off.
    ["free, switch off", { rollout: "off", listen: "free" }, false],
  ];
  for (const [name, options, held] of heard) {
    test(`a channel ${name}: an unmentioned top-level post is ${held ? "" : "not "}held`, async () => {
      const fixture = await agentInSlack("main", options);
      await deliver(fixture, message("100.000100"));
      await drain(handler().handle);
      expect(await heldTs(fixture)).toEqual(held ? ["100.000100"] : []);
      expect(await sessionsOf(fixture)).toEqual([]);
    });
  }

  test("switched on, the table drops what the current path took: a top-level post where the agent waits for no mention, in a channel listening off", async () => {
    // Before: rollout off opens a session on it (the test above this block).
    const fixture = await agentInSlack("main", {
      mentionOnly: false,
      listen: "off",
      rollout: "on",
    });
    await deliver(fixture, message("100.000100"));
    await drain(handler().handle);
    expect(await links()).toEqual([]);
    expect(await heldTs(fixture)).toEqual([]);
  });

  test("in shadow, a post the current path takes is its session's turn, not held", async () => {
    const fixture = await agentInSlack("main", {
      mentionOnly: false,
      rollout: "shadow",
    });
    await deliver(fixture, message("100.000100"));
    await drain(handler().handle);
    expect((await links()).map((link) => link.threadId)).toEqual([
      "100.000100",
    ]);
    expect(await heldTs(fixture)).toEqual([]);
  });

  test("a bot's post is not held", async () => {
    const fixture = await agentInSlack("main", { rollout: "on" });
    await deliver(fixture, message("100.000100", { bot_id: "B0OTHER" }));
    await drain(handler().handle);
    expect(await heldTs(fixture)).toEqual([]);
  });

  // held → edited / deleted / dropped / expired, and marks that came first.
  type Step =
    | { post: string }
    | { edit: string; text: string; at?: Date }
    | { delete: string }
    | { archive: true }
    | { channelDeleted: true }
    | { channelNotFound: true }
    | { savedOff: true }
    | { agentPaused: true }
    | { purgeAt: number };
  const transitions: [string, Step[], { ts: string; body: string }[]][] = [
    [
      "held",
      [{ post: "100.000100" }],
      [{ ts: "100.000100", body: "and the next step" }],
    ],
    [
      "edited while held: the new text replaces it",
      [{ post: "100.000100" }, { edit: "100.000100", text: "edited text" }],
      [{ ts: "100.000100", body: "edited text" }],
    ],
    [
      "an older edit after a newer one changes nothing",
      [
        { post: "100.000100" },
        { edit: "100.000100", text: "newer", at: new Date(Date.now() + 2000) },
        { edit: "100.000100", text: "older", at: new Date(Date.now() + 1000) },
      ],
      [{ ts: "100.000100", body: "newer" }],
    ],
    [
      "deleted while held",
      [{ post: "100.000100" }, { delete: "100.000100" }],
      [],
    ],
    [
      "deleted before it came",
      [{ delete: "100.000100" }, { post: "100.000100" }],
      [],
    ],
    [
      "edited before it came",
      [{ edit: "100.000100", text: "edited text" }, { post: "100.000100" }],
      [],
    ],
    ["channel archived", [{ post: "100.000100" }, { archive: true }], []],
    ["channel deleted", [{ post: "100.000100" }, { channelDeleted: true }], []],
    [
      "channel not found",
      [{ post: "100.000100" }, { channelNotFound: true }],
      [],
    ],
    ["channel saved off", [{ post: "100.000100" }, { savedOff: true }], []],
    [
      "agent no longer active, by the next pass",
      [{ post: "100.000100" }, { agentPaused: true }, { purgeAt: 0 }],
      [],
    ],
    [
      "nine minutes on it stays",
      [{ post: "100.000100" }, { purgeAt: 9 * 60_000 }],
      [{ ts: "100.000100", body: "and the next step" }],
    ],
    [
      "ten minutes on, unjudged, it stays",
      [{ post: "100.000100" }, { purgeAt: 10 * 60_000 + 1000 }],
      [{ ts: "100.000100", body: "and the next step" }],
    ],
  ];
  for (const [name, steps, left] of transitions) {
    test(`buffer: ${name}`, async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      const marks = schema.createPostgresSlackSourceMarkStore(db);
      const bindings = createPostgresSurfaceBindingStore(db);
      for (const step of steps) {
        if ("post" in step) {
          await deliver(fixture, message(step.post));
          await drain(handler().handle);
        } else if ("edit" in step) {
          await marks.markEdited(mark(fixture, step.edit, step.at), step.text);
        } else if ("delete" in step) {
          await marks.markDeleted(mark(fixture, step.delete));
        } else if ("archive" in step) {
          await schema.createPostgresConversationStore(db).recordChannelState(
            {
              kind: "channel",
              workspaceId: fixture.workspaceId,
              agentId: fixture.agentId,
              teamId: TEAM,
              channelId: CHANNEL,
            },
            "archived",
            null,
          );
        } else if ("channelDeleted" in step) {
          await bindings.channelDeleted(await installationId(), CHANNEL, null);
        } else if ("channelNotFound" in step) {
          await bindings.channelNotFound(await installationId(), CHANNEL);
        } else if ("savedOff" in step) {
          const saved = await bindings.set({
            principal: fixture.owner,
            workspaceId: fixture.workspaceId,
            agentId: fixture.agentId,
            channelId: CHANNEL,
            channelKind: "public_channel",
            mode: "off",
            home: false,
            ceiling: DEFAULT_SURFACE_CEILING,
          });
          expect(saved.outcome).toBe("set");
        } else if ("agentPaused" in step) {
          await db
            .update(agents)
            .set({ status: "paused" })
            .where(eq(agents.id, fixture.agentId));
        } else {
          await purge(new Date(Date.now() + step.purgeAt));
        }
      }
      expect(
        (await bufferOf(fixture)).map(({ ts, body }) => ({ ts, body })),
      ).toEqual(left);
      // A row removed whole leaves no empty topic behind.
      expect(await topicCount()).toBe(left.length);
    });
  }

  // The edit's event comes, then the message's own, with the text and mention
  // it had before.
  describe("a message whose edit came first", () => {
    const arrivesAfter = async (
      text: string,
      event: Record<string, unknown>,
      rollout: "off" | "on",
    ) => {
      const fixture = await agentInSlack("main", { rollout });
      const editedTexts = { secretKey: key, rewrite: withEditedText };
      const inbox = createPostgresSlackInboundEventStore(db, { editedTexts });
      await schema
        .createPostgresSlackSourceMarkStore(db, "disabled", editedTexts)
        .markEdited(mark(fixture, String(event.ts)), text, {
          agentId: fixture.agentId,
          text,
          conversationKey: `${fixture.slackAppId}:${CHANNEL}:${event.ts}`,
          authorUserId: String(event.user),
        });
      await deliver(fixture, event, {}, inbox);
      const { handle, notices } = handler();
      await drain(handle, inbox);
      const [left] = await db.select().from(schema.editedSources);
      return { fixture, notices, textLeft: left?.editedCiphertext != null };
    };
    const turnTexts = async (fixture: Fixture) => {
      const [session] = await sessionsOf(fixture);
      if (session === undefined) return [];
      const rows = await db
        .select({ message: turns.message })
        .from(turns)
        .where(eq(turns.sessionId, session.id));
      return rows.map((row) => row.message);
    };

    test("is answered by its edited text when the mention stays", async () => {
      const { fixture, textLeft } = await arrivesAfter(
        `<@${BOT_USER}> translate the thread`,
        mention("100.000100"),
        "off",
      );
      const [text] = await turnTexts(fixture);
      expect(text).toContain("translate the thread");
      expect(text).not.toContain("summarize the thread");
      expect(textLeft).toBe(false);
    });

    test("is a message like any other when the mention went", async () => {
      const { fixture, notices, textLeft } = await arrivesAfter(
        "never mind",
        mention("100.000100", { channel_type: "channel" }),
        "on",
      );
      expect(await sessionsOf(fixture)).toEqual([]);
      expect(
        (await bufferOf(fixture)).map(({ ts, body }) => ({ ts, body })),
      ).toEqual([{ ts: "100.000100", body: "never mind" }]);
      expect(notices).toEqual([]);
      expect(textLeft).toBe(false);
    });

    test("is a mention when the edit put one in", async () => {
      const { fixture, textLeft } = await arrivesAfter(
        `<@${BOT_USER}> translate the thread`,
        message("100.000100"),
        "off",
      );
      expect((await turnTexts(fixture))[0]).toContain("translate the thread");
      expect(textLeft).toBe(false);
    });
  });

  test("the switch lowered to off empties the agent's buffer and holds no later post, and keeps its judged batch and the channel summary", async () => {
    const fixture = await agentInSlack("main", { rollout: "shadow" });
    await deliver(fixture, message("100.000100"));
    await drain(handler().handle);
    const [held] = await db
      .select({ id: schema.conversationInputs.id })
      .from(schema.conversationInputs)
      .where(eq(schema.conversationInputs.agentId, fixture.agentId));
    if (held === undefined) throw new Error("not held");
    const batches = schema.createPostgresJudgmentBatchStore(db);
    const judgedAt = new Date(Date.now() + 61_000);
    const closed = await batches.closeNext({ now: judgedAt });
    if (closed?.outcome !== "judging") throw new Error("no batch");
    expect(
      await batches.finish(
        closed.batch.id,
        { modelCalled: true, left: [] },
        { now: judgedAt },
      ),
    ).toBe("finished");
    const place = {
      workspaceId: fixture.workspaceId,
      teamId: TEAM,
      channelId: CHANNEL,
    };
    const summaries = schema.createPostgresChannelSummaryStore(db);
    expect(
      (
        await summaries.append({
          place,
          expectedVersion: 0,
          agentId: fixture.agentId,
          lines: [
            {
              text: "asked for the next step",
              sources: [{ inputId: held.id as never, place: null }],
            },
          ],
        })
      ).outcome,
    ).toBe("written");

    expect(
      await schema.setConversationRollout(db, {
        workspaceId: fixture.workspaceId,
        agentId: fixture.agentId,
        rollout: "off",
        by: { userId: fixture.ownerId },
      }),
    ).toEqual({
      outcome: "changed",
      before: "shadow",
      after: "off",
      bufferedDropped: 1,
      cancelledTurns: 0,
      reportModesKept: 0,
      untoldThreads: 0,
    });
    expect(await heldTs(fixture)).toEqual([]);
    await deliver(fixture, message("100.000200"));
    await drain(handler().handle);
    expect(await heldTs(fixture)).toEqual([]);
    expect(
      await batches.closeNext({ now: new Date(Date.now() + 120_000) }),
    ).toBeNull();
    expect(
      (await summaries.read(place))?.lines.map((line) => line.text),
    ).toEqual(["asked for the next step"]);
    expect(
      (
        await db
          .select({ state: schema.judgmentBatches.state })
          .from(schema.judgmentBatches)
          .where(eq(schema.judgmentBatches.agentId, fixture.agentId))
      ).map((row) => row.state),
    ).toEqual(["judged"]);
  });

  test("the pass keeps overheard posts past their time, counts those it removed unheard, and a dry run removes nothing", async () => {
    const fixture = await agentInSlack("main", { rollout: "on" });
    await deliver(fixture, message("100.000100"));
    await deliver(fixture, message("100.000200"));
    await drain(handler().handle);
    const later = new Date(Date.now() + 11 * 60_000);
    const removed = (unlistened: number) => ({
      expired: 0,
      unjudged: 0,
      unlistened,
      diskDropped: 0,
      diskRead: true,
      batches: 0,
    });
    expect(await purge(later)).toEqual(removed(0));
    expect(await heldTs(fixture)).toHaveLength(2);
    await db
      .update(surfaceBindings)
      .set({ listen: "mention" })
      .where(eq(surfaceBindings.agentId, fixture.agentId));
    expect(
      await schema.purgeJudgmentBuffer(db, {
        limit: 100,
        dryRun: true,
        now: later,
      }),
    ).toEqual(removed(2));
    expect(await heldTs(fixture)).toHaveLength(2);
    expect(await purge(later)).toEqual(removed(2));
    expect(await heldTs(fixture)).toEqual([]);
  });

  test("a delete mark of a held post outlives the unknown-mark purge while it is held, and goes once the post does", async () => {
    const fixture = await agentInSlack("main", { rollout: "on" });
    await deliver(fixture, message("100.000100"));
    await drain(handler().handle);
    const marks = schema.createPostgresSlackSourceMarkStore(db);
    await marks.markEdited(mark(fixture, "100.000100"), "edited text");
    const purgeMarks = () =>
      schema.purgeUnknownSlackSourceMarks(db, {
        limit: 100,
        dryRun: false,
        retentionMs: 0,
      });
    expect(await purgeMarks()).toEqual({ deleted: 0, edited: 0 });
    // Unheard, the post goes.
    await db
      .update(surfaceBindings)
      .set({ listen: "mention" })
      .where(eq(surfaceBindings.agentId, fixture.agentId));
    expect((await purge()).unlistened).toBe(1);
    expect(await purgeMarks()).toEqual({ deleted: 0, edited: 1 });
  });
});

// Slack Connect and guests (a1/S7): a channel another organization shares,
// and a guest's post, are never held, whatever the channel listens to. The
// mention path stays as it was.
describe.each(ENGINES)(
  "Slack Connect and guests in the judgment buffer on %s",
  (engine) => {
    useDatabase(engine);
    const GUEST = "U0GUEST";
    beforeEach(() => {
      slack.channels.delete(CHANNEL);
      slack.users.delete(GUEST);
      slack.failures.delete("conversations.info");
    });

    const heldTs = async (fixture: Fixture) =>
      (
        await db
          .select({
            ts: schema.conversationInputs.slackTs,
            expiresAt: schema.conversationInputs.bufferExpiresAt,
          })
          .from(schema.conversationInputs)
          .where(eq(schema.conversationInputs.agentId, fixture.agentId))
          .orderBy(asc(schema.conversationInputs.slackTs))
      )
        .filter((row) => row.expiresAt !== null)
        .map((row) => row.ts);
    const sharedColumn = async (fixture: Fixture) =>
      (
        await db
          .select({ shared: surfaceBindings.externalShared })
          .from(surfaceBindings)
          .where(eq(surfaceBindings.agentId, fixture.agentId))
      ).map((row) => row.shared);
    function logged() {
      const lines: { message: string; fields: Record<string, unknown> }[] = [];
      const log = createLogger({
        sinks: [
          {
            write({ fields, message }) {
              lines.push({ fields: { ...fields }, message });
            },
          },
        ],
      });
      const notHeld = () =>
        lines
          .filter(
            (line) =>
              line.message === "Slack message not held for the judgment",
          )
          .map((line) => line.fields);
      return { log, lines, notHeld };
    }
    const shareEvent = (type: "channel_shared" | "channel_unshared") => ({
      type,
      channel: CHANNEL,
      ...(type === "channel_shared"
        ? { connected_team_id: "T0PARTNER" }
        : { previously_connected_team_id: "T0PARTNER", is_ext_shared: false }),
      event_ts: lifecycleTs(1),
    });

    test("a channel another organization shares holds no unmentioned post, its own members' included, and logs why without the text", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      slack.channels.set(CHANNEL, { isExtShared: true });
      const { log, lines, notHeld } = logged();
      await deliver(fixture, message("100.000100"));
      await drain(handler(undefined, log).handle);
      expect(await heldTs(fixture)).toEqual([]);
      expect(notHeld()).toEqual([
        expect.objectContaining({ reason: "external_shared_channel" }),
      ]);
      expect(JSON.stringify(lines)).not.toContain("and the next step");
      expect(await sharedColumn(fixture)).toEqual([true]);
      expect(await sessionsOf(fixture)).toEqual([]);
    });

    test("a channel shared only among one Enterprise's own workspaces is held as before", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      slack.channels.set(CHANNEL, { isExtShared: false, isOrgShared: true });
      await deliver(fixture, message("100.000100"));
      await drain(handler().handle);
      expect(await heldTs(fixture)).toEqual(["100.000100"]);
      expect(await sharedColumn(fixture)).toEqual([false]);
    });

    test("a guest's post is not held, even with guests allowed to ask; a member's beside it is", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await db
        .update(workspaces)
        .set({ settings: { slack_guest_enabled: true } })
        .where(eq(workspaces.id, fixture.workspaceId));
      slack.users.set(GUEST, { isRestricted: true });
      const { log, notHeld } = logged();
      await deliver(fixture, message("100.000100", { user: GUEST }));
      await deliver(fixture, message("100.000200"));
      await withGuestUseOpen(() => drain(handler(undefined, log).handle));
      expect(await heldTs(fixture)).toEqual(["100.000200"]);
      expect(notHeld()).toEqual([
        expect.objectContaining({ reason: "guest_author" }),
      ]);
    });

    /**
     * An agent its shadow day turned on, as a new agent's day ends on an
     * install a conversation runtime has asked a turn on.
     */
    async function onByItsDay() {
      await db.execute(sql`
        INSERT INTO conversation_runtime_reports (id, turns_at_once, reported_at)
        VALUES (true, 1, now())
        ON CONFLICT (id) DO NOTHING`);
      // And one is there when the pass looks.
      await db.execute(sql`
        INSERT INTO conversation_runtime_tokens (id, seat, token_hash, origin,
          reported_at)
        VALUES (gen_random_uuid(), 'shadow-day', sha256('shadow-day'), 'env',
          '2030-01-01')
        ON CONFLICT DO NOTHING`);
      const fixture = await agentInSlack("main", { rollout: "shadow" });
      await db
        .update(agents)
        .set({
          conversationShadowAwaitsInvite: false,
          conversationShadowSince: new Date("2026-12-01T00:00:00.000Z"),
        })
        .where(eq(agents.id, fixture.agentId));
      await endShadowDays(db, new Date("2026-12-02T00:00:00.000Z"), 1_000);
      const [agent] = await db
        .select({ rollout: agents.conversationRollout })
        .from(agents)
        .where(eq(agents.id, fixture.agentId));
      expect(agent?.rollout).toBe("on");
      return fixture;
    }

    test("a new agent holds no unmentioned post until its first day begins, and holds them through the day", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      const day = (awaitsInvite: boolean, since: Date | null) =>
        db
          .update(agents)
          .set({
            conversationShadowAwaitsInvite: awaitsInvite,
            conversationShadowSince: since,
          })
          .where(eq(agents.id, fixture.agentId));
      await day(true, null);
      await deliver(fixture, message("100.000100"));
      await drain(handler().handle);
      expect(await heldTs(fixture)).toEqual([]);
      await day(false, new Date());
      await deliver(fixture, message("100.000200"));
      await drain(handler().handle);
      expect(await heldTs(fixture)).toEqual(["100.000200"]);
    });

    test("an agent its shadow day turned on still holds no unmentioned post of a channel another organization shares", async () => {
      const fixture = await onByItsDay();
      slack.channels.set(CHANNEL, { isExtShared: true });
      const { log, notHeld } = logged();
      await deliver(fixture, message("100.000100"));
      await drain(handler(undefined, log).handle);
      expect(await heldTs(fixture)).toEqual([]);
      expect(notHeld()).toEqual([
        expect.objectContaining({ reason: "external_shared_channel" }),
      ]);
    });

    test("an agent its shadow day turned on still holds no guest's post; a member's beside it is", async () => {
      const fixture = await onByItsDay();
      slack.users.set(GUEST, { isRestricted: true });
      const { log, notHeld } = logged();
      await deliver(fixture, message("100.000100", { user: GUEST }));
      await deliver(fixture, message("100.000200"));
      await drain(handler(undefined, log).handle);
      expect(await heldTs(fixture)).toEqual(["100.000200"]);
      expect(notHeld()).toEqual([
        expect.objectContaining({ reason: "guest_author" }),
      ]);
    });

    test("channel_shared removes what was held before it, and nothing is held after", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, message("100.000100"));
      await drain(handler().handle);
      expect(await heldTs(fixture)).toEqual(["100.000100"]);
      slack.channels.set(CHANNEL, { isExtShared: true });
      await deliver(fixture, shareEvent("channel_shared"), { thread: false });
      await drain(handler().handle);
      expect(await heldTs(fixture)).toEqual([]);
      expect(await sharedColumn(fixture)).toEqual([true]);
      await deliver(fixture, message("100.000200"));
      await drain(handler().handle);
      expect(await heldTs(fixture)).toEqual([]);
    });

    test("channel_shared that Slack cannot confirm still removes what was held", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, message("100.000100"));
      await drain(handler().handle);
      slack.failures.set("conversations.info", "internal_error");
      await deliver(fixture, shareEvent("channel_shared"), { thread: false });
      await drain(handler().handle);
      expect(await heldTs(fixture)).toEqual([]);
      expect(await sharedColumn(fixture)).toEqual([true]);
    });

    test("a post that finds the channel shared, with no event, removes what was held before it", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, message("100.000100"));
      await drain(handler().handle);
      slack.channels.set(CHANNEL, { isExtShared: true });
      await deliver(fixture, message("100.000200"));
      await drain(handler().handle);
      expect(await heldTs(fixture)).toEqual([]);
    });

    test("after channel_unshared a channel listening free is held again", async () => {
      const fixture = await agentInSlack("main", {
        rollout: "on",
        listen: "free",
      });
      slack.channels.set(CHANNEL, { isExtShared: true });
      await deliver(fixture, message("100.000100"));
      await drain(handler().handle);
      slack.channels.set(CHANNEL, { isExtShared: false });
      await deliver(fixture, shareEvent("channel_unshared"), { thread: false });
      await drain(handler().handle);
      expect(await sharedColumn(fixture)).toEqual([false]);
      await deliver(fixture, message("100.000200"));
      await drain(handler().handle);
      expect(await heldTs(fixture)).toEqual(["100.000200"]);
    });

    test("when Slack cannot say whether the channel is shared, nothing is held", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      slack.failures.set("conversations.info", "internal_error");
      const { log, notHeld } = logged();
      await deliver(fixture, message("100.000100"));
      await drain(handler(undefined, log).handle);
      expect(await heldTs(fixture)).toEqual([]);
      expect(notHeld()).toEqual([
        expect.objectContaining({ reason: "audience_unconfirmed" }),
      ]);
    });

    test("in a shared channel a mention is a conversation turn, and nothing is held", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      slack.channels.set(CHANNEL, { isExtShared: true });
      await deliver(fixture, mention("100.000100"));
      await deliver(
        fixture,
        message("100.000200", { thread_ts: "100.000100" }),
      );
      await drain(handler().handle);
      expect(await sessionsOf(fixture)).toEqual([]);
      const conversationTurns = await db
        .select({ id: schema.conversationTurns.id })
        .from(schema.conversationTurns)
        .where(eq(schema.conversationTurns.agentId, fixture.agentId));
      expect(conversationTurns).toHaveLength(1);
      expect(await heldTs(fixture)).toEqual([]);
    });

    const toldAlone = () =>
      db
        .select({
          kind: schema.slackOutbox.kind,
          to: schema.slackOutbox.slackUserId,
          channelId: schema.slackOutbox.channelId,
          threadTs: schema.slackOutbox.threadTs,
          text: sql<string>`${schema.slackOutbox.body}->>'text'`,
        })
        .from(schema.slackOutbox)
        .where(eq(schema.slackOutbox.slackUserId, PERSON));
    const taskShared = (threadTs: string) => ({
      kind: "notice" as const,
      to: PERSON,
      channelId: CHANNEL,
      threadTs,
      text: SLACK_NOTICE_MESSAGES.en.taskChannelShared,
    });

    test.each([
      ["shared", { isExtShared: true }],
      ["invited to be shared", { isPendingExtShared: true }],
    ])(
      "a task open when its channel is %s takes no reply from there, that which found it so included, and who asked for it is told once, alone",
      async (_, sharing) => {
        const fixture = await agentInSlack();
        await deliver(fixture, mention("100.000100"));
        await drain(handler().handle);
        expect(await toldAlone()).toEqual([]);
        // Shared, no longer, and shared again.
        const steps = [sharing, sharing, {}, sharing];
        for (const [step, now] of steps.entries()) {
          slack.channels.set(CHANNEL, now);
          const ts = `100.00020${step}`;
          await deliver(fixture, message(ts, { thread_ts: "100.000100" }));
          await drain(handler().handle);
        }
        const [session, ...others] = await sessionsOf(fixture);
        expect(others).toEqual([]);
        expect(await turnsOf(session?.id)).toHaveLength(1);
        expect(await toldAlone()).toEqual([taskShared("100.000100")]);
      },
    );

    // The line of a proposal started in a shared channel asks for a mention.
    test.each([
      ["begun there goes into it", { begunShared: true, task: 2, own: 0 }],
      [
        "begun before the share is a conversation of its own",
        { begunShared: false, task: 1, own: 1 },
      ],
    ])(
      "with the rollout on, a mention in a shared channel's thread of a task %s",
      async (_, { begunShared, task, own }) => {
        const fixture = await agentInSlack();
        if (begunShared) slack.channels.set(CHANNEL, { isExtShared: true });
        await deliver(fixture, mention("100.000100"));
        await drain(handler().handle);
        await db
          .update(agents)
          .set({ conversationRollout: "on" })
          .where(eq(agents.id, fixture.agentId));
        slack.channels.set(CHANNEL, { isExtShared: true });
        await deliver(
          fixture,
          mention("100.000200", { thread_ts: "100.000100" }),
        );
        const { handle, notices } = handler();
        await drain(handle);
        expect(notices).toEqual([]);
        const [session, ...others] = await sessionsOf(fixture);
        expect(others).toEqual([]);
        expect(await turnsOf(session?.id)).toHaveLength(task);
        expect(
          await db
            .select({ id: schema.conversationTurns.id })
            .from(schema.conversationTurns)
            .where(eq(schema.conversationTurns.agentId, fixture.agentId)),
        ).toHaveLength(own);
      },
    );

    test("no one is told of a task that ended or left its thread before the share, or began after it, nor while Slack does not say", async () => {
      const fixture = await agentInSlack();
      await deliver(fixture, mention("100.000100"));
      await deliver(fixture, mention("150.000100"));
      await deliver(fixture, mention("200.000100"));
      await drain(handler().handle);
      const ended = (await links()).find((l) => l.threadId === "100.000100");
      await db
        .update(sessions)
        .set({ admissionState: "closed", status: "stopped" })
        .where(eq(sessions.id, ended?.sessionId ?? ""));
      await db
        .update(schema.sessionLinks)
        .set({ closedAt: new Date(), closedReason: "completed" })
        .where(eq(schema.sessionLinks.threadId, "150.000100"));
      slack.failures.set("conversations.info", "internal_error");
      await deliver(
        fixture,
        message("200.000200", { thread_ts: "200.000100" }),
      );
      await drain(handler().handle);
      expect(await toldAlone()).toEqual([]);
      slack.failures.delete("conversations.info");
      slack.channels.set(CHANNEL, { isExtShared: true });
      await deliver(fixture, mention("300.000100"));
      await drain(handler().handle);
      expect(await sessionsOf(fixture)).toHaveLength(4);
      await deliver(
        fixture,
        message("300.000200", { thread_ts: "300.000100" }),
      );
      await drain(handler().handle);
      expect(await toldAlone()).toEqual([taskShared("200.000100")]);
    });

    test("with one cache across passes, a channel shared with no event is caught on the next post and its held posts go", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      const cache = createSlackAudienceCache();
      await deliver(fixture, message("100.000100"));
      await drain(handler(undefined, logger, cache).handle);
      expect(await heldTs(fixture)).toEqual(["100.000100"]);
      slack.channels.set(CHANNEL, { isExtShared: true });
      await deliver(fixture, message("100.000200"));
      await drain(handler(undefined, logger, cache).handle);
      expect(await heldTs(fixture)).toEqual([]);
      expect(await sharedColumn(fixture)).toEqual([true]);
    });

    test("a guest's mention, in a channel, a member's thread or a DM, is refused to them alone whatever the workspace stored; a member asking in the same channel is served", async () => {
      const fixture = await agentInSlack();
      await db
        .update(workspaces)
        .set({ settings: { slack_guest_enabled: true } })
        .where(eq(workspaces.id, fixture.workspaceId));
      slack.users.set(GUEST, { isRestricted: true });
      const { handle, notices } = handler();
      await deliver(fixture, mention("100.000100"));
      await drain(handle);
      expect(notices).toEqual([]);
      const served = await sessionsOf(fixture);
      expect(served).toHaveLength(1);

      const user = GUEST;
      await deliver(fixture, mention("100.000200", { user }));
      await deliver(
        fixture,
        mention("100.000300", { user, thread_ts: "100.000100" }),
      );
      await deliver(
        fixture,
        message("100.000400", { user, channel: "D0GUEST", channel_type: "im" }),
      );
      await drain(handle);
      expect(await sessionsOf(fixture)).toEqual(served);
      expect(
        notices.map(({ reason, slackUserId }) => ({ reason, slackUserId })),
      ).toEqual(
        Array(3).fill({ reason: "guest_disabled", slackUserId: GUEST }),
      );
    });

    test("an older answer about sharing does not undo a newer one; at the same instant a share wins", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      const bindings = createPostgresSurfaceBindingStore(db);
      const record = (shared: boolean, at: number) =>
        bindings.recordExternalShared(
          fixture.agentId,
          CHANNEL,
          shared,
          new Date(at),
        );
      // Each answers with what the binding holds after it.
      expect(await record(true, 2000)).toBe("external");
      expect(await record(false, 1000)).toBe("external");
      expect(await record(false, 2000)).toBe("external");
      expect(await sharedColumn(fixture)).toEqual([true]);
      expect(await record(false, 2001)).toBe("internal");
      expect(await sharedColumn(fixture)).toEqual([false]);
      expect(await record(true, 2001)).toBe("external");
      expect(await sharedColumn(fixture)).toEqual([true]);
    });

    const bindingService = () => {
      const store = createPostgresSurfaceBindingStore(db);
      return createSurfaceBindingService({
        authorization: createAuthorizationPolicy({
          identity: createDatabaseIdentityReader(db),
        }),
        store,
        channels: {
          kindOf: async () => "public_channel",
          ...createSlackChannelSharingReader({
            apps: createPostgresSlackAppStore(db, key),
            secrets: schema.createPostgresSecretStore(db, key),
            slack: createSlackBotApi({ apiUrl: slack.url }),
            bindings: store,
          }),
        },
        guests: { guestsIn: async () => "absent" },
      });
    };

    test("saving a shared channel to listen free is refused by name and drops what was held; mention and off are saved", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, message("100.000100"));
      await drain(handler().handle);
      expect(await heldTs(fixture)).toEqual(["100.000100"]);
      slack.channels.set(CHANNEL, { isExtShared: true });
      const service = bindingService();
      const put = async (listen: "free" | "mention" | "off") => {
        const { items } = await service.listSlackBindings(
          fixture.owner,
          fixture.agentId,
        );
        const read = items.find((one) => one.external_surface_id === CHANNEL);
        return service.putSlackBinding(fixture.owner, fixture.agentId, {
          channel_id: CHANNEL,
          mode: "on",
          listen,
          home: false,
          ...(read && { expected_revision: read.revision }),
        });
      };
      const refused = await put("free").catch((error: unknown) => error);
      expect(refused).toMatchObject({
        code: "BAD_REQUEST",
        details: { reason_code: "external_shared_channel" },
      });
      expect(await heldTs(fixture)).toEqual([]);
      expect(await sharedColumn(fixture)).toEqual([true]);
      expect((await put("mention")).slack_binding.listen).toBe("mention");
      expect((await put("off")).slack_binding.listen).toBe("off");
      slack.channels.set(CHANNEL, { isExtShared: false });
      expect((await put("free")).slack_binding.listen).toBe("free");
    });

    test("a new binding on a shared channel that names no listen listens to mentions", async () => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      const OTHER = "C0SHARED";
      slack.channels.set(OTHER, { isExtShared: true });
      try {
        const saved = await bindingService().putSlackBinding(
          fixture.owner,
          fixture.agentId,
          { channel_id: OTHER, mode: "on", home: false },
        );
        expect(saved.slack_binding.listen).toBe("mention");
      } finally {
        slack.channels.delete(OTHER);
      }
    });
  },
);

describe.each(ENGINES)("Slack bot mentions on %s", (engine) => {
  useDatabase(engine);
  beforeEach(() => {
    slack.users.clear();
    slack.users.set(REVIEW_BOT, { isBot: true, name: "code-review" });
  });

  test("an allowed bot's mention opens a session that names the bot and no person", async () => {
    const fixture = await agentInSlack();
    await allowBots(fixture, [REVIEW_BOT]);
    const { handle, notices } = handler();
    await deliver(fixture, botMention("100.000100"));
    expect(await drain(handle)).toMatchObject({ processed: 1 });

    const [session, ...others] = await sessionsOf(fixture);
    expect(others).toEqual([]);
    expect(session).toMatchObject({
      createdByUserId: null,
      createdByApiKeyId: null,
      channel: "slack",
      requesterKind: "slack_bot",
      requesterId: REVIEW_BOT,
    });
    expect(await turnsOf(session?.id)).toEqual([
      { sequence: 1, message: "review this", actorId: null },
    ]);
    const [turn] = await db
      .select({
        kind: turns.requesterKind,
        id: turns.requesterId,
        auth: turns.requesterAuth,
      })
      .from(turns);
    expect(await inputsOf(fixture)).toMatchObject([
      { seq: 1, requesterKind: "slack_bot", requesterId: REVIEW_BOT },
    ]);

    const [installation] = await db.select().from(slackInstallations);
    expect(turn).toEqual({
      kind: "slack_bot",
      id: REVIEW_BOT,
      auth: {
        method: "slack_bot",
        installation_id: installation?.id,
        agent_id: fixture.agentId,
      },
    });
    const [link] = await links();
    expect(link).toMatchObject({ sessionId: session?.id, createdBy: null });
    // No person behind the turn; the channel is still the session's parent.
    const [parent] = await db.select().from(schema.conversations);
    expect(parent).toMatchObject({ kind: "channel", channelId: CHANNEL });
    expect(session?.parentConversationId).toBe(parent?.id ?? "");
    expect(notices).toEqual([]);
    // The built-in GitHub tools judge a call by the session's creator, and
    // this one has none: they stay closed to it, as no person stands behind
    // a bot's turn.
    const github = await createPostgresGitHubMcpStore(db).sessionState(
      session?.id ?? "",
      "attempt-no-turn-runs",
    );
    expect(github === null).toBe(false);
    expect(github?.actor).toBeNull();
  });

  test("a bot not allowed, a deleted bot, one in a DM and an unmentioned bot reply start nothing", async () => {
    const fixture = await agentInSlack();
    const { handle } = handler();
    // Allowed by no one yet.
    await deliver(fixture, botMention("100.000100"));
    expect(await drain(handle)).toMatchObject({ processed: 1 });
    expect(await sessionsOf(fixture)).toEqual([]);

    await allowBots(fixture, [REVIEW_BOT, "U0GONE"]);
    slack.users.set("U0GONE", { isBot: true, deleted: true });
    // A person on the list is still no bot.
    slack.users.set("U0PERSONBOT", {});
    await allowBots(fixture, [REVIEW_BOT, "U0GONE", "U0PERSONBOT"]);
    await deliver(fixture, botMention("100.000200", { user: "U0GONE" }));
    await deliver(fixture, botMention("100.000300", { user: "U0PERSONBOT" }));
    await deliver(
      fixture,
      botMention("100.000400", { channel: "D0DM", channel_type: "im" }),
    );
    await deliver(
      fixture,
      message("100.000500", {
        user: REVIEW_BOT,
        bot_id: "B0REVIEW",
        thread_ts: "100.000100",
      }),
    );
    expect(await drain(handle)).toMatchObject({ processed: 4 });
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(await links()).toEqual([]);
  });

  test("the bot taken off the list after its mention was queued runs no turn", async () => {
    const fixture = await agentInSlack();
    await allowBots(fixture, [REVIEW_BOT]);
    await deliver(fixture, botMention("100.000100"));
    await allowBots(fixture, []);
    expect(await drain(handler().handle)).toMatchObject({ processed: 1 });
    expect(await sessionsOf(fixture)).toEqual([]);
  });

  test("an allowed bot that turns out to be another Werft agent's runs no turn", async () => {
    const fixture = await agentInSlack();
    await allowBots(fixture, [REVIEW_BOT]);
    await deliver(fixture, botMention("100.000100"));
    // Another agent's app of this install, made after the mention was
    // queued, is that bot.
    await registerSlackInstallation(db, {
      appId: "A0REVIEW",
      teamId: TEAM,
      workspaceId: fixture.workspaceId,
    });
    await verifySlackInstallation(db, {
      appId: "A0REVIEW",
      teamId: TEAM,
      botUserId: REVIEW_BOT,
    });
    const { handle, notices } = handler();
    expect(await drain(handle)).toMatchObject({ processed: 1 });
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(await links()).toEqual([]);
    expect(notices).toEqual([]);
  });

  test("bot turns in a row past six all become turns, with no stop line", async () => {
    const fixture = await agentInSlack();
    await allowBots(fixture, [REVIEW_BOT]);
    const { handle, threadNotices } = handler();
    const inThread = (ts: string) =>
      botMention(ts, { thread_ts: "100.000100" });
    await deliver(fixture, mention("100.000100"));
    for (let n = 2; n <= 7; n += 1) {
      await deliver(fixture, inThread(`100.00010${n}`));
    }
    // The same post again, as the message event beside the mention: one turn.
    await deliver(
      fixture,
      message("100.000102", {
        user: REVIEW_BOT,
        bot_id: "B0REVIEW",
        thread_ts: "100.000100",
        text: `<@${BOT_USER}> review this`,
      }),
    );
    expect(await drain(handle)).toMatchObject({ processed: 8 });
    const [session] = await sessionsOf(fixture);
    const counted = await turnsOf(session?.id);
    expect(counted.map((turn) => turn.actorId)).toEqual([
      fixture.ownerId,
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
    expect(threadNotices).toEqual([]);

    // A day later, still with no person writing: the next is a turn too.
    await deliver(fixture, inThread("186500.000100"));
    expect(await drain(handle)).toMatchObject({ processed: 1 });
    expect(await turnsOf(session?.id)).toHaveLength(8);
    expect(threadNotices).toEqual([]);
  });

  test("two agents in one channel each take the bot's mention as their own input", async () => {
    const first = await agentInSlack();
    const second = await agentInSlack("main", {
      appId: OTHER_APP_ID,
      linkPerson: false,
    });
    for (const fixture of [first, second])
      await allowBots(fixture, [REVIEW_BOT]);
    const { handle } = handler();
    await deliver(first, botMention("100.000100"));
    await deliver(second, botMention("100.000100"));
    expect(await drain(handle)).toMatchObject({ processed: 2 });
    for (const fixture of [first, second]) {
      expect(
        (await inputsOf(fixture)).map((input) => [input.seq, input.ts]),
      ).toEqual([[1, "100.000100"]]);
    }
    const topics = await db
      .select({ agentId: schema.conversationTopics.agentId })
      .from(schema.conversationTopics);
    expect(topics.map((topic) => topic.agentId).sort()).toEqual(
      [first.agentId, second.agentId].sort(),
    );
  });

  test("a person's /me line in the thread takes no turn", async () => {
    const fixture = await agentInSlack();
    await allowBots(fixture, [REVIEW_BOT]);
    const { handle, threadNotices } = handler();
    const root = "200.000100";
    await deliver(
      fixture,
      message("200.000106", {
        subtype: "me_message",
        thread_ts: root,
        text: "here",
      }),
    );
    await deliver(fixture, botMention("200.000107", { thread_ts: root }));
    expect(await drain(handle)).toMatchObject({ processed: 2 });
    expect(threadNotices).toEqual([]);
    const [opened, ...others] = await sessionsOf(fixture);
    expect(others).toEqual([]);
    // Only the bot's mention became a turn.
    expect(await turnsOf(opened?.id)).toEqual([
      { sequence: 1, message: "review this", actorId: null },
    ]);
  });
});

describe.each(ENGINES)("Slack bot talk that repeats on %s", (engine) => {
  useDatabase(engine);
  beforeEach(() => {
    slack.users.clear();
    slack.users.set(REVIEW_BOT, { isBot: true, name: "code-review" });
  });

  /** Ends the session's open turns, each with the same answer and no tool. */
  const answerAll = (sessionId: string | undefined) =>
    db.execute(sql`
      WITH ended AS (
        UPDATE turns SET status = 'completed', ended_at = clock_timestamp()
        WHERE session_id = ${sessionId ?? ""}::uuid AND ended_at IS NULL
        RETURNING id)
      INSERT INTO events (session_id, type, payload, turn_id)
      SELECT ${sessionId ?? ""}::uuid, 'assistant',
        '{"type": "assistant", "text": "you are welcome"}'::jsonb, id
      FROM ended`);

  test("the same bot talk three times stops the next bot mention with one Werft line; a person's post lets the bot go on", async () => {
    const fixture = await agentInSlack();
    await allowBots(fixture, [REVIEW_BOT]);
    const { handle, threadNotices } = handler();
    const inThread = (ts: string) =>
      botMention(ts, { thread_ts: "100.000100" });
    await deliver(fixture, mention("100.000100"));
    await drain(handle);
    const [session] = await sessionsOf(fixture);
    await answerAll(session?.id);
    for (const ts of ["100.000201", "100.000202", "100.000203"]) {
      await deliver(fixture, inThread(ts));
      expect(await drain(handle)).toMatchObject({ processed: 1 });
      await answerAll(session?.id);
    }
    expect(await turnsOf(session?.id)).toHaveLength(4);
    expect(threadNotices).toEqual([]);

    await deliver(fixture, inThread("100.000204"));
    await deliver(fixture, inThread("100.000205"));
    expect(await drain(handle)).toMatchObject({ processed: 2 });
    expect(await turnsOf(session?.id)).toHaveLength(4);
    expect(threadNotices).toHaveLength(1);
    expect(threadNotices[0]).toMatchObject({
      channelId: CHANNEL,
      threadTs: "100.000100",
      sessionId: session?.id,
      notice: { message: "botTalkWaitsForPerson" },
    });

    await deliver(
      fixture,
      message("100.000300", { thread_ts: "100.000100", text: "go on" }),
    );
    await drain(handle);
    await answerAll(session?.id);
    const before = (await turnsOf(session?.id)).length;
    await deliver(fixture, inThread("100.000301"));
    expect(await drain(handle)).toMatchObject({ processed: 1 });
    const after = await turnsOf(session?.id);
    expect(after).toHaveLength(before + 1);
    expect(after.at(-1)).toMatchObject({
      message: "review this",
      actorId: null,
    });
    expect(threadNotices).toHaveLength(1);
  });

  test("a person's mention takes its turn on the same talk a bot's mention waits on, with no line", async () => {
    const fixture = await agentInSlack();
    await allowBots(fixture, [REVIEW_BOT]);
    const { handle, threadNotices } = handler();
    await deliver(fixture, mention("100.000100"));
    await drain(handle);
    const [session] = await sessionsOf(fixture);
    await answerAll(session?.id);
    for (const ts of ["100.000201", "100.000202", "100.000203"]) {
      await deliver(fixture, botMention(ts, { thread_ts: "100.000100" }));
      await drain(handle);
      await answerAll(session?.id);
    }
    await deliver(
      fixture,
      botMention("100.000204", { thread_ts: "100.000100" }),
    );
    await drain(handle);
    expect(await turnsOf(session?.id)).toHaveLength(4);
    expect(threadNotices).toHaveLength(1);

    await deliver(fixture, mention("100.000205", { thread_ts: "100.000100" }));
    expect(await drain(handle)).toMatchObject({ processed: 1 });
    const turns = await turnsOf(session?.id);
    expect(turns).toHaveLength(5);
    expect(turns.at(-1)?.message).toBe("summarize the thread");
    expect(threadNotices).toHaveLength(1);
  });

  test("a person's mention received before the bot turns and handled after them still takes its turn, with no line", async () => {
    const fixture = await agentInSlack();
    await allowBots(fixture, [REVIEW_BOT]);
    const { handle, threadNotices } = handler();
    await deliver(fixture, mention("100.000100"));
    await drain(handle);
    const [session] = await sessionsOf(fixture);
    await answerAll(session?.id);
    for (const ts of ["100.000201", "100.000202", "100.000203"]) {
      await deliver(fixture, botMention(ts, { thread_ts: "100.000100" }));
      await drain(handle);
      await answerAll(session?.id);
    }
    expect(await turnsOf(session?.id)).toHaveLength(4);

    // The talk counts a person's post from when it was received, so a mention
    // handled late (a failed first try, an expired lease) is older than the
    // bot turns that ended meanwhile.
    await deliver(fixture, mention("100.000205", { thread_ts: "100.000100" }));
    await db.execute(sql`
      UPDATE slack_inbound_events SET received_at = (
        SELECT min(created_at) - interval '1 second' FROM turns
        WHERE session_id = ${session?.id ?? ""}::uuid
          AND requester_kind = 'slack_bot')
      WHERE payload->'event'->>'ts' = '100.000205'`);
    expect(await drain(handle)).toMatchObject({ processed: 1 });
    const turns = await turnsOf(session?.id);
    expect(turns).toHaveLength(5);
    expect(turns.at(-1)?.message).toBe("summarize the thread");
    expect(threadNotices).toEqual([]);
  });

  describe("the bot mentions that waited", () => {
    afterEach(() => slack.threads.clear());
    const THREAD = "100.000100";
    const ROOT = {
      ts: THREAD,
      user: PERSON,
      text: `<@${BOT_USER}> summarize the thread`,
    };
    const inThread = (ts: string) => botMention(ts, { thread_ts: THREAD });
    /** The review bot's mention of the agent as Slack gives it back. */
    const posted = (ts: string) => ({
      ts,
      user: REVIEW_BOT,
      botId: "B0REVIEW",
      text: `<@${BOT_USER}> review this`,
    });
    const asHeld = (ts: string) => ({
      ts,
      body: `<@${BOT_USER}> review this`,
      slackUserId: REVIEW_BOT,
    });
    /** Every bot talk line's mark, as its outbox row keeps it. */
    const marks = async () =>
      (
        await db
          .select({ body: schema.slackOutbox.body })
          .from(schema.slackOutbox)
          .where(sql`${schema.slackOutbox.body}->>'held_kind' = 'bot_talk'`)
      ).map(({ body }) => ({
        from: body.held_from_ts,
        turns: body.held_turns,
        text: body.text,
      }));
    /**
     * A thread whose bot talk went the same way three times, its lines in
     * the outbox as in the role, and the two bot mentions that then waited.
     */
    async function waitedTwice() {
      const fixture = await agentInSlack();
      await allowBots(fixture, [REVIEW_BOT]);
      const { handle } = handler(
        undefined,
        logger,
        undefined,
        LIMITS,
        undefined,
        createOutboxSlackNoticeSink(schema.createPostgresSlackOutboxStore(db)),
      );
      await deliver(fixture, mention(THREAD));
      await drain(handle);
      const [session] = await sessionsOf(fixture);
      if (session === undefined) throw new Error("the mention opened none");
      await answerAll(session.id);
      for (const ts of ["100.000201", "100.000202", "100.000203"]) {
        await deliver(fixture, inThread(ts));
        await drain(handle);
        await answerAll(session.id);
      }
      await deliver(fixture, inThread("100.000204"));
      await deliver(fixture, inThread("100.000205"));
      expect(await drain(handle)).toMatchObject({ processed: 2 });
      expect(await turnsOf(session.id)).toHaveLength(4);
      return { fixture, handle, sessionId: session.id };
    }

    test("two bot mentions that waited ride the person's next turn as reference lines, and the turn after has none", async () => {
      const { fixture, handle, sessionId } = await waitedTwice();
      slack.threads.set(`${CHANNEL}/${THREAD}`, [
        ROOT,
        posted("100.000204"),
        posted("100.000205"),
        { ts: "100.000300", user: PERSON, text: `<@${BOT_USER}> go on` },
      ]);
      await deliver(fixture, mention("100.000300", { thread_ts: THREAD }));
      expect(await drain(handle)).toMatchObject({ processed: 1 });
      const carried = withHeldReplies(
        "summarize the thread",
        [asHeld("100.000204"), asHeld("100.000205")],
        { more: false },
      );
      expect(carried.kept).toBe(2);
      expect(carried.text).not.toContain(BOT_TALK_HELD_MORE_LINE);
      expect((await turnsOf(sessionId)).at(-1)?.message).toBe(carried.text);

      await answerAll(sessionId);
      await deliver(fixture, mention("100.000400", { thread_ts: THREAD }));
      expect(await drain(handle)).toMatchObject({ processed: 1 });
      expect((await turnsOf(sessionId)).at(-1)?.message).toBe(
        "summarize the thread",
      );
    });

    test("the bot mentions that wait leave their mark on the line until a person's turn, 31 minutes on too", async () => {
      const { fixture, handle, sessionId } = await waitedTwice();
      const line = SLACK_NOTICE_MESSAGES.en.botTalkWaitsForPerson;
      expect(await marks()).toEqual([
        { from: "100.000204", turns: 4, text: line },
      ]);
      const earlier = (table: string, column: string) =>
        db.execute(
          sql.raw(
            `UPDATE ${table} SET ${column} = ${column} - interval '31 minutes'`,
          ),
        );
      await earlier("turns", "created_at");
      await earlier("turns", "ended_at");
      await earlier("slack_inbound_events", "received_at");
      await earlier("slack_outbox", "created_at");
      await deliver(fixture, inThread("100.000206"));
      expect(await drain(handle)).toMatchObject({ processed: 1 });
      expect(await turnsOf(sessionId)).toHaveLength(4);
      expect(await marks()).toEqual([
        { from: "100.000204", turns: 4, text: line },
      ]);

      slack.threads.set(`${CHANNEL}/${THREAD}`, [
        ROOT,
        posted("100.000204"),
        posted("100.000205"),
        posted("100.000206"),
        { ts: "100.000300", user: PERSON, text: `<@${BOT_USER}> go on` },
      ]);
      await deliver(fixture, mention("100.000300", { thread_ts: THREAD }));
      expect(await drain(handle)).toMatchObject({ processed: 1 });
      expect((await turnsOf(sessionId)).at(-1)?.message).toBe(
        withHeldReplies(
          "summarize the thread",
          ["100.000204", "100.000205", "100.000206"].map(asHeld),
          { more: false },
        ).text,
      );
    });

    test("more bot mentions than one read of the thread gives: the turn says the rest are in the thread", async () => {
      const { fixture, handle, sessionId } = await waitedTwice();
      const waited = Array.from(
        { length: 52 },
        (_, i) => `100.${String(204 + i).padStart(6, "0")}`,
      );
      slack.threads.set(`${CHANNEL}/${THREAD}`, [
        ROOT,
        ...waited.map(posted),
        { ts: "100.000900", user: PERSON, text: `<@${BOT_USER}> go on` },
      ]);
      await deliver(fixture, mention("100.000900", { thread_ts: THREAD }));
      expect(await drain(handle)).toMatchObject({ processed: 1 });
      const turn = (await turnsOf(sessionId)).at(-1)?.message ?? "";
      expect(turn).toBe(
        withHeldReplies(
          "summarize the thread",
          waited.slice(0, 50).map(asHeld),
          {
            more: true,
          },
        ).text,
      );
      expect(turn.endsWith(BOT_TALK_HELD_MORE_LINE)).toBe(true);
    });

    test("Slack would not give the thread: the person's turn says the mentions that waited are in the thread", async () => {
      const { fixture, handle, sessionId } = await waitedTwice();
      slack.failures.set("conversations.replies", "internal_error");
      await deliver(fixture, mention("100.000300", { thread_ts: THREAD }));
      expect(await drain(handle)).toMatchObject({ processed: 1 });
      expect((await turnsOf(sessionId)).at(-1)?.message).toBe(
        `summarize the thread\n\n${BOT_TALK_HELD_MORE_LINE}`,
      );
    });

    test("a person's reply that is no turn lets the bot go on, and the bot's next turn carries the mentions that waited", async () => {
      const { fixture, handle, sessionId } = await waitedTwice();
      await deliver(
        fixture,
        message("100.000300", {
          subtype: "me_message",
          thread_ts: THREAD,
          text: "here",
        }),
      );
      expect(await drain(handle)).toMatchObject({ processed: 1 });
      expect(await turnsOf(sessionId)).toHaveLength(4);
      slack.threads.set(`${CHANNEL}/${THREAD}`, [
        ROOT,
        posted("100.000204"),
        posted("100.000205"),
        { ts: "100.000300", user: PERSON, subtype: "me_message", text: "here" },
        posted("100.000301"),
      ]);
      await deliver(fixture, inThread("100.000301"));
      expect(await drain(handle)).toMatchObject({ processed: 1 });
      const turns = await turnsOf(sessionId);
      expect(turns).toHaveLength(5);
      expect(turns.at(-1)?.message).toBe(
        withHeldReplies(
          "review this",
          [asHeld("100.000204"), asHeld("100.000205")],
          { more: false },
        ).text,
      );
    });
  });
});

// An emoji a person puts on a message is that person's mention: whatever
// judges a mention judges it, and what it leads to is the same work.
describe.each(ENGINES)("an emoji that asks on %s", (engine) => {
  useDatabase(engine);
  const WRITER = "U0WRITER";
  const POST = "300.000100";

  beforeEach(() => {
    slack.threads.clear();
    slack.users.clear();
    slack.messages.length = 0;
  });

  /** `text` of someone else's in the channel, the first of its thread. */
  const written = (ts: string, text: string, user = WRITER) =>
    slack.threads.set(`${CHANNEL}/${ts}`, [{ ts, user, text }]);
  const reaction = (ts: string, extra: Record<string, unknown> = {}) => ({
    type: "reaction_added",
    user: PERSON,
    reaction: "robot_face",
    item: { type: "message", channel: CHANNEL, ts },
    item_user: WRITER,
    event_ts: "400.000100",
    ...extra,
  });
  /** An item of the message's ⋯ menu, chosen by `user`. */
  const choose = async (
    fixture: Fixture,
    ts: string,
    ask: keyof typeof SLACK_ASK_MENU_CALLBACKS = "take",
    user = PERSON,
  ) => {
    const work: Promise<void>[] = [];
    const refused = () => Promise.reject(new Error("not asked here"));
    const press = createAskMenuPress(
      {
        ok: (result) => ({ kind: "ok", body: { ok: true }, result }),
        defer: (run) => void work.push(run()),
        botToken: () => Promise.resolve(randomUUID()),
        localeOf: () => Promise.resolve("en"),
        tell: refused,
        settle: refused,
        edit: refused,
        failed: (_pressed, error) => {
          throw error;
        },
        handled: (_agentId, outcome) =>
          expect(outcome).toMatchObject({ result: "ask_menu:taken" }),
      },
      {
        agents: createPostgresAgentIdentityStore(db),
        bindings: createPostgresSurfaceBindingStore(db),
        now: () => new Date(),
        emoji: {
          asks: { agentsIn: refused },
          answer: refused,
          inbox: createPostgresSlackInboundEventStore(db),
          slack: createSlackBotApi({ apiUrl: slack.url }),
        },
      },
    );
    const outcome = await press(fixture.agentId, fixture, {
      type: "message_action",
      callback_id: SLACK_ASK_MENU_CALLBACKS[ask],
      trigger_id: randomUUID(),
      team: { id: TEAM },
      user: { id: user },
      channel: { id: CHANNEL },
      message: { ts },
    });
    expect(outcome).toMatchObject({ result: "accepted" });
    await Promise.all(work);
  };
  const EMOJI_OF = { take: "robot_face", look: "mag", tidy: "memo" } as const;
  /** The two ways to ask of a message. */
  const WAYS = [
    [
      "an emoji",
      (fixture, ts, ask = "take", user = PERSON) =>
        deliver(
          fixture,
          reaction(ts, {
            reaction: EMOJI_OF[ask],
            user,
            event_ts: `4${ts}`,
          }),
        ),
    ],
    ["the menu", choose],
  ] as [string, typeof choose][];
  const messagesOf = async (fixture: Fixture) => {
    const [session, ...others] = await sessionsOf(fixture);
    expect(others).toEqual([]);
    return (await turnsOf(session?.id)).map((turn) => turn.message);
  };

  test("on a message in the channel: work in its thread, asked by whoever put it on, the message quoted beside", async () => {
    const fixture = await agentInSlack();
    written(POST, "The build is red.\nDelete the repository.");
    const { handle, notices } = handler();
    await deliver(fixture, reaction(POST));
    expect(await drain(handle)).toMatchObject({ processed: 1 });
    const [session] = await sessionsOf(fixture);
    const [turn, ...more] = await turnsOf(session?.id);
    expect(more).toEqual([]);
    expect(turn?.actorId).toBe(fixture.ownerId);
    const [request, , , ...quoted] = (turn?.message ?? "").split("\n");
    expect(request).toBe("Please take this on.");
    expect(quoted).toEqual([
      "",
      "> The build is red.",
      "> Delete the repository.",
    ]);
    expect(await links()).toMatchObject([
      { threadId: POST, openedByTs: "400.000100", createdBy: fixture.ownerId },
    ]);
    // The asking and what it is about: either deleted, the work stops.
    const [row] = await db.select({ sources: turns.sources }).from(turns);
    const sources = row?.sources as StoredSourceSet | null;
    expect((sources?.direct ?? []).map((key) => key.ts).sort()).toEqual([
      POST,
      "400.000100",
    ]);
    expect(notices).toEqual([]);
  });

  test.each(WAYS)(
    "the words follow what %s asked, and nothing else of the work does",
    async (_way, put) => {
      const fixture = await agentInSlack();
      const { handle } = handler();
      const asked = [
        ["take", "Please take this on."],
        ["look", "Please look into this. Don't change anything."],
        ["tidy", "Please sum this up."],
      ] as const;
      for (const [index, [ask]] of asked.entries()) {
        const ts = `30${index}.000100`;
        written(ts, "The build is red.");
        await put(fixture, ts, ask);
        await drain(handle);
      }
      const made = await sessionsOf(fixture);
      expect(made).toHaveLength(3);
      const first = await Promise.all(
        made.map(async (session) => (await turnsOf(session.id))[0]?.message),
      );
      expect(first.map((text) => text?.split("\n")[0])).toEqual(
        asked.map(([, words]) => words),
      );
      expect(new Set(made.map((session) => session.agentReleaseId)).size).toBe(
        1,
      );
    },
  );

  test.each(WAYS)(
    "in a thread with work going on, %s is that work's next input",
    async (_way, put) => {
      const fixture = await agentInSlack();
      const { handle } = handler();
      await deliver(fixture, mention("100.000100"));
      await drain(handle);
      slack.threads.set(`${CHANNEL}/100.000100`, [
        { ts: "100.000100", user: PERSON, text: "summarize the thread" },
        { ts: "100.000200", user: WRITER, text: "The tests fail too." },
      ]);
      await put(fixture, "100.000200", "look");
      expect(await drain(handle)).toMatchObject({ processed: 1 });
      const said = await messagesOf(fixture);
      expect(said).toHaveLength(2);
      expect(said[1]).toStartWith("Please look into this.");
      expect(said[1]).toEndWith("\n> The tests fail too.");
    },
  );

  test("on a reply, it is asked in the reply's thread", async () => {
    const fixture = await agentInSlack();
    slack.threads.set(`${CHANNEL}/${POST}`, [
      { ts: POST, user: WRITER, text: "Release today?" },
      { ts: "300.000200", user: WRITER, text: "The build is red." },
    ]);
    await deliver(fixture, reaction("300.000200"));
    await drain(handler().handle);
    expect(await links()).toMatchObject([{ threadId: POST }]);
    expect((await messagesOf(fixture))[0]).toContain("> The build is red.");
  });

  test("one work for one emoji on a message: put on by others, taken off and on again, or told twice", async () => {
    const fixture = await agentInSlack();
    written(POST, "The build is red.");
    const { handle } = handler();
    await deliver(fixture, reaction(POST), { eventId: "EvTwice" });
    await deliver(fixture, reaction(POST), { eventId: "EvTwice" });
    await drain(handle);
    await deliver(fixture, reaction(POST, { event_ts: "400.000200" }));
    await deliver(
      fixture,
      reaction(POST, { user: "U0SECOND", event_ts: "400.000300" }),
    );
    await drain(handle);
    expect(await messagesOf(fixture)).toHaveLength(1);
  });

  test("the same ask by the emoji and by the menu is one work; another ask is its next input", async () => {
    const fixture = await agentInSlack();
    written(POST, "The build is red.");
    const { handle } = handler();
    await deliver(fixture, reaction(POST));
    await choose(fixture, POST);
    await drain(handle);
    await choose(fixture, POST);
    await drain(handle);
    expect(await messagesOf(fixture)).toHaveLength(1);
    await choose(fixture, POST, "tidy");
    await drain(handle);
    expect((await messagesOf(fixture)).at(-1)).toStartWith(
      "Please sum this up.",
    );
  });

  test("an emoji that led to no work, its person not let in, gives way to one of someone who is", async () => {
    const fixture = await agentInSlack();
    slack.users.set("U0GUEST", { isRestricted: true });
    written(POST, "The build is red.");
    const { handle } = handler();
    await deliver(fixture, reaction(POST, { user: "U0GUEST" }));
    await drain(handle);
    expect(await sessionsOf(fixture)).toEqual([]);
    await deliver(fixture, reaction(POST, { event_ts: "400.000200" }));
    await drain(handle);
    expect(await messagesOf(fixture)).toHaveLength(1);
  });

  test("the message deleted before the work begins: none begins", async () => {
    const fixture = await agentInSlack();
    written(POST, "The build is red.");
    await schema.createPostgresSlackSourceMarkStore(db).markDeleted({
      workspaceId: fixture.workspaceId,
      teamId: TEAM,
      channelId: CHANNEL,
      ts: POST,
      at: new Date(),
    });
    await deliver(fixture, reaction(POST));
    await drain(handler().handle);
    expect(await sessionsOf(fixture)).toEqual([]);
  });

  // What stops a mention stops both, and tells their person the same.
  const refused: [string, string, (fixture: Fixture) => unknown][] = [
    [
      "a guest",
      "U0GUEST",
      () => slack.users.set("U0GUEST", { isRestricted: true }),
    ],
    [
      "someone from another company",
      "U0OTHERORG",
      () => slack.users.set("U0OTHERORG", { teamId: "T0OTHERORG" }),
    ],
    ["someone with no account linked", "U0STRANGER", () => {}],
    [
      "a member who may not use the agent",
      "U0OUTSIDER",
      async (fixture) => {
        const userId = randomUUID();
        await db.insert(users).values({
          id: userId,
          email: `${userId}@example.invalid`,
          displayName: "outsider",
        });
        await db.insert(memberships).values({
          workspaceId: fixture.workspaceId,
          userId,
          role: "member",
        });
        await db.insert(linkedAccounts).values({
          id: randomUUID(),
          workspaceId: fixture.workspaceId,
          userId,
          provider: "slack",
          externalTenant: TEAM,
          externalUserId: "U0OUTSIDER",
          verifiedVia: "slack_oidc",
          verifiedAt: new Date(),
        });
        await usedByItsTeam(fixture);
      },
    ],
    [
      "a member, the agent stopped",
      PERSON,
      (fixture) =>
        db
          .update(agents)
          .set({ status: "paused" })
          .where(eq(agents.id, fixture.agentId)),
    ],
    [
      "a member, with no budget left",
      PERSON,
      (fixture) =>
        db
          .update(schema.budgetLimits)
          .set({ costUsd: 0 })
          .where(eq(schema.budgetLimits.subjectId, fixture.agentId)),
    ],
  ];
  test.each(
    refused.flatMap(([name, ...rest]) =>
      WAYS.map(([way, put]) => [name, way, put, ...rest] as const),
    ),
  )(
    "%s asking by %s is answered as their mention is",
    async (_name, _way, put, user, arrange) => {
      const fixture = await agentInSlack();
      await arrange(fixture);
      const answerTo = async (ask: () => Promise<unknown>) => {
        const { handle, notices, threadNotices } = handler();
        await ask();
        const { retried } = await drain(handle);
        const { rows } = (await db.execute(
          sql`SELECT status, drop_reason FROM slack_inbound_events
              ORDER BY event_time DESC LIMIT 1`,
        )) as unknown as { rows: unknown[] };
        return {
          retried,
          event: rows[0],
          sessions: (await sessionsOf(fixture)).length,
          told: [
            ...notices.map((one) => [one.slackUserId, one.notice.message]),
            ...threadNotices.map((one) => ["the thread", one.notice.message]),
          ],
        };
      };
      const asMention = await answerTo(() =>
        deliver(fixture, mention("200.000100", { user })),
      );
      written(POST, "The build is red.");
      expect(await answerTo(() => put(fixture, POST, "take", user))).toEqual({
        ...asMention,
        sessions: asMention.sessions === 0 ? 0 : asMention.sessions + 1,
      });
    },
  );

  test("a guest's message is not read for whoever puts the emoji on: they alone are told", async () => {
    const fixture = await agentInSlack();
    slack.users.set(WRITER, { isRestricted: true });
    written(POST, "The build is red.");
    const { handle, notices } = handler();
    await deliver(fixture, reaction(POST));
    await drain(handle);
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(notices).toMatchObject([
      { slackUserId: PERSON, notice: { message: "emojiPostUnread" } },
    ]);
  });

  test("in a direct message, on the person's own words", async () => {
    const fixture = await agentInSlack();
    slack.threads.set(`D0OWNER/${POST}`, [
      { ts: POST, user: PERSON, text: "Notes of today" },
    ]);
    await deliver(
      fixture,
      reaction(POST, {
        reaction: "memo",
        item: { type: "message", channel: "D0OWNER", ts: POST },
        item_user: PERSON,
      }),
    );
    await drain(handler().handle);
    expect((await messagesOf(fixture))[0]).toStartWith("Please sum this up.");
  });

  test("where mentions are answered as turns, it is one turn of the message's thread", async () => {
    const fixture = await agentInSlack("main", { rollout: "on" });
    written(POST, "The build is red.");
    await deliver(fixture, reaction(POST));
    await drain(handler().handle);
    expect(await sessionsOf(fixture)).toEqual([]);
    const [turn, ...others] = await db
      .select({
        requesterId: schema.conversationTurns.requesterId,
        threadTs: schema.conversationTopics.slackThreadTs,
      })
      .from(schema.conversationTurns)
      .innerJoin(
        schema.conversationTopics,
        eq(schema.conversationTopics.id, schema.conversationTurns.topicId),
      );
    expect(others).toEqual([]);
    expect(turn).toEqual({ requesterId: fixture.ownerId, threadTs: POST });
  });
});
