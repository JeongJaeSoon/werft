import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  pushReceiptResultSchema,
  type ReceiptActor,
} from "@werft-ai/contracts";
import type { SessionPushRecord } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { receipts, sessionPushes, sessions } from "../schema.ts";
import { createPostgresSessionPushes } from "./session-pushes.ts";

const OWNER = "owner-push";
const ACTOR: ReceiptActor = {
  principal: { kind: "api_key", id: "key-asker" },
  actor_user_id: null,
  agent_id: null,
};
const OLD = randomBytes(20).toString("hex");
const NEW = randomBytes(20).toString("hex");

let client: PGlite;
let db: Database;
let records: ReturnType<typeof createPostgresSessionPushes>;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  records = createPostgresSessionPushes(db);
}, 60_000);

afterAll(async () => {
  await client.close();
});

/** One `git push` of a session of its own. */
async function aPush() {
  const sessionId = crypto.randomUUID();
  await db.insert(sessions).values({
    id: sessionId,
    ownerId: OWNER,
    repoUrl: "https://github.com/acme/app.git",
    branch: "main",
  });
  const push = {
    ownerId: OWNER,
    sessionId,
    turnId: "4",
    actor: ACTOR,
    requestId: crypto.randomUUID(),
    repositoryId: "app",
    policyApproval: null,
    policyFields: null,
  };
  return {
    push,
    begin: (ref: string, commit: string | null = NEW) =>
      records.begin({ ...push, command: { ref, previous: OLD, commit } }),
    end: (
      over: Pick<SessionPushRecord, "id" | "outcome"> &
        Partial<SessionPushRecord>,
    ) =>
      records.end({
        ...push,
        command: { ref: "refs/heads/fix/it", previous: OLD, commit: NEW },
        unknown: false,
        reason: null,
        ...over,
      }),
    receipts: () =>
      db
        .select()
        .from(receipts)
        .where(eq(receipts.requestId, push.requestId))
        .orderBy(asc(receipts.createdAt)),
    list: () => records.list(OWNER, sessionId),
  };
}

const PUSHED = {
  state: "pushed",
  previousCommit: OLD,
  remoteUrl: "https://github.com/acme/app.git",
  remoteRef: "refs/heads/fix/it",
} as const;
const REJECTED = { state: "failed", refusal: "remote_rejected" } as const;

test("a push is on record before it is sent, with its session, turn, asker, ref and both commits", async () => {
  const { push, begin, receipts: written } = await aPush();
  const id = await begin("refs/heads/fix/it");
  const [row] = await db
    .select()
    .from(sessionPushes)
    .where(eq(sessionPushes.id, id));
  expect(row).toMatchObject({
    ownerId: OWNER,
    sessionId: push.sessionId,
    turnSequence: 4,
    requestId: push.requestId,
    actor: ACTOR,
    repositoryId: "app",
    ref: "refs/heads/fix/it",
    previousCommit: OLD,
    commit: NEW,
    state: "sent",
    reason: null,
    endedAt: null,
    sendingAt: expect.any(Date),
  });
  expect(await written()).toEqual([]);
});

test("its end is written on the row with a receipt; one whose end nobody learned stays sent", async () => {
  const { begin, end, list } = await aPush();
  const pushed = await begin("refs/heads/fix/it");
  await end({ id: pushed, outcome: PUSHED });
  const refused = await begin("refs/heads/kept");
  await end({ id: refused, outcome: REJECTED, reason: "a rule of the branch" });
  const unheard = await begin("refs/heads/unheard");
  await end({ id: unheard, outcome: REJECTED, unknown: true, reason: "lost" });
  expect(await list()).toMatchObject([
    { id: unheard, state: "sent", reason: null },
    { id: refused, state: "refused", reason: "a rule of the branch" },
    { id: pushed, state: "pushed", reason: null },
  ]);
});

test("a receipt names the turn, the commits and what the push did, a refused one why", async () => {
  const { push, begin, end, receipts: written } = await aPush();
  await end({ id: await begin("refs/heads/fix/it"), outcome: PUSHED });
  await end({
    id: null,
    command: { ref: "refs/tags/v1", previous: null, commit: NEW },
    outcome: { state: "failed", refusal: "target_refused" },
    reason: "not that ref",
  });
  await end({
    id: null,
    command: null,
    outcome: { state: "failed", refusal: "push_failed" },
    reason: "the disk is full",
  });
  const rows = await written();
  const named = {
    operation: "push",
    ownerId: OWNER,
    actor: ACTOR,
    targetRef: {
      session_id: push.sessionId,
      turn_id: "4",
      request_id: push.requestId,
    },
  };
  expect(rows).toMatchObject([
    {
      ...named,
      status: "succeeded",
      error: null,
      result: {
        identity: "github_app",
        push_request_id: null,
        repository_id: "app",
        target_branch: "fix/it",
        git_commit: NEW,
        previous_commit: OLD,
      },
    },
    {
      ...named,
      status: "failed",
      error: { message: "not that ref" },
      result: {
        refusal: "target_refused",
        target_branch: "refs/tags/v1",
        previous_commit: null,
      },
    },
    {
      ...named,
      status: "failed",
      error: { message: "the disk is full" },
      result: { target_branch: null, git_commit: null },
    },
  ]);
  for (const { result } of rows) pushReceiptResultSchema.parse(result);
});

test("the owner reads the session's pushes, and no one else does", async () => {
  const { push, begin, list } = await aPush();
  const id = await begin("refs/tags/v1", null);
  expect(await list()).toEqual([
    {
      id,
      session_id: push.sessionId,
      turn_id: "4",
      repository_id: "app",
      ref: "refs/tags/v1",
      previous_commit: OLD,
      commit: null,
      state: "sent",
      reason: null,
      sent_at: expect.any(String),
    },
  ]);
  expect(await records.list("someone-else", push.sessionId)).toEqual([]);
  expect(await records.list(OWNER, crypto.randomUUID())).toEqual([]);
});
