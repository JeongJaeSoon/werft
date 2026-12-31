import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { ReceiptActor } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  receipts,
  sessionOutcomes,
  sessionPushes,
  sessions,
} from "../schema.ts";
import { createPostgresSessionOutcomes } from "../sessions/session-outcomes.ts";
import { createPostgresPullRequests } from "./pull-requests.ts";

const OWNER = "owner-pull";
const ASKER: ReceiptActor = {
  principal: { kind: "api_key", id: "key-asker" },
  actor_user_id: null,
  agent_id: null,
};

let client: PGlite;
let db: Database;
let store: ReturnType<typeof createPostgresPullRequests>;
let outcomes: ReturnType<typeof createPostgresSessionOutcomes>;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  store = createPostgresPullRequests(db);
  outcomes = createPostgresSessionOutcomes(db);
}, 60_000);

afterAll(async () => {
  await client.close();
});

async function newSession(): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(sessions).values({
    id,
    ownerId: OWNER,
    repoUrl: "https://github.com/acme/app.git",
    branch: "main",
    repositoryId: "app",
  });
  return id;
}

const save = (
  sessionId: string,
  number: number,
  overrides: Partial<Parameters<typeof store.savePullRequest>[0]> = {},
) =>
  store.savePullRequest({
    ownerId: OWNER,
    sessionId,
    actor: ASKER,
    repositoryId: "app",
    number,
    url: `https://github.com/acme/app/pull/${number}`,
    title: "Retry failed payments",
    head: "fix/retry",
    base: "main",
    created: true,
    ...overrides,
  });

const outcomesOf = (sessionId: string) =>
  db
    .select()
    .from(sessionOutcomes)
    .where(eq(sessionOutcomes.sessionId, sessionId));

test("the session's own repository is read for its owner alone", async () => {
  const sessionId = await newSession();
  expect(await store.repositoryOf(OWNER, sessionId.toUpperCase())).toBe("app");
  expect(await store.repositoryOf("someone-else", sessionId)).toBeNull();
});

describe("the push a pull request opens from", () => {
  const commit = () => randomBytes(20).toString("hex");
  const HEAD = commit();
  type Sent = Partial<typeof sessionPushes.$inferInsert>;

  /** What the store says of `HEAD` on fix/retry, once the session has sent these. */
  async function found(...sent: Sent[]) {
    const sessionId = await newSession();
    for (const push of sent) {
      await db.insert(sessionPushes).values({
        id: crypto.randomUUID(),
        ownerId: OWNER,
        sessionId,
        turnSequence: 1,
        requestId: crypto.randomUUID(),
        actor: ASKER,
        repositoryId: "app",
        ref: "refs/heads/fix/retry",
        previousCommit: null,
        commit: HEAD,
        state: "pushed",
        endedAt: new Date(),
        ...push,
      });
    }
    return store.findPush(sessionId.toUpperCase(), "app", "fix/retry", HEAD);
  }

  test("is this session's push of that commit to that branch, with the turn that asked", async () => {
    expect(await found({ turnSequence: 3 })).toEqual({ turnSequence: 3 });
    expect(await found({ commit: commit() }, {})).toEqual({ turnSequence: 1 });
  });

  test("counts one whose end is not known", async () => {
    expect(await found({ state: "sent", endedAt: null })).toEqual({
      turnSequence: 1,
    });
  });

  test("is another when the session sent the branch, but not that commit", async () => {
    expect(await found({ commit: commit() })).toBe("another");
  });

  test("is none for one refused, of another branch, repository or session, a tag, or a branch deleted", async () => {
    expect(await found()).toBeNull();
    for (const push of [
      { state: "refused" },
      { ref: "refs/heads/fix/retry-2" },
      { ref: "refs/tags/fix/retry" },
      { repositoryId: "other-app" },
      { sessionId: await newSession() },
      { commit: null },
    ]) {
      expect(await found(push)).toBeNull();
    }
  });
});

test("a pull request is recorded once, with a receipt each time it is asked for", async () => {
  const sessionId = await newSession();
  const first = await save(sessionId, 7);
  expect(first).toMatchObject({
    created: true,
    pullRequest: {
      session_id: sessionId,
      repository_id: "app",
      number: 7,
      url: "https://github.com/acme/app/pull/7",
      head: "fix/retry",
      base: "main",
      receipt_id: first.receiptId,
    },
  });
  const again = await save(sessionId, 7, { created: false, title: null });
  expect(again).toEqual({
    pullRequest: first.pullRequest,
    created: false,
    receiptId: expect.any(String),
  });
  expect(again.receiptId).not.toBe(first.receiptId);

  const [row] = await db
    .select()
    .from(receipts)
    .where(eq(receipts.id, first.receiptId));
  expect(row).toMatchObject({
    ownerId: OWNER,
    operation: "open_pull_request",
    status: "succeeded",
    actor: ASKER,
    targetRef: { session_id: sessionId, turn_id: null, request_id: null },
    result: { verdict: "allow", created: true, refusal: null, number: 7 },
  });
});

test("a recorded pull request is found by its number, in its own session and repository", async () => {
  const sessionId = await newSession();
  const { pullRequest } = await save(sessionId, 11);
  await save(sessionId, 12, { head: "fix/other" });
  const find = (owner: string, session: string, repository: string) =>
    store.findPullRequest(owner, session, repository, 11);
  expect(await find(OWNER, sessionId.toUpperCase(), "app")).toEqual(
    pullRequest,
  );
  expect(await find("someone-else", sessionId, "app")).toBeNull();
  expect(await find(OWNER, await newSession(), "app")).toBeNull();
  expect(await find(OWNER, sessionId, "other-app")).toBeNull();
  expect(
    (await store.listPullRequests(OWNER, sessionId)).map((at) => at.number),
  ).toEqual([12, 11]);
  expect(await store.listPullRequests("someone-else", sessionId)).toEqual([]);
});

test("a row that kept its URL alone is not listed until it is filled in", async () => {
  const sessionId = await newSession();
  await db.insert(sessionOutcomes).values({
    id: crypto.randomUUID(),
    ownerId: OWNER,
    sessionId,
    type: "github_pull_request",
    url: "https://github.com/acme/app/pull/31",
    state: "open",
    stateChangedAt: new Date(),
  });
  expect(await store.listPullRequests(OWNER, sessionId)).toEqual([]);
  const saved = await save(sessionId, 31);
  expect(saved.created).toBe(false);
  expect(saved.pullRequest).toMatchObject({ number: 31, head: "fix/retry" });
  expect(await store.listPullRequests(OWNER, sessionId)).toEqual([
    saved.pullRequest,
  ]);
});

describe("the outcome of a pull request", () => {
  test("is written with its row and receipt", async () => {
    const sessionId = await newSession();
    const saved = await save(sessionId, 41);
    const written = await outcomesOf(sessionId);
    const createdAt = written[0]?.createdAt;
    expect(createdAt).toBeInstanceOf(Date);
    expect(written).toEqual([
      expect.objectContaining({
        ownerId: OWNER,
        agentReleaseId: null,
        agentId: null,
        type: "github_pull_request",
        url: "https://github.com/acme/app/pull/41",
        repositoryId: "app",
        externalId: "41",
        state: "open",
        stateChangedAt: createdAt,
        stateCheckedAt: null,
        checkError: null,
        receiptId: saved.receiptId,
        metadata: {
          title: "Retry failed payments",
          head: "fix/retry",
          base: "main",
          adopted: false,
          merge_commit_sha: null,
          additions: null,
          deletions: null,
          changed_files: null,
          commits: null,
        },
      }),
    ]);
  });

  test("keeps the first 200 characters of the title", async () => {
    const sessionId = await newSession();
    await save(sessionId, 44, { title: `${"a".repeat(200)}b` });
    expect((await outcomesOf(sessionId))[0]?.metadata).toMatchObject({
      title: "a".repeat(200),
    });
  });

  test("is written once for a pull request asked for twice", async () => {
    const sessionId = await newSession();
    const first = await save(sessionId, 42);
    await save(sessionId, 42, { created: false });
    expect(await outcomesOf(sessionId)).toMatchObject([
      { receiptId: first.receiptId, metadata: { adopted: false } },
    ]);
  });

  test("says when the pull request was there already", async () => {
    const sessionId = await newSession();
    await save(sessionId, 43, { created: false });
    expect(await outcomesOf(sessionId)).toMatchObject([
      { metadata: { adopted: true } },
    ]);
  });

  test("that cannot be written takes the row and its receipt back with it", async () => {
    const sessionId = await newSession();
    await client.exec(`
      CREATE FUNCTION refuse_outcome() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'outcome refused'; END $$;
      CREATE TRIGGER refuse_outcome BEFORE INSERT ON session_outcomes
      FOR EACH ROW EXECUTE FUNCTION refuse_outcome()`);
    try {
      await expect(save(sessionId, 45)).rejects.toThrow();
    } finally {
      await client.exec("DROP FUNCTION refuse_outcome() CASCADE");
    }
    expect(await store.listPullRequests(OWNER, sessionId)).toEqual([]);
    expect(
      await db
        .select()
        .from(receipts)
        .where(
          and(
            eq(receipts.operation, "open_pull_request"),
            sql`${receipts.targetRef} ->> 'session_id' = ${sessionId}`,
          ),
        ),
    ).toEqual([]);
  });
});

describe("a close or reopen GitHub took", () => {
  const changeState = (
    sessionId: string,
    number: number,
    state: "open" | "closed",
    outcome?: "closed",
  ) => {
    const url = `https://github.com/acme/app/pull/${number}`;
    return store.recordStateChange({
      ownerId: OWNER,
      sessionId,
      actor: ASKER,
      operation: "update_pull_request",
      url,
      ...(outcome && { outcome }),
      result: {
        verdict: "allow",
        refusal: null,
        repository_id: "app",
        number,
        url,
        head: "fix/retry",
        base: "main",
        created: false,
        state,
        changed: true,
      },
    });
  };
  const claimOf = async (sessionId: string) =>
    (
      await outcomes.claim({
        quotaKey: `quota-${crypto.randomUUID()}`,
        repositoryIds: ["app"],
        max: 100,
        leaseMs: 60_000,
      })
    ).filter((claimed) => claimed.sessionId === sessionId);
  const read = (state: "open" | "closed") =>
    ({
      kind: "state",
      state,
      mergedAt: null,
      closedAt: state === "closed" ? new Date() : null,
      metadata: {
        title: "Retry failed payments",
        merge_commit_sha: null,
        additions: null,
        deletions: null,
        changed_files: null,
        commits: null,
      },
      fileChanges: null,
    }) as const;

  test("a reopen of one closed over 30 days ago is read again, and the read moves it to open", async () => {
    const sessionId = await newSession();
    await save(sessionId, 51);
    const longAgo = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
    await db
      .update(sessionOutcomes)
      .set({ state: "closed", closedAt: longAgo, stateCheckedAt: longAgo })
      .where(eq(sessionOutcomes.sessionId, sessionId));
    expect(await claimOf(sessionId)).toEqual([]);

    const id = await changeState(sessionId, 51, "open");
    const [receipt] = await db
      .select()
      .from(receipts)
      .where(eq(receipts.id, id));
    expect(receipt).toMatchObject({
      operation: "update_pull_request",
      status: "succeeded",
      result: { state: "open", changed: true },
    });
    const [claimed] = await claimOf(sessionId);
    if (claimed === undefined) throw new Error("not claimed");
    expect(claimed).toMatchObject({ number: 51, state: "closed" });
    expect(await outcomes.finish(claimed, read("open"))).toBe(true);
    expect(await outcomesOf(sessionId)).toMatchObject([
      { state: "open", closedAt: null },
    ]);
  });

  test("a read that began before the change cannot write over it", async () => {
    const sessionId = await newSession();
    await save(sessionId, 52);
    const [early] = await claimOf(sessionId);
    if (early === undefined) throw new Error("not claimed");

    await changeState(sessionId, 52, "closed", "closed");
    expect(await outcomesOf(sessionId)).toMatchObject([{ state: "closed" }]);
    expect(await outcomes.finish(early, read("open"))).toBe(false);
    const [again] = await claimOf(sessionId);
    if (again === undefined) throw new Error("not claimed again");
    expect(await outcomes.finish(again, read("closed"))).toBe(true);
    expect(await outcomesOf(sessionId)).toMatchObject([{ state: "closed" }]);
  });
});

test("a refusal's receipt is failed with the refusal's error", async () => {
  const id = await store.recordReceipt({
    ownerId: OWNER,
    sessionId: await newSession(),
    actor: ASKER,
    operation: "comment_pull_request",
    result: {
      verdict: "refuse",
      refusal: "no_pull_request",
      repository_id: "app",
      number: null,
      url: null,
      head: null,
      base: null,
      created: null,
    },
  });
  const [row] = await db.select().from(receipts).where(eq(receipts.id, id));
  expect(row).toMatchObject({
    operation: "comment_pull_request",
    status: "failed",
    error: { code: "PULL_REQUEST_MISSING" },
  });
});
