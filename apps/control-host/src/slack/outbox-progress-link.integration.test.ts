import {
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import {
  createSlackBotApi,
  SLACK_OUTBOX_MESSAGES,
  slackBotToken,
} from "@werft-ai/chat-slack";
import { SLACK_NOTICE_MESSAGES } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createDatabaseIdentityReader,
  createPostgresPendingRequests,
  createPostgresSecretStore,
  createPostgresSessionShareStore,
  createPostgresSlackAppStore,
  createPostgresSlackFinishTells,
  createPostgresSlackOutboxStore,
  createPostgresWorkerPendingStore,
  createPostgresWorkerUnitOfWork,
  holdSlackRequestMark,
  pendingRequests,
  sessionLinks,
  sessions,
  settleSlackRequestMark,
  slackApps,
  slackOutbox,
  slackRequestMarks,
  slackRequestMarksDue,
  surfaceBindings,
  turns,
  users,
  workerLaunches,
} from "@werft-ai/db";
import { launchSession } from "@werft-ai/db/testing/launches";
import { settleSession } from "@werft-ai/db/testing/sessions";
import {
  createAuthorizationPolicy,
  createPendingRequestService,
  createWorkerGateway,
} from "@werft-ai/platform";
import { and, asc, eq, sql } from "drizzle-orm";
import { TEST_RUNTIMES } from "../testing/catalog.ts";
import { copyFirstTurn } from "../testing/copy-first-turn.ts";
import {
  seedSettings,
  settingsCatalog,
  settingsDocument,
} from "../testing/settings.ts";
import { wireOutboxReadChecks } from "../wiring/channel-reading.ts";
import {
  slackFinishTellsStep,
  slackRequestMarksStep,
} from "./request-marks.ts";
import {
  APP_ID,
  agentInSlack,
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
  type PlanNode,
  posted,
  rows,
  STRANGER,
  sessionOf,
  slack,
  TEAM,
  THREAD,
  text,
  turnsReadPerLink,
  useDatabase,
  useSlack,
  waitedToStart,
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

describe("the outbox plan check", () => {
  const turnsBySession: PlanNode = {
    "Node Type": "Index Scan",
    "Relation Name": "turns",
    Alias: "turns",
    "Index Cond": "(session_id = sessions.id)",
  };
  const sessionsScan: PlanNode = {
    "Node Type": "Index Only Scan",
    "Relation Name": "sessions",
    Alias: "sessions",
  };
  const linksScan: PlanNode = {
    "Node Type": "Index Scan",
    "Relation Name": "session_links",
    Alias: "session_links",
  };

  test("accepts turns probed under the live links", () => {
    expect(
      turnsReadPerLink({
        "Node Type": "Nested Loop",
        Plans: [
          { "Node Type": "Nested Loop", Plans: [sessionsScan, linksScan] },
          turnsBySession,
        ],
      }),
    ).toBe(true);
  });

  test("refuses a whole turns index read under the links and filtered after", () => {
    expect(
      turnsReadPerLink({
        "Node Type": "Nested Loop",
        Plans: [
          linksScan,
          {
            "Node Type": "Materialize",
            Plans: [
              {
                "Node Type": "Index Scan",
                "Relation Name": "turns",
                Alias: "turns",
              },
            ],
          },
        ],
      }),
    ).toBe(false);
  });

  test("refuses turns read for every session before the links are checked", () => {
    expect(
      turnsReadPerLink({
        "Node Type": "Nested Loop",
        Plans: [
          { "Node Type": "Nested Loop", Plans: [sessionsScan, turnsBySession] },
          linksScan,
        ],
      }),
    ).toBe(false);
  });
});

describe.each(ENGINES)("model notices on %s", (engine) => {
  useDatabase(engine);

  const modelNotice = async (
    fixture: Awaited<ReturnType<typeof agentInSlack>>,
    sessionId: string,
    to: { channelId: string; threadTs: string; sessionLinkId: string | null },
  ) => {
    await db.insert(slackOutbox).values({
      id: randomUUID(),
      workspaceId: fixture.workspaceId,
      agentId: fixture.agentId,
      slackAppId: fixture.slackAppId,
      installationId: (await db.select().from(sessionLinks))[0]
        ?.installationId as string,
      kind: "model_notice",
      ...to,
      slackUserId: null,
      sessionId,
      body: { text: "The session stopped.", locale: "en" },
      dedupeKey: `model-not-allowed:${fixture.workspaceId}:${sessionId}:${to.sessionLinkId}`,
    });
  };

  test("a model_notice goes to the session's thread with the session's link", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    const [link] = await db.select().from(sessionLinks);
    if (!link) throw new Error("no link");
    await modelNotice(fixture, sessionId, {
      channelId: link.channelId,
      threadTs: link.threadId,
      sessionLinkId: link.id,
    });

    expect(await outboxPass()).toMatchObject({ sent: 1, failed: 0 });
    expect(posted()).toContainEqual(
      expect.objectContaining({
        channelId: link.channelId,
        threadTs: link.threadId,
        text: `The session stopped.\n\n<${CONSOLE}/sessions/${sessionId}|${SLACK_OUTBOX_MESSAGES.en.link}>`,
      }),
    );
    expect(
      (await rows()).find((row) => row.kind === "model_notice"),
    ).toMatchObject({ status: "sent" });
  });

  test("a muted thread stops it, as it does any notice", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    expect(await outboxPass()).toMatchObject({ failed: 0 });
    const [link] = await db.select().from(sessionLinks);
    if (!link) throw new Error("no link");
    await modelNotice(fixture, sessionId, {
      channelId: link.channelId,
      threadTs: link.threadId,
      sessionLinkId: link.id,
    });
    await db.update(sessionLinks).set({ muted: true });
    const before = posted().length;

    expect(await outboxPass()).toMatchObject({ claimed: 0, failed: 1 });
    expect(posted()).toHaveLength(before);
  });

  // What an older release, or the image before this one beside it,
  // wrote: a direct message to a person, outside any thread.
  test("a model_notice to a person is never sent", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    expect(await outboxPass()).toMatchObject({ failed: 0 });
    await modelNotice(fixture, sessionId, {
      channelId: PERSON,
      threadTs: "",
      sessionLinkId: null,
    });
    const before = posted().length;

    // It stays unclaimed and is not closed.
    expect(await outboxPass()).toMatchObject({ claimed: 0, failed: 0 });
    expect(posted()).toHaveLength(before);
    expect(
      (await db.select().from(schema.slackOutbox)).filter(
        (row) => row.kind === "model_notice",
      ),
    ).toEqual([
      expect.objectContaining({ channelId: PERSON, status: "pending" }),
    ]);
  });

  test("a revoked installation still stops it", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    expect(await outboxPass()).toMatchObject({ failed: 0 });
    const [link] = await db.select().from(sessionLinks);
    if (!link) throw new Error("no link");
    await modelNotice(fixture, sessionId, {
      channelId: link.channelId,
      threadTs: link.threadId,
      sessionLinkId: link.id,
    });
    await db.execute(
      sql`UPDATE slack_installations SET status = 'revoked', revoked_at = now()`,
    );
    const before = posted().length;
    expect(await outboxPass()).toMatchObject({ claimed: 0, failed: 1 });
    expect(posted()).toHaveLength(before);
  });
});

describe.each(ENGINES)("a progress link's progress message on %s", (engine) => {
  useDatabase(engine);

  const ko = SLACK_NOTICE_MESSAGES.ko;

  // As if the interval since the message's last send ran out.
  const intervalOver = async () => {
    await db
      .update(slackOutbox)
      .set({ nextAttemptAt: sql`now()` })
      .where(eq(slackOutbox.kind, "progress"));
    await db.execute(
      sql`UPDATE slack_outbox_rate_blocks SET blocked_until = now() - interval '1 second'`,
    );
  };

  // The message's interval stretched, so what follows lands inside it however
  // long it takes.
  const intervalRunning = () =>
    db
      .update(slackOutbox)
      .set({ nextAttemptAt: sql`now() + interval '1 hour'` })
      .where(eq(slackOutbox.kind, "progress"));

  const progressRows = () =>
    db
      .select({
        status: slackOutbox.status,
        dedupeKey: slackOutbox.dedupeKey,
        threadTs: slackOutbox.threadTs,
        text: sql<string>`${slackOutbox.body}->>'text'`,
      })
      .from(slackOutbox)
      .where(eq(slackOutbox.kind, "progress"))
      .orderBy(asc(slackOutbox.seq));

  const setTurn = async (sessionId: string, status: "queued" | "running") => {
    await db
      .update(turns)
      .set({ status })
      .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 1)));
    await settleSession(db, sessionId);
  };

  // The first line of each post: the stage, ahead of the link.
  const postedLines = () =>
    posted().map((message) => message.text.split("\n")[0]);

  beforeEach(() => {
    slack.updates.length = 0;
  });

  test("a task posts one progress message in its thread, then only edits it", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await db.update(sessionLinks).set({ reportMode: "progress" });
    await setTurn(sessionId, "queued");

    await outboxPass();
    // Nothing changed: no new update.
    await intervalOver();
    await outboxPass();
    expect(postedLines()).toEqual([werftWord("queued")]);
    const [post] = posted();
    if (!post) throw new Error("no post");
    expect(post.threadTs).toBe(THREAD);
    const blocks = String(
      (post as { options?: { blocks?: string } }).options?.blocks,
    );
    expect(blocks).toContain(`Werft · ${werftWord("queued")}`);

    await setTurn(sessionId, "running");
    await intervalOver();
    await outboxPass();
    await endTurn(sessionId, 1, "completed", [[text("Done.")]]);
    await intervalOver();
    await outboxPass();
    await intervalOver();
    await outboxPass();

    // One post of the message; the turn's reply is a post of its own.
    expect(postedLines()).toEqual([werftWord("queued"), "Done."]);
    expect(posted().every((message) => message.threadTs === THREAD)).toBe(true);
    expect(
      slack.updates.map(({ ts, text }) => [ts, text.split("\n")[0]]),
    ).toEqual([
      [post.ts, werftWord("running")],
      [post.ts, werftWord("done")],
    ]);
    expect(
      (await progressRows()).map(({ status, dedupeKey, threadTs }) => [
        status,
        dedupeKey.replace(/^progress:[^:]+:/, ""),
        threadTs,
      ]),
    ).toEqual([
      ["sent", "1:queued:1", THREAD],
      ["sent", "2:running:1", THREAD],
      ["sent", "3:idle:1", THREAD],
    ]);
  });

  // Turn 1 claimed and asking its person a question, as the worker does.
  const askQuestion = async (sessionId: string) => {
    const gateway = createWorkerGateway({
      work: createPostgresWorkerUnitOfWork(db),
      catalog: await settingsCatalog(db),
      checkpoints: { verify: async () => ({ status: "verified" }) },
      pending: createPostgresWorkerPendingStore(db),
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 60_000,
        sleep: async () => {},
      },
    });
    const { executionId, generation, nonce } = await launchSession(db, {
      sessionId,
    });
    const claimed = await gateway.bootstrapClaim(
      { kind: "bootstrap" },
      {
        execution_id: executionId,
        execution_generation: generation,
        credential: { kind: "launch_nonce", nonce },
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
    const next = await gateway.nextInput(principal, scope);
    if (!next.input) throw new Error("no input delivered");
    const turnScope = { ...scope, turn_id: next.input.turn_id };
    await outboxPass();

    const requestId = `req_${randomUUID()}`;
    await gateway.registerPending(principal, {
      ...turnScope,
      request_id: requestId,
      input_hash: "a".repeat(64),
      request: {
        kind: "question",
        questions: [
          {
            question_id: "target",
            prompt: "Which environment?",
            options: [
              { option_id: "target-staging", label: "staging" },
              { option_id: "target-production", label: "production" },
            ],
            multi_select: false,
            allow_free_text: false,
          },
        ],
      },
    });
    return {
      gateway,
      principal,
      claimed,
      next: { ...next, input: next.input },
      turnScope,
      requestId,
    };
  };

  test("a question a person has to answer shows as the wait, asked or parked, and its answer moves the message on", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await db.update(sessionLinks).set({ reportMode: "progress" });
    const { gateway, principal, claimed, next, turnScope, requestId } =
      await askQuestion(sessionId);
    await intervalOver();
    await outboxPass();
    const progressEdits = () =>
      slack.updates
        .filter(({ ts }) => ts === posted()[0]?.ts)
        .map(({ text }) => text.split("\n")[0]);
    // Asked: the running turn waits on the person.
    expect(progressEdits()).toEqual([werftWord("answerWait")]);

    // Parked, the turn has ended and the session is idle: still the wait.
    await gateway.finalize(principal, {
      ...turnScope,
      finalize_key: `${claimed.attempt_id}:${next.input.turn_id}`,
      final_source_sequence: 0,
      terminal: {
        status: "interrupted",
        reason: "input_wait_parked",
        result: null,
        usage: null,
      },
      checkpoint: {
        revision: 0,
        manifest_ref: `manifests/${sessionId}/0`,
        manifest_sha256: "c".repeat(64),
      },
    });
    await intervalOver();
    await outboxPass();
    const [stored] = await db
      .select({ session: sessions.status, turn: turns.status })
      .from(sessions)
      .innerJoin(turns, eq(turns.sessionId, sessions.id))
      .where(eq(sessions.id, sessionId));
    expect(stored).toEqual({ session: "idle", turn: "interrupted" });
    expect(progressEdits()).toEqual([werftWord("answerWait")]);

    const answered = await createPendingRequestService({
      authorization: createAuthorizationPolicy({
        identity: createDatabaseIdentityReader(db),
        sessions: createPostgresSessionShareStore(db),
      }),
      store: createPostgresPendingRequests(db),
    }).answer(fixture.owner, sessionId, {
      idempotencyKey: randomUUID(),
      body: {
        request_id: requestId,
        kind: "question",
        answers: [
          { question_id: "target", selected_option_ids: ["target-staging"] },
        ],
      },
    });
    expect(answered).toMatchObject({ resumed: true });
    await intervalOver();
    await outboxPass();

    // The question's own card is a post of its own; the message only edits.
    expect(postedLines()).toHaveLength(2);
    expect(postedLines()[0]).toBe(werftWord("running"));
    // The card's own edit (answered on the web) aside.
    expect(progressEdits()).toEqual([
      werftWord("answerWait"),
      werftWord("queued"),
    ]);
    expect(
      (await progressRows()).map(({ status, dedupeKey }) => [
        status,
        dedupeKey.replace(/^progress:[^:]+:/, ""),
      ]),
    ).toEqual([
      ["sent", "1:running:1"],
      ["sent", `2:needs_input:1:question:${PERSON}`],
      ["sent", "3:queued:2"],
    ]);
  });

  test("a turn queued while one waits on a person keeps the wait's update: no new progress row (94S-2483)", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await db.update(sessionLinks).set({ reportMode: "progress" });
    await askQuestion(sessionId);
    await intervalOver();
    await outboxPass();

    await mention(fixture, "100.000200");
    expect(
      await db
        .select({ sequence: turns.sequence, status: turns.status })
        .from(turns)
        .where(eq(turns.sessionId, sessionId))
        .orderBy(asc(turns.sequence)),
    ).toEqual([
      { sequence: 1, status: "running" },
      { sequence: 2, status: "queued" },
    ]);
    await intervalOver();
    await outboxPass();
    await intervalOver();
    await outboxPass();

    // The wait is the lowest turn's question, not the newest turn.
    expect(
      (await progressRows()).map(({ status, dedupeKey }) => [
        status,
        dedupeKey.replace(/^progress:[^:]+:/, ""),
      ]),
    ).toEqual([
      ["sent", "1:running:1"],
      ["sent", `2:needs_input:1:question:${PERSON}`],
    ]);
  });

  test("the work's close edits the message to its last state; the link closes after it, and nothing follows", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await db.update(sessionLinks).set({ reportMode: "progress" });
    await setTurn(sessionId, "running");
    await outboxPass({ closeLinks: true });
    await intervalRunning();
    await Bun.sleep(11_000); // TEMP slow runner
    await endTurn(sessionId, 1, "completed", [[text("Done.")]]);
    await db
      .update(sessions)
      .set({ admissionState: "closed", status: "stopped" })
      .where(eq(sessions.id, sessionId));
    // The pass that closes the link holds its last update, the message's
    // interval not yet over; a closed link sends what it already holds.
    expect(await outboxPass({ closeLinks: true })).toMatchObject({
      linksClosed: 1,
    });
    expect(slack.updates).toEqual([]);
    // An update another pass read before the close and stored after it.
    const { rows: columns } = (await db.execute(
      sql`SELECT column_name FROM information_schema.columns
          WHERE table_name = 'slack_outbox'
            AND column_name NOT IN ('id', 'seq', 'dedupe_key')
          ORDER BY ordinal_position`,
    )) as unknown as { rows: { column_name: string }[] };
    const copied = columns.map(({ column_name }) => `"${column_name}"`);
    await db.execute(
      sql.raw(`INSERT INTO slack_outbox (id, dedupe_key, ${copied.join(", ")})
        SELECT gen_random_uuid(), replace(dedupe_key, ':closed:', ':running:'), ${copied.join(", ")}
        FROM slack_outbox WHERE dedupe_key LIKE 'progress:%:closed:%'`),
    );
    await intervalOver();
    await outboxPass({ closeLinks: true });
    await intervalOver();
    expect(await outboxPass({ closeLinks: true })).toMatchObject({
      claimed: 0,
    });
    expect(postedLines()).toEqual([werftWord("running"), "Done."]);
    expect(slack.updates.map(({ text }) => text.split("\n")[0])).toEqual([
      werftWord("done"),
    ]);
    expect(
      (await progressRows()).map(({ status, dedupeKey }) => [
        status,
        dedupeKey.replace(/^progress:[^:]+:/, ""),
      ]),
    ).toEqual([
      ["sent", "1:running:1"],
      ["sent", "2:closed:1"],
      ["failed", "2:running:1"],
    ]);

    // A link still open behind it, as when a turn's report holds its close:
    // the stale update being newest does not bring the last word again.
    await db.update(sessionLinks).set({ closedAt: null, closedReason: null });
    await intervalOver();
    await outboxPass();
    expect(await progressRows()).toHaveLength(3);
  });

  // The work closes after the pass read its progress and before it
  // closes links, so no closed update is in yet when the link close runs.
  test("a work closed between a pass's progress and its link close keeps its link open for the closed update", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await db.update(sessionLinks).set({ reportMode: "progress" });
    await setTurn(sessionId, "running");
    await outboxPass({ closeLinks: true });
    await endTurn(sessionId, 1, "completed", [[text("Done.")]]);
    await intervalOver();
    await outboxPass({ closeLinks: true });

    const store = createPostgresSlackOutboxStore(db);
    const closesFirst = {
      ...store,
      async closeFinishedLinks(limit: number) {
        await db
          .update(sessions)
          .set({ admissionState: "closed", status: "stopped" })
          .where(eq(sessions.id, sessionId));
        return store.closeFinishedLinks(limit);
      },
    };
    await intervalOver();
    expect(
      await outboxPass({ closeLinks: true, outbox: closesFirst }),
    ).toMatchObject({ linksClosed: 0 });
    const linkClosedAt = async () =>
      (
        await db.select({ closedAt: sessionLinks.closedAt }).from(sessionLinks)
      )[0]?.closedAt;
    expect(await linkClosedAt()).toBeNull();

    await intervalOver();
    await outboxPass({ closeLinks: true });
    await intervalOver();
    await outboxPass({ closeLinks: true });
    expect(slack.updates.map(({ text }) => text.split("\n")[0])).toEqual([
      werftWord("done"),
      werftWord("done"),
    ]);
    expect(await linkClosedAt()).not.toBeNull();
  });

  // The message speaks as the agent answers: its card's language,
  // else, following the user, the starter's, else English.
  test.each([
    ["ja", "ko", "ja"],
    ["follow-user", "ja", "ja"],
    ["follow-user", null, "en"],
  ] as const)(
    "card language %s, starter locale %s: the message is in %s",
    async (language, locale, shownIn) => {
      const fixture = await agentInSlack({ language });
      await mention(fixture, THREAD);
      const sessionId = await sessionOf(fixture);
      await db.update(sessionLinks).set({ reportMode: "progress" });
      await db.update(users).set({ locale });
      await setTurn(sessionId, "running");
      await outboxPass();
      expect(postedLines()).toEqual([werftWord("running", shownIn)]);
    },
  );

  // A turn's failure notice reads the same way: the card's language over
  // the starter's.
  test.each([
    ["ko", "en", "ko"],
    ["follow-user", "ja", "ja"],
    ["follow-user", null, "en"],
  ] as const)(
    "card language %s, starter locale %s: a failed turn's notice is in %s",
    async (language, locale, shownIn) => {
      const fixture = await agentInSlack({ language });
      await db.update(users).set({ locale });
      await mention(fixture, THREAD);
      const sessionId = await sessionOf(fixture);
      await endTurn(sessionId, 1, "failed");
      await outboxPass();
      expect(posted().map((message) => message.text)).toEqual([
        `${SLACK_NOTICE_MESSAGES[shownIn].failed}\n\n<${CONSOLE}/sessions/${sessionId}|${SLACK_OUTBOX_MESSAGES[shownIn].link}>`,
      ]);
    },
  );

  test("a late start is said by the message itself: one post, whatever it says next", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await db.update(sessionLinks).set({ reportMode: "progress" });
    await outboxPass();
    await waitedToStart(sessionId, 61);
    await intervalOver();
    await outboxPass();
    await setTurn(sessionId, "running");
    await intervalOver();
    await outboxPass();
    expect(postedLines()).toEqual([werftWord("queued")]);
    expect(slack.updates.map(({ text }) => text.split("\n")[0])).toEqual([
      werftWord("startLate"),
      werftWord("running"),
    ]);
  });

  test("a worker waiting for room shows the wait as the message, with no line on the late start", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await db.update(sessionLinks).set({ reportMode: "progress" });
    await setTurn(sessionId, "queued");
    await waitedToStart(sessionId, 61);
    const launch = await launchSession(db, {
      sessionId,
      backend: "kubernetes",
    });
    await db
      .update(workerLaunches)
      .set({ capacityWaitSince: new Date(Date.now() - 31_000) })
      .where(eq(workerLaunches.executionId, launch.executionId));

    await outboxPass();
    await intervalOver();
    await outboxPass();
    expect(postedLines()).toEqual([werftWord("capacityWait")]);
    expect(slack.updates).toEqual([]);
    expect((await rows()).map((row) => row.kind)).toEqual(["progress"]);

    // Room found: the same message moves on.
    await db
      .update(workerLaunches)
      .set({ capacityWaitSince: null })
      .where(eq(workerLaunches.executionId, launch.executionId));
    await setTurn(sessionId, "running");
    await intervalOver();
    await outboxPass();
    expect(posted()).toHaveLength(1);
    expect(slack.updates.map(({ text }) => text.split("\n")[0])).toEqual([
      werftWord("running"),
    ]);
  });

  test("the channel's progress mode holds for a link with none of its own", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await db.update(surfaceBindings).set({ reportMode: "progress" });
    await setTurn(sessionId, "running");
    await outboxPass();
    expect(postedLines()).toEqual([werftWord("running")]);
  });

  test("a per_step link gets no progress message: a post per turn, and a late start's own line", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await waitedToStart(sessionId, 61);
    await outboxPass();
    await endTurn(sessionId, 1, "completed", [[text("Done.")]]);
    await outboxPass();
    expect(slack.updates).toEqual([]);
    expect(postedLines()).toEqual([ko.startLate, "Done."]);
  });

  test("an update that waited is not sent once the link stops keeping a progress message", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await db.update(sessionLinks).set({ reportMode: "progress" });
    await setTurn(sessionId, "queued");
    await outboxPass();
    await intervalRunning();
    await Bun.sleep(11_000); // TEMP slow runner
    await setTurn(sessionId, "running");
    await outboxPass();
    await db.update(sessionLinks).set({ reportMode: "per_step" });
    await intervalOver();
    await outboxPass();
    expect(postedLines()).toEqual([werftWord("queued")]);
    expect(slack.updates).toEqual([]);
    expect(
      (await progressRows()).map(({ status, dedupeKey }) => [
        status,
        dedupeKey.replace(/^progress:[^:]+:/, ""),
      ]),
    ).toEqual([
      ["sent", "1:queued:1"],
      ["failed", "2:running:1"],
    ]);

    // Back on progress, a closed update counts as said, as one Slack refused
    // does (a channel the bot left would otherwise refill it every pass):
    // the message moves on at the next stage.
    await db.update(sessionLinks).set({ reportMode: "progress" });
    await outboxPass();
    expect(slack.updates).toEqual([]);
    await endTurn(sessionId, 1, "completed");
    await outboxPass();
    expect(slack.updates.map(({ text }) => text.split("\n")[0])).toEqual([
      werftWord("done"),
    ]);
  });

  test("the end of the work does not overtake a first post still waiting", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await db.update(sessionLinks).set({ reportMode: "progress" });
    await setTurn(sessionId, "running");
    await outboxPass({ botToken: null });
    await endTurn(sessionId, 1, "completed", [[text("Done.")]]);
    await outboxPass({ botToken: null });
    expect(
      (await progressRows()).map(({ dedupeKey }) =>
        dedupeKey.replace(/^progress:[^:]+:/, ""),
      ),
    ).toEqual(["1:running:1"]);

    await outboxPass();
    await intervalOver();
    await outboxPass();
    expect(postedLines()).toEqual([werftWord("running"), "Done."]);
    expect(slack.updates.map(({ text }) => text.split("\n")[0])).toEqual([
      werftWord("done"),
    ]);
  });

  test("a mirror link on progress is told of a late start in a line: it has no progress message", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await db
      .update(sessionLinks)
      .set({ reportMode: "progress", role: "mirror" });
    await waitedToStart(sessionId, 61);
    await outboxPass();
    expect(postedLines()).toEqual([ko.startLate]);
  });

  // A thread whose link and channel pick none reports by its
  // agent's rollout; a mode picked anywhere holds whatever the rollout.
  test.each([
    ["off", []],
    ["shadow", []],
    ["on", [werftWord("running")]],
  ] as const)(
    "rollout %s: a thread that picks no mode keeps a progress message only when on",
    async (rollout, lines) => {
      const fixture = await agentInSlack();
      await mention(fixture, THREAD);
      const sessionId = await sessionOf(fixture);
      await db.execute(
        sql`UPDATE agents SET conversation_rollout = ${rollout}`,
      );
      await setTurn(sessionId, "running");
      await outboxPass();
      expect(postedLines()).toEqual([...lines]);
    },
  );

  test("rollout on: a mode the channel or the thread picked holds", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await db.execute(sql`UPDATE agents SET conversation_rollout = 'on'`);
    await db.update(surfaceBindings).set({ reportMode: "per_step" });
    await setTurn(sessionId, "running");
    await outboxPass();
    await db.update(surfaceBindings).set({ reportMode: null });
    await db.update(sessionLinks).set({ reportMode: "per_step" });
    await outboxPass();
    expect(postedLines()).toEqual([]);
    expect(await progressRows()).toEqual([]);
  });

  test("the channel's mode changed mid-work reaches the thread that picks none at once, not one that picks its own", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await setTurn(sessionId, "running");
    await outboxPass();
    expect(postedLines()).toEqual([]);
    await db.update(surfaceBindings).set({ reportMode: "progress" });
    await outboxPass();
    expect(postedLines()).toEqual([werftWord("running")]);
  });

  test("a first progress post still being sent takes its end when its thread moves off progress", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await db.update(surfaceBindings).set({ reportMode: "progress" });
    await setTurn(sessionId, "running");
    await outboxPass({ botToken: null });
    // Another pass has it on its way to Slack.
    await db
      .update(slackOutbox)
      .set({
        status: "sending",
        claimToken: randomUUID(),
        leaseExpiresAt: sql`now() + interval '1 minute'`,
      })
      .where(eq(slackOutbox.kind, "progress"));
    await endTurn(sessionId, 1, "completed", [[text("Done.")]]);
    await db
      .update(sessions)
      .set({ admissionState: "closed", status: "stopped" })
      .where(eq(sessions.id, sessionId));
    // The close's edit is enqueued while the thread still keeps progress;
    // then the channel picks per_step and the thread closes.
    await outboxPass();
    await db.update(surfaceBindings).set({ reportMode: "per_step" });
    await outboxPass({ closeLinks: true });

    // Slack took it: the message gets its end.
    await db
      .update(slackOutbox)
      .set({
        status: "sent",
        slackTs: "1792800010.000500",
        claimToken: null,
        leaseExpiresAt: null,
      })
      .where(eq(slackOutbox.status, "sending"));
    for (let pass = 0; pass < 3; pass += 1) {
      await intervalOver();
      await outboxPass({ closeLinks: true });
    }
    expect(
      slack.updates.map(({ ts, text }) => [ts, text.split("\n")[0]]),
    ).toEqual([["1792800010.000500", werftWord("done")]]);
    const [link] = await db.select().from(sessionLinks);
    expect(link?.closedAt).not.toBeNull();
  });

  test("a first progress post that never went up gets no end once its thread moves off progress", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await db.update(surfaceBindings).set({ reportMode: "progress" });
    await setTurn(sessionId, "running");
    await outboxPass({ botToken: null });
    expect(await progressRows()).toHaveLength(1);
    await db.update(surfaceBindings).set({ reportMode: "per_step" });
    await endTurn(sessionId, 1, "completed", [[text("Done.")]]);
    await db
      .update(sessions)
      .set({ admissionState: "closed", status: "stopped" })
      .where(eq(sessions.id, sessionId));
    for (let pass = 0; pass < 3; pass += 1) {
      await intervalOver();
      await outboxPass({ closeLinks: true });
    }
    // Its end would go as a first post: only the turn's own reply goes.
    expect(postedLines()).toEqual(["Done."]);
    expect(
      (await progressRows()).filter(({ dedupeKey }) =>
        dedupeKey.includes(":closed:"),
      ),
    ).toEqual([]);
    const [link] = await db.select().from(sessionLinks);
    expect(link?.closedAt).not.toBeNull();
  });

  test.skipIf(engine === "PGlite")(
    "a first progress post begun while a close holds its thread waits, then reads the thread closed",
    async () => {
      const fixture = await agentInSlack();
      await mention(fixture, THREAD);
      const sessionId = await sessionOf(fixture);
      await db.execute(sql`UPDATE agents SET conversation_rollout = 'on'`);
      await setTurn(sessionId, "running");
      await outboxPass({ botToken: null });
      await endTurn(sessionId, 1, "completed", [[text("Done.")]]);
      await outboxPass({ botToken: null });
      const outbox = createPostgresSlackOutboxStore(db);
      const claim = (await outbox.claim({ limit: 10, leaseMs: 30_000 })).find(
        ({ dedupeKey }) => dedupeKey.includes(":running:"),
      );
      if (!claim) throw new Error("no first progress post claimed");
      let held!: () => void;
      const hold = new Promise<void>((resolve) => {
        held = resolve;
      });
      let release!: () => void;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      // A close's transaction as closeFinishedLinks runs it, kept open: the
      // rollout went to shadow, so the thread closes per_step.
      const closing = db.transaction(async (tx) => {
        await tx.execute(sql`SELECT id FROM session_links FOR UPDATE`);
        held();
        await released;
        await tx.execute(sql`
          UPDATE session_links SET closed_at = now(),
            closed_reason = 'completed', report_mode = 'per_step'`);
      });
      // The holder failing before it holds ends the test, not a hang.
      await Promise.race([
        hold,
        closing.then(() => {
          throw new Error("the close ended before it held the link");
        }),
      ]);
      try {
        const begun = outbox.beginSend(claim);
        expect(
          await Promise.race([
            begun.then(() => "begun"),
            Bun.sleep(300).then(() => "waiting"),
          ]),
        ).toBe("waiting");
        release();
        await closing;
        expect(await begun).toBe(false);
      } finally {
        release();
        await closing.catch(() => {});
      }
      const [first] = await db
        .select()
        .from(slackOutbox)
        .where(eq(slackOutbox.id, claim.id));
      expect(first).toMatchObject({
        status: "failed",
        errorCode: "not_addressed",
      });
    },
  );

  test("a first progress post a pass claimed before its thread moved off progress does not go up", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await db.update(surfaceBindings).set({ reportMode: "progress" });
    await setTurn(sessionId, "running");
    await outboxPass({ botToken: null });
    await endTurn(sessionId, 1, "completed", [[text("Done.")]]);
    await outboxPass({ botToken: null });
    const outbox = createPostgresSlackOutboxStore(db);
    const claim = (await outbox.claim({ limit: 10, leaseMs: 30_000 })).find(
      ({ dedupeKey }) => dedupeKey.includes(":running:"),
    );
    if (!claim) throw new Error("no first progress post claimed");
    await db.update(surfaceBindings).set({ reportMode: "per_step" });
    await db
      .update(sessions)
      .set({ admissionState: "closed", status: "stopped" })
      .where(eq(sessions.id, sessionId));
    // Another pass closes the thread before the claim's pass sends.
    expect(await outbox.closeFinishedLinks(10)).toBe(1);
    expect(await outbox.beginSend(claim)).toBe(false);
    const [first] = await db
      .select()
      .from(slackOutbox)
      .where(eq(slackOutbox.id, claim.id));
    expect(first).toMatchObject({
      status: "failed",
      errorCode: "not_addressed",
    });
  });

  test("a progress message gone from Slack is not put up again once its thread moves off progress", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await db.execute(sql`UPDATE agents SET conversation_rollout = 'on'`);
    await setTurn(sessionId, "running");
    await outboxPass();
    expect(postedLines()).toEqual([werftWord("running")]);
    slack.failures.set("chat.update", "message_not_found");
    await db.update(surfaceBindings).set({ reportMode: "per_step" });
    await endTurn(sessionId, 1, "completed", [[text("Done.")]]);
    await db
      .update(sessions)
      .set({ admissionState: "closed", status: "stopped" })
      .where(eq(sessions.id, sessionId));
    for (let pass = 0; pass < 4; pass += 1) {
      await intervalOver();
      await outboxPass({ closeLinks: true });
    }
    slack.failures.delete("chat.update");
    expect(postedLines()).toEqual([werftWord("running"), "Done."]);
    const [link] = await db.select().from(sessionLinks);
    expect(link?.closedAt).not.toBeNull();
  });

  test("a progress message whose thread moved off progress mid-work still takes the work's end", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await db.execute(sql`UPDATE agents SET conversation_rollout = 'on'`);
    await setTurn(sessionId, "running");
    await outboxPass();
    expect(postedLines()).toEqual([werftWord("running")]);
    // The channel picks per_step: a post per turn, the message no more
    // running updates, but still the work's end.
    await db.update(surfaceBindings).set({ reportMode: "per_step" });
    await endTurn(sessionId, 1, "completed", [[text("Done.")]]);
    await intervalOver();
    await outboxPass();
    await intervalOver();
    await outboxPass();
    expect(postedLines()).toEqual([werftWord("running"), "Done."]);
    expect(slack.updates.map(({ text }) => text.split("\n")[0])).toEqual([
      werftWord("done"),
    ]);

    await db
      .update(sessions)
      .set({ admissionState: "closed", status: "stopped" })
      .where(eq(sessions.id, sessionId));
    for (let pass = 0; pass < 3; pass += 1) {
      await intervalOver();
      await outboxPass({ closeLinks: true });
    }
    expect(slack.updates.map(({ text }) => text.split("\n")[0])).toEqual([
      werftWord("done"),
      werftWord("done"),
    ]);
    const [link] = await db.select().from(sessionLinks);
    expect(link?.closedAt).not.toBeNull();
  });

  test("a thread that picked its own mode keeps it when the channel's changes", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await db.update(sessionLinks).set({ reportMode: "per_step" });
    await setTurn(sessionId, "running");
    await outboxPass();
    await db.update(surfaceBindings).set({ reportMode: "progress" });
    await outboxPass();
    await endTurn(sessionId, 1, "completed", [[text("Done.")]]);
    await outboxPass();
    expect(await progressRows()).toEqual([]);
    expect(postedLines()).toEqual(["Done."]);
  });

  describe("the emoji on the message that asked", () => {
    const marksPass = () => {
      const secrets = createPostgresSecretStore(db, key);
      return slackRequestMarksStep({
        db,
        slack: createSlackBotApi({ apiUrl: slack.url }),
        botToken: (workspaceId, slackAppId) =>
          slackBotToken(secrets, workspaceId, slackAppId),
        logger,
        limit: 10,
        deadline: Date.now() + 10_000,
      });
    };
    const shown = (ts = THREAD) =>
      slack.reactions.filter((one) => one.ts === ts).map((one) => one.name);
    const reactionCalls = () =>
      slack.calls.filter((call) => call.method.startsWith("reactions."));
    // As if the wait a failed try left ran out.
    const waitOver = () =>
      db.update(slackRequestMarks).set({ nextAt: sql`now()` });
    const asked = async () => {
      const fixture = await agentInSlack();
      await mention(fixture, THREAD);
      return { fixture, sessionId: await sessionOf(fixture) };
    };
    const admission = (set: Partial<typeof sessions.$inferInsert>) =>
      db.update(sessions).set(set);

    beforeEach(() => {
      slack.reactions.length = 0;
      slack.calls.length = 0;
    });

    const standings: [
      string,
      (sessionId: string) => Promise<unknown>,
      string[],
    ][] = [
      ["waits for its turn", (id) => setTurn(id, "queued"), ["eyes"]],
      ["is at work", (id) => setTurn(id, "running"), ["eyes"]],
      [
        "asks its person",
        async (id) => {
          await setTurn(id, "queued");
          await askQuestion(id);
        },
        ["raising_hand"],
      ],
      ["is done", (id) => endTurn(id, 1, "completed"), ["white_check_mark"]],
      ["was cut short", (id) => endTurn(id, 1, "failed"), ["warning"]],
      [
        "is stuck until someone recovers it",
        () => admission({ admissionState: "recovery_required" }),
        ["warning"],
      ],
      ["is paused", () => admission({ admissionState: "paused" }), []],
      [
        "was stopped by a person",
        async (sessionId) => {
          await endTurn(sessionId, 1, "failed");
          await db.insert(schema.sessionStops).values({
            sessionId,
            idempotencyKey: randomUUID(),
            cancelled: 1,
          });
        },
        [],
      ],
      [
        "lost the message it came from",
        () => admission({ sourceDeletedAt: new Date() }),
        [],
      ],
    ];
    test.each(standings)("work that %s", async (_name, stand, emoji) => {
      const { sessionId } = await asked();
      // First seen at work, so another emoji has to go.
      await setTurn(sessionId, "running");
      await marksPass();
      expect(shown()).toEqual(["eyes"]);
      await stand(sessionId);
      await marksPass();
      expect(shown()).toEqual(emoji);
      // Nothing moved: Slack is asked nothing more.
      const calls = reactionCalls().length;
      await marksPass();
      expect(reactionCalls()).toHaveLength(calls);
    });

    test("work done stays marked so, whatever is asked in its thread since, which has an emoji of its own", async () => {
      const { fixture, sessionId } = await asked();
      await endTurn(sessionId, 1, "completed");
      await marksPass();
      await mention(fixture, "100.000200");
      await marksPass();
      expect(shown()).toEqual(["white_check_mark"]);
      expect(shown("100.000200")).toEqual(["eyes"]);
      await endTurn(sessionId, 2, "failed");
      await marksPass();
      expect(shown()).toEqual(["white_check_mark"]);
      expect(shown("100.000200")).toEqual(["warning"]);
    });

    test("an emoji a person put on stays, the agent's own of the same name aside", async () => {
      const { sessionId } = await asked();
      const theirs = {
        appId: PERSON,
        channelId: CHANNEL,
        ts: THREAD,
        name: "eyes",
      };
      slack.reactions.push(theirs);
      await marksPass();
      expect(shown()).toEqual(["eyes", "eyes"]);
      await endTurn(sessionId, 1, "completed");
      await marksPass();
      expect(shown()).toEqual(["eyes", "white_check_mark"]);
      expect(slack.reactions).toContainEqual(theirs);
    });

    test("a session that left its thread has no emoji of the agent's there, and a person's own stays", async () => {
      const { fixture, sessionId } = await asked();
      const theirs = {
        appId: PERSON,
        channelId: CHANNEL,
        ts: THREAD,
        name: "white_check_mark",
      };
      slack.reactions.push(theirs);
      await endTurn(sessionId, 1, "completed");
      await marksPass();
      await marksPass();
      expect(shown()).toEqual(["white_check_mark", "white_check_mark"]);
      await db.insert(schema.sessionShares).values({
        sessionId,
        ownerId: fixture.workspaceId,
        workspaceId: fixture.workspaceId,
        scope: "team",
      });
      await outboxPass();
      slack.failures.set("reactions.remove", "internal_error");
      await marksPass();
      expect(shown()).toHaveLength(2);
      slack.failures.clear();
      await waitOver();
      await marksPass();
      expect(slack.reactions).toEqual([theirs]);

      await db.update(schema.sessionShares).set({ scope: "workspace" });
      await setTurn(sessionId, "running");
      const calls = reactionCalls().length;
      await marksPass();
      expect(reactionCalls()).toHaveLength(calls);
      expect(slack.reactions).toEqual([theirs]);
    });

    test("a send that failed is made again as the work stands then, and leaves the last emoji alone", async () => {
      const { sessionId } = await asked();
      slack.failures.set("reactions.add", "internal_error");
      await marksPass();
      expect(shown()).toEqual([]);
      // Not before its wait is over.
      slack.failures.clear();
      await marksPass();
      expect(shown()).toEqual([]);
      await askQuestion(sessionId);
      await waitOver();
      await marksPass();
      expect(shown()).toEqual(["raising_hand"]);
      // The new one goes on, the old one cannot be taken off yet.
      slack.failures.set("reactions.remove", "internal_error");
      await endTurn(sessionId, 1, "completed");
      await db.update(pendingRequests).set({ expiresAt: new Date(0) });
      await marksPass();
      expect(shown()).toEqual(["raising_hand", "white_check_mark"]);
      slack.failures.clear();
      await waitOver();
      await marksPass();
      expect(shown()).toEqual(["white_check_mark"]);
    });

    test("a try that ended before Slack's answer was kept leaves no emoji behind", async () => {
      const { sessionId } = await asked();
      const [due] = await slackRequestMarksDue(db, 10);
      if (due === undefined) throw new Error("no mark is due");
      expect(await holdSlackRequestMark(db, due)).toBe(true);
      // Another pass reading the same mark does not have it too.
      expect(await holdSlackRequestMark(db, due)).toBe(false);
      slack.reactions.push({
        appId: APP_ID,
        channelId: CHANNEL,
        ts: THREAD,
        name: "eyes",
      });
      await endTurn(sessionId, 1, "completed");
      await waitOver();
      await marksPass();
      expect(shown()).toEqual(["white_check_mark"]);
      // The try that was cut off settles late: nothing of it is kept.
      await settleSlackRequestMark(db, due, { kind: "shown" });
      await marksPass();
      expect(shown()).toEqual(["white_check_mark"]);
    });

    test("an emoji Slack takes no more changes no work: the answer still goes out", async () => {
      const { sessionId } = await asked();
      slack.failures.set("reactions.add", "message_not_found");
      await marksPass();
      await endTurn(sessionId, 1, "completed", [[text("Done.")]]);
      await outboxPass();
      expect(postedLines()).toEqual(["Done."]);
      const calls = reactionCalls().length;
      await waitOver();
      await marksPass();
      expect(reactionCalls()).toHaveLength(calls);
    });

    test("an app that may put no emoji on is asked for none", async () => {
      const fixture = await agentInSlack();
      await db
        .update(slackApps)
        .set({ botScopes: ["chat:write"] })
        .where(eq(slackApps.agentId, fixture.agentId));
      await mention(fixture, THREAD);
      await marksPass();
      expect(reactionCalls()).toEqual([]);
      expect(await db.select().from(slackRequestMarks)).toEqual([]);
    });

    test("in a channel an emergency stop is on, the agent takes off that it is at work, and puts none on", async () => {
      const { sessionId } = await asked();
      await marksPass();
      expect(shown()).toEqual(["eyes"]);
      await db.update(surfaceBindings).set({
        emergencyStoppedAt: new Date(),
        emergencyStopReason: "checking",
        emergencyStopPriorMode: "on",
        mode: "off",
      });
      await endTurn(sessionId, 1, "completed");
      await marksPass();
      expect(shown()).toEqual([]);
      await marksPass();
      expect(shown()).toEqual([]);
      await db.update(surfaceBindings).set({
        emergencyStoppedAt: null,
        emergencyStopReason: null,
        emergencyStopPriorMode: null,
        mode: "on",
      });
      await marksPass();
      expect(shown()).toEqual(["white_check_mark"]);
    });
  });

  // Whoever puts the bell on a message that asked for work is told of its end.
  describe("the bell on the message that asked", () => {
    const tells = () => createPostgresSlackFinishTells(db);
    const bell = (fixture: Fixture, slackUserId = PERSON, ts = THREAD) =>
      tells().tellWhenDone({
        workspaceId: fixture.workspaceId,
        teamId: TEAM,
        channelId: CHANNEL,
        agentId: fixture.agentId,
        ts,
        slackUserId,
      });
    const wishes = () => db.select().from(schema.slackFinishTells);
    const secrets = () => createPostgresSecretStore(db, key);
    /** The pass a role makes: the answers, who is owed a line, their sends. */
    const pass = async () => {
      await outboxPass();
      await slackFinishTellsStep({
        db,
        outbox: createPostgresSlackOutboxStore(db),
        slack: createSlackBotApi({ apiUrl: slack.url }),
        botToken: (workspaceId, slackAppId) =>
          slackBotToken(secrets(), workspaceId, slackAppId),
        logger,
        limit: 10,
        deadline: Date.now() + 10_000,
      });
      const { mayReadFinished } = wireOutboxReadChecks(
        {
          db,
          apiUrl: slack.url,
          appStore: createPostgresSlackAppStore(db, key),
          secrets,
          logger,
        },
        new AbortController().signal,
      );
      await outboxPass({ mayReadFinished });
    };
    // To the person's id, or in the app's DM with them.
    const told = () =>
      posted().filter(({ channelId }) => /^[UD]/.test(channelId));
    const dmOf = (slackUserId: string) => `D${slackUserId.slice(1)}`;
    const toldPeople = () =>
      told()
        .map(({ channelId }) => channelId)
        .sort();
    const asked = async () => {
      const fixture = await agentInSlack();
      await mention(fixture, THREAD);
      return { fixture, sessionId: await sessionOf(fixture) };
    };
    const finish = (sessionId: string) =>
      endTurn(sessionId, 1, "completed", [[text("The secret plan.")]]);

    test("each is told once the work is done, by a link to the answer and none of its words", async () => {
      const { fixture, sessionId } = await asked();
      await bell(fixture);
      await bell(fixture);
      await bell(fixture, STRANGER);
      await setTurn(sessionId, "running");
      await pass();
      expect(told()).toEqual([]);

      await finish(sessionId);
      await pass();
      expect(toldPeople()).toEqual([dmOf(PERSON), dmOf(STRANGER)]);
      const [answer] = posted().filter(
        ({ channelId }) => channelId === CHANNEL,
      );
      expect(answer?.text).toStartWith("The secret plan.");
      for (const line of told()) {
        expect(JSON.stringify(line)).toContain(
          `p${answer?.ts.replace(".", "")}`,
        );
        expect(JSON.stringify(line)).not.toContain("The secret plan.");
      }

      // Put on again, or another pass: no one is told twice.
      await bell(fixture);
      await pass();
      await pass();
      expect(told()).toHaveLength(2);
      expect(await wishes()).toEqual([]);
      // It asked for nothing: the work has the one turn it had.
      expect(await db.select().from(turns)).toHaveLength(1);
    });

    test("on work already done, its person is told at once", async () => {
      const { fixture, sessionId } = await asked();
      await finish(sessionId);
      await pass();
      expect(told()).toEqual([]);
      await bell(fixture);
      await pass();
      expect(toldPeople()).toEqual([dmOf(PERSON)]);
    });

    test("work that left its thread is told of to no one, whenever the bell was put on", async () => {
      const { fixture, sessionId } = await asked();
      await bell(fixture);
      await db.insert(schema.sessionShares).values({
        sessionId,
        ownerId: fixture.workspaceId,
        workspaceId: fixture.workspaceId,
        scope: "team",
      });
      await outboxPass();
      await finish(sessionId);
      await pass();
      await bell(fixture);
      await bell(fixture, STRANGER);
      await pass();
      await db.update(schema.sessionShares).set({ scope: "workspace" });
      await bell(fixture);
      await pass();
      expect(told()).toEqual([]);
      expect(await wishes()).toEqual([]);
    });

    test("work cut short is told of to no one", async () => {
      const { fixture, sessionId } = await asked();
      await bell(fixture);
      await endTurn(sessionId, 1, "failed");
      await pass();
      expect(told()).toEqual([]);
    });

    test("only those who may read the channel as it is sent are told", async () => {
      const { fixture, sessionId } = await asked();
      const [guest, other, left] = ["U0GUEST", "U0OTHERORG", "U0LEFT"];
      slack.users.set(guest, { isRestricted: true });
      slack.users.set(other, { teamId: "T0OTHERORG" });
      for (const who of [PERSON, guest, other, left]) await bell(fixture, who);
      const room = {
        id: CHANNEL,
        name: "ops",
        isPrivate: true,
        isArchived: false,
        members: [APP_ID],
        people: [PERSON, guest, other],
      };
      slack.conversations.push(room);
      slack.channels.set(CHANNEL, { isPrivate: true });
      try {
        await finish(sessionId);
        await pass();
        expect(toldPeople()).toEqual([dmOf(PERSON)]);
      } finally {
        slack.conversations.splice(slack.conversations.indexOf(room), 1);
        slack.channels.delete(CHANNEL);
      }
    });

    test("on a message that asked for no work, nothing is kept", async () => {
      const { fixture } = await asked();
      await bell(fixture, PERSON, "100.000900");
      expect(await wishes()).toEqual([]);
    });
  });
});
