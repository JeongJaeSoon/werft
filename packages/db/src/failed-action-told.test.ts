import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { GITHUB_FAILURE_WORDS, type ReceiptActor } from "@werft-ai/contracts";
import { PUSH_REFUSAL_ERRORS, type PushOutcome } from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresPullRequestDrain,
  createPostgresPushIntents,
  createPostgresPushRequests,
} from "./index.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import {
  catalogRepositories,
  events,
  pushIntents,
  sessions,
  turns,
} from "./schema.ts";
import { runNextTurn, testWorkerGateway } from "./testing/gateway.ts";
import { testPolicyApproval } from "./testing/push-approval.ts";
import {
  claimLaunch,
  queuedSession,
  sampleAppCatalog,
  sendInput,
} from "./testing/sessions.ts";
import { makeFixtureRelease, TEST_MODEL } from "./testing/spec-pins.ts";

/**
 * A push or pull request that fails after its turn, in a session no Slack
 * thread follows: the conversation is told once, and so is the next turn.
 */

const REPOSITORY = "sample-app";
const OWNER = testCaller(randomUUID());
const ACTOR: ReceiptActor = {
  principal: { kind: "api_key", id: "key-asker" },
  actor_user_id: null,
  agent_id: null,
};

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  // The people and workspaces the rows name are not under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
  await db.insert(catalogRepositories).values({
    id: REPOSITORY,
    owner: "acme",
    name: "app",
    url: "https://github.com/acme/app.git",
    branch: "main",
    source: "seed",
  });
}, 60_000);

afterEach(async () => {
  await client.close();
});

/** A session with no agent, so nothing but the push itself refuses it. */
async function plainSession(): Promise<string> {
  const id = randomUUID();
  await db.insert(sessions).values({
    id,
    ownerId: OWNER.ownerId,
    repoUrl: "https://github.com/acme/app.git",
    branch: "main",
    repositoryId: REPOSITORY,
    checkpointRevision: 1,
  });
  return id;
}

/** An approved request of the actions flow, with a pull request to open. */
async function requested(sessionId: string) {
  const [session] = await db
    .select({ revision: sessions.checkpointRevision })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  const created = await createPostgresPushRequests(db).create({
    ownerId: OWNER.ownerId,
    sessionId,
    actor: ACTOR,
    requestId: null,
    idempotencyKey: `k-${randomUUID()}`,
    payloadHash: "h",
    repositoryId: REPOSITORY,
    repositoryBinding: "sha256:binding",
    checkpointRevision: session?.revision ?? 0,
    gitCommit: randomBytes(20).toString("hex"),
    policyApproval: testPolicyApproval,
    policyFields: {},
    flow: "actions",
    pullRequestIntent: { title: "Add the thing" },
  });
  if (created.outcome !== "written") throw new Error(JSON.stringify(created));
  return created.request.id;
}

/** Pushes the request with `outcome`, handing the result in twice. */
async function finishedTwice(id: string, outcome: PushOutcome) {
  const pushes = createPostgresPushRequests(db);
  const job = await pushes.claimNextApproved(60_000);
  if (job?.id !== id) throw new Error("claimed another request");
  await pushes.finish(job, outcome);
  await pushes.finish(job, outcome);
}

async function told(sessionId: string) {
  const rows = await db
    .select({ payload: events.payload, turnId: events.turnId })
    .from(events)
    .where(
      and(
        eq(events.sessionId, sessionId),
        sql`${events.payload} ->> 'subtype' = 'github_action_failed'`,
      ),
    )
    .orderBy(asc(events.id));
  return rows.map((row) => row.payload);
}

const failure = (sessionId: string, result: string, reason: string) => ({
  type: "system",
  subtype: "github_action_failed",
  result,
  repository: "acme/app",
  branch: `agent/${sessionId}`,
  reason,
});

describe("the conversation is told once", () => {
  test("of a push that failed, with nothing but its own repository, branch and reason", async () => {
    const sessionId = await plainSession();
    const id = await requested(sessionId);
    await finishedTwice(id, {
      state: "failed",
      refusal: "attribution_mismatch",
      files: ["someone-elses-file.ts"],
    });
    expect(await told(sessionId)).toEqual([
      failure(sessionId, "push_failed", "attribution_mismatch"),
    ]);
    // The outputs screen reads the same reason.
    expect(
      await createPostgresPushRequests(db).get(OWNER.ownerId, sessionId, id),
    ).toMatchObject({ state: "failed", push_error: "attribution_mismatch" });
  });

  test("of the settings' own reason, not the wider refusal it came under", async () => {
    const sessionId = await plainSession();
    await finishedTwice(await requested(sessionId), {
      state: "failed",
      refusal: "github_refused",
      reasonCode: "github_disabled",
    });
    expect(await told(sessionId)).toEqual([
      failure(sessionId, "push_failed", "github_disabled"),
    ]);
  });

  test("of a pull request that did not open, and not of the push that went through", async () => {
    const sessionId = await plainSession();
    await finishedTwice(await requested(sessionId), {
      state: "pushed",
      remoteUrl: "https://github.com/acme/app.git",
      remoteRef: `refs/heads/agent/${sessionId}`,
      previousCommit: null,
    });
    expect(await told(sessionId)).toEqual([]);
    const drain = createPostgresPullRequestDrain(db);
    const job = await drain.claimNextDue(60_000);
    if (job === null) throw new Error("nothing due");
    const stop = {
      kind: "stop",
      stage: "failed",
      error: "github_refused",
    } as const;
    expect(await drain.settle(job, stop)).toEqual({ result: "settled" });
    expect(await drain.settle(job, stop)).toEqual({ result: "fenced" });
    expect(await told(sessionId)).toEqual([
      failure(sessionId, "pr_failed", "github_refused"),
    ]);
  });

  test("of a push asked for in a turn that left nothing to send", async () => {
    const sessionId = await plainSession();
    const [turn] = await db
      .insert(turns)
      .values({ sessionId, sequence: 1, message: "push it", status: "failed" })
      .returning({ id: turns.id });
    if (!turn) throw new Error("no turn");
    await db.insert(pushIntents).values({
      id: randomUUID(),
      ownerId: OWNER.ownerId,
      sessionId,
      turnId: turn.id,
      attemptId: "attempt-1",
      repositoryId: REPOSITORY,
      targetBranch: `agent/${sessionId}`,
      actor: ACTOR,
    });
    const intents = createPostgresPushIntents(db);
    expect(await intents.settleStale()).toBe(1);
    expect(await intents.settleStale()).toBe(0);
    expect(await told(sessionId)).toEqual([
      failure(sessionId, "push_cancelled", "turn_finalized_without_pin"),
    ]);
  });
});

test("a push held back for a secret tells the next turn where, and the steps to take it out", async () => {
  const gateway = testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]));
  const sessionId = await queuedSession(db, {
    principal: OWNER,
    agentReleaseId: await makeFixtureRelease(db),
  });
  const { worker } = await claimLaunch(db, gateway, sessionId);
  await runNextTurn(gateway, worker);
  await finishedTwice(await requested(sessionId), {
    state: "failed",
    refusal: "secret_found",
    files: ["src/a.ts:3 (github-pat, commit aaaaaaaaaaaa)"],
  });
  await sendInput(db, OWNER, sessionId, "next");
  const { input } = await gateway.nextInput(worker.principal, worker.scope);
  expect(input?.message).toContain(
    `(secret_found): files: src/a.ts:3 (github-pat, commit aaaaaaaaaaaa); ${PUSH_REFUSAL_ERRORS.secret_found.message}\n\n`,
  );
  // The person is told without the place of what looks like a value.
  expect(await told(sessionId)).toEqual([
    failure(sessionId, "push_failed", "secret_found"),
  ]);
});

test("a push held back for a file's name tells the person each such file once", async () => {
  const sessionId = await plainSession();
  await finishedTwice(await requested(sessionId), {
    state: "failed",
    refusal: "secret_found",
    files: [
      "apps/server.pem (secret file name, commit aaaaaaaaaaaa)",
      "apps/server.pem (secret file name, commit bbbbbbbbbbbb)",
      "id_rsa (secret file name, commit aaaaaaaaaaaa)",
      "src/a.ts:3 (github-pat, commit aaaaaaaaaaaa)",
    ],
  });
  expect(await told(sessionId)).toEqual([
    {
      ...failure(sessionId, "push_failed", "secret_found"),
      files: ["apps/server.pem", "id_rsa"],
    },
  ]);
});

test("the next turn's input opens with the failure and why; the one after does not", async () => {
  const gateway = testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]));
  const sessionId = await queuedSession(db, {
    principal: OWNER,
    agentReleaseId: await makeFixtureRelease(db),
  });
  const { worker } = await claimLaunch(db, gateway, sessionId);
  await runNextTurn(gateway, worker);
  const why = "attribution_mismatch";
  await finishedTwice(await requested(sessionId), {
    state: "failed",
    refusal: why,
  });

  const handedOut = async (message: string) => {
    await sendInput(db, OWNER, sessionId, message);
    const { input } = await gateway.nextInput(worker.principal, worker.scope);
    return input?.message;
  };
  const second = await handedOut("second input");
  expect(second).toStartWith("Since your last turn began, ");
  expect(second).toContain(
    `- push of ${REPOSITORY} agent/${sessionId} (${why}): ${GITHUB_FAILURE_WORDS.en[why]}\n\n`,
  );
  expect(second).toEndWith("second input");
  await runNextTurn(gateway, worker);
  expect(await handedOut("third input")).toBe("third input");
});
