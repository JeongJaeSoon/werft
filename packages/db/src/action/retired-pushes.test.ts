import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionId } from "@werft-ai/contracts";
import type { RetiredSend, RetiredSendFound } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { asc, eq, ne, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  pullRequests,
  pushIntents,
  pushRequests,
  receipts,
  sessionPushes,
  sessions,
  turns,
} from "../schema.ts";
import { askedPush, requestedPush } from "../testing/waits.ts";
import { createPostgresRetiredPushes } from "./retired-pushes.ts";

const OWNER = "wait-fixture";
const sha = () => randomBytes(20).toString("hex");

let client: PGlite;
let db: Database;
let store: ReturnType<typeof createPostgresRetiredPushes>;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  store = createPostgresRetiredPushes(db);
}, 60_000);

// Each pass reads every session, so no test leaves one to the next.
beforeEach(async () => {
  await client.exec("TRUNCATE sessions, receipts CASCADE");
});

afterAll(async () => {
  await client.close();
});

type Stands = Parameters<typeof requestedPush>[2];

/** A session whose turns asked for pushes, as the version before left them. */
async function session() {
  const sessionId = randomUUID() as SessionId;
  await db.insert(sessions).values({
    id: sessionId,
    ownerId: OWNER,
    repoUrl: "https://github.com/acme/api.git",
    branch: "main",
    repositoryId: "acme/api",
  });
  let turn = 0;
  const asked = async () => {
    turn += 1;
    await db.insert(turns).values({
      sessionId,
      sequence: turn,
      message: "push it",
      status: "completed",
    });
    return askedPush(db, sessionId, {
      turn,
      branch: `agent/${sessionId}-${turn}`,
    });
  };
  return {
    sessionId,
    asked,
    /** The request a push became; its branch is the first turn's. */
    async became(stands: Stands) {
      const push = { ...(await asked()), branch: `agent/${sessionId}-1` };
      const receiptId = randomUUID();
      await db.insert(receipts).values({
        id: receiptId,
        ownerId: OWNER,
        operation: "create_push_request",
        targetRef: {},
      });
      return requestedPush(db, push, {
        requestReceiptId: receiptId,
        ...(stands.state === "requested"
          ? {}
          : { decisionReceiptId: receiptId }),
        ...stands,
      });
    },
    record: () =>
      db
        .select()
        .from(sessionPushes)
        .where(eq(sessionPushes.sessionId, sessionId))
        .orderBy(asc(sessionPushes.turnSequence)),
  };
}

const requestRow = async (id: string) => {
  const [row] = await db
    .select()
    .from(pushRequests)
    .where(eq(pushRequests.id, id));
  if (row === undefined) throw new Error("no request");
  return row;
};
const ended = (seconds: number) =>
  sql`now() - make_interval(secs => ${seconds})` as never;

describe("what waited to be sent", () => {
  test("is ended unsent and put on the session's record under its own id", async () => {
    const { asked, became, record, sessionId } = await session();
    const deferred = await asked();
    const pinned = await asked();
    await db
      .update(pushIntents)
      .set({ status: "pinned", pinnedRevision: 1 })
      .where(eq(pushIntents.id, pinned.intentId));
    const [requested, approved] = [sha(), sha()];
    const undecided = await became({
      state: "requested",
      gitCommit: requested,
    });
    // One open request a branch, so the approved one is another session's.
    const other = await session();
    const decided = await other.became({
      state: "approved",
      gitCommit: approved,
    });

    expect(await store.endWaiting()).toBe(4);
    const unsent = {
      ownerId: OWNER,
      repositoryId: "acme/api",
      state: "refused",
      reason: "server_updated",
      endedAt: expect.any(Date),
    };
    expect(await record()).toMatchObject([
      {
        ...unsent,
        id: deferred.intentId,
        requestId: deferred.intentId,
        turnSequence: 1,
        ref: `refs/heads/agent/${sessionId}-1`,
        commit: null,
      },
      { ...unsent, id: pinned.intentId, turnSequence: 2, commit: null },
      {
        ...unsent,
        id: undecided,
        requestId: undecided,
        turnSequence: 3,
        commit: requested,
      },
    ]);
    expect(await other.record()).toMatchObject([
      { ...unsent, id: decided, commit: approved },
    ]);
    expect(await store.endWaiting()).toBe(0);
  });

  test("leaves nothing an earlier server would send, and a receipt that says why", async () => {
    const { asked, became } = await session();
    const { intentId } = await asked();
    const undecided = await became({ state: "requested" });
    const decided = await (await session()).became({ state: "approved" });
    await store.endWaiting();
    const [intent] = await db
      .select()
      .from(pushIntents)
      .where(eq(pushIntents.id, intentId));
    expect(intent).toMatchObject({
      status: "cancelled",
      refusalCode: "turn_finalized_without_pin",
      settledAt: expect.any(Date),
    });
    expect(await requestRow(undecided)).toMatchObject({
      state: "rejected",
      decisionReason: "push_approval_removed",
      finishedAt: expect.any(Date),
      pushError: { reason: "server_updated" },
    });
    expect(await requestRow(decided)).toMatchObject({
      state: "failed",
      finishedAt: expect.any(Date),
      pushError: { reason: "server_updated" },
    });
    const wrote = await db
      .select({ operation: receipts.operation, status: receipts.status })
      .from(receipts)
      .where(ne(receipts.operation, "create_push_request"));
    expect(wrote.map(({ operation }) => operation).sort()).toEqual([
      "push",
      "resolve_push",
    ]);
    expect(wrote.every(({ status }) => status === "failed")).toBe(true);
  });

  test("a pushed one whose pull request waited is on record as pushed, its pull request not opened", async () => {
    const { became, record } = await session();
    const gitCommit = sha();
    const id = await became({ state: "pushed", gitCommit, prState: "due" });
    expect(await store.endWaiting()).toBe(1);
    expect(await record()).toMatchObject([
      {
        id,
        state: "pushed",
        reason: "pull_request_not_opened",
        commit: gitCommit,
      },
    ]);
    expect(await requestRow(id)).toMatchObject({
      state: "pushed",
      prState: "cancelled",
      prError: "server_updated",
      prNextAttemptAt: null,
    });
  });

  test("no turn is started and nothing is said to the session", async () => {
    const { asked, became, sessionId } = await session();
    await asked();
    await became({ state: "requested" });
    const told = async () => ({
      turns: (
        await db.select().from(turns).where(eq(turns.sessionId, sessionId))
      ).length,
      events: (await db.select().from(schema.events)).length,
      messages: (await db.select().from(schema.slackOutbox)).length,
    });
    const before = await told();
    await store.endWaiting();
    expect(await told()).toEqual(before);
    expect(before).toMatchObject({ events: 0, messages: 0 });
  });
});

describe("what had reached GitHub", () => {
  test("is copied with its turn, asker, commits and time, so the session goes on from it", async () => {
    const { became, record, sessionId } = await session();
    const [before, gitCommit] = [sha(), sha()];
    const receiptId = randomUUID();
    await db.insert(receipts).values({
      id: receiptId,
      ownerId: OWNER,
      operation: "push",
      targetRef: {},
      result: { previous_commit: before },
    });
    const asker = { principal: { kind: "user", id: "asker" } };
    const id = await became({
      state: "pushed",
      gitCommit,
      requestedBy: asker,
      pushReceiptId: receiptId,
      prState: "opened",
      finishedAt: ended(600),
    });
    expect(await store.endWaiting()).toBe(1);
    const [row] = await record();
    expect(row).toMatchObject({
      id,
      requestId: id,
      turnSequence: 1,
      actor: asker,
      ref: `refs/heads/agent/${sessionId}-1`,
      previousCommit: before,
      commit: gitCommit,
      state: "pushed",
      reason: null,
      sentAt: (await requestRow(id)).finishedAt,
    });
    expect(await store.endWaiting()).toBe(0);
  });

  test("more than one part holds is copied to the end", async () => {
    const { sessionId, record } = await session();
    await client.exec("SET session_replication_role = replica");
    await db.execute(sql`
      INSERT INTO push_requests (id, owner_id, session_id, repository_id,
        checkpoint_revision, git_commit, target_branch, state, requested_by,
        request_receipt_id, decided_by, decided_at, decision_receipt_id)
      SELECT gen_random_uuid(), ${OWNER}, ${sessionId}::uuid, 'acme/api', 1,
        ${sha()}, 'agent/' || ${sessionId}::text, 'pushed', '{}'::jsonb,
        gen_random_uuid(), '{}'::jsonb, now(), gen_random_uuid()
      FROM generate_series(1, 1001)`);
    await client.exec("SET session_replication_role = origin");
    expect(await store.endWaiting()).toBe(1001);
    expect(await record()).toHaveLength(1001);
  });

  test("one that failed or was rejected before is not put on record", async () => {
    const { became, record } = await session();
    await became({ state: "failed" });
    await became({ state: "rejected" });
    expect(await store.endWaiting()).toBe(0);
    expect(await record()).toEqual([]);
  });
});

describe("what was on its way", () => {
  const LEASE_MS = 60_000;
  const leaseOver = (id: string) =>
    db
      .update(pushRequests)
      .set({ leaseExpiresAt: ended(1), prLeaseExpiresAt: ended(1) })
      .where(eq(pushRequests.id, id));
  const claimed = async (): Promise<RetiredSend> => {
    const send = await store.claimSend(LEASE_MS);
    if (send === null) throw new Error("nothing claimed");
    return send;
  };

  test("is left for whoever still sends it, and taken by one at a time once their lease is over", async () => {
    const { became, record, sessionId } = await session();
    const gitCommit = sha();
    const id = await became({
      state: "pushing",
      gitCommit,
      leaseExpiresAt: ended(-60),
    });
    expect(await store.endWaiting()).toBe(0);
    expect(await store.claimSend(LEASE_MS)).toBeNull();
    await leaseOver(id);
    expect(await claimed()).toEqual({
      id,
      ownerId: OWNER,
      sessionId,
      repositoryId: "acme/api",
      branch: `agent/${sessionId}-1`,
      commit: gitCommit,
      of: "push",
      attempt: 1,
    });
    expect(await store.claimSend(LEASE_MS)).toBeNull();
    expect(await record()).toEqual([]);
  });

  test("a claim that was taken over writes nothing", async () => {
    for (const stands of [
      { state: "pushing" },
      { state: "pushed", prState: "opening" },
    ]) {
      const { became, record } = await session();
      const id = await became(stands);
      const late = await claimed();
      await leaseOver(id);
      const now = await claimed();
      expect(now).toMatchObject({ id, attempt: 2 });
      await store.endSend(late, { of: "push", head: null });
      expect(await record()).toEqual([]);
      await store.endSend(now, { of: "push", head: null });
      expect(await record()).toHaveLength(1);
    }
  });

  /** The record and the old row of a push GitHub said `found` of. */
  async function endedAs(
    stands: Stands,
    found: RetiredSendFound,
    { attempts = 0, earlier }: { attempts?: number; earlier?: string } = {},
  ) {
    const { became, record } = await session();
    if (earlier !== undefined) {
      await became({
        state: "pushed",
        gitCommit: earlier,
        finishedAt: ended(600),
      });
    }
    const id = await became({
      ...stands,
      pushAttempts: attempts,
      prAttempts: attempts,
    });
    await store.endSend(await claimed(), found);
    const row = (await record()).find((push) => push.id === id);
    return {
      record: row && { state: row.state, reason: row.reason },
      row: await requestRow(id),
    };
  }
  const gitCommit = sha();
  const PUSHING = { state: "pushing", gitCommit };

  test("a push whose commit the branch holds got there, without the pull request asked with it", async () => {
    const found = { of: "push", head: gitCommit } as const;
    const got = await endedAs(PUSHING, found);
    expect(got.record).toEqual({ state: "pushed", reason: null });
    expect(got.row).toMatchObject({ state: "pushed", leaseExpiresAt: null });
    const asked = await endedAs(
      { ...PUSHING, pullRequestIntent: { title: "Fix the build" } },
      found,
    );
    expect(asked.record).toEqual({
      state: "pushed",
      reason: "pull_request_not_opened",
    });
    expect(asked.row).toMatchObject({ state: "pushed", prState: "cancelled" });
  });

  test("a push did not get there when the branch is not there, or holds what the session pushed before", async () => {
    const earlier = sha();
    for (const [head, before] of [
      [null, {}],
      [earlier, { earlier }],
    ] as const) {
      const { record, row } = await endedAs(
        PUSHING,
        { of: "push", head },
        before,
      );
      expect(record).toEqual({ state: "refused", reason: "server_updated" });
      expect(row.state).toBe("failed");
    }
  });

  test("a branch that holds someone else's commit does not say that the push failed", async () => {
    const { record, row } = await endedAs(
      PUSHING,
      { of: "push", head: sha() },
      { earlier: sha() },
    );
    expect(record).toEqual({ state: "sent", reason: null });
    expect(row).toMatchObject({
      pushError: { message: expect.stringContaining("did not say") },
    });
  });

  test("GitHub is asked again when it did not say, ten times before it is left as not known", async () => {
    const unknown = { of: "unknown" } as const;
    const asked = await endedAs(PUSHING, unknown);
    expect(asked.record).toBeUndefined();
    expect(asked.row.state).toBe("pushing");
    expect((await endedAs(PUSHING, unknown, { attempts: 8 })).record).toBe(
      undefined,
    );
    expect((await endedAs(PUSHING, unknown, { attempts: 9 })).record).toEqual({
      state: "sent",
      reason: null,
    });
  });

  test("a pull request that was opened is the session's; one that was not, or that is not known, is told apart", async () => {
    const opening = { state: "pushed", prState: "opening", gitCommit };
    const pullRequest = {
      number: 9,
      url: "https://github.com/acme/api/pull/9",
      base: "main",
    };
    const opened = await endedAs(opening, { of: "pull_request", pullRequest });
    expect(opened.record).toEqual({ state: "pushed", reason: null });
    expect(opened.row).toMatchObject({
      prState: "opened",
      prVerifiedNumber: 9,
    });
    expect(await db.select().from(pullRequests)).toMatchObject([
      { ...pullRequest, head: opened.row.targetBranch, ownerId: OWNER },
    ]);

    const none = await endedAs(opening, {
      of: "pull_request",
      pullRequest: null,
    });
    expect(none.record).toEqual({
      state: "pushed",
      reason: "pull_request_not_opened",
    });
    expect(none.row.prState).toBe("cancelled");
    const lost = await endedAs(opening, { of: "unknown" }, { attempts: 9 });
    expect(lost.record).toEqual({
      state: "pushed",
      reason: "pull_request_unknown",
    });
    expect(lost.row.prState).toBe("uncertain");
  });
});
