import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHmac, randomBytes, randomInt, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { AgentId, SessionId } from "@werft-ai/contracts";
import {
  createGitHubWebhookDeliveries,
  createWaitGitHubReader,
  createWaitReadPass,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresPullRequests } from "../action/pull-requests.ts";
import {
  createPostgresWaitArmStore,
  createPostgresWaitReadStore,
  runWaitWakes,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { agentWaits, githubWork, inboundEvents, turns } from "../schema.ts";
import { signalWork } from "../surface/github-work.ts";
import { sendInput } from "../testing/sessions.ts";
import { makeFixtureRelease, releaseAgent } from "../testing/spec-pins.ts";
import {
  endTurn,
  setWaitBudget,
  turnsOf,
  WAIT_SESSION_BUDGET,
  type WaitWorld,
  waitSession,
  waitWorld,
} from "../testing/waits.ts";

/**
 * How soon a signed delivery of GitHub's is a turn in the queue, through all
 * that is between: the signature, the signal, the read of GitHub, its record
 * and the judgment.
 */

const APP = 1234;
const REPOSITORY = "acme/api";
const GITHUB_REPOSITORY = 77;
/** About what one answer of GitHub's takes. */
const GITHUB_ANSWERS_MS = 100;
const PERSON = { login: "mina", isBot: false };
/** As which every agent of the workspace writes. */
const THE_APP = { login: "acme[bot]", isBot: true };

let client: PGlite;
let db: Database;
let world: WaitWorld;
let pass: ReturnType<ReturnType<typeof createWaitReadPass>["start"]>;
const secret = randomBytes(24).toString("hex");
/** Of each pull request, its reviews. */
const reviews = new Map<number, { id: number; author: typeof PERSON }[]>();
let answers = 0;

const answered = async <T>(value: T): Promise<T> => {
  answers += 1;
  await Bun.sleep(GITHUB_ANSWERS_MS);
  return value;
};
const api = {
  getPullRequest: () =>
    answered({
      pullRequest: {
        headSha: "a".repeat(40),
        githubRepositoryId: GITHUB_REPOSITORY,
        state: "open",
        mergedAt: null,
      },
    }),
  listPullRequestReviews: (number: number) =>
    answered({
      reviews: (reviews.get(number) ?? []).map(({ id, author }) => ({
        id,
        author,
        state: "COMMENTED",
        submittedAt: new Date(Date.UTC(2100, 0, 1) + id),
        hasBody: true,
      })),
      more: false,
    }),
  // A comment of the App's own beside them.
  listPullRequestComments: () =>
    answered({
      comments: [
        { id: 1, author: THE_APP, createdAt: new Date(Date.UTC(2100, 0, 1)) },
      ],
      more: false,
    }),
  getRepositoryPermission: () => answered("write"),
  getCommitCi: () =>
    answered({ checkRuns: [], workflowRuns: [], truncated: false }),
  unchangedReads: () => 0,
};

const deliveries = createGitHubWebhookDeliveries({
  webhookSecrets: async () => [
    { workspaceId: world.workspaceId, connectionId: "c-1", secret },
  ],
  pushed: async () => {},
  gate: { lookup: () => ({ ok: true }) },
  pullRequestSignalled: async (signal) => {
    if ((await signalWork(db, signal)) > 0) pass.wake();
  },
  wordsWritten: async () => {},
  log: { received: async () => {}, mismatched: async () => {} },
  logFailed: () => {},
});

function deliver(number: number) {
  const byBot = reviews.get(number)?.at(-1)?.author.isBot === true;
  const user = { type: byBot ? "Bot" : "User" };
  const body = new TextEncoder().encode(
    JSON.stringify({
      action: "submitted",
      installation: { id: 60 },
      repository: { id: GITHUB_REPOSITORY },
      pull_request: { number },
      review: { user },
      sender: user,
    }),
  );
  return deliveries.receive({
    appId: String(APP),
    event: "pull_request_review",
    deliveryId: randomUUID(),
    signature: `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
    body,
  });
}

beforeEach(async () => {
  reviews.clear();
  answers = 0;
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await waitWorld(db);
  pass = createWaitReadPass({
    store: createPostgresWaitReadStore(
      db,
      (_, error) => {
        throw error;
      },
      async () => WAIT_SESSION_BUDGET,
    ),
    reader: createWaitGitHubReader({
      gate: {
        grant: async () => ({ api, unit: async () => "unit-1" }) as never,
        conversationRead: async () => null,
      },
      quota: { spend: async () => true, noteRateLimit: async () => {} },
      tools: async () => ({ refused: null, shared: false }),
    }),
    members: { membership: async () => "member" },
    logger: {
      warn: (message, fields) => {
        throw new Error(`${message}: ${JSON.stringify(fields)}`);
      },
    },
  }).start();
}, 60_000);

afterEach(async () => {
  await pass.stop();
  await client.close();
});

async function running(sessionId: SessionId) {
  const attemptId = randomUUID();
  const sequence = (await turnsOf(db, sessionId)).at(-1)?.sequence ?? 0;
  await db
    .update(turns)
    .set({ status: "running", attemptId, startedAt: new Date() })
    .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, sequence)));
  return { sessionId, attemptId, sequence };
}

/** Has a turn of the session's open its pull request, follow it and end. */
async function opened(sessionId: SessionId, number: number) {
  await sendInput(db, world.asker, sessionId, "open a pull request");
  const call = await running(sessionId);
  await createPostgresPullRequests(db).savePullRequest({
    ownerId: world.workspaceId,
    sessionId,
    actor: world.asker as never,
    repositoryId: REPOSITORY,
    number,
    url: `https://github.com/acme/api/pull/${number}`,
    title: "Retry failed payments",
    head: `fix/${number}`,
    base: "main",
    created: true,
    githubRepositoryId: GITHUB_REPOSITORY,
    follow: true,
  });
  await createPostgresWaitArmStore(db).followReviews(call, {
    id: randomUUID() as never,
    repositoryId: REPOSITORY,
    pullRequestNumber: number,
    // Only a delivery has it read within the test.
    againInMs: 24 * 60 * 60_000,
  });
  await endTurn(db, sessionId, call.sequence, "completed");
}

const queued = async (sessionIds: SessionId[]) =>
  (
    await db
      .select({ id: turns.id })
      .from(turns)
      .where(
        and(
          inArray(turns.sessionId, sessionIds),
          eq(turns.status, "queued"),
          eq(turns.requesterKind, "agent"),
        ),
      )
  ).length;

/** Whether nothing of the session's is read now or due to be. */
const rests = async (sessionId: SessionId) =>
  (
    await db
      .select({ id: agentWaits.id })
      .from(agentWaits)
      .innerJoin(
        githubWork,
        and(
          eq(githubWork.sessionId, agentWaits.sessionId),
          isNull(githubWork.readingSince),
        ),
      )
      .where(
        and(
          eq(agentWaits.sessionId, sessionId),
          eq(agentWaits.state, "waiting"),
          gt(agentWaits.nextCheckAt, sql`now() + interval '30 seconds'`),
        ),
      )
  ).length === 1;

/** How long until `done`, or a failure once `within` is over. */
async function took(done: () => Promise<boolean>, within: number) {
  const from = performance.now();
  while (!(await done())) {
    if (performance.now() - from > within) throw new Error("not in time");
    await Bun.sleep(10);
  }
  return performance.now() - from;
}

function reviewed(number: number, author = PERSON) {
  const before = reviews.get(number) ?? [];
  const id = (before.at(-1)?.id ?? 0) + randomInt(1, 1_000);
  reviews.set(number, [...before, { id, author }]);
}

test("a review is a turn in the queue within 5 seconds of its delivery, 20 times of 20", async () => {
  const { sessionId } = world;
  await opened(sessionId, 7);
  const times: number[] = [];
  for (let n = 0; n < 20; n += 1) {
    reviewed(7);
    expect(await deliver(7)).toBe("accepted");
    times.push(
      await took(async () => (await queued([sessionId])) === 1, 5_000),
    );
    const { sequence } = await running(sessionId);
    await endTurn(db, sessionId, sequence, "completed");
    // The reconciler's pass puts the wait back, and it is read once more.
    await runWaitWakes(db, WAIT_SESSION_BUDGET, (_, error) => {
      throw error;
    });
    const before = answers;
    pass.wake();
    await took(async () => answers > before && (await rests(sessionId)), 5_000);
  }
  times.sort((a, b) => a - b);
  console.log(
    `delivery to queued turn: median ${times[10]?.toFixed(0)} ms, 19th of 20 ${times[18]?.toFixed(0)} ms, slowest ${times[19]?.toFixed(0)} ms`,
  );
  expect(times).toHaveLength(20);
}, 60_000);

test("two agents writing on one pull request wake neither: what the App or a bot wrote is no one's to answer", async () => {
  const { sessionId } = world;
  const releaseId = await makeFixtureRelease(db, {
    workspaceId: world.workspaceId,
  });
  const other = await waitSession(db, { asker: world.asker, releaseId });
  await opened(sessionId, 7);
  await opened(other, 8);
  for (const number of [7, 8]) {
    reviewed(number, THE_APP);
    expect(await deliver(number)).toBe("accepted");
  }
  // And read all the same, in case no delivery had it read.
  await db.update(agentWaits).set({ nextCheckAt: sql`now()` });
  pass.wake();
  await took(
    async () => (await rests(sessionId)) && (await rests(other)),
    10_000,
  );
  expect(answers).toBeGreaterThan(0);
  await runWaitWakes(db, WAIT_SESSION_BUDGET, (_, error) => {
    throw error;
  });
  expect(await queued([sessionId, other])).toBe(0);
  expect(
    (await db.select().from(inboundEvents)).filter(
      ({ state }) => state !== "dropped",
    ),
  ).toEqual([]);

  reviewed(8);
  await deliver(8);
  await took(async () => (await queued([other])) === 1, 5_000);
  expect(await queued([sessionId])).toBe(0);
}, 60_000);

test("1,000 deliveries at once for one repository are all taken, and another agent's turn is queued within a minute", async () => {
  const busy: SessionId[] = [];
  for (let number = 101; number <= 120; number += 1) {
    const sessionId = await waitSession(db, world);
    await opened(sessionId, number);
    reviewed(number);
    busy.push(sessionId);
  }
  const releaseId = await makeFixtureRelease(db, {
    workspaceId: world.workspaceId,
  });
  const agentId = (await releaseAgent(db, releaseId)).agentId as AgentId;
  await setWaitBudget(db, { workspaceId: world.workspaceId, agentId }, 10);
  const other = await waitSession(db, { asker: world.asker, releaseId });
  await opened(other, 7);
  reviewed(7);

  const flood = Promise.all(
    Array.from({ length: 1_000 }, (_, n) => deliver(101 + (n % 20))),
  );
  const its = deliver(7);
  const time = await took(async () => (await queued([other])) === 1, 60_000);
  expect(new Set(await flood)).toEqual(new Set(["accepted"]));
  expect(await its).toBe("accepted");
  const all = await took(
    async () => (await queued(busy)) === busy.length,
    60_000,
  );
  console.log(
    `the other agent's turn: ${time.toFixed(0)} ms, all of the flood's: ${(time + all).toFixed(0)} ms, answers of GitHub: ${answers}`,
  );
  // A turn each, and not a read for each delivery.
  expect(await queued(busy)).toBe(busy.length);
  expect(answers).toBeLessThan(400);
}, 150_000);
