import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { OpenPullRequestRequest, ReceiptActor } from "@werft-ai/contracts";
import type { ScheduleRef } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresPullRequestDrain,
  createPostgresPullRequests,
  createPostgresPushRequests,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { pushIntents, sessions, turns } from "../schema.ts";
import { testPolicyApproval } from "../testing/push-approval.ts";

/**
 * The branch a person names for a scheduled pull request: the last one named
 * goes with the first content, and it is what the drain is handed.
 */

const OWNER = "owner-base";
const ACTOR: ReceiptActor = {
  principal: { kind: "api_key", id: "key-asker" },
  actor_user_id: null,
  agent_id: null,
};
const FIRST = { title: "first" };
const SECOND = { title: "second" };

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client.close();
});

async function newSession(): Promise<string> {
  const id = randomUUID();
  await db.insert(sessions).values({
    id,
    ownerId: OWNER,
    repoUrl: "https://github.com/acme/app.git",
    branch: "main",
    repositoryId: "app",
    checkpointRevision: 1,
  });
  return id;
}

async function pushRequest(sessionId: string): Promise<string> {
  const created = await createPostgresPushRequests(db).create({
    ownerId: OWNER,
    sessionId,
    actor: ACTOR,
    requestId: null,
    idempotencyKey: `k-${randomUUID()}`,
    payloadHash: "h",
    repositoryId: "app",
    repositoryBinding: "sha256:binding",
    checkpointRevision: 1,
    gitCommit: randomBytes(20).toString("hex"),
    flow: "actions",
    policyApproval: testPolicyApproval,
    policyFields: {},
  });
  if (created.outcome !== "written") throw new Error(created.outcome);
  return created.request.id;
}

const schedule = (
  sessionId: string,
  ref: ScheduleRef,
  content: OpenPullRequestRequest,
) =>
  createPostgresPullRequests(db).schedule({
    ownerId: OWNER,
    sessionId,
    ref,
    content,
    actor: ACTOR,
  });

describe("a named base", () => {
  test("the last one counts for the pull request the drain opens; once it is being opened another is refused", async () => {
    const sessionId = await newSession();
    const id = await pushRequest(sessionId);
    const ref = { pushRequestId: id };
    await schedule(sessionId, ref, FIRST);
    await schedule(sessionId, ref, { ...SECOND, base: "release" });
    await schedule(sessionId, ref, { ...SECOND, base: "next" });
    // Naming none changes nothing.
    await schedule(sessionId, ref, SECOND);

    const pushes = createPostgresPushRequests(db);
    const push = await pushes.claimNextApproved(60_000);
    if (push?.id !== id) throw new Error("claimed another request");
    await pushes.finish(push, {
      state: "pushed",
      remoteUrl: "https://github.com/acme/app.git",
      remoteRef: `refs/heads/agent/${sessionId}`,
      previousCommit: null,
    });
    const held = { ...FIRST, base: "next" };
    const drain = createPostgresPullRequestDrain(db);
    const job = await drain.claimNextDue(60_000);
    expect(job?.intent).toEqual(held);

    expect(
      await schedule(sessionId, ref, { ...SECOND, base: "release" }),
    ).toMatchObject({ kind: "refused", refusal: "base_differs" });
    expect(await schedule(sessionId, ref, held)).toMatchObject({
      kind: "scheduled",
    });
  });

  test("the last one counts for a push still waiting for its turn's end", async () => {
    const sessionId = await newSession();
    const [turn] = await db
      .insert(turns)
      .values({ sessionId, sequence: 1, message: "push", status: "running" })
      .returning({ id: turns.id });
    if (!turn) throw new Error("no turn");
    const id = randomUUID();
    await db.insert(pushIntents).values({
      id,
      ownerId: OWNER,
      sessionId,
      turnId: turn.id,
      attemptId: "attempt-1",
      repositoryId: "app",
      targetBranch: `agent/${sessionId}`,
      actor: ACTOR,
    });
    const ref = { pushIntentId: id };
    await schedule(sessionId, ref, { ...FIRST, base: "release" });
    await schedule(sessionId, ref, { ...SECOND, base: "next" });
    await schedule(sessionId, ref, SECOND);
    const [row] = await db
      .select({ content: pushIntents.pullRequest })
      .from(pushIntents)
      .where(eq(pushIntents.id, id));
    expect(row?.content).toEqual({ ...FIRST, base: "next" });

    // What the base is checked against is only ever the session's own push.
    const { scheduleTarget } = createPostgresPullRequests(db);
    expect(await scheduleTarget(OWNER, sessionId, ref)).toEqual({
      id,
      sessionId,
      repositoryId: "app",
      targetBranch: `agent/${sessionId}`,
    });
    expect(await scheduleTarget("another", sessionId, ref)).toBeNull();
    expect(await scheduleTarget(OWNER, await newSession(), ref)).toBeNull();
  });
});
