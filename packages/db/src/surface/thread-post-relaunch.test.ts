import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  THREAD_POST_REQUEST_TOOL,
  type WorkerGateway,
} from "@werft-ai/platform";
import { approvalInputHash } from "@werft-ai/runtime-core";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresSessionUnitOfWork } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { requestAttemptRelaunch } from "../sessions/index.ts";
import {
  type TestWorker,
  testWorkerGateway,
  workerOf,
} from "../testing/gateway.ts";
import { confirmExecutionGone, launchSession } from "../testing/launches.ts";
import {
  makeFixtureRelease,
  TEST_MODEL,
  testSessionCatalog,
} from "../testing/spec-pins.ts";
import { createPostgresThreadPostStore } from "./thread-posts.ts";

// [Security] An engine keeps the post tool's entry it read when it started.
// Once one that read it unmarked is refused a post, its attempt takes no next
// turn: that turn waits for the attempt the next claim binds, whose engine
// resumes the session's checkpoint and lists the tool again, marked.

const OWNER = testCaller(randomUUID());
const LIMITS = { storageLimitBytes: 1e15 };

let client: PGlite;
let db: Database;
let gateway: WorkerGateway;
/** The workspace of the session's agent, whose switch the tests turn. */
let workspaceId: string;
/** Whose session it is, who alone approves its posts. */
let requesterUserId: string;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  gateway = testWorkerGateway(
    db,
    testSessionCatalog({
      models: [TEST_MODEL],
      repositories: {
        "sample-app": {
          url: "https://example.invalid/app.git",
          branch: "main",
          auth: { kind: "github_app", registered: true },
        },
      },
      settings_generation: Number.MAX_SAFE_INTEGER,
    }),
  );
});

afterEach(async () => {
  await client.close();
});

/**
 * A session with its first input, attached as `allow` to a thread of C0ROOM,
 * a channel of its agent's app that Slack just said no other organization
 * shares.
 */
async function attachedSession(): Promise<string> {
  const accepted = await createPostgresSessionUnitOfWork(db).acceptInputAtomic({
    limits: LIMITS,
    principal: OWNER,
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    agentReleaseId: await makeFixtureRelease(db),
    model: TEST_MODEL,
    repository: {
      id: "sample-app",
      url: "https://example.invalid/app.git",
      branch: "main",
    },
    message: "find my meetings",
  });
  if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
  const sessionId = accepted.response.session_id;
  const [agent] = await db
    .select({
      workspaceId: schema.agents.workspaceId,
      agentId: schema.agents.id,
    })
    .from(schema.sessions)
    .innerJoin(
      schema.agentReleases,
      eq(schema.agentReleases.id, schema.sessions.agentReleaseId),
    )
    .innerJoin(
      schema.agents,
      eq(schema.agents.id, schema.agentReleases.agentId),
    )
    .where(eq(schema.sessions.id, sessionId));
  if (!agent) throw new Error("the session names no release");
  workspaceId = agent.workspaceId;
  const installationId = randomUUID();
  requesterUserId = randomUUID();
  await db.insert(schema.slackApps).values({
    id: randomUUID(),
    ...agent,
    kind: "agent",
    state: "created",
    appId: "A0APP",
    clientId: "1.0APP",
    redirectUrl: "https://example.invalid/slack/callback",
    eventsState: "verified",
  });
  await db.insert(schema.slackInstallations).values({
    id: installationId,
    workspaceId,
    appId: "A0APP",
    teamId: "T0ACME",
    status: "verified",
    botUserId: "U0BOT",
    verifiedAt: new Date(),
  });
  await db.insert(schema.surfaceBindings).values({
    id: randomUUID(),
    ...agent,
    surface: "slack",
    installationId,
    externalSurfaceId: "C0ROOM",
    surfaceKind: "public_channel",
    mode: "on",
    ceilingActions: [],
    ceilingDisclosure: "summary",
    externalShared: false,
    externalSharedAt: new Date(),
  });
  await db.insert(schema.users).values({
    id: requesterUserId,
    email: `${requesterUserId}@example.invalid`,
    displayName: "Minji Kim",
  });
  await db.insert(schema.linkedAccounts).values({
    id: randomUUID(),
    workspaceId,
    userId: requesterUserId,
    provider: "slack",
    externalTenant: "T0ACME",
    externalUserId: "U0MINJI",
    verifiedVia: "slack_oidc",
    verifiedAt: new Date(),
  });
  // Slack has read who is in the channel: its one person is a member.
  const readAt = new Date();
  await db.insert(schema.slackPeopleKinds).values({
    installationId,
    slackUserId: "U0MINJI",
    kind: "member",
    seenAt: readAt,
  });
  await db.insert(schema.slackPeopleReads).values({ installationId, readAt });
  await db.insert(schema.slackChannelMemberCache).values({
    installationId,
    channelId: "C0ROOM",
    memberIds: ["U0MINJI"],
    fetchedAt: readAt,
  });
  await db.insert(schema.threadPersonalSessions).values({
    sessionId,
    ...agent,
    installationId,
    channelId: "C0ROOM",
    threadTs: "1700000000.000100",
    requesterUserId,
    postMode: "allow",
  });
  return sessionId;
}

async function send(sessionId: string, message: string): Promise<void> {
  const appended = await createPostgresSessionUnitOfWork(db).appendInputAtomic({
    principal: OWNER,
    sessionId,
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    message,
    limits: LIMITS,
  });
  if (appended.outcome !== "accepted") throw new Error(appended.outcome);
}

async function claim(sessionId: string) {
  const launch = await launchSession(db, { sessionId });
  const claimed = await gateway.bootstrapClaim(
    { kind: "bootstrap" },
    {
      execution_id: launch.executionId,
      execution_generation: launch.generation,
      credential: { kind: "launch_nonce", nonce: launch.nonce },
    },
  );
  return { claimed, worker: workerOf(claimed, launch.executionId) };
}

const poll = (worker: TestWorker) =>
  gateway.nextInput(worker.principal, worker.scope);

/** The worker ends the turn it holds, with the session's next checkpoint. */
async function finish(worker: TestWorker, turnId: string) {
  const revision = Number(turnId) - 1;
  await gateway.finalize(worker.principal, {
    ...worker.scope,
    turn_id: turnId,
    finalize_key: `${worker.scope.attempt_id}:${turnId}`,
    final_source_sequence: 0,
    terminal: { status: "completed", reason: null, result: null, usage: null },
    checkpoint: {
      revision,
      manifest_ref: `manifests/${worker.scope.session_id}/${revision}`,
      manifest_sha256: createHash("sha256")
        .update(`${worker.scope.session_id}:${revision}`)
        .digest("hex"),
    },
  });
}

/** The workspace's switch that has every personal result reviewed. */
async function reviewAll(on: boolean): Promise<void> {
  await client.query(
    "UPDATE workspaces SET settings = jsonb_set(settings, '{personal_mcp_review_all}', to_jsonb($2::boolean)) WHERE id = $1",
    [workspaceId, on],
  );
}

const posts = () => createPostgresThreadPostStore(db);
const callOf = (worker: TestWorker) => ({
  sessionId: worker.scope.session_id,
  attemptId: worker.scope.attempt_id,
});
const listed = (worker: TestWorker) => posts().listed(callOf(worker));
const post = (worker: TestWorker, text: string) =>
  posts().post({
    ...callOf(worker),
    requestId: "req_01HZX3J8K9M2N4P6Q8R0S2T4V6",
    text,
    hidden: false,
  });

/** The session's person allows this very text, asked in its running turn. */
const approve = (worker: TestWorker, text: string) =>
  client.query(
    `INSERT INTO pending_requests (request_id, session_id, turn_id, attempt_id, kind, tool_use_id, tool, payload, input_hash, expires_at, resolved_at, answered_at, answer, allow_subject)
     SELECT $2, session_id, id, attempt_id, 'permission', $2, $3::text, jsonb_build_object('kind', 'permission', 'tool', $3::text, 'input', jsonb_build_object('text', $6::text)), $4, now() + interval '1 hour', now(), now(), '{"decision":"allow"}'::jsonb, $5
     FROM turns WHERE session_id = $1 AND status = 'running'`,
    [
      worker.scope.session_id,
      randomUUID(),
      THREAD_POST_REQUEST_TOOL,
      approvalInputHash(THREAD_POST_REQUEST_TOOL, { text }),
      JSON.stringify({
        principal: {
          kind: "user",
          id: requesterUserId,
          workspace_id: workspaceId,
          role: "member",
          scopes: [],
        },
        surface: { kind: "web" },
      }),
      text,
    ],
  );

const turnsOf = (sessionId: string) =>
  db
    .select({
      sequence: schema.turns.sequence,
      status: schema.turns.status,
      message: schema.turns.message,
      attemptId: schema.turns.attemptId,
    })
    .from(schema.turns)
    .where(eq(schema.turns.sessionId, sessionId))
    .orderBy(asc(schema.turns.sequence));

/** Each attempt of the session, oldest first, and whether it was asked to go. */
const attemptsOf = async (sessionId: string) =>
  (
    await db
      .select({
        id: schema.attempts.id,
        askedAt: schema.attempts.relaunchRequestedAt,
      })
      .from(schema.attempts)
      .where(eq(schema.attempts.sessionId, sessionId))
      .orderBy(asc(schema.attempts.startedAt), asc(schema.attempts.id))
  ).map((attempt) => [attempt.id, attempt.askedAt !== null]);

const postedTexts = async () =>
  (
    await client.query<{ kind: string; text: string }>(
      "SELECT kind, body->>'text' AS text FROM slack_outbox ORDER BY created_at",
    )
  ).rows
    .filter((row) => row.kind === "thread_post")
    .map((row) => row.text);

describe("an attempt whose engine listed the post tool as allowed, refused a post once the session posts after review", () => {
  test("is handed no next turn: the turn stays queued for the attempt the next claim binds, which resumes the session's checkpoint, lists the tool marked and runs that very turn; refused twice, the engine is started again once", async () => {
    const sessionId = await attachedSession();
    const first = await claim(sessionId);
    expect(await listed(first.worker)).toBe("allow");
    expect((await poll(first.worker)).input?.turn_id).toBe("1");

    // An admin turns the switch on while the first engine runs.
    await reviewAll(true);
    expect(await post(first.worker, "The result.")).toBe("unreviewed");
    expect(await post(first.worker, "The result, again.")).toBe("unreviewed");
    expect(await postedTexts()).toEqual([]);
    await finish(first.worker, "1");
    await send(sessionId, "post it again");

    expect(await poll(first.worker)).toMatchObject({
      input: null,
      draining: true,
    });
    // Asked again, it is told the same and the turn is still nobody's.
    expect(await poll(first.worker)).toMatchObject({
      input: null,
      draining: true,
    });
    expect(await turnsOf(sessionId)).toEqual([
      {
        sequence: 1,
        status: "completed",
        message: "find my meetings",
        attemptId: first.worker.scope.attempt_id,
      },
      {
        sequence: 2,
        status: "queued",
        message: "post it again",
        attemptId: null,
      },
    ]);

    await confirmExecutionGone(db, first.worker.executionId);
    const second = await claim(sessionId);
    // The same session, carried on: the claim hands its checkpoint over.
    expect(second.claimed.session_id).toBe(sessionId);
    expect(second.claimed.restore).toMatchObject({ revision: 0 });
    expect(second.worker.scope.attempt_id).not.toBe(
      first.worker.scope.attempt_id,
    );
    // The engine started again reads the entry as it is now: marked.
    expect(await listed(second.worker)).toBe("review");
    expect((await poll(second.worker)).input).toMatchObject({
      turn_id: "2",
      message: expect.stringMatching(/post it again$/),
    });
    // Its person was asked and allowed the text, so its call posts.
    await approve(second.worker, "The result.");
    expect(await post(second.worker, "The result.")).toBe("posted");
    expect(await postedTexts()).toEqual(["The result."]);

    // Once: the new attempt was never asked to go, and takes the turn after.
    expect(await attemptsOf(sessionId)).toEqual([
      [first.worker.scope.attempt_id, true],
      [second.worker.scope.attempt_id, false],
    ]);
    await finish(second.worker, "2");
    await send(sessionId, "thanks");
    expect((await poll(second.worker)).input).toMatchObject({
      turn_id: "3",
      message: "thanks",
    });
  });

  test("still holds the turn it runs: a poll again in that turn hands the same turn back", async () => {
    const sessionId = await attachedSession();
    const first = await claim(sessionId);
    await listed(first.worker);
    await poll(first.worker);
    await reviewAll(true);
    expect(await post(first.worker, "The result.")).toBe("unreviewed");

    const again = await poll(first.worker);
    expect(again.input?.turn_id).toBe("1");
    expect("draining" in again).toBe(false);
  });
});

describe("an attempt nothing asked to go", () => {
  test("takes the session's next turn as before, with no post refused", async () => {
    const sessionId = await attachedSession();
    const first = await claim(sessionId);
    expect(await listed(first.worker)).toBe("allow");
    await poll(first.worker);
    expect(await post(first.worker, "The result.")).toBe("posted");
    await finish(first.worker, "1");
    await send(sessionId, "and tomorrow?");

    const next = await poll(first.worker);
    expect(next.input).toMatchObject({
      turn_id: "2",
      message: "and tomorrow?",
    });
    expect("draining" in next).toBe(false);
    expect(await attemptsOf(sessionId)).toEqual([
      [first.worker.scope.attempt_id, false],
    ]);
  });

  test("takes it too when the way to post turned looser: listed under review, the switch off since, its engine is not started again", async () => {
    const sessionId = await attachedSession();
    await reviewAll(true);
    const first = await claim(sessionId);
    expect(await listed(first.worker)).toBe("review");
    await poll(first.worker);
    await reviewAll(false);
    expect(await post(first.worker, "The result.")).toBe("posted");
    await finish(first.worker, "1");
    await send(sessionId, "and tomorrow?");

    const next = await poll(first.worker);
    expect(next.input).toMatchObject({ turn_id: "2" });
    expect("draining" in next).toBe(false);
    expect(await attemptsOf(sessionId)).toEqual([
      [first.worker.scope.attempt_id, false],
    ]);
  });
});

describe("an attempt that lost its session", () => {
  test("asks no attempt to go, its own row or the one that holds the session now, and the new attempt takes the next turn", async () => {
    const sessionId = await attachedSession();
    const first = await claim(sessionId);
    expect(await listed(first.worker)).toBe("allow");
    await poll(first.worker);
    await finish(first.worker, "1");
    await send(sessionId, "and tomorrow?");
    await confirmExecutionGone(db, first.worker.executionId);
    const second = await claim(sessionId);
    await reviewAll(true);

    // The old engine's late call, and the ask its refusal would make.
    expect(await post(first.worker, "The result.")).toBe("fenced");
    await requestAttemptRelaunch(db, callOf(first.worker));

    expect(await attemptsOf(sessionId)).toEqual([
      [first.worker.scope.attempt_id, false],
      [second.worker.scope.attempt_id, false],
    ]);
    const next = await poll(second.worker);
    expect(next.input).toMatchObject({
      turn_id: "2",
      message: expect.stringMatching(/and tomorrow\?$/),
    });
    expect("draining" in next).toBe(false);
  });
});
