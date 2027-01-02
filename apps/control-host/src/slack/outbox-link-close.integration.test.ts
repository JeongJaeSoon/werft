import { beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  SLACK_NOTICE_MESSAGES,
  TASK_CLOSING_DEFAULT,
  TASK_LIMITS_DEFAULT,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  attempts,
  createPostgresSlackOutboxStore,
  events,
  pendingRequests,
  receipts,
  sessionLinks,
  sessions,
  slackOutbox,
  surfaceBindings,
  turns,
} from "@werft-ai/db";
import { settleSession } from "@werft-ai/db/testing/sessions";
import { and, asc, eq, sql } from "drizzle-orm";
import { TEST_RUNTIMES } from "../testing/catalog.ts";
import { copyFirstTurn } from "../testing/copy-first-turn.ts";
import {
  seedSettings,
  settingsCatalog,
  settingsDocument,
} from "../testing/settings.ts";
import {
  agentInSlack,
  askFrom,
  db,
  ENGINES,
  endTurn,
  mention,
  outboxPass,
  PERSON,
  posted,
  rows,
  sessionOf,
  slack,
  THREAD,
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

describe.each(ENGINES)("a link's posting columns on %s", (engine) => {
  useDatabase(engine);

  /** Turn `sequence` waits on one permission request, its card unsent. */
  async function waitOnPermission(sessionId: string, sequence: number) {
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
      .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, sequence)))
      .returning({ id: turns.id });
    await db.insert(pendingRequests).values({
      requestId: `toolu:${sequence}`,
      sessionId,
      turnId: turn?.id ?? 0,
      attemptId,
      kind: "permission",
      payload: { kind: "permission", tool: "Bash", input: { command: "ls" } },
      inputHash: "h",
      expiresAt: new Date(Date.now() + 60_000),
    });
    await settleSession(db, sessionId);
  }

  const kinds = async () =>
    [...new Set((await rows()).map((row) => row.kind))].sort();
  // Each row as its kind and the turn or request it is of; a start line
  // (one per link) as itself.
  const sent = async () =>
    (await rows())
      .map((row) =>
        row.dedupeKey.startsWith("work_start:")
          ? "work_start"
          : `${row.kind}:${row.dedupeKey.split(":").at(-1)}`,
      )
      .sort();

  // Each column gates its own kinds.
  test.each([
    [
      "the columns' defaults",
      async () => {},
      ["input_notice:2", "instruction:2", "reply:1", "reply:2"],
    ],
    [
      "every column off, as a link that hears of nothing",
      () =>
        db.update(sessionLinks).set({
          reportMode: "none",
          mirrorInstructions: false,
          postPrompts: false,
        }),
      [],
    ],
    [
      "mirror_instructions off",
      () => db.update(sessionLinks).set({ mirrorInstructions: false }),
      ["input_notice:2", "reply:1", "reply:2"],
    ],
    [
      "post_prompts off",
      () => db.update(sessionLinks).set({ postPrompts: false }),
      ["instruction:2", "reply:1", "reply:2"],
    ],
    // Each turn here ends with nothing left to run, so every mode but none
    // posts both replies (the modes differ on a turn the work
    // goes on past). progress adds its message, from the first turn it sees
    // unfinished; notify_only no start line, the call having its emoji.
    [
      "report_mode progress on the link",
      () => db.update(sessionLinks).set({ reportMode: "progress" }),
      [
        "input_notice:2",
        "instruction:2",
        "progress:2",
        "progress:2",
        // Turn 2 waiting on a person: its key ends in what it waits for.
        "progress:permission",
        "reply:1",
        "reply:2",
      ],
    ],
    [
      "report_mode notify_only on the channel, unset on the link",
      () => db.update(surfaceBindings).set({ reportMode: "notify_only" }),
      ["input_notice:2", "instruction:2", "reply:1", "reply:2"],
    ],
    [
      "report_mode none",
      () => db.update(sessionLinks).set({ reportMode: "none" }),
      ["input_notice:2", "instruction:2"],
    ],
  ] as const)(
    "%s: the thread gets what its columns allow",
    async (_, set, expected) => {
      const fixture = await agentInSlack();
      await mention(fixture, THREAD);
      const sessionId = await sessionOf(fixture);
      await set();
      await endTurn(sessionId, 1, "completed", [[text("First.")]]);
      await outboxPass();
      await askFrom(sessionId, 2, "web", "Add a test", true);
      await outboxPass();
      await waitOnPermission(sessionId, 2);
      await outboxPass();
      await endTurn(sessionId, 2, "completed", [[text("Added.")]]);
      await outboxPass();

      expect(await sent()).toEqual([...expected]);
      // A progress message is one post; its later updates edit it.
      const progress = expected.filter((row) => row.startsWith("progress:"));
      expect(posted()).toHaveLength(
        expected.length - progress.length + Math.min(progress.length, 1),
      );
    },
  );

  test("a reply, an instruction or a card whose column was turned off while it waited is not sent", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await endTurn(sessionId, 1, "completed", [[text("First.")]]);
    await askFrom(sessionId, 2, "web", "Add a test", true);
    await waitOnPermission(sessionId, 2);
    await outboxPass({ botToken: null });
    await outboxPass({ botToken: null });
    expect(await kinds()).toEqual(["input_notice", "instruction", "reply"]);

    await db.update(sessionLinks).set({
      reportMode: "none",
      mirrorInstructions: false,
      postPrompts: false,
    });
    await outboxPass();
    expect(posted()).toEqual([]);
    expect(
      (await rows())
        .map(({ kind, status, errorCode }) => [kind, status, errorCode])
        .sort(),
    ).toEqual([
      ["input_notice", "failed", "not_addressed"],
      ["instruction", "failed", "not_addressed"],
      ["reply", "failed", "not_addressed"],
    ]);
  });

  // A task whose work goes on past a turn. per_step posts each
  // turn's end; progress and notify_only the task's own: each failure, and
  // the reply of the turn that leaves nothing to run, once.
  test.each([
    ["per_step", ["failure_notice:2", "reply:1", "reply:3"]],
    ["progress", ["failure_notice:2", "reply:3"]],
    ["notify_only", ["failure_notice:2", "reply:3"]],
  ] as const)(
    "%s: what a task of three turns reports",
    async (reportMode, expected) => {
      const fixture = await agentInSlack();
      await mention(fixture, THREAD);
      const sessionId = await sessionOf(fixture);
      await db
        .update(sessionLinks)
        .set({ reportMode, mirrorInstructions: false, postPrompts: false });
      await askFrom(sessionId, 2, "web", "Then this", true);
      await endTurn(sessionId, 1, "completed", [[text("First.")]]);
      await outboxPass();
      await endTurn(sessionId, 2, "failed");
      await outboxPass();
      await askFrom(sessionId, 3, "web", "And last", true);
      await outboxPass();
      await endTurn(sessionId, 3, "completed", [[text("Last.")]]);
      await outboxPass();
      // Another pass at the same end adds nothing.
      await outboxPass();
      expect(
        (await sent()).filter((row) => !row.startsWith("progress:")),
      ).toEqual([...expected]);
    },
  );

  test.each([
    ["progress", false, 1],
    ["notify_only", false, 1],
    ["per_step", false, 0],
    // The card is the line: it says the same.
    ["progress", true, 0],
  ] as const)(
    "%s, post_prompts %s: a task that waits on a person says so %d time(s)",
    async (reportMode, postPrompts, lines) => {
      const fixture = await agentInSlack();
      await mention(fixture, THREAD);
      const sessionId = await sessionOf(fixture);
      await db.update(sessionLinks).set({ reportMode, postPrompts });
      await waitOnPermission(sessionId, 1);
      await db
        .update(sessions)
        .set({ status: "running" })
        .where(eq(sessions.id, sessionId));
      await outboxPass();
      // Still waiting, and a turn queued behind the wait: no line again.
      await askFrom(sessionId, 2, "web", "Meanwhile", true);
      await outboxPass();
      await outboxPass();
      const said = (await rows()).filter((row) =>
        row.dedupeKey.startsWith("needs_person:"),
      );
      expect(said).toHaveLength(lines);
      for (const row of said) {
        expect(row.dedupeKey).toEndWith(":needs_input:1:1");
        expect(row.body).toMatchObject({
          text: `<@${PERSON}> ${SLACK_NOTICE_MESSAGES.ko.needsPersonInput}`,
          mention_user_ids: [PERSON],
        });
      }
      const lined = posted().filter((message) =>
        message.text.includes(SLACK_NOTICE_MESSAGES.ko.needsPersonInput),
      );
      expect(lined).toHaveLength(lines);
      for (const message of lined) {
        expect(message.text).toStartWith(`<@${PERSON}> `);
      }
    },
  );

  test("the same turn asking again once its first question is answered says so again", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await db
      .update(sessionLinks)
      .set({ reportMode: "progress", postPrompts: false });
    await waitOnPermission(sessionId, 1);
    await db
      .update(sessions)
      .set({ status: "running" })
      .where(eq(sessions.id, sessionId));
    await outboxPass();
    const [first] = await db.select().from(pendingRequests);
    if (!first) throw new Error("no request");
    await db
      .update(pendingRequests)
      .set({ resolvedAt: new Date(), answeredAt: new Date() });
    await db.insert(pendingRequests).values({
      ...first,
      requestId: "toolu:again",
      resolvedAt: null,
      answeredAt: null,
    });
    await outboxPass();
    await outboxPass();
    expect(
      (await rows())
        .filter((row) => row.dedupeKey.startsWith("needs_person:"))
        .map((row) => row.dedupeKey.split(":").slice(2).join(":")),
    ).toEqual(["needs_input:1:1", "needs_input:1:2"]);
  });

  test("a turn the work goes on past whose next one ends of unknown outcome still gets its reply", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await db.update(sessionLinks).set({
      reportMode: "progress",
      mirrorInstructions: false,
      postPrompts: false,
    });
    await askFrom(sessionId, 2, "web", "Then this", true);
    await endTurn(sessionId, 1, "completed", [[text("First.")]]);
    await outboxPass();
    // Recovery may yet cancel turn 2: turn 1 is then the last to end.
    await db
      .update(turns)
      .set({ status: "outcome_unknown", endedAt: new Date() })
      .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 2)));
    await outboxPass();
    await outboxPass();
    expect(
      (await sent()).filter((row) => !row.startsWith("progress:")),
    ).toEqual(["failure_notice:2", "reply:1"]);
  });

  test("a task that needs a person to recover says so once a wait, its turn's second wait too, per_step not", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await db.update(sessionLinks).set({ reportMode: "notify_only" });
    // As each path that holds a session records the hold on its stream.
    const hold = async () => {
      await db
        .update(sessions)
        .set({ admissionState: "recovery_required" })
        .where(eq(sessions.id, sessionId));
      await db.insert(events).values({
        sessionId,
        type: "status",
        payload: { phase: "failed", admission_state: "recovery_required" },
      });
    };
    await hold();
    await outboxPass();
    await outboxPass();
    const said = () =>
      rows().then((all) =>
        all
          .filter((row) => row.dedupeKey.startsWith("needs_person:"))
          .map((row) => row.dedupeKey.split(":").slice(2).join(":")),
      );
    const told = () =>
      posted().filter((message) =>
        // Its only turn never answered, so the next message starts over.
        message.text.includes(SLACK_NOTICE_MESSAGES.ko.startFresh),
      );
    const first = await said();
    expect(first).toEqual([expect.stringMatching(/^recovery:1:\d{13}$/)]);
    expect(told()).toHaveLength(1);

    // A rename copies the admission into a status event; an archive takes
    // the stream's rows away. Neither is a new hold, and nor is the state
    // written again.
    await db.insert(events).values({
      sessionId,
      type: "status",
      payload: { phase: "failed", admission_state: "recovery_required" },
    });
    await outboxPass();
    await db
      .update(sessions)
      .set({ title: "Renamed", admissionState: "recovery_required" })
      .where(eq(sessions.id, sessionId));
    await outboxPass();
    await db.delete(events).where(eq(events.sessionId, sessionId));
    await outboxPass();
    expect(await said()).toEqual(first);
    // retry_restore lets it go on with the same turns, and it fails again.
    await db
      .update(sessions)
      .set({ admissionState: "active" })
      .where(eq(sessions.id, sessionId));
    await outboxPass();
    await hold();
    await outboxPass();
    await outboxPass();
    const both = await said();
    expect(both).toHaveLength(2);
    expect(both).toEqual(expect.arrayContaining(first));
    expect(told()).toHaveLength(2);

    // A wait begun before its time was kept: told by its turn alone.
    await db.delete(slackOutbox);
    await db
      .update(sessions)
      .set({ recoverySince: null })
      .where(eq(sessions.id, sessionId));
    await outboxPass();
    expect(await said()).toEqual(["recovery:1"]);

    await db.update(sessionLinks).set({ reportMode: "per_step" });
    await db.delete(slackOutbox);
    await outboxPass();
    expect(await said()).toEqual([]);
  });
});

describe.each(ENGINES)("closing a closed session's link on %s", (engine) => {
  useDatabase(engine);

  const links = () =>
    db
      .select({
        id: sessionLinks.id,
        sessionId: sessionLinks.sessionId,
        closedAt: sessionLinks.closedAt,
        closedReason: sessionLinks.closedReason,
      })
      .from(sessionLinks)
      .orderBy(asc(sessionLinks.createdAt));

  // The state closeAtomic leaves; `byOwner` also writes its close receipt.
  async function closeSession(sessionId: string, byOwner: boolean) {
    const [session] = await db
      .update(sessions)
      .set({ admissionState: "closed", status: "stopped" })
      .where(eq(sessions.id, sessionId))
      .returning({ ownerId: sessions.ownerId });
    if (!session) throw new Error("no session");
    if (!byOwner) return;
    const receiptId = randomUUID();
    await db.insert(receipts).values({
      id: receiptId,
      ownerId: session.ownerId,
      actor: null,
      requestId: null,
      operation: "close",
      targetRef: { session_id: sessionId, turn_id: null, request_id: null },
      status: "succeeded",
      result: null,
    });
    await db.insert(schema.idempotencyKeys).values({
      principal: session.ownerId,
      operation: "close",
      resource: sessionId,
      key: randomUUID(),
      payloadHash: "h",
      receiptId,
    });
  }

  test("off by default: the link of a session that ended by itself stays open", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await endTurn(sessionId, 1, "completed", [[text("done")]]);
    await closeSession(sessionId, true);
    expect(await outboxPass()).toMatchObject({ sent: 1, linksClosed: 0 });
    expect(await outboxPass()).toMatchObject({ linksClosed: 0 });
    expect(await links()).toEqual([
      expect.objectContaining({
        sessionId,
        closedAt: null,
        closedReason: null,
      }),
    ]);
  });

  test("on: the link closes only once the last reply is enqueued, and that reply goes to its thread", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await endTurn(sessionId, 1, "completed", [[text("the last report")]]);
    await closeSession(sessionId, true);
    const outbox = createPostgresSlackOutboxStore(db);
    // Its reply is not in yet: nothing closes.
    expect(await outbox.closeFinishedLinks(10)).toBe(0);
    expect(
      await outboxPass({ botToken: null, closeLinks: true }),
    ).toMatchObject({ enqueued: 1, linksClosed: 1 });
    const [link] = await links();
    expect(link?.closedAt).toBeInstanceOf(Date);
    expect(link?.closedReason).toBe("completed");
    // The pending reply still goes: the send check does not read closed_at.
    expect(await outboxPass({ closeLinks: true })).toMatchObject({
      sent: 1,
      linksClosed: 0,
    });
    expect(posted().map((message) => [message.text, message.threadTs])).toEqual(
      [[expect.stringContaining("the last report"), THREAD]],
    );
  });

  test("on: a session closed with no owner's close receipt closes its link abandoned", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await endTurn(sessionId, 1, "completed", [[text("hi")]]);
    await closeSession(sessionId, false);
    await outboxPass({ closeLinks: true });
    expect((await links())[0]?.closedReason).toBe("abandoned");
  });

  test.each([false, true])(
    "on: a task stopped before its first turn closes its link as the task closed, cancelled (close receipt: %p)",
    async (byOwner) => {
      const fixture = await agentInSlack();
      await mention(fixture, THREAD);
      const sessionId = await sessionOf(fixture);
      await db
        .update(turns)
        .set({ status: "cancelled", terminalReason: "stop_requested" })
        .where(eq(turns.sessionId, sessionId));
      await closeSession(sessionId, byOwner);
      await db
        .update(sessions)
        .set({ taskClosedReason: "cancelled" })
        .where(eq(sessions.id, sessionId));
      await outboxPass({ closeLinks: true });
      expect(await links()).toEqual([
        expect.objectContaining({ sessionId, closedReason: "cancelled" }),
      ]);
    },
  );

  test("on: the same thread's next mention opens a new session on a new link", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const first = await sessionOf(fixture);
    await endTurn(first, 1, "completed", [[text("hi")]]);
    await closeSession(first, true);
    await outboxPass({ closeLinks: true });

    await mention(fixture, "100.000300");
    const all = await links();
    expect(all).toHaveLength(2);
    expect(all[0]).toMatchObject({
      sessionId: first,
      closedReason: "completed",
    });
    expect(all[1]).toMatchObject({ closedAt: null, closedReason: null });
    expect(all[1]?.sessionId).not.toBeNull();
    expect(all[1]?.sessionId).not.toBe(first);
  });

  test.each(["stopped", "paused", "recovery_required"] as const)(
    "on: a %s session keeps its link open",
    async (admissionState) => {
      const fixture = await agentInSlack();
      await mention(fixture, THREAD);
      const sessionId = await sessionOf(fixture);
      await endTurn(sessionId, 1, "completed", [[text("hi")]]);
      await db
        .update(sessions)
        .set({ admissionState })
        .where(eq(sessions.id, sessionId));
      expect(await outboxPass({ closeLinks: true })).toMatchObject({
        linksClosed: 0,
      });
      expect(await outboxPass({ closeLinks: true })).toMatchObject({
        linksClosed: 0,
      });
      expect(await links()).toEqual([
        expect.objectContaining({ closedAt: null, closedReason: null }),
      ]);
    },
  );

  test("on: a revoked link stays open, so its thread stays blocked", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await endTurn(sessionId, 1, "completed", [[text("hi")]]);
    await outboxPass({ closeLinks: true });
    await db.update(sessionLinks).set({ revokedAt: new Date() });
    await closeSession(sessionId, true);
    expect(await outboxPass({ closeLinks: true })).toMatchObject({
      linksClosed: 0,
    });
    await mention(fixture, "100.000300");
    expect(await links()).toEqual([
      expect.objectContaining({ sessionId, closedAt: null }),
    ]);
  });

  test("a closed link takes no new row but the notice of its own reply gone uncertain, once", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await endTurn(sessionId, 1, "completed", [[text("hi")]]);
    await closeSession(sessionId, true);
    await outboxPass({ botToken: null, closeLinks: true });
    const [link] = await links();
    const [reply] = await rows();
    if (!link?.closedAt || !reply) throw new Error("no closed link or reply");
    const outbox = createPostgresSlackOutboxStore(db);
    const entry = {
      workspaceId: reply.workspaceId,
      agentId: reply.agentId,
      appId: reply.slackAppId,
      installationId: reply.installationId,
      kind: "failure_notice" as const,
      channelId: reply.channelId,
      threadTs: reply.threadTs,
      surfaceUserId: null,
      sessionId,
      sessionLinkId: link.id,
      body: { tells: "outsideStopped" as const, text: "late" },
    };
    expect(await outbox.enqueue({ ...entry, dedupeKey: "late:1" })).toBe(
      "link_closed",
    );
    // Nor a key that names no row of this link, nor a malformed one.
    expect(
      await outbox.enqueue({
        ...entry,
        dedupeKey: `uncertain:${randomUUID()}`,
      }),
    ).toBe("link_closed");
    expect(
      await outbox.enqueue({ ...entry, dedupeKey: "uncertain:not-a-uuid" }),
    ).toBe("link_closed");

    await db
      .update(slackOutbox)
      .set({ status: "uncertain", errorCode: "unconfirmed" })
      .where(eq(slackOutbox.id, reply.id));
    await outboxPass({ closeLinks: true });
    await outboxPass({ closeLinks: true });
    const notices = (await rows()).filter(
      (row) => row.dedupeKey === `uncertain:${reply.id}`,
    );
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      sessionLinkId: link.id,
      threadTs: THREAD,
      status: "sent",
    });
  });

  test("on: a session closed by recovery with its turn still outcome_unknown closes its link, and says nothing of that turn", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await db
      .update(turns)
      .set({ status: "outcome_unknown", endedAt: new Date() })
      .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 1)));
    await closeSession(sessionId, false);
    expect(
      await outboxPass({ botToken: null, closeLinks: true }),
    ).toMatchObject({ enqueued: 0, linksClosed: 1 });
    expect((await links())[0]?.closedReason).toBe("abandoned");
    expect(await rows()).toEqual([]);
  });

  test("on: a link that reports no turns closes with its session, and turning reports on afterwards sends nothing", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    await db.update(sessionLinks).set({ reportMode: "none" });
    const sessionId = await sessionOf(fixture);
    await endTurn(sessionId, 1, "completed", [[text("unheard")]]);
    await closeSession(sessionId, true);
    expect(await outboxPass({ closeLinks: true })).toMatchObject({
      linksClosed: 1,
    });
    const before = await rows();

    await db.update(sessionLinks).set({ reportMode: "per_step" });
    expect(await outboxPass({ closeLinks: true })).toMatchObject({
      enqueued: 0,
      linksClosed: 0,
    });
    await outboxPass({ closeLinks: true });
    expect(await rows()).toEqual(before);
    expect(posted()).toEqual([]);
  });

  test("on: a closed thread that picks no mode takes nothing when the channel's mode or the agent's rollout changes", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await endTurn(sessionId, 1, "completed", [[text("Done.")]]);
    await closeSession(sessionId, true);
    expect(await outboxPass({ closeLinks: true })).toMatchObject({
      linksClosed: 1,
    });
    const before = await rows();
    const sent = posted().length;

    for (const reportMode of [
      "progress",
      "notify_only",
      "per_step",
      null,
    ] as const) {
      await db.update(surfaceBindings).set({ reportMode });
      expect(await outboxPass({ closeLinks: true })).toMatchObject({
        enqueued: 0,
        linksClosed: 0,
      });
    }
    await db.execute(sql`UPDATE agents SET conversation_rollout = 'on'`);
    expect(await outboxPass({ closeLinks: true })).toMatchObject({
      enqueued: 0,
      linksClosed: 0,
    });
    expect(await rows()).toEqual(before);
    expect(posted()).toHaveLength(sent);
  });
});

// A task closes on its pull request merged or closed, and on its
// requester's done or cancel; its progress message says so last.
describe.each(ENGINES)("a task's close on %s", (engine) => {
  useDatabase(engine);

  const closes = () => schema.createPostgresTaskCloses(db);

  const intervalOver = async () => {
    await db
      .update(slackOutbox)
      .set({ nextAttemptAt: sql`now()` })
      .where(eq(slackOutbox.kind, "progress"));
    await db.execute(
      sql`UPDATE slack_outbox_rate_blocks SET blocked_until = now() - interval '1 second'`,
    );
  };

  beforeEach(() => {
    slack.updates.length = 0;
  });

  /** A task in its thread: its progress message up, its one turn done. */
  const taskInThread = async (
    closing: typeof TASK_CLOSING_DEFAULT | null = TASK_CLOSING_DEFAULT,
  ) => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    // As spawn_task opens one: its rules and its interpretation together.
    await db
      .update(sessions)
      .set({
        taskClosing: closing,
        taskInterpretation:
          closing === null
            ? null
            : { goal: "g", doneWhen: "d", limits: { ...TASK_LIMITS_DEFAULT } },
      })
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

  let number = 0;
  const pullRequest = async (
    sessionId: string,
    state: "open" | "merged" | "closed",
  ) => {
    number += 1;
    const [session] = await db
      .select({ ownerId: sessions.ownerId })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    const id = randomUUID();
    await db.insert(schema.sessionOutcomes).values({
      id,
      ownerId: session?.ownerId ?? "",
      sessionId,
      type: "github_pull_request",
      url: `https://github.com/acme/app/pull/${number}`,
      externalId: String(number),
      state,
      stateChangedAt: new Date(),
    });
    return id;
  };
  const settle = (id: string, state: "merged" | "closed") =>
    db
      .update(schema.sessionOutcomes)
      .set({ state })
      .where(eq(schema.sessionOutcomes.id, id));

  const taskOf = async (sessionId: string) =>
    (
      await db
        .select({
          admission: sessions.admissionState,
          reason: sessions.taskClosedReason,
        })
        .from(sessions)
        .where(eq(sessions.id, sessionId))
    )[0];
  const linkOf = async () =>
    (
      await db
        .select({ closedReason: sessionLinks.closedReason })
        .from(sessionLinks)
    )[0];
  /** The message's updates once the outbox has run its course. */
  const lastWords = async () => {
    for (let pass = 0; pass < 3; pass += 1) {
      await intervalOver();
      await outboxPass({ closeLinks: true });
    }
    return slack.updates.map(({ text }) => text.split("\n")[0]);
  };

  test("its pull request merged: it closes as completed, the message says it is done, and the link closes so", async () => {
    const sessionId = await taskInThread();
    await pullRequest(sessionId, "merged");
    expect(await closes().closeOnPullRequests(10)).toBe(1);
    expect(await taskOf(sessionId)).toEqual({
      admission: "closed",
      reason: "completed",
    });
    expect(await lastWords()).toEqual([werftWord("done")]);
    expect(await linkOf()).toEqual({ closedReason: "completed" });
    // Closed once: a later pass finds nothing to close.
    expect(await closes().closeOnPullRequests(10)).toBe(0);
  });

  test("its pull request closed unmerged once its work is done: it closes as cancelled, and the message still says it is done", async () => {
    const sessionId = await taskInThread();
    await pullRequest(sessionId, "closed");
    expect(await closes().closeOnPullRequests(10)).toBe(1);
    expect(await taskOf(sessionId)).toEqual({
      admission: "closed",
      reason: "cancelled",
    });
    expect(await lastWords()).toEqual([werftWord("done")]);
    expect(await linkOf()).toEqual({ closedReason: "cancelled" });
  });

  test("of two pull requests one closed and one open, it waits; once the open one merges, it closes as completed", async () => {
    const sessionId = await taskInThread();
    await pullRequest(sessionId, "closed");
    const open = await pullRequest(sessionId, "open");
    expect(await closes().closeOnPullRequests(10)).toBe(0);
    expect(await taskOf(sessionId)).toEqual({
      admission: "active",
      reason: null,
    });
    await settle(open, "merged");
    expect(await closes().closeOnPullRequests(10)).toBe(1);
    expect(await taskOf(sessionId)).toEqual({
      admission: "closed",
      reason: "completed",
    });
  });

  test.each([
    [
      "a task whose event rules are off",
      { ...TASK_CLOSING_DEFAULT, eventRules: false },
    ],
    ["a session that is no task", null],
  ] as const)(
    "%s stays open on its merged pull request",
    async (_, closing) => {
      const sessionId = await taskInThread(closing);
      await pullRequest(sessionId, "merged");
      expect(await closes().closeOnPullRequests(10)).toBe(0);
      expect(await taskOf(sessionId)).toEqual({
        admission: "active",
        reason: null,
      });
    },
  );

  test.each([
    ["completed", werftWord("done")],
    // Its work was done by then.
    ["cancelled", werftWord("done")],
  ] as const)(
    "its requester's %s closes it so, once, and the message says it last",
    async (reason, said) => {
      const sessionId = await taskInThread();
      const [session] = await db
        .select({ ownerId: sessions.ownerId })
        .from(sessions)
        .where(eq(sessions.id, sessionId));
      const principal = { ownerId: session?.ownerId ?? "" };
      expect(await closes().close({ principal, sessionId, reason })).toBe(
        "closed",
      );
      expect(await taskOf(sessionId)).toEqual({ admission: "closed", reason });
      // A second press, of either button, finds it closed and keeps the first.
      expect(
        await closes().close({ principal, sessionId, reason: "cancelled" }),
      ).toBe("already_closed");
      expect(await taskOf(sessionId)).toEqual({ admission: "closed", reason });
      expect(await lastWords()).toEqual([said]);
      expect(await linkOf()).toEqual({ closedReason: reason });
    },
  );

  test("a session that is no task is not closed as one", async () => {
    const sessionId = await taskInThread(null);
    const [session] = await db
      .select({ ownerId: sessions.ownerId })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    expect(
      await closes().close({
        principal: { ownerId: session?.ownerId ?? "" },
        sessionId,
        reason: "completed",
      }),
    ).toBe("not_task");
    expect((await taskOf(sessionId))?.admission).toBe("active");
  });

  test("a message carries [Stop] and the move to a code channel while its work may go on, and no button once it is done", async () => {
    const actionsOf = (blocks: unknown) =>
      (typeof blocks === "string" ? JSON.parse(blocks) : blocks) as {
        type: string;
        elements?: { action_id?: string; value?: string }[];
      }[];
    const sessionId = await taskInThread();
    const [link] = await db.select({ id: sessionLinks.id }).from(sessionLinks);
    const [post] = posted();
    const buttons = actionsOf(
      (post as { options?: { blocks?: unknown } }).options?.blocks,
    ).find((block) => block.type === "actions")?.elements;
    expect(
      buttons?.map(({ action_id, value }) => [
        action_id,
        JSON.parse(value ?? ""),
      ]),
    ).toEqual([
      ["work.stop", { s: sessionId, r: link?.id }],
      ["code_channel.open", { s: sessionId, r: link?.id }],
    ]);
    await pullRequest(sessionId, "merged");
    await closes().closeOnPullRequests(10);
    await lastWords();
    const [closed] = slack.updates;
    expect(
      actionsOf(closed?.blocks).some((block) => block.type === "actions"),
    ).toBe(false);
  });
});
