import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import {
  pullRequestReceiptResultSchema,
  pushReceiptResultSchema,
  receiptSchema,
} from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { MIGRATIONS_FOLDER } from "./migration-journal.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import {
  agentApiConnections,
  pushFollowUps,
  pushIntents,
  pushRequests,
  receipts,
  sessionPushes,
  sessions,
  turns,
} from "./schema.ts";

const MOVE = readFileSync(
  join(MIGRATIONS_FOLDER, "20270101190500_push_records_on_receipts.sql"),
  "utf8",
);
const OWNER = randomUUID();
const PERSON = randomUUID();
const RELEASE = randomUUID();
const REPOSITORY = "sample-app";
const WORDS = "words a person or an agent wrote";
const by = (id: string) => ({
  principal: { kind: "user" as const, id },
  actor_user_id: id,
  agent_id: null,
});
const ASKER = by(PERSON);
const POLICY = { kind: "policy", agent_release_id: RELEASE };
const ENDED = new Date("2026-10-01T00:00:00.000Z");
const sha = () => randomBytes(20).toString("hex");

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

beforeEach(async () => {
  await client.exec("TRUNCATE sessions, receipts CASCADE");
});

afterAll(async () => {
  await client.close();
});

const move = () => client.exec(MOVE);
const all = () => db.select().from(receipts).orderBy(receipts.id);

/** A session with the rows and receipts push approval left. */
async function session() {
  const sessionId = randomUUID();
  await db.insert(sessions).values({
    id: sessionId,
    ownerId: OWNER,
    repoUrl: "https://github.com/acme/api.git",
    branch: "main",
    repositoryId: REPOSITORY,
  });
  let sequence = 0;
  const receipt = async (
    operation: string,
    of: { id: string; result: Record<string, unknown>; actor?: unknown },
    failed = false,
  ) => {
    const id = randomUUID();
    await db.insert(receipts).values({
      id,
      ownerId: OWNER,
      operation,
      targetRef: { session_id: sessionId, turn_id: null, request_id: of.id },
      status: failed ? "failed" : "succeeded",
      result: { push_request_id: of.id, ...of.result },
      actor: of.actor ?? null,
    });
    return id;
  };
  async function asked(values: Partial<typeof pushIntents.$inferInsert>) {
    sequence += 1;
    const [turn] = await db
      .insert(turns)
      .values({ sessionId, sequence, message: "push it", status: "completed" })
      .returning({ id: turns.id });
    if (turn === undefined) throw new Error("no turn");
    const id = randomUUID();
    await db.insert(pushIntents).values({
      id,
      ownerId: OWNER,
      sessionId,
      turnId: turn.id,
      attemptId: "attempt",
      repositoryId: REPOSITORY,
      targetBranch: `agent/${sessionId}-${sequence}`,
      actor: ASKER,
      pullRequest: { title: WORDS, body: WORDS },
      ...values,
    });
    return id;
  }
  /**
   * A request with the receipts its release wrote: of the ask always, of the
   * decision unless it waits for one, and of the push once it was tried.
   */
  async function requested(
    values: Partial<typeof pushRequests.$inferInsert> & { state: string },
    tried = values.state === "pushed" || values.state === "failed",
  ) {
    const id = randomUUID();
    const decidedBy = values.decidedBy ?? POLICY;
    const person = "principal" in (decidedBy as object);
    const decided = values.state !== "requested";
    const action = values.state === "rejected" ? "reject" : "approve";
    const verdict = { verdict: "allow", refusal: null };
    const pushed = values.state === "pushed";
    await db.insert(pushRequests).values({
      id,
      ownerId: OWNER,
      sessionId,
      repositoryId: REPOSITORY,
      checkpointRevision: 1,
      gitCommit: sha(),
      targetBranch: `agent/${sessionId}-${randomBytes(4).toString("hex")}`,
      requestedBy: ASKER,
      requestReceiptId: await receipt("request_push", {
        id,
        result: verdict,
        actor: ASKER,
      }),
      pullRequestIntent: { title: WORDS, body: WORDS },
      ...(decided && {
        decidedBy,
        decidedAt: ENDED,
        decisionReason: WORDS,
        approvalBasis: person ? "human" : "policy",
        decisionReceiptId: await receipt("resolve_push", {
          id,
          result: {
            action,
            ...verdict,
            ...(person ? {} : { approved_by: decidedBy }),
          },
          actor: person ? decidedBy : null,
        }),
      }),
      ...(tried && {
        pushReceiptId: await receipt(
          "push",
          {
            id,
            result: {
              verdict: pushed ? "allow" : "refuse",
              refusal: pushed ? null : "remote_rejected",
              approved_by: decidedBy,
            },
          },
          !pushed,
        ),
      }),
      ...values,
    });
    return id;
  }
  const record = (
    id: string,
    values: Partial<typeof sessionPushes.$inferInsert>,
  ) =>
    db.insert(sessionPushes).values({
      id,
      ownerId: OWNER,
      sessionId,
      requestId: id,
      actor: ASKER,
      repositoryId: REPOSITORY,
      ref: "refs/heads/agent",
      endedAt: ENDED,
      ...values,
    } as typeof sessionPushes.$inferInsert);
  return { sessionId, asked, requested, record };
}

/** The receipts the move added to those that were there. */
async function added() {
  const before = await all();
  await move();
  const after = await all();
  const ids = new Set(before.map(({ id }) => id));
  // Those that were there are as they were.
  expect(after.filter(({ id }) => ids.has(id))).toEqual(before);
  return after.filter(({ id }) => !ids.has(id));
}

test("a request that was rejected, failed or pushed has its receipts already, which say who or what decided it: none is added", async () => {
  const { requested } = await session();
  const reviewer = by(randomUUID());
  const rows = {
    rejected: await requested({ state: "rejected", decidedBy: reviewer }),
    failed: await requested({ state: "failed", decidedBy: reviewer }),
    "pushed by policy": await requested({ state: "pushed", prState: "opened" }),
    // Its session's record has it until GitHub answers, and then a receipt.
    "being sent": await requested({ state: "pushing" }),
  };
  expect(await added()).toEqual([]);
  const said = await all();
  for (const [name, id] of Object.entries(rows)) {
    const decision = said.find(
      ({ operation, targetRef }) =>
        operation === "resolve_push" &&
        (targetRef as { request_id: string }).request_id === id,
    );
    const person = name === "rejected" || name === "failed";
    expect([name, decision?.actor ?? null]).toEqual([
      name,
      person ? reviewer : null,
    ]);
    expect(decision?.result).toMatchObject(
      person
        ? { action: name === "rejected" ? "reject" : "approve" }
        : { action: "approve", approved_by: POLICY },
    );
  }
});

test("an ask that became a request has the receipts of that alone: one of a push that was made says so, and none says that nothing was pushed", async () => {
  const { asked, requested } = await session();
  for (const state of ["pushed", "failed", "rejected", "pushing"]) {
    await asked({
      status: "requested",
      pinnedRevision: 1,
      pushRequestId: await requested({
        state,
        ...(state === "pushed" && { prState: "opened" as const }),
      }),
      settledAt: ENDED,
    });
  }
  expect(await added()).toEqual([]);
});

test("each old row with no receipt of its end is given one, with its asker, branch, time and code; running it again adds none", async () => {
  const { sessionId, asked, requested, record } = await session();
  const failed = await asked({
    status: "failed",
    refusalCode: "uncommitted_changes",
    pinnedRevision: 3,
    settledAt: ENDED,
  });
  const cancelled = await asked({
    status: "cancelled",
    refusalCode: "session_closed",
    settledAt: ENDED,
  });
  // v0.6.21 and v0.7.0 ended it at their start, by the nearest code.
  const updated = await asked({
    status: "cancelled",
    refusalCode: "turn_finalized_without_pin",
    settledAt: ENDED,
  });
  const left = await asked({ status: "pinned", pinnedRevision: 1 });
  const ended = { state: "refused", reason: "server_updated" } as const;
  await record(updated, ended);
  await record(left, ended);
  const undecided = await requested({ state: "requested" });
  const unsent = await requested({ state: "approved" });
  await record(undecided, ended);
  await record(unsent, ended);
  const foundPushed = await requested(
    { state: "pushed", finishedAt: ENDED },
    false,
  );
  const stages = {
    failed: await requested({
      state: "pushed",
      prState: "failed",
      prError: "head_moved",
      prEndedAt: ENDED,
    }),
    uncertain: await requested({
      state: "pushed",
      prState: "uncertain",
      prError: "lookup_failed",
      prErrorDetails: { message: WORDS },
      prEndedAt: ENDED,
    }),
    due: await requested({
      state: "pushed",
      prState: "due",
      prError: "forge_failed",
      finishedAt: ENDED,
    }),
    opening: await requested({
      state: "pushed",
      prState: "opening",
      finishedAt: ENDED,
    }),
  };

  const made = await added();
  const end = ({
    operation,
    status,
    actor,
    targetRef,
    result,
  }: (typeof made)[number]) => {
    const { refusal, approved_by, unanswered } = result as Record<
      string,
      unknown
    >;
    return {
      operation,
      status,
      asker: actor !== null,
      turn: (targetRef as { turn_id: string | null }).turn_id,
      refusal,
      ...(approved_by === undefined ? {} : { approved_by }),
      ...(unanswered === undefined ? {} : { unanswered }),
    };
  };
  const of = (id: string) => {
    const found = made.find((row) => row.id === id);
    return found && end(found);
  };
  const ask = {
    operation: "request_push",
    status: "failed",
    asker: true,
  } as const;
  expect(of(failed)).toEqual({
    ...ask,
    turn: "1",
    refusal: "uncommitted_changes",
  });
  expect(of(cancelled)).toEqual({
    ...ask,
    turn: "2",
    refusal: "session_closed",
  });
  expect(of(updated)).toEqual({ ...ask, turn: "3", refusal: "server_updated" });
  expect(of(left)).toEqual({ ...ask, turn: "4", refusal: "server_updated" });
  const unasked = { asker: false, turn: null };
  expect(of(undecided)).toEqual({
    ...unasked,
    operation: "resolve_push",
    status: "failed",
    refusal: "push_approval_removed",
    approved_by: null,
  });
  expect(of(unsent)).toEqual({
    ...unasked,
    operation: "push",
    status: "failed",
    refusal: "server_updated",
    approved_by: POLICY,
  });
  expect(of(foundPushed)).toEqual({
    ...unasked,
    operation: "push",
    status: "succeeded",
    refusal: null,
    approved_by: POLICY,
  });
  const stage = (id: string) =>
    made
      .filter(
        ({ operation, targetRef }) =>
          operation === "open_pull_request" &&
          (targetRef as { request_id: string }).request_id === id,
      )
      .map(end);
  const pull = {
    operation: "open_pull_request",
    status: "failed",
    asker: true,
    turn: null,
  } as const;
  expect(stage(stages.failed)).toEqual([{ ...pull, refusal: "head_moved" }]);
  expect(stage(stages.uncertain)).toEqual([
    { ...pull, refusal: "lookup_failed", unanswered: true },
  ]);
  expect(stage(stages.due)).toEqual([{ ...pull, refusal: "server_updated" }]);
  expect(stage(stages.opening)).toEqual([
    { ...pull, refusal: "server_updated", unanswered: true },
  ]);
  expect(made).toHaveLength(11);

  for (const row of made) {
    expect(row).toMatchObject({
      ownerId: OWNER,
      targetRef: { session_id: sessionId },
      result: { repository_id: REPOSITORY },
      createdAt: ENDED,
      updatedAt: ENDED,
    });
    // As any reader of receipts takes them.
    receiptSchema.parse({
      id: row.id,
      operation: row.operation,
      target_ref: row.targetRef,
      ...(row.actor === null ? {} : { actor: row.actor }),
      status: row.status,
      result: row.result,
      error: row.error,
      created_at: row.createdAt.toISOString(),
      updated_at: row.updatedAt.toISOString(),
    });
    (row.operation === "open_pull_request"
      ? pullRequestReceiptResultSchema
      : pushReceiptResultSchema
    ).parse(row.result);
  }
  // They outlast the session, and what was written in it does not.
  expect(JSON.stringify(made)).not.toContain(WORDS);
  expect(await added()).toEqual([]);
});

test("the old rows stay as they are, for the move to be made again", async () => {
  const { sessionId, asked, requested } = await session();
  await asked({ status: "failed", refusalCode: "source_missing" });
  const pushRequestId = await requested({ state: "approved" });
  await db
    .insert(pushFollowUps)
    .values({ pushRequestId, sessionId, message: WORDS });
  const old = () =>
    Promise.all(
      [pushIntents, pushRequests, pushFollowUps].map((table) =>
        db.select().from(table).where(eq(table.sessionId, sessionId)),
      ),
    );
  const before = await old();
  await move();
  expect(await old()).toEqual(before);
});

test("the agents' old switches of API connections go, each with a receipt of its being turned on", async () => {
  const [told, untold] = [randomUUID(), randomUUID()];
  const workspaceId = randomUUID();
  const connectionId = randomUUID();
  await client.exec("SET session_replication_role = replica");
  await db.insert(agentApiConnections).values(
    [told, untold].map((agentId) => ({
      agentId,
      workspaceId,
      connectionId,
      enabledByUserId: PERSON,
      enabledAt: ENDED,
    })),
  );
  await client.exec("SET session_replication_role = origin");
  const receipt = (agentId: string) => ({
    ownerId: workspaceId,
    operation: "set_agent_api_connection",
    targetRef: {
      resource: { kind: "workspace", id: workspaceId },
      workspace_id: workspaceId,
    },
    status: "succeeded" as const,
    result: { connection_id: connectionId, agent_id: agentId, enabled: true },
    actor: ASKER,
  });
  // As v0.6.16 wrote it with the switch.
  await db.insert(receipts).values({ id: randomUUID(), ...receipt(told) });
  expect(await added()).toMatchObject([
    { ...receipt(untold), createdAt: ENDED },
  ]);
  expect(await db.select().from(agentApiConnections)).toEqual([]);
});
