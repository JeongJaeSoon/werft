import { beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  createSlackBotApi,
  reconcileSlackThreadStatuses,
  SLACK_CARD_SETTLE_TIMING,
  SLACK_THREAD_STATUS_TIMING,
  SlackApiError,
  type SlackBotApi,
  settleSlackCards,
  slackBotToken,
  writeSlackThreadStatuses,
} from "@werft-ai/chat-slack";
import { SLACK_NOTICE_MESSAGES } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  attempts,
  createDatabaseIdentityReader,
  createPostgresPendingRequests,
  createPostgresSecretStore,
  createPostgresSessionShareStore,
  createPostgresSlackOutboxStore,
  pendingRequests,
  SlackOutboxDmThreadError,
  sessionLinks,
  sessions,
  slackOutbox,
  slackThreadStatus,
  surfaceBindings,
  turns,
} from "@werft-ai/db";
import { redrawParkedCards } from "@werft-ai/db/testing/session-thread";
import { settleSession } from "@werft-ai/db/testing/sessions";
import {
  createAuthorizationPolicy,
  createPendingRequestService,
} from "@werft-ai/platform";
import { and, asc, eq, sql } from "drizzle-orm";
import { TEST_RUNTIMES } from "../testing/catalog.ts";
import { copyFirstTurn } from "../testing/copy-first-turn.ts";
import {
  seedSettings,
  settingsCatalog,
  settingsDocument,
} from "../testing/settings.ts";
import {
  addTurn,
  agentInSlack,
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

describe.each(ENGINES)("the Slack thread status on %s", (engine) => {
  useDatabase(engine);
  const W = SLACK_THREAD_STATUS_TIMING.windowMs;
  const LEASE = SLACK_THREAD_STATUS_TIMING.leaseMs;
  const GRACE = SLACK_THREAD_STATUS_TIMING.graceMs;

  const store = () => {
    const found = createPostgresSlackOutboxStore(db).threadStatus;
    if (!found) throw new Error("no thread status store");
    return found;
  };
  const statusRows = () =>
    db
      .select()
      .from(slackThreadStatus)
      .orderBy(asc(slackThreadStatus.sessionLinkId));
  const shown = () => slack.statuses.map((status) => status.status);
  const api = createSlackBotApi({ apiUrl: slack.url });
  const secrets = () => createPostgresSecretStore(db, key);

  // A first setStatus that waits until released, then calls the fake Slack;
  // the order the fake records is the order Slack applied them. Later calls
  // go straight through.
  function heldSlack() {
    const held: { status: string; release: () => Promise<void> }[] = [];
    let calls = 0;
    const slackApi: Pick<SlackBotApi, "setStatus"> = {
      setStatus: async (token, input) => {
        calls += 1;
        await Bun.sleep(3_000); // TEMP slow runner
        if (held.length > 0) return api.setStatus(token, input);
        return new Promise<void>((resolve, reject) => {
          held.push({
            status: input.status,
            release: async () => {
              await api.setStatus(token, input).then(resolve, reject);
            },
          });
        });
      },
    };
    return { held, slackApi, calls: () => calls };
  }
  // However long the writer takes to get there; only its ending first fails.
  const until = async (check: () => boolean, writing: Promise<unknown>) => {
    let ended = false;
    const done = () => {
      ended = true;
    };
    void writing.then(done, done);
    while (!check() && !ended) await Bun.sleep(10);
    if (!check()) throw new Error("condition never held");
  };
  const writer = (
    overrides: Partial<Parameters<typeof writeSlackThreadStatuses>[0]> = {},
  ) =>
    writeSlackThreadStatuses({
      store: store(),
      slack: api,
      botToken: (workspaceId, slackAppId) =>
        slackBotToken(secrets(), workspaceId, slackAppId),
      logger,
      batchSize: 10,
      deadline: Date.now() + 10_000,
      ...overrides,
    });
  // Moves every clock the rows hold back by `ms`, as if that long passed.
  const elapse = (ms: number) =>
    db.execute(sql`
      UPDATE slack_thread_status SET
        lease_expires_at = lease_expires_at - make_interval(secs => ${ms / 1000}),
        inflight_at = inflight_at - make_interval(secs => ${ms / 1000}),
        uncertain_latest_at = uncertain_latest_at - make_interval(secs => ${ms / 1000}),
        next_at = next_at - make_interval(secs => ${ms / 1000}),
        sent_at = sent_at - make_interval(secs => ${ms / 1000}),
        disabled_at = disabled_at - make_interval(secs => ${ms / 1000})`);

  async function sessionRow(sessionId: string) {
    const [session] = await db
      .select()
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    if (!session) throw new Error("no session");
    return session;
  }

  /** A request the session waits on: parked, so no live attempt is needed. */
  async function waitOnPerson(sessionId: string, requestId = "toolu:1") {
    const session = await sessionRow(sessionId);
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
      .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 1)))
      .returning({ id: turns.id });
    await db.insert(pendingRequests).values({
      requestId,
      sessionId,
      turnId: turn?.id ?? 0,
      attemptId,
      kind: "permission",
      payload: { kind: "permission", tool: "Bash", input: {} },
      inputHash: "h",
      expiresAt: new Date(Date.now() + 60_000),
      parkedAt: new Date(),
    });
    await settleSession(db, sessionId);
  }

  async function idleThread() {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await endTurn(sessionId, 1, "completed", [[text("hi")]]);
    return { fixture, sessionId };
  }

  test("the thread shows processing, then suspended on a request, then active; each once", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    expect(shown()).toEqual([]);
    expect(await outboxPass()).toMatchObject({ statuses: 1 });
    expect(shown()).toEqual(["processing"]);

    await waitOnPerson(sessionId);
    await outboxPass();
    expect(shown()).toEqual(["processing", "suspended"]);

    await db
      .update(pendingRequests)
      .set({ resolvedAt: new Date(), answeredAt: new Date() });
    await endTurn(sessionId, 1, "completed", [[text("done")]]);
    await outboxPass();
    await outboxPass();
    expect(shown()).toEqual(["processing", "suspended", "active"]);
    expect(slack.statuses.at(-1)).toEqual({
      channelId: CHANNEL,
      threadTs: THREAD,
      status: "active",
    });
  });

  // However the work ends, a progress link's thread goes back to
  // active: a session whose work ended reads idle or failed, whatever ended it.
  test.each([
    ["completes", { status: "completed" }],
    ["fails", { status: "failed" }],
  ] as const)(
    "a progress link's thread shows active once the work %s",
    async (_, end) => {
      const fixture = await agentInSlack();
      await mention(fixture, THREAD);
      const sessionId = await sessionOf(fixture);
      await db.update(sessionLinks).set({ reportMode: "progress" });
      await outboxPass();
      expect(shown()).toEqual(["processing"]);
      await db
        .update(turns)
        .set({ ...end, endedAt: new Date() })
        .where(eq(turns.sessionId, sessionId));
      await settleSession(db, sessionId);
      await outboxPass();
      await outboxPass();
      expect(shown()).toEqual(["processing", "active"]);
    },
  );

  test("a late active never lands after the suspended computed later, with two writers", async () => {
    const { sessionId } = await idleThread();
    const first = heldSlack();
    const writing = writer({ slack: first.slackApi });
    await until(() => first.held.length === 1, writing);
    expect(first.held[0]?.status).toBe("active");

    await waitOnPerson(sessionId);
    // The other replica finds the row leased and sends nothing.
    const second = heldSlack();
    expect(await writer({ slack: second.slackApi })).toMatchObject({
      claimed: 0,
    });
    expect(second.calls()).toBe(0);

    await first.held[0]?.release();
    // Its own next turn finds the row dirty again and sends what is now.
    expect(await writing).toMatchObject({ sent: 2 });
    expect(shown()).toEqual(["active", "suspended"]);
    const [row] = await statusRows();
    expect(row).toMatchObject({ sentStatus: "suspended" });
    expect(row?.sentRev).toBe(row?.dirtyRev);

    // Two replicas at once: one sends.
    await db
      .update(pendingRequests)
      .set({ resolvedAt: new Date(), answeredAt: new Date() });
    await endTurn(sessionId, 1, "completed");
    const [replicaA, replicaB] = await Promise.all([writer(), writer()]);
    expect((replicaA?.sent ?? 0) + (replicaB?.sent ?? 0)).toBe(1);
    expect(shown()).toEqual(["active", "suspended", "active"]);
  });

  test("a held send is not taken over before its lease and grace end; after, the latest goes again", async () => {
    const { sessionId } = await idleThread();
    const first = heldSlack();
    const writing = writer({ slack: first.slackApi });
    await until(() => first.held.length === 1, writing);
    await waitOnPerson(sessionId);

    // The lease ran out, the grace has not.
    await elapse(LEASE + GRACE / 2);
    expect(await writer()).toMatchObject({ claimed: 0, expired: 0 });
    expect(shown()).toEqual([]);

    // Past the grace the send's outcome is unknown: recorded, not resent
    // until the window has passed.
    await elapse(GRACE);
    expect(await writer()).toMatchObject({ expired: 1, claimed: 0 });
    expect((await statusRows())[0]).toMatchObject({
      uncertainRev: 1,
      inflightAt: null,
      claimToken: null,
    });
    await elapse(W);
    expect(await writer()).toMatchObject({ sent: 1 });
    expect(shown()).toEqual(["suspended"]);

    // The old call lands late, over the newer one; its fence fails, so the
    // row is uncertain again and the latest goes once more a window later.
    await first.held[0]?.release();
    expect(await writing).toMatchObject({ uncertain: 1 });
    expect(shown()).toEqual(["suspended", "active"]);
    const [row] = await statusRows();
    expect(row?.sentRev).toBe(row?.dirtyRev);
    expect(row?.uncertainLatestAt).not.toBeNull();
    expect(await writer()).toMatchObject({ claimed: 0 });
    await elapse(W);
    expect(await writer()).toMatchObject({ sent: 1 });
    expect(shown()).toEqual(["suspended", "active", "suspended"]);
    expect((await statusRows())[0]).toMatchObject({
      uncertainLatestAt: null,
      nextAt: null,
    });
  });

  test("a writer that died mid-send leaves its row resent a window later, the same value included", async () => {
    await idleThread();
    // The second pass settles the mark the first pass's post left.
    await outboxPass();
    await outboxPass();
    expect(shown()).toEqual(["active"]);
    const [claim] = await store().claim({
      limit: 1,
      leaseMs: LEASE,
      graceMs: GRACE,
    });
    // Nothing is due; force a claim as a writer would on a later change.
    expect(claim).toBeUndefined();
    await db.execute(
      sql`UPDATE slack_thread_status SET dirty_rev = dirty_rev + 1`,
    );
    const [dying] = await store().claim({
      limit: 1,
      leaseMs: LEASE,
      graceMs: GRACE,
    });
    if (!dying) throw new Error("nothing claimed");
    expect(await store().beginSend(dying, 15_000)).not.toBeNull();
    // It dies here; Slack may or may not have taken its call.
    await db.execute(sql`UPDATE slack_thread_status SET sent_rev = dirty_rev`);
    await elapse(LEASE + GRACE + 1_000);
    expect(await writer()).toMatchObject({ expired: 1, sent: 0 });
    await elapse(W);
    expect(await writer()).toMatchObject({ sent: 1 });
    expect(shown()).toEqual(["active", "active"]);
    expect((await statusRows())[0]).toMatchObject({ uncertainLatestAt: null });
  });

  test("timeouts in a row push the resend past the latest; a new one during the resend is kept", async () => {
    await idleThread();
    const timeout: Pick<SlackBotApi, "setStatus"> = {
      setStatus: async () => {
        throw new SlackApiError("agents.sessions.setStatus", "timeout", false);
      },
    };
    expect(await writer({ slack: timeout })).toMatchObject({ uncertain: 1 });
    // Four minutes on a send times out again (the row let go early here):
    // the bound moves to that send + W.
    await elapse(4 * 60_000);
    await db.update(slackThreadStatus).set({ nextAt: sql`now()` });
    expect(await writer({ slack: timeout })).toMatchObject({ uncertain: 1 });
    const { rows: bound } = (await db.execute(
      sql`SELECT uncertain_rev,
            next_at > now() + make_interval(secs => ${W / 1000 - 10}) AS later
          FROM slack_thread_status`,
    )) as unknown as { rows: { uncertain_rev: number; later: boolean }[] };
    expect(bound).toEqual([{ uncertain_rev: 2, later: true }]);
    expect(await writer()).toMatchObject({ claimed: 0 });

    // The resend succeeds while another writer records a new uncertainty:
    // the number moved, so the mark stays.
    await elapse(W);
    const late: Pick<SlackBotApi, "setStatus"> = {
      setStatus: async (token, input) => {
        const [current] = await statusRows();
        await store().uncertain(
          {
            sessionLinkId: current?.sessionLinkId ?? "",
            claimToken: randomUUID(),
          },
          new Date(),
          W,
        );
        await api.setStatus(token, input);
      },
    };
    expect(await writer({ slack: late })).toMatchObject({ sent: 1 });
    expect((await statusRows())[0]?.uncertainLatestAt).not.toBeNull();
  });

  test("a request that expires without a press turns the thread active on the next drain", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await waitOnPerson(sessionId);
    await outboxPass();
    expect(shown()).toEqual(["suspended"]);
    await endTurn(sessionId, 1, "completed");
    await outboxPass();
    expect(shown()).toEqual(["suspended"]);
    // Expiry is a clock, not a write: hide the trigger's mark.
    await db
      .update(pendingRequests)
      .set({ expiresAt: new Date(Date.now() - 1) });
    await db.execute(sql`UPDATE slack_thread_status SET sent_rev = dirty_rev`);
    await outboxPass();
    expect(shown()).toEqual(["suspended", "active"]);
  });

  test("a request parked in recovery shows active; a parked one otherwise suspended", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await waitOnPerson(sessionId);
    await db
      .update(sessions)
      .set({ admissionState: "paused", pauseReason: "awaiting_input" });
    await outboxPass();
    expect(shown()).toEqual(["suspended"]);
    await db.update(sessions).set({ admissionState: "recovery_required" });
    await outboxPass();
    expect(shown()).toEqual(["suspended", "active"]);
  });

  test("120 links are each reconciled once in three drains", async () => {
    const { fixture, sessionId } = await idleThread();
    const columns = async (table: string) =>
      (
        (await db.execute(
          sql`SELECT column_name FROM information_schema.columns
              WHERE table_name = ${table} AND column_name <> 'id'
              ORDER BY ordinal_position`,
        )) as unknown as { rows: { column_name: string }[] }
      ).rows.map(({ column_name }) => `"${column_name}"`);
    const sessionColumns = await columns("sessions");
    const linkColumns = (await columns("session_links")).filter(
      (column) =>
        !['"session_id"', '"surface_ref"', '"thread_id"'].includes(column),
    );
    for (let i = 0; i < 119; i += 1) {
      const id = randomUUID();
      await db.execute(
        sql.raw(`INSERT INTO sessions (id, ${sessionColumns.join(", ")})
          SELECT '${id}', ${sessionColumns.join(", ")} FROM sessions WHERE id = '${sessionId}'`),
      );
      await db.execute(
        sql.raw(`INSERT INTO session_links (id, session_id, surface_ref, thread_id, ${linkColumns.join(", ")})
          SELECT gen_random_uuid(), '${id}', '${CHANNEL}:${200 + i}.0', '${200 + i}.0', ${linkColumns.join(", ")}
          FROM session_links WHERE session_id = '${sessionId}'`),
      );
    }
    void fixture;
    await db.delete(slackThreadStatus);
    const passes = [];
    for (let i = 0; i < 3; i += 1) {
      passes.push(await reconcileSlackThreadStatuses({ store: store() }));
    }
    // Unreconciled first: the third pass takes the last 20, then the oldest.
    expect(passes.map((pass) => pass.checked)).toEqual([50, 50, 50]);
    const stamped = await statusRows();
    expect(stamped).toHaveLength(120);
    expect(stamped.every((row) => row.reconciledAt !== null)).toBe(true);
  });

  test("processing is sent again after 50 minutes, before Slack drops it", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    await outboxPass();
    await outboxPass();
    expect(shown()).toEqual(["processing"]);
    await elapse(51 * 60_000);
    await db.update(slackThreadStatus).set({ reconciledAt: null });
    await outboxPass();
    expect(shown()).toEqual(["processing", "processing"]);
  });

  test("a status Slack will not show stops nothing and is not asked again until a day passes or the app is verified again", async () => {
    const { sessionId } = await idleThread();
    slack.failures.set("agents.sessions.setStatus", "not_authorized");
    let calls = 0;
    const counting = {
      ...api,
      setStatus: (...args: Parameters<SlackBotApi["setStatus"]>) => {
        calls += 1;
        return api.setStatus(...args);
      },
    };
    expect(await outboxPass({ slack: counting })).toMatchObject({ sent: 1 });
    expect(calls).toBe(1);
    expect((await statusRows())[0]).toMatchObject({
      disabledReason: "not_authorized",
    });
    await askFrom(sessionId, 2, "web", "more", true);
    await outboxPass({ slack: counting });
    await outboxPass({ slack: counting });
    expect(calls).toBe(1);

    await elapse(24 * 60 * 60_000 + 1_000);
    await outboxPass({ slack: counting });
    expect(calls).toBe(2);
    const verifyApp = () =>
      db.execute(sql`UPDATE slack_installations SET verified_at = now()`);
    await verifyApp();
    await Bun.sleep(3_000); // TEMP slow runner
    await outboxPass({ slack: counting });
    expect(calls).toBe(3);
    // Refused again after that verify: not asked until the next one.
    await outboxPass({ slack: counting });
    expect(calls).toBe(3);

    // Any other failure only delays the status; the answers still go.
    await verifyApp();
    slack.failures.set("agents.sessions.setStatus", "internal_error");
    await endTurn(sessionId, 2, "completed", [[text("ok")]]);
    await db.update(slackThreadStatus).set({ nextAt: null });
    expect(await outboxPass({ slack: counting })).toMatchObject({
      statuses: 0,
    });
    expect(calls).toBe(4);
    expect(posted().map((message) => message.text.split("\n")[0])).toContain(
      "ok",
    );
    expect((await statusRows())[0]?.disabledReason).toBeNull();
  });

  test("a rate-limited status waits out Slack's Retry-After, not the shorter retry", async () => {
    await idleThread();
    slack.rateLimit("agents.sessions.setStatus", 120);
    expect(await outboxPass()).toMatchObject({ statuses: 0 });
    expect(shown()).toEqual([]);
    await elapse(31_000);
    await outboxPass();
    expect(shown()).toEqual([]);
    await elapse(90_000);
    await outboxPass();
    expect(shown()).toEqual(["active"]);
  });

  test("on a statuses-first pass a backlog of posts neither holds back the statuses nor runs more than one post past the deadline", async () => {
    const { sessionId } = await idleThread();
    for (const sequence of [2, 3]) {
      await askFrom(sessionId, sequence, "web", "more", true);
      await endTurn(sessionId, sequence, "completed", [[text("ok")]]);
    }
    const start = Date.now();
    let clock = start;
    const slow = {
      ...api,
      // Each post takes ten seconds of the pass.
      postMessage: (...args: Parameters<typeof api.postMessage>) => {
        clock += 10_000;
        return api.postMessage(...args);
      },
    };
    await outboxPass({
      slack: slow,
      deadline: start + 12_000,
      statusesFirst: true,
      now: () => clock,
    });
    expect(shown()).toEqual(["active"]);
    expect(posted()).toHaveLength(2);
    expect(clock - start).toBe(20_000);
    // The third is still pending, for a pass once its lease runs out.
    const { rows } = (await db.execute(
      sql`SELECT count(*)::int AS n FROM slack_outbox WHERE status = 'pending'`,
    )) as unknown as { rows: { n: number }[] };
    expect(rows[0]?.n).toBe(1);
  });

  test("a slow status that eats a short window leaves the posts to the next, posts-first pass", async () => {
    await idleThread();
    const start = Date.now();
    let clock = start;
    const slowStatus = {
      ...api,
      setStatus: (...args: Parameters<typeof api.setStatus>) => {
        clock += 10_000;
        return api.setStatus(...args);
      },
    };
    const pass = (statusesFirst: boolean) =>
      outboxPass({
        slack: slowStatus,
        deadline: clock + 3_000,
        statusesFirst,
        now: () => clock,
      });
    await pass(true);
    expect(shown()).toEqual(["active"]);
    expect(posted()).toHaveLength(0);
    // Due again, so a statuses-first pass would spend the window once more.
    await db.execute(
      sql`UPDATE slack_thread_status SET dirty_rev = dirty_rev + 1, sent_status = NULL`,
    );
    await pass(false);
    expect(posted()).toHaveLength(1);
  });

  test("a status row reached after the deadline is handed back, not sent late", async () => {
    const { sessionId } = await idleThread();
    // A copy of the session in a second thread.
    const columns = async (table: string, skip: string[]) =>
      (
        (await db.execute(
          sql`SELECT column_name FROM information_schema.columns
              WHERE table_name = ${table}`,
        )) as unknown as { rows: { column_name: string }[] }
      ).rows
        .map(({ column_name }) => column_name)
        .filter((column) => !skip.includes(column))
        .map((column) => `"${column}"`)
        .join(", ");
    const copy = randomUUID();
    const sessionRest = await columns("sessions", ["id"]);
    const linkRest = await columns("session_links", [
      "id",
      "session_id",
      "surface_ref",
      "thread_id",
    ]);
    await db.execute(
      sql.raw(`INSERT INTO sessions (id, ${sessionRest})
        SELECT '${copy}', ${sessionRest} FROM sessions WHERE id = '${sessionId}'`),
    );
    await db.execute(
      sql.raw(`INSERT INTO session_links (id, session_id, surface_ref, thread_id, ${linkRest})
        SELECT gen_random_uuid(), '${copy}', '${CHANNEL}:300.0', '300.0', ${linkRest}
        FROM session_links WHERE session_id = '${sessionId}'`),
    );
    expect(await statusRows()).toHaveLength(2);
    let late = false;
    const deadline = Date.now() + 10_000;
    const lateSlack = {
      ...api,
      setStatus: (...args: Parameters<SlackBotApi["setStatus"]>) => {
        late = true;
        return api.setStatus(...args);
      },
    };
    const pass = await writer({
      slack: lateSlack,
      deadline,
      now: () => (late ? deadline : Date.now()),
    });
    expect(pass).toMatchObject({ sent: 1, deferred: 1 });
    expect(shown()).toHaveLength(1);
    expect((await statusRows()).every((row) => row.claimToken === null)).toBe(
      true,
    );
    await writer();
    expect(shown()).toHaveLength(2);
  });

  test("each write that changes the session's state marks its thread due when it commits", async () => {
    const { sessionId } = await idleThread();
    await outboxPass();
    const rev = async () => Number((await statusRows())[0]?.dirtyRev);
    let last = await rev();
    const raised = async () => {
      const now = await rev();
      const moved = now > last;
      last = now;
      return moved;
    };
    await addTurn(sessionId, 2);
    expect(await raised()).toBe(true);
    await waitOnPerson(sessionId);
    expect(await raised()).toBe(true);
    await db.update(pendingRequests).set({ resolvedAt: new Date() });
    expect(await raised()).toBe(true);
    await endTurn(sessionId, 2, "completed");
    expect(await raised()).toBe(true);
    await db.update(sessions).set({ admissionState: "paused" });
    expect(await raised()).toBe(true);
    await db.update(sessions).set({ checkpointRevision: 7 });
    expect(await raised()).toBe(true);
    await db
      .update(sessions)
      .set({ executionRevokedAt: new Date(), executionRevokedReason: "test" });
    expect(await raised()).toBe(true);
    await db.update(sessionLinks).set({ muted: true });
    expect(await raised()).toBe(true);
    // No send in between: the writer reads the state once, at the end.
    expect(shown()).toEqual(["active"]);
  });

  test("a rolled-back write marks nothing; an unrelated session update marks nothing", async () => {
    const { sessionId } = await idleThread();
    await outboxPass();
    const before = (await statusRows())[0]?.dirtyRev;
    await db
      .transaction(async (tx) => {
        await tx
          .update(sessions)
          .set({ admissionState: "paused" })
          .where(eq(sessions.id, sessionId));
        throw new Error("rollback");
      })
      .catch(() => {});
    await db
      .update(sessions)
      .set({ revision: sql`${sessions.revision} + 1` })
      .where(eq(sessions.id, sessionId));
    expect((await statusRows())[0]?.dirtyRev).toBe(before);
  });
});

describe.each(ENGINES)("the Slack card settle on %s", (engine) => {
  useDatabase(engine);
  beforeEach(() => {
    slack.updates.length = 0;
  });
  const W = SLACK_CARD_SETTLE_TIMING.windowMs;
  const LEASE = SLACK_CARD_SETTLE_TIMING.leaseMs;
  const GRACE = SLACK_CARD_SETTLE_TIMING.graceMs;
  const api = createSlackBotApi({ apiUrl: slack.url });
  const secrets = () => createPostgresSecretStore(db, key);

  const cards = () => {
    const found = createPostgresSlackOutboxStore(db).cards;
    if (!found) throw new Error("no card store");
    return found;
  };
  const settler = (
    overrides: Partial<Parameters<typeof settleSlackCards>[0]> = {},
  ) =>
    settleSlackCards({
      store: cards(),
      slack: api,
      botToken: (workspaceId, slackAppId) =>
        slackBotToken(secrets(), workspaceId, slackAppId),
      logger,
      batchSize: 20,
      deadline: Date.now() + 10_000,
      ...overrides,
    });
  const cardRow = async () => {
    const [row] = await db
      .select()
      .from(slackOutbox)
      .where(eq(slackOutbox.kind, "input_notice"))
      .orderBy(asc(slackOutbox.seq));
    if (!row) throw new Error("no card row");
    return row;
  };
  // Moves every clock the card rows hold back by `ms`, as if that long passed.
  const elapse = (ms: number) =>
    db.execute(sql`
      UPDATE slack_outbox SET
        settle_lease_expires_at = settle_lease_expires_at - make_interval(secs => ${ms / 1000}),
        settle_inflight_at = settle_inflight_at - make_interval(secs => ${ms / 1000}),
        settle_uncertain_latest_at = settle_uncertain_latest_at - make_interval(secs => ${ms / 1000}),
        settle_next_at = settle_next_at - make_interval(secs => ${ms / 1000})`);
  type Block = {
    type: string;
    text?: { text: string };
    elements?: { type: string; text?: string; action_id?: string }[];
  };
  const updated = () =>
    slack.updates.map((update) => ({
      ts: update.ts,
      text: update.text,
      blocks: update.blocks as Block[],
    }));
  const lines = (blocks: Block[]) =>
    blocks.map(
      (block) =>
        block.text?.text ??
        block.elements
          ?.map((element) =>
            typeof element.text === "string" ? element.text : element.action_id,
          )
          .join(" | "),
    );

  /** A session waiting on `requestId`, its card posted. */
  async function cardThread(
    payload: Record<string, unknown> = {
      kind: "permission",
      tool: "Bash",
      input: { command: "npm test" },
    },
  ) {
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
      .returning({ id: turns.id, actorId: turns.actorId });
    await db.insert(pendingRequests).values({
      requestId: "toolu:1",
      sessionId,
      turnId: turn?.id ?? 0,
      attemptId,
      kind: payload.kind as string,
      payload,
      inputHash: "h",
      expiresAt: new Date(Date.now() + 60_000),
    });
    await settleSession(db, sessionId);
    await outboxPass();
    await Bun.sleep(3_000); // TEMP slow runner
    await outboxPass();
    const [card] = posted();
    if (!card) throw new Error("no card posted");
    return { fixture, sessionId, session, card, actorId: turn?.actorId ?? "" };
  }

  /** What the web answer path writes: the person, from the web surface. */
  const answerOn = (
    surface: "web" | "slack",
    userId: string,
    answer: Record<string, unknown>,
  ) =>
    db
      .update(pendingRequests)
      .set({
        answer,
        answeredAt: new Date(),
        resolvedAt: new Date(),
        answerSurface: surface,
        answerDecisionId: randomUUID(),
        answeredBy: {
          principal:
            surface === "web"
              ? { kind: "user", id: userId }
              : { kind: "installation", id: randomUUID() },
          actor_user_id: userId,
          agent_id: null,
        },
      })
      .where(eq(pendingRequests.requestId, "toolu:1"));

  const PARKED_UNTIL = new Date(Date.now() + 7 * 86_400_000);
  const NEW_TIME = `<!date^${Math.floor(PARKED_UNTIL.getTime() / 1000)}^`;
  /** What a park writes about the card's request. */
  const park = async () => {
    const [request] = await db.select().from(pendingRequests);
    await db
      .update(pendingRequests)
      .set({ expiresAt: PARKED_UNTIL, parkedAt: new Date() });
    await db.transaction((tx) =>
      redrawParkedCards(tx, {
        sessionId: request?.sessionId ?? "",
        requestIds: ["toolu:1"],
      }),
    );
  };

  test("a card parked before it is posted ends with the new expiry", async () => {
    // Long, so the post stays held however slow the steps before the park are.
    slack.rateLimit("chat.postMessage", 600);
    await expect(cardThread()).rejects.toThrow("no card posted");
    await park();
    await db.execute(
      sql`UPDATE slack_outbox SET next_attempt_at = now() - interval '1 second'`,
    );
    await db.execute(
      sql`UPDATE slack_outbox_rate_blocks SET blocked_until = now() - interval '1 second'`,
    );
    for (let n = 0; n < 4; n++) await outboxPass();
    expect(updated()).toHaveLength(1);
    expect(JSON.stringify(updated()[0]?.blocks)).toContain(NEW_TIME);
  });

  test("a card parked while it is drawn is edited once, then once more a window later", async () => {
    await cardThread();
    await park();
    let edits = 0;
    await settler({
      // No time passes; a second edit would end the pass, not run on.
      deadline: 1,
      now: () => (edits < 2 ? 0 : 1),
      slack: {
        updateMessage: async () => {
          edits += 1;
          await Bun.sleep(4_000); // TEMP slow runner
          if (edits === 1) await park();
        },
      },
    });
    expect(edits).toBe(1);

    await elapse(W);
    await settler();
    await settler();
    expect(updated()).toHaveLength(1);
    expect(JSON.stringify(updated()[0]?.blocks)).toContain(NEW_TIME);
    expect(await cardRow()).toMatchObject({
      settleState: null,
      settleUncertainLatestAt: null,
    });
  });

  test("a park mark does not bring an ended request's card back", async () => {
    const { actorId } = await cardThread();
    await answerOn("web", actorId, { decision: "allow" });
    await outboxPass();
    await park();
    await outboxPass();
    await outboxPass();
    expect(JSON.stringify(updated().at(-1)?.blocks)).not.toContain(
      "permission.allow",
    );
    expect(await cardRow()).toMatchObject({
      settleRendered: "allowed",
      settleState: "settled",
    });
  });

  test("a permission allowed on the web: the next pass turns its Slack card into one line, once", async () => {
    const { card, actorId } = await cardThread();
    // An open card is no target, however many passes run.
    await outboxPass();
    await outboxPass();
    expect(updated()).toEqual([]);
    expect(await cardRow()).toMatchObject({
      settleRendered: "open",
      settleState: null,
    });

    await answerOn("web", actorId, { decision: "allow" });
    expect(await outboxPass()).toMatchObject({ cards: 1 });
    await outboxPass();
    expect(updated()).toHaveLength(1);
    const [update] = updated();
    expect(update?.ts).toBe(card.ts);
    expect(lines(update?.blocks ?? [])).toEqual([
      `✅ *웹에서 허용됨* · <@${PERSON}> | 명령 실행: npm test | <${CONSOLE}/sessions/${(await cardRow()).sessionId}|웹에서 열기>`,
    ]);
    expect(JSON.stringify(update?.blocks)).not.toContain("permission.allow");
    expect(update?.text).toStartWith(`*웹에서 허용됨* · <@${PERSON}>`);
    expect(await cardRow()).toMatchObject({
      settleRendered: "allowed",
      settleState: "settled",
    });
  });

  test("a question answered on the web keeps its words, with what was chosen and when under them, and nothing typed", async () => {
    const { actorId } = await cardThread({
      kind: "question",
      questions: [
        {
          question_id: "q1",
          prompt: "README 한국어 PR을 어떤 방식으로 진행할까요?",
          options: [
            { option_id: "main", label: "main에서 새 브랜치 (Recommended)" },
            { option_id: "here", label: "현재 브랜치에서 작업" },
          ],
          multi_select: false,
          allow_free_text: true,
        },
      ],
    });
    await answerOn("web", actorId, {
      answers: [
        {
          question_id: "q1",
          selected_option_ids: ["main"],
          free_text: "secret plan",
        },
      ],
    });
    await outboxPass();
    const [update] = updated();
    expect(lines(update?.blocks ?? [])).toEqual([
      `<@${PERSON}> 님, README 한국어 PR을 어떤 방식으로 진행할까요?`,
      expect.stringMatching(
        /^✅ ‘main에서 새 브랜치 \(Recommended\)’로 정함 · <!date\^/,
      ),
    ]);
    expect(JSON.stringify(update)).not.toContain("secret plan");
    expect(await cardRow()).toMatchObject({ settleRendered: "answered" });
  });

  test("an answer pressed in Slack draws the same card without 웹에서, and the drain leaves it", async () => {
    const { card, actorId } = await cardThread();
    await answerOn("slack", actorId, { decision: "deny" });
    // The press path: mark its own card, draw it now.
    expect(
      await cards().markDueAt({ channelId: CHANNEL, messageTs: card.ts }),
    ).toBe(true);
    expect(
      await settler({ only: { channelId: CHANNEL, messageTs: card.ts } }),
    ).toMatchObject({ sent: 1 });
    expect(lines(updated()[0]?.blocks ?? [])[0]).toStartWith(
      `🚫 *거절됨* · <@${PERSON}>`,
    );
    await outboxPass();
    // Pressed again after it settled: drawn the same, so nothing is sent.
    await cards().markDueAt({ channelId: CHANNEL, messageTs: card.ts });
    expect(
      await settler({ only: { channelId: CHANNEL, messageTs: card.ts } }),
    ).toMatchObject({ sent: 0, skipped: 1 });
    expect(updated()).toHaveLength(1);
  });

  test("a backlog of thread statuses leaves the cards half the window", async () => {
    const { sessionId } = await cardThread();
    // Three copies of the session in threads of their own, each status due.
    const columns = async (table: string, skip: string[]) =>
      (
        (await db.execute(
          sql`SELECT column_name FROM information_schema.columns
              WHERE table_name = ${table}`,
        )) as unknown as { rows: { column_name: string }[] }
      ).rows
        .map(({ column_name }) => column_name)
        .filter((column) => !skip.includes(column))
        .map((column) => `"${column}"`)
        .join(", ");
    const sessionRest = await columns("sessions", ["id"]);
    const linkRest = await columns("session_links", [
      "id",
      "session_id",
      "surface_ref",
      "thread_id",
    ]);
    for (const n of [1, 2, 3]) {
      const copy = randomUUID();
      await db.execute(
        sql.raw(`INSERT INTO sessions (id, ${sessionRest})
          SELECT '${copy}', ${sessionRest} FROM sessions WHERE id = '${sessionId}'`),
      );
      await db.execute(
        sql.raw(`INSERT INTO session_links (id, session_id, surface_ref, thread_id, ${linkRest})
          SELECT gen_random_uuid(), '${copy}', '${CHANNEL}:30${n}.0', '30${n}.0', ${linkRest}
          FROM session_links WHERE session_id = '${sessionId}'`),
      );
    }
    await answerOn("web", randomUUID(), { decision: "allow" });
    const start = Date.now();
    let clock = start;
    let statuses = 0;
    const slowStatus = {
      ...api,
      // Each status takes a second of the pass.
      setStatus: (...args: Parameters<typeof api.setStatus>) => {
        clock += 1_000;
        statuses += 1;
        return api.setStatus(...args);
      },
    };
    // The statuses-first step gets the first 4s of a 12s pass; the statuses
    // stop at 2s, and the card goes in the 2s left.
    await outboxPass({
      slack: slowStatus,
      deadline: start + 12_000,
      statusesFirst: true,
      now: () => clock,
    });
    expect(statuses).toBe(2);
    expect(updated()).toHaveLength(1);
  });

  test("expiry settles a card no one pressed", async () => {
    const first = await cardThread();
    await db
      .update(pendingRequests)
      .set({ expiresAt: new Date(Date.now() - 1000) });
    await outboxPass();
    expect(lines(updated()[0]?.blocks ?? [])[0]).toStartWith("🛑 *만료됨* |");
    expect(first.card.ts).toBe(updated()[0]?.ts ?? "");
  });

  test("a closed session settles a card no one pressed", async () => {
    const first = await cardThread();
    // What close-control writes: the session closed, its requests resolved.
    await db.update(sessions).set({ admissionState: "closed" });
    await db.update(pendingRequests).set({ resolvedAt: new Date() });
    await outboxPass();
    expect(updated()).toHaveLength(1);
    expect(first.card.ts).toBe(updated()[0]?.ts ?? "");
    expect(lines(updated()[0]?.blocks ?? [])[0]).toContain(
      "*더 이상 답할 수 없어요*",
    );
    expect(await cardRow()).toMatchObject({
      settleRendered: "closed",
      settleState: "settled",
    });
  });

  test("a card posted before the settle columns, whose request since expired, settles on the first pass", async () => {
    await cardThread();
    await db.update(slackOutbox).set({ settleRendered: null });
    await db
      .update(pendingRequests)
      .set({ expiresAt: new Date(Date.now() - 1000) });
    await outboxPass();
    expect(updated()).toHaveLength(1);
    expect(await cardRow()).toMatchObject({
      settleRendered: "expired",
      settleState: "settled",
    });
  });

  // A release before this one drew a card whose private channel requester
  // left with a label (and could narrow it to reject only). The values stay
  // readable so such a row is still picked up by a member change in its
  // channel and drawn again as posted.
  test.each(["open_requester_left", "reject_only_requester_left"] as const)(
    "a card a release before left as %s is drawn again as posted after a member change",
    async (left) => {
      const { card } = await cardThread();
      const row = await cardRow();
      await db
        .update(slackOutbox)
        .set({ settleRendered: left })
        .where(eq(slackOutbox.id, row.id));
      expect(
        await cards().markChoiceCardsDueIn({
          installationId: row.installationId,
          channelId: row.channelId,
          windowMs: W,
        }),
      ).toBe(1);
      await settler();
      expect(updated().at(-1)?.ts).toBe(card.ts);
      expect(updated().at(-1)?.blocks).toEqual(
        JSON.parse(card.options.blocks ?? "[]"),
      );
      expect(await cardRow()).toMatchObject({ settleRendered: "open" });
    },
  );

  test("a request parked in recovery keeps its card's buttons", async () => {
    await cardThread();
    await db.update(pendingRequests).set({ parkedAt: new Date() });
    await db.update(sessions).set({ admissionState: "recovery_required" });
    await outboxPass();
    await outboxPass();
    expect(updated()).toEqual([]);
  });

  test("a turn's notice from before the cards ends as one handled line once its turn waits no more", async () => {
    const { sessionId, actorId } = await cardThread();
    const row = await cardRow();
    const { id: _, seq: __, ...copy } = row;
    await db.insert(slackOutbox).values({
      ...copy,
      id: randomUUID(),
      dedupeKey: `input:${row.dedupeKey.split(":")[1]}:1`,
      slackTs: "200.000200",
      body: { text: "old notice", locale: "en", link_url: `${CONSOLE}/x` },
    });
    await answerOn("web", actorId, { decision: "allow" });
    await db
      .update(turns)
      .set({ status: "completed" })
      .where(eq(turns.sessionId, sessionId));
    await settleSession(db, sessionId);
    await outboxPass();
    const old = updated().find((update) => update.ts === "200.000200");
    expect(lines(old?.blocks ?? [])).toEqual([
      `✅ *Handled* | <${CONSOLE}/x|Open on the web>`,
    ]);
  });

  test("Slack errors: gone → abandoned, rate limit defers uncounted, refused blocks retried as text, five failures → abandoned", async () => {
    const { actorId } = await cardThread();
    await answerOn("web", actorId, { decision: "allow" });

    slack.rateLimit("chat.update", 120);
    expect(await settler()).toMatchObject({ deferred: 1, sent: 0 });
    const limited = await cardRow();
    expect(limited).toMatchObject({
      settleState: "due",
      settleAttempts: 0,
      settleError: "ratelimited",
    });
    expect(limited.settleNextAt?.getTime() ?? 0).toBeGreaterThan(
      Date.now() + 100_000,
    );
    // A new process reads the same wait.
    expect(await settler()).toMatchObject({ claimed: 0 });
    await elapse(130_000);

    let calls = 0;
    const refusing = (codes: string[]) => ({
      updateMessage: async (
        token: string,
        input: Parameters<NonNullable<SlackBotApi["updateMessage"]>>[1],
      ) => {
        const code = codes[calls];
        calls += 1;
        if (code !== undefined) {
          throw new SlackApiError("chat.update", code, true);
        }
        await api.updateMessage(token, input);
      },
    });
    expect(
      await settler({ slack: refusing(["invalid_blocks"]) }),
    ).toMatchObject({ sent: 1 });
    const fallback = updated().at(-1);
    if (!fallback) throw new Error("no text fallback");
    expect(fallback.blocks as unknown).toEqual([
      { type: "section", text: { type: "mrkdwn", text: fallback.text } },
    ]);
    expect(await cardRow()).toMatchObject({ settleState: "settled" });

    // Five failures in a row, then it is given up. (The card is put back to
    // open, as if Slack still showed the buttons.)
    const reopen = () =>
      db
        .update(slackOutbox)
        .set({ settleState: "due", settleRendered: "open", settleAttempts: 0 });
    await reopen();
    calls = 0;
    const failing = refusing(Array(10).fill("internal_error"));
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      expect(await settler({ slack: failing })).toMatchObject({ deferred: 1 });
      expect(await cardRow()).toMatchObject({ settleAttempts: attempt });
      await elapse(31 * 60_000);
    }
    expect(await settler({ slack: failing })).toMatchObject({ abandoned: 1 });
    expect(calls).toBe(5);

    // Gone for good: abandoned at once, never claimed again.
    await reopen();
    calls = 0;
    expect(
      await settler({ slack: refusing(["message_not_found"]) }),
    ).toMatchObject({ abandoned: 1 });
    expect(await cardRow()).toMatchObject({
      settleState: "abandoned",
      settleError: "message_not_found",
    });
    expect(await settler()).toMatchObject({ claimed: 0 });
  });

  test("a press and a pass at once write the card once", async () => {
    const { card, actorId } = await cardThread();
    await answerOn("web", actorId, { decision: "allow" });
    await cards().markDueAt({ channelId: CHANNEL, messageTs: card.ts });
    const passes = await Promise.all([
      settler(),
      settler({ only: { channelId: CHANNEL, messageTs: card.ts } }),
      settler(),
    ]);
    expect(passes.reduce((sum, pass) => sum + pass.sent, 0)).toBe(1);
    expect(updated()).toHaveLength(1);
  });

  test("a held edit is not taken over before its lease and grace end; after, the current card goes again", async () => {
    const { actorId } = await cardThread();
    await answerOn("web", actorId, { decision: "allow" });
    await cards().markDue();
    const [claim] = await cards().claim({
      limit: 1,
      leaseMs: LEASE,
      graceMs: GRACE,
    });
    if (!claim) throw new Error("no claim");
    expect(
      await cards().claim({ limit: 1, leaseMs: LEASE, graceMs: GRACE }),
    ).toEqual([]);
    await elapse(LEASE + 1000);
    expect(
      await cards().claim({ limit: 1, leaseMs: LEASE, graceMs: GRACE }),
    ).toEqual([]);
    await elapse(GRACE);
    // The first writer, late, finds its fence gone.
    expect(await settler()).toMatchObject({ sent: 1 });
    expect(await cards().beginSend(claim, 0)).toBeNull();
    expect(updated()).toHaveLength(1);
  });

  test("a writer that died mid-edit leaves its card resent a window later, settled or not; a new uncertainty during the resend is kept", async () => {
    const { actorId } = await cardThread();
    await answerOn("web", actorId, { decision: "allow" });
    expect(await settler()).toMatchObject({ sent: 1 });
    // A writer that began an edit and died: its inflight mark outlives the lease.
    await db.update(slackOutbox).set({ settleState: "due" });
    const [claim] = await cards().claim({
      limit: 1,
      leaseMs: LEASE,
      graceMs: GRACE,
    });
    if (!claim) throw new Error("no claim");
    expect(await cards().beginSend(claim, 0)).not.toBeNull();
    await elapse(LEASE + GRACE + 1000);
    await settler();
    expect(await cardRow()).toMatchObject({ settleUncertainRev: 1 });
    expect((await cardRow()).settleUncertainLatestAt).not.toBeNull();
    // Not before the window.
    expect(updated()).toHaveLength(1);
    await db.update(slackOutbox).set({ settleState: "settled" });
    await elapse(W);

    // The resend runs while another edit's outcome turns unknown.
    const raced = {
      updateMessage: async (
        token: string,
        input: Parameters<NonNullable<SlackBotApi["updateMessage"]>>[1],
      ) => {
        await api.updateMessage(token, input);
        await cards().uncertain(
          { id: claim.id, claimToken: randomUUID() },
          new Date(),
          W,
        );
      },
    };
    expect(await settler({ slack: raced })).toMatchObject({ sent: 1 });
    expect(updated()).toHaveLength(2);
    const after = await cardRow();
    expect(after.settleUncertainRev).toBe(2);
    expect(after.settleUncertainLatestAt).not.toBeNull();

    // A clean resend a window after the latest clears it.
    await elapse(W);
    expect(await settler()).toMatchObject({ sent: 1 });
    expect(await cardRow()).toMatchObject({
      settleUncertainLatestAt: null,
      settleState: "settled",
    });
    expect(await settler()).toMatchObject({ claimed: 0 });
  });

  test("timeouts in a row push the resend past the latest one", async () => {
    const { actorId } = await cardThread();
    await answerOn("web", actorId, { decision: "allow" });
    const timeout = {
      updateMessage: async () => {
        throw new SlackApiError("chat.update", "timeout", false, {
          failure: "timeout",
        });
      },
    };
    expect(await settler({ slack: timeout })).toMatchObject({ uncertain: 1 });
    await elapse(240_000);
    await db.update(slackOutbox).set({ settleNextAt: null });
    expect(await settler({ slack: timeout })).toMatchObject({ uncertain: 1 });
    const row = await cardRow();
    expect(row.settleUncertainRev).toBe(2);
    const waitMs =
      (row.settleNextAt?.getTime() ?? 0) -
      (row.settleUncertainLatestAt?.getTime() ?? 0);
    expect(waitMs).toBeGreaterThanOrEqual(W - 1000);
    expect(await settler()).toMatchObject({ claimed: 0 });
  });

  test("once its session left the thread, a card is answered on the web and ends with no word of it, and nothing else follows", async () => {
    const { fixture, sessionId, card, actorId } = await cardThread();
    const before = posted().length;
    expect(
      await createPostgresSessionShareStore(db).set({
        principal: fixture.owner,
        ownerId: fixture.workspaceId,
        workspaceId: fixture.workspaceId,
        sessionId,
        scope: "private",
        userIds: [],
        teamIds: [],
        updatedBy: actorId,
        receiptId: randomUUID(),
      }),
    ).toMatchObject({ outcome: "changed" });
    await db.execute(
      sql`UPDATE slack_thread_status SET next_at = NULL, sent_at = sent_at - interval '1 hour'`,
    );
    await outboxPass();
    // Still answerable, so the card stands as it was posted.
    expect(updated()).toEqual([]);
    expect(slack.statuses.at(-1)?.status).toBe("active");
    const statuses = slack.statuses.length;

    expect(
      await createPendingRequestService({
        authorization: createAuthorizationPolicy({
          identity: createDatabaseIdentityReader(db),
          sessions: createPostgresSessionShareStore(db),
        }),
        store: createPostgresPendingRequests(db),
      }).answer(fixture.owner, sessionId, {
        idempotencyKey: randomUUID(),
        body: {
          request_id: "toolu:1",
          kind: "permission",
          decision: "allow",
        },
      }),
    ).toMatchObject({ receipt_status: "accepted" });
    // The turn that ran as the session left, and one asked on the web since.
    await endTurn(sessionId, 1, "completed", [[text("the tests passed")]]);
    await askFrom(sessionId, 2, "web", "and the numbers?", true);
    await outboxPass();
    await endTurn(sessionId, 2, "failed");
    await outboxPass();
    await outboxPass();

    expect(updated().map(({ ts, blocks }) => [ts, lines(blocks)])).toEqual([
      [
        String(card.ts),
        [`✅ *처리됐어요* | <${CONSOLE}/sessions/${sessionId}|웹에서 열기>`],
      ],
    ]);
    expect(JSON.stringify(slack.updates)).not.toContain("npm test");
    expect(
      posted()
        .slice(before)
        .map((message) => message.text),
    ).toEqual([SLACK_NOTICE_MESSAGES.ko.threadEndedHere]);
    expect(slack.statuses).toHaveLength(statuses);
  });
});

// A DM's answers, progress message and reports all go in the
// thread of the person's DM post, never at the top of the DM or to a channel.
describe.each(ENGINES)("a DM's thread on %s", (engine) => {
  useDatabase(engine);

  const DM = "D0OWNER";

  beforeEach(() => {
    slack.updates.length = 0;
  });

  // The person's top-level DM to the agent: under rollout off it opens its
  // work in the post's thread, as before conversation turns.
  const directMessage = (fixture: Fixture) =>
    mention(fixture, THREAD, PERSON, {
      type: "message",
      channel: DM,
      channel_type: "im",
      text: "summarize the week",
    });
  const rollout = (fixture: Fixture, to: "off" | "shadow" | "on") =>
    db
      .update(schema.agents)
      .set({ conversationRollout: to })
      .where(eq(schema.agents.id, fixture.agentId));
  const progressRows = () =>
    db
      .select({ threadTs: slackOutbox.threadTs })
      .from(slackOutbox)
      .where(eq(slackOutbox.kind, "progress"));
  const setTurn = async (sessionId: string, status: "queued" | "running") => {
    await db
      .update(turns)
      .set({ status })
      .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 1)));
    await settleSession(db, sessionId);
  };
  const intervalOver = async () => {
    await db
      .update(slackOutbox)
      .set({ nextAttemptAt: sql`now()` })
      .where(eq(slackOutbox.kind, "progress"));
    await db.execute(
      sql`UPDATE slack_outbox_rate_blocks SET blocked_until = now() - interval '1 second'`,
    );
  };
  const dmLink = async (fixture: Fixture) => {
    await directMessage(fixture);
    const sessionId = await sessionOf(fixture);
    const [link] = await db
      .select({
        channelId: sessionLinks.channelId,
        threadId: sessionLinks.threadId,
        reportMode: sessionLinks.reportMode,
        surfaceKind: surfaceBindings.surfaceKind,
      })
      .from(sessionLinks)
      .innerJoin(
        surfaceBindings,
        eq(surfaceBindings.id, sessionLinks.surfaceBindingId),
      );
    expect(link).toEqual({
      channelId: DM,
      threadId: THREAD,
      reportMode: null,
      surfaceKind: "dm",
    });
    return sessionId;
  };

  test("rollout on: a DM task's progress message, replies and failures all go in the DM post's thread, none to a channel", async () => {
    const fixture = await agentInSlack();
    const sessionId = await dmLink(fixture);
    await rollout(fixture, "on");
    await setTurn(sessionId, "running");
    await outboxPass();
    await endTurn(sessionId, 1, "completed", [[text("Done.")]]);
    await intervalOver();
    await outboxPass();
    await addTurn(sessionId, 2);
    await endTurn(sessionId, 2, "failed");
    await intervalOver();
    await outboxPass();

    const lines = posted().map((message) => message.text.split("\n")[0]);
    expect(lines).toContain(werftWord("running"));
    expect(lines).toContain("Done.");
    expect(
      (await rows()).filter((row) => row.kind === "failure_notice"),
    ).toHaveLength(1);
    expect(posted().length).toBeGreaterThanOrEqual(3);
    for (const message of posted()) {
      expect(message.channelId).toBe(DM);
      expect(message.threadTs).toBe(THREAD);
    }
    for (const row of await rows()) {
      expect([row.channelId, row.threadTs]).toEqual([DM, THREAD]);
    }
    expect(slack.updates.every((update) => update.channelId === DM)).toBe(true);
  });

  // A DM has no report mode to choose: progress once the agent's rollout is
  // on, and per_step under off and shadow, which keep what people see.
  test.each([
    ["on", 1],
    ["shadow", 0],
    ["off", 0],
  ] as const)(
    "rollout %s: a DM task keeps %i progress message",
    async (to, kept) => {
      const fixture = await agentInSlack();
      const sessionId = await dmLink(fixture);
      await rollout(fixture, to);
      await setTurn(sessionId, "queued");
      await outboxPass();
      expect(await progressRows()).toHaveLength(kept);
      expect(posted().map((message) => message.channelId)).toEqual(
        kept === 1 ? [DM] : [],
      );
    },
  );

  test("a DM reads its agent's rollout even when its binding stores a mode", async () => {
    const fixture = await agentInSlack();
    const sessionId = await dmLink(fixture);
    await db.update(surfaceBindings).set({ reportMode: "per_step" });
    await rollout(fixture, "on");
    await setTurn(sessionId, "queued");
    await outboxPass();
    expect(await progressRows()).toHaveLength(1);
  });

  test("a DM's own report mode, once a link has one, wins over its default", async () => {
    const fixture = await agentInSlack();
    const sessionId = await dmLink(fixture);
    await rollout(fixture, "on");
    await db.update(sessionLinks).set({ reportMode: "per_step" });
    await setTurn(sessionId, "queued");
    await outboxPass();
    expect(await progressRows()).toEqual([]);
  });

  // A channel picks its mode; one that picks none reads its
  // agent's rollout, as a DM does.
  test("rollout on: a channel's binding keeps a mode it picked; one that picks none reads progress, as a DM", async () => {
    const fixture = await agentInSlack();
    await mention(fixture, THREAD);
    const sessionId = await sessionOf(fixture);
    await rollout(fixture, "on");
    await db.update(surfaceBindings).set({ reportMode: "per_step" });
    await setTurn(sessionId, "queued");
    await outboxPass();
    expect(await progressRows()).toEqual([]);
    await db.update(surfaceBindings).set({ reportMode: null });
    await outboxPass();
    expect(await progressRows()).toHaveLength(1);
  });

  test("a reply, failure notice or notice with no thread in a DM is refused as it is enqueued; one in the thread is not", async () => {
    const fixture = await agentInSlack();
    const sessionId = await dmLink(fixture);
    const [link] = await db
      .select({
        id: sessionLinks.id,
        installationId: sessionLinks.installationId,
      })
      .from(sessionLinks);
    if (!link) throw new Error("no link");
    const entry = (
      kind: "reply" | "failure_notice" | "notice",
      threadTs: string,
    ) => ({
      workspaceId: fixture.workspaceId,
      agentId: fixture.agentId,
      appId: fixture.slackAppId,
      installationId: link.installationId,
      channelId: DM,
      threadTs,
      surfaceUserId: null,
      sessionId,
      sessionLinkId: link.id,
      dedupeKey: `dm-top:${kind}:${threadTs}`,
      ...(kind === "reply"
        ? { kind, body: { text: "x" } }
        : { kind, body: { tells: "outsideStopped" as const, text: "x" } }),
    });
    const outbox = createPostgresSlackOutboxStore(db);
    for (const kind of ["reply", "failure_notice", "notice"] as const) {
      await expect(outbox.enqueue(entry(kind, ""))).rejects.toBeInstanceOf(
        SlackOutboxDmThreadError,
      );
    }
    expect((await rows()).filter((row) => row.threadTs === "")).toEqual([]);
    expect(await outbox.enqueue(entry("reply", THREAD))).toBe("enqueued");
  });

  test("a top-level DM row written around the store fails at its send and is never posted", async () => {
    const fixture = await agentInSlack();
    const sessionId = await dmLink(fixture);
    const [link] = await db
      .select({
        id: sessionLinks.id,
        installationId: sessionLinks.installationId,
      })
      .from(sessionLinks);
    if (!link) throw new Error("no link");
    await endTurn(sessionId, 1, "completed", [[text("hi")]]);
    await outboxPass();
    const before = posted().length;
    const id = randomUUID();
    await db.insert(slackOutbox).values({
      id,
      workspaceId: fixture.workspaceId,
      agentId: fixture.agentId,
      slackAppId: fixture.slackAppId,
      installationId: link.installationId,
      kind: "failure_notice",
      channelId: DM,
      threadTs: "",
      sessionId,
      sessionLinkId: link.id,
      body: { text: "at the top" },
      dedupeKey: `dm-top:${id}`,
    });
    expect(await outboxPass()).toMatchObject({ failed: 1 });
    const [row] = await db
      .select({ status: slackOutbox.status, errorCode: slackOutbox.errorCode })
      .from(slackOutbox)
      .where(eq(slackOutbox.id, id));
    expect(row).toEqual({ status: "failed", errorCode: "dm_thread_required" });
    expect(posted()).toHaveLength(before);
  });

  // The DM's work done, its thread goes back to active: Slack would
  // otherwise keep "processing" there for an hour.
  test("rollout on: a DM task's thread shows active once the work completes", async () => {
    const fixture = await agentInSlack();
    const sessionId = await dmLink(fixture);
    await rollout(fixture, "on");
    await outboxPass();
    expect(slack.statuses).toEqual([
      { channelId: DM, threadTs: THREAD, status: "processing" },
    ]);
    await db
      .update(turns)
      .set({ status: "completed", endedAt: new Date() })
      .where(eq(turns.sessionId, sessionId));
    await settleSession(db, sessionId);
    await outboxPass();
    await outboxPass();
    expect(slack.statuses).toEqual([
      { channelId: DM, threadTs: THREAD, status: "processing" },
      { channelId: DM, threadTs: THREAD, status: "active" },
    ]);
  });

  // Closing is an end too: the thread shows closed, not processing.
  test("rollout on: a DM task's thread shows closed once its session closes", async () => {
    const fixture = await agentInSlack();
    const sessionId = await dmLink(fixture);
    await rollout(fixture, "on");
    await outboxPass();
    await db
      .update(turns)
      .set({ status: "completed", endedAt: new Date() })
      .where(eq(turns.sessionId, sessionId));
    await db
      .update(sessions)
      .set({ admissionState: "closed", status: "stopped" })
      .where(eq(sessions.id, sessionId));
    await outboxPass({ closeLinks: true });
    await outboxPass({ closeLinks: true });
    expect(slack.statuses).toEqual([
      { channelId: DM, threadTs: THREAD, status: "processing" },
      { channelId: DM, threadTs: THREAD, status: "closed" },
    ]);
  });

  // A reply written at a DM's top before the guard, whose send went
  // uncertain: its notice has nowhere to go, and the pass goes on.
  test("an uncertain DM reply with no thread gets no notice and stops no pass", async () => {
    const fixture = await agentInSlack();
    const sessionId = await dmLink(fixture);
    const [link] = await db
      .select({
        id: sessionLinks.id,
        installationId: sessionLinks.installationId,
      })
      .from(sessionLinks);
    if (!link) throw new Error("no link");
    const id = randomUUID();
    await db.insert(slackOutbox).values({
      id,
      workspaceId: fixture.workspaceId,
      agentId: fixture.agentId,
      slackAppId: fixture.slackAppId,
      installationId: link.installationId,
      kind: "reply",
      channelId: DM,
      threadTs: "",
      sessionId,
      sessionLinkId: link.id,
      body: { text: "at the top" },
      dedupeKey: `dm-top:${id}`,
      status: "uncertain",
    });
    await endTurn(sessionId, 1, "completed", [[text("hi")]]);
    await outboxPass();
    await outboxPass();
    expect(
      await db
        .select({ id: slackOutbox.id })
        .from(slackOutbox)
        .where(eq(slackOutbox.dedupeKey, `uncertain:${id}`)),
    ).toEqual([]);
    expect(
      posted().filter((m) => m.channelId === DM && m.threadTs === THREAD),
    ).toHaveLength(1);
  });
});
