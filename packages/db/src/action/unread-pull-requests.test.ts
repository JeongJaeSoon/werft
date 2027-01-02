import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { TASK_CLOSING_DEFAULT } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresGitHubGateStore } from "../github/github-settings.ts";
import {
  createPostgresSessionOutcomes,
  createPostgresTaskCloses,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  achievementJudgments,
  sessionOutcomes,
  sessions,
  workspaces,
} from "../schema.ts";
import { insertDecisionModel } from "../testing/decision-model.ts";
import { createPostgresUsageReader } from "../usage/usage-reader.ts";
import { createPostgresPullRequests } from "./pull-requests.ts";

/**
 * A pull request of the first versions is recorded with no state. What GitHub
 * first says of it is not news: nothing is judged, closed or told.
 */

type State = "open" | "merged" | "closed";
type Type = "github_pull_request" | "github_pull_request_unread";

const OWNER = randomUUID();
const LONG_AGO = new Date("2026-10-20T00:00:00.000Z");

let client: PGlite;
let db: Database;
let store: ReturnType<typeof createPostgresPullRequests>;
let outcomes: ReturnType<typeof createPostgresSessionOutcomes>;
let next = 0;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  store = createPostgresPullRequests(db);
  outcomes = createPostgresSessionOutcomes(db);
  await db
    .insert(workspaces)
    .values({ id: OWNER, slug: `ws-${OWNER.slice(0, 8)}`, name: "ws" });
  await insertDecisionModel(db);
}, 60_000);

afterAll(async () => {
  await client.close();
});

/** A task that closes on its pull requests, with one of `type`. */
async function opened(
  type: Type,
  over: Partial<typeof sessionOutcomes.$inferInsert> = {},
) {
  const sessionId = randomUUID();
  const number = ++next;
  const url = `https://github.com/acme/app/pull/${number}`;
  await db.insert(sessions).values({
    id: sessionId,
    ownerId: OWNER,
    workspaceId: OWNER,
    repoUrl: "https://github.com/acme/app.git",
    branch: "main",
    repositoryId: "app",
    taskClosing: TASK_CLOSING_DEFAULT,
    createdAt: LONG_AGO,
  });
  const receiptId = await store.recordReceipt({
    ownerId: OWNER,
    sessionId,
    actor: {
      principal: { kind: "user", id: OWNER },
      actor_user_id: null,
      agent_id: null,
    },
    operation: "open_pull_request",
    result: {
      verdict: "allow",
      refusal: null,
      repository_id: "app",
      number,
      url,
      head: "fix/retry",
      base: "main",
      created: true,
    },
  });
  await db.insert(sessionOutcomes).values({
    id: randomUUID(),
    ownerId: OWNER,
    sessionId,
    type,
    url,
    repositoryId: "app",
    externalId: String(number),
    state: "open",
    stateChangedAt: LONG_AGO,
    createdAt: LONG_AGO,
    metadata: { head: "fix/retry", base: "main" },
    receiptId,
    ...over,
  });
  return { sessionId, number, url };
}

const claim = async (sessionId: string) => {
  const claimed = await outcomes.claim({
    quotaKey: randomUUID(),
    repositoryIds: ["app"],
    max: 100,
    leaseMs: 60_000,
  });
  return claimed.find((one) => one.sessionId === sessionId);
};

const settledAt = (state: State, at: Date) => ({
  mergedAt: state === "merged" ? at : null,
  closedAt: state === "open" ? null : at,
});

async function read(sessionId: string, state: State, at = LONG_AGO) {
  await db
    .update(sessionOutcomes)
    .set({ stateCheckedAt: null, leaseToken: null, leaseExpiresAt: null })
    .where(eq(sessionOutcomes.sessionId, sessionId));
  const claimed = await claim(sessionId);
  if (claimed === undefined) throw new Error("not claimed");
  return outcomes.finish(claimed, {
    kind: "state",
    state,
    ...settledAt(state, at),
    metadata: {
      title: "Retry failed payments",
      merge_commit_sha: null,
      additions: 2,
      deletions: 1,
      changed_files: 1,
      commits: 1,
    },
    fileChanges: null,
  });
}

const listed = async (sessionId: string) =>
  (await outcomes.list(OWNER, sessionId, { limit: 50 }))?.items.map(
    ({ url, state }) => [url, state],
  );
const rowsOf = (sessionId: string) =>
  db
    .select()
    .from(sessionOutcomes)
    .where(eq(sessionOutcomes.sessionId, sessionId));
const judged = async (sessionId: string) =>
  (
    await db
      .select({ id: achievementJudgments.id })
      .from(achievementJudgments)
      .where(eq(achievementJudgments.sessionId, sessionId))
  ).length;
/** Each row that wakes a session or posts to Slack. */
const stirred = async () =>
  (
    await client.query(
      `SELECT (SELECT count(*) FROM turns) AS turns, (SELECT count(*) FROM events) AS events,
        (SELECT count(*) FROM slack_outbox) AS posts, (SELECT count(*) FROM attempts) AS attempts`,
    )
  ).rows;
const closes = () => createPostgresTaskCloses(db).closeOnPullRequests(100);
const counted = async () => {
  const { prCount, mergedPrCount, closedPrCount } =
    await createPostgresUsageReader(db).usageOutcomes(
      { kind: "installation" },
      {
        since: new Date("2026-10-19T00:00:00.000Z"),
        until: new Date("2026-10-21T00:00:00.000Z"),
      },
    );
  return { prCount, mergedPrCount, closedPrCount };
};

describe("a pull request whose state was never read", () => {
  test("is the session's still, and no outcome, and is counted nowhere", async () => {
    const before = await counted();
    const { sessionId, number, url } = await opened(
      "github_pull_request_unread",
    );
    expect(await listed(sessionId)).toEqual([]);
    expect(await counted()).toEqual(before);
    expect(await store.listPullRequests(OWNER, sessionId)).toMatchObject([
      { number, url },
    ]);
    expect(
      await store.findPullRequest(OWNER, sessionId, "app", number),
    ).toMatchObject({ url });
    const gate = createPostgresGitHubGateStore(db);
    expect(await gate.ownPullRequest(sessionId, url)).toEqual({
      repositoryId: "app",
      opened: true,
    });
    expect(await gate.pullRequestOpener(OWNER, "app", number)).toMatchObject({
      sessionId,
    });
  });

  test("stays so while GitHub cannot be read, and while its repository is not known", async () => {
    const { sessionId } = await opened("github_pull_request_unread");
    const claimed = await claim(sessionId);
    if (claimed === undefined) throw new Error("not claimed");
    await outcomes.finish(claimed, { kind: "error", checkError: "not_found" });
    expect(await listed(sessionId)).toEqual([]);
    expect(await rowsOf(sessionId)).toMatchObject([
      { type: "github_pull_request_unread", checkError: "not_found" },
    ]);

    const unknown = await opened("github_pull_request_unread", {
      repositoryId: null,
    });
    expect(await claim(unknown.sessionId)).toBeUndefined();
    expect(await listed(unknown.sessionId)).toEqual([]);
  });

  test.each(["merged", "closed", "open"] as const)(
    "read as %s it is an outcome with that state, and no news",
    async (state) => {
      const { sessionId, url } = await opened("github_pull_request_unread");
      const before = await stirred();
      expect(await read(sessionId, state)).toBe(true);
      expect(await listed(sessionId)).toEqual([[url, state]]);
      expect(await rowsOf(sessionId)).toMatchObject([
        {
          type: "github_pull_request",
          ...settledAt(state, LONG_AGO),
          stateChangedAt: LONG_AGO,
          leaseToken: null,
        },
      ]);
      expect(await judged(sessionId)).toBe(0);
      expect(await closes()).toBe(0);
      expect(await stirred()).toEqual(before);
    },
  );

  test.each(["merged", "closed"] as const)(
    "one recorded as open and read as %s is judged, and its task closed, as ever",
    async (state) => {
      const { sessionId } = await opened("github_pull_request");
      await read(sessionId, state);
      expect(await judged(sessionId)).toBe(1);
      expect(await closes()).toBe(1);
    },
  );

  test("what becomes of it after its first read is news like any other's", async () => {
    const open = await opened("github_pull_request_unread");
    await read(open.sessionId, "open");
    await read(open.sessionId, "merged", new Date());
    expect(await judged(open.sessionId)).toBe(1);
    expect(await closes()).toBe(1);

    // Closed when first read, read again with no change, then opened and merged.
    const closed = await opened("github_pull_request_unread");
    const lately = new Date(Date.now() - 60_000);
    await read(closed.sessionId, "closed", lately);
    await read(closed.sessionId, "closed", lately);
    expect(await closes()).toBe(0);
    await read(closed.sessionId, "open");
    await read(closed.sessionId, "merged", new Date());
    expect(await judged(closed.sessionId)).toBe(1);
    expect(await closes()).toBe(1);
  });

  test("a change of it that GitHub took has it read again, and is no outcome before", async () => {
    const { sessionId, number, url } = await opened(
      "github_pull_request_unread",
    );
    await claim(sessionId);
    await store.recordStateChange({
      ownerId: OWNER,
      sessionId,
      actor: {
        principal: { kind: "user", id: OWNER },
        actor_user_id: null,
        agent_id: null,
      },
      operation: "update_pull_request",
      url,
      outcome: "closed",
      result: {
        verdict: "allow",
        refusal: null,
        repository_id: "app",
        number,
        url,
        head: "fix/retry",
        base: "main",
        created: false,
        state: "closed",
        changed: true,
      },
    });
    expect(await listed(sessionId)).toEqual([]);
    expect(await judged(sessionId)).toBe(0);
    expect(await claim(sessionId)).toMatchObject({ number });
  });
});

describe("one recorded again", () => {
  const save = (sessionId: string, number: number, url: string) =>
    store.savePullRequest({
      ownerId: OWNER,
      sessionId,
      actor: {
        principal: { kind: "user", id: OWNER },
        actor_user_id: null,
        agent_id: null,
      },
      repositoryId: "app",
      number,
      url,
      title: "Retry failed payments",
      head: "fix/retry",
      base: "main",
      created: false,
    });

  test("with all it needs, is the one there, still to be read", async () => {
    const { sessionId, number, url } = await opened(
      "github_pull_request_unread",
    );
    expect(await save(sessionId, number, url)).toMatchObject({
      created: false,
      pullRequest: { url, number },
    });
    expect(await rowsOf(sessionId)).toMatchObject([
      { type: "github_pull_request_unread" },
    ]);
  });

  test("with its URL alone, is one row, an outcome by then", async () => {
    const { sessionId, number, url } = await opened(
      "github_pull_request_unread",
      { repositoryId: null, externalId: null, receiptId: null, metadata: {} },
    );
    expect(await store.listPullRequests(OWNER, sessionId)).toEqual([]);
    const saved = await save(sessionId, number, url);
    expect(saved).toMatchObject({ created: false, pullRequest: { url } });
    expect(await rowsOf(sessionId)).toMatchObject([
      { type: "github_pull_request", state: "open", repositoryId: "app" },
    ]);
    expect(await judged(sessionId)).toBe(0);
  });

  test("while it is read, past the trigger that keeps one, is one row after", async () => {
    const { sessionId, url } = await opened("github_pull_request_unread");
    const claimed = await claim(sessionId);
    if (claimed === undefined) throw new Error("not claimed");
    await db.execute(sql`SET session_replication_role = replica`);
    await db.insert(sessionOutcomes).values({
      id: randomUUID(),
      ownerId: OWNER,
      sessionId,
      type: "github_pull_request",
      url,
      state: "open",
      stateChangedAt: LONG_AGO,
    });
    await db.execute(sql`SET session_replication_role = origin`);
    expect(
      await outcomes.finish(claimed, {
        kind: "state",
        state: "merged",
        ...settledAt("merged", LONG_AGO),
        metadata: {
          title: "t",
          merge_commit_sha: null,
          additions: null,
          deletions: null,
          changed_files: null,
          commits: null,
        },
        fileChanges: null,
      }),
    ).toBe(true);
    expect(await rowsOf(sessionId)).toMatchObject([
      { type: "github_pull_request", state: "open" },
    ]);
  });
});
