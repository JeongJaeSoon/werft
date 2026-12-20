import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PushRequest, ReceiptActor } from "@werft-ai/contracts";
import type {
  PushRequestDisplayReader,
  PushRequestStore,
  PushWriteResult,
} from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { createPostgresPushRequests } from "../index.ts";
import * as schema from "../schema.ts";
import {
  catalogRepositories,
  pushRequests,
  receipts,
  sessions,
} from "../schema.ts";
import { testPolicyApproval } from "../testing/push-approval.ts";
import { toolSummaryContext } from "./push-requests.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

const OWNER = "owner-push";
const COMMIT = "b".repeat(40);
const LEASE_MS = 60_000;
const PUSHED = {
  state: "pushed",
  remoteUrl: "https://example.invalid/app.git",
  remoteRef: "refs/heads/agent/x",
  previousCommit: null,
} as const;
const REQUESTER: ReceiptActor = {
  principal: { kind: "api_key", id: "key-writer" },
  actor_user_id: null,
  agent_id: null,
};
const POLICY_DECIDER = {
  kind: "policy",
  agent_release_id: testPolicyApproval.releaseId,
  policy_source: testPolicyApproval.source,
  agent_settings_revision: null,
} as const;

function written(result: PushWriteResult) {
  if (result.outcome !== "written" && result.outcome !== "replayed") {
    throw new Error(`expected a write, got ${JSON.stringify(result)}`);
  }
  return result.request;
}

integration("postgres push requests", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;
  let store: PushRequestStore & PushRequestDisplayReader;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "push_requests_it" });
    pool = new Pool({ connectionString: database.url, max: 4 });
    db = drizzle(pool, { schema });
    store = createPostgresPushRequests(db);
  });

  afterAll(async () => {
    await pool?.end();
    await database?.drop();
  });

  async function session(checkpointRevision: number | null = 2) {
    const id = crypto.randomUUID();
    await db.insert(sessions).values({
      id,
      ownerId: OWNER,
      repoUrl: "https://example.invalid/app.git",
      branch: "main",
      repositoryId: "sample-app",
      checkpointRevision,
    });
    return id;
  }

  const create = (
    sessionId: string,
    key = "k-create",
    revision = 2,
    requestId: string | null = null,
  ) =>
    store.create({
      ownerId: OWNER,
      sessionId,
      actor: REQUESTER,
      requestId,
      idempotencyKey: key,
      payloadHash: "h-create",
      repositoryId: "sample-app",
      repositoryBinding: "sha256:binding",
      checkpointRevision: revision,
      gitCommit: COMMIT,
      policyApproval: testPolicyApproval,
      policyFields: {},
    });

  // A request an image from before push approval was retired left for a
  // person: no decision yet.
  const leftForPerson = (pushRequestId: string) =>
    db
      .update(pushRequests)
      .set({
        state: "requested",
        decidedAt: null,
        decidedBy: null,
        decisionReceiptId: null,
        approvalBasis: null,
        approvalSettingsRevision: null,
      })
      .where(eq(pushRequests.id, pushRequestId));

  async function receipt(id: string) {
    const [row] = await db.select().from(receipts).where(eq(receipts.id, id));
    if (!row) throw new Error(`no receipt ${id}`);
    return row;
  }

  test("create pins the commit and the platform's branch, with a receipt", async () => {
    const sessionId = await session();
    const asking = crypto.randomUUID();
    const request = written(await create(sessionId, "k-create", 2, asking));
    expect(request).toMatchObject({
      session_id: sessionId,
      repository_id: "sample-app",
      checkpoint_revision: 2,
      git_commit: COMMIT,
      target_branch: `agent/${sessionId}`,
      state: "approved",
      requested_by: REQUESTER,
      resolved_by: POLICY_DECIDER,
    });
    // The policy approves in the request's own write; no one signs it.
    expect(await receipt(request.resolution_receipt_id ?? "")).toMatchObject({
      operation: "resolve_push",
      status: "succeeded",
      actor: null,
      requestId: null,
      result: {
        action: "approve",
        verdict: "allow",
        approved_by: POLICY_DECIDER,
      },
    });
    const row = await receipt(request.request_receipt_id);
    expect(row).toMatchObject({
      ownerId: OWNER,
      operation: "request_push",
      status: "succeeded",
      actor: REQUESTER,
      requestId: asking,
      targetRef: {
        session_id: sessionId,
        turn_id: null,
        request_id: request.id,
      },
      result: {
        push_request_id: request.id,
        verdict: "allow",
        refusal: null,
        checkpoint_revision: 2,
        git_commit: COMMIT,
        target_branch: `agent/${sessionId}`,
      },
    });
    expect(written(await create(sessionId)).id).toBe(request.id);
    const refusedRequest = crypto.randomUUID();
    const second = await create(sessionId, "k-other", 2, refusedRequest);
    expect(second).toMatchObject({
      outcome: "refused",
      refusal: "request_open",
    });
    if (second.outcome !== "refused") throw new Error("unreachable");
    expect(await receipt(second.receiptId)).toMatchObject({
      operation: "request_push",
      requestId: refusedRequest,
      status: "failed",
      error: { code: "PUSH_REQUEST_OPEN" },
      result: { verdict: "refuse", push_request_id: request.id },
    });
    expect(await store.list(OWNER, sessionId)).toHaveLength(1);
    expect(await store.list("someone-else", sessionId)).toBeNull();
    expect(await store.get("someone-else", sessionId, request.id)).toBeNull();
  });

  test("displayOf names the catalog repository, and no person for a policy's approval, to its owner only", async () => {
    const sessionId = await session();
    const request = written(await create(sessionId, "k-display"));
    // No catalog row yet: the id stands in for the name.
    expect(await store.displayOf(OWNER, sessionId, request.id)).toEqual({
      repositoryId: "sample-app",
      repositoryName: null,
      targetBranch: `agent/${sessionId}`,
      gitCommit: COMMIT,
      state: "approved",
      decidedByUserId: null,
      createdAt: expect.any(String),
    });
    await db
      .insert(catalogRepositories)
      .values({
        id: "sample-app",
        owner: "JeongJaeSoon",
        name: "werft-sandbox",
        url: "https://github.com/JeongJaeSoon/werft-sandbox.git",
        branch: "main",
        source: "seed",
      })
      .onConflictDoNothing();
    expect(await store.displayOf(OWNER, sessionId, request.id)).toMatchObject({
      repositoryName: "JeongJaeSoon/werft-sandbox",
      state: "approved",
      decidedByUserId: null,
    });
    expect(await store.displayOf("someone-else", sessionId, request.id)).toBe(
      null,
    );
    expect(await store.displayOf(OWNER, sessionId, "not-a-uuid")).toBeNull();
  });

  test("a GitHub tool's summary reads the push row, the session's repository and the catalog", async () => {
    const sessionId = await session();
    const request = written(await create(sessionId, "k-context"));
    await db
      .insert(catalogRepositories)
      .values({
        id: "sample-app",
        owner: "JeongJaeSoon",
        name: "werft-sandbox",
        url: "https://github.com/JeongJaeSoon/werft-sandbox.git",
        branch: "main",
        source: "seed",
      })
      .onConflictDoNothing();
    const name = "JeongJaeSoon/werft-sandbox";
    expect(
      await toolSummaryContext(
        db,
        sessionId,
        "mcp__github__open_pull_request",
        {
          push_request_id: request.id,
        },
      ),
    ).toEqual({ repository: name, branch: `agent/${sessionId}` });
    expect(
      await toolSummaryContext(db, sessionId, "mcp__github__request_push", {
        branch: "docs",
      }),
    ).toEqual({ repository: name, branch: `agent/${sessionId}-docs` });
    expect(
      await toolSummaryContext(
        db,
        sessionId,
        "mcp__github__attach_repository",
        {
          repository_id: "not-in-catalog",
        },
      ),
    ).toEqual({ repository: "not-in-catalog" });
    // Another session's push row, a bad input, or another tool: nothing.
    const other = await session();
    expect(
      await toolSummaryContext(db, other, "mcp__github__open_pull_request", {
        push_request_id: request.id,
      }),
    ).toEqual({});
    expect(
      await toolSummaryContext(db, sessionId, "mcp__github__request_push", {
        branch: "../x",
      }),
    ).toEqual({});
    expect(
      await toolSummaryContext(db, sessionId, "Bash", { command: "ls" }),
    ).toEqual({});
  });

  test("concurrent creates on one session open one request", async () => {
    const sessionId = await session();
    const results = await Promise.all(
      ["k-race-1", "k-race-2", "k-race-3"].map((key) => create(sessionId, key)),
    );
    expect(results.map((result) => result.outcome).sort()).toEqual([
      "refused",
      "refused",
      "written",
    ]);
    for (const result of results) {
      if (result.outcome === "refused") {
        expect(result.refusal).toBe("request_open");
      }
    }
    expect(await store.list(OWNER, sessionId)).toHaveLength(1);
  });

  test("create refuses a pointer that moved after the caller read it", async () => {
    const sessionId = await session(3);
    expect(await create(sessionId, "k-moved", 2)).toMatchObject({
      outcome: "refused",
      refusal: "checkpoint_moved",
    });
    expect(await store.list(OWNER, sessionId)).toEqual([]);
  });

  test("a replay answers only on the session it was made on", async () => {
    const sessionId = await session();
    const request = written(await create(sessionId, "k-replay"));
    expect(
      await store.replayCreate({
        ownerId: OWNER,
        sessionId,
        idempotencyKey: "k-replay",
        payloadHash: "h-create",
      }),
    ).toMatchObject({ outcome: "replayed", request: { id: request.id } });
    expect(
      await store.replayCreate({
        ownerId: OWNER,
        sessionId,
        idempotencyKey: "k-unused",
        payloadHash: "h-create",
      }),
    ).toBeNull();
    const elsewhere = await session();
    expect(
      await store.replayCreate({
        ownerId: OWNER,
        sessionId: elsewhere,
        idempotencyKey: "k-replay",
        payloadHash: "h-create",
      }),
    ).toBeNull();
  });

  test("the pusher claims each approved request once and records the outcome", async () => {
    const pushed = await session();
    const failed = await session();
    const approvals = new Map<string, PushRequest>();
    for (const sessionId of [pushed, failed]) {
      approvals.set(sessionId, written(await create(sessionId)));
    }
    const claimed = new Set<string>();
    for (;;) {
      const job = await store.claimNextApproved(LEASE_MS);
      if (job === null) break;
      claimed.add(job.sessionId);
      expect(job).toMatchObject({
        gitCommit: COMMIT,
        targetBranch: `agent/${job.sessionId}`,
        checkpointRevision: 2,
        repositoryBinding: "sha256:binding",
        attempt: 1,
      });
      expect(
        await store.finish(
          job,
          job.sessionId === pushed
            ? {
                state: "pushed",
                remoteUrl: "https://example.invalid/app.git",
                remoteRef: `refs/heads/agent/${job.sessionId}`,
                previousCommit: null,
              }
            : { state: "failed", refusal: "non_fast_forward" },
        ),
      ).toBe(true);
      expect(await store.finish(job, PUSHED)).toBe(false);
    }
    expect(claimed).toContain(pushed);
    expect(claimed).toContain(failed);
    const [done] = await db
      .select()
      .from(pushRequests)
      .where(eq(pushRequests.sessionId, failed));
    expect(done).toMatchObject({
      state: "failed",
      leaseExpiresAt: null,
      pushError: { code: "REVISION_CONFLICT" },
    });
    expect(await receipt(done?.pushReceiptId ?? "")).toMatchObject({
      operation: "push",
      status: "failed",
      result: { verdict: "refuse", refusal: "non_fast_forward" },
      error: { code: "REVISION_CONFLICT" },
    });
    const [ok] = await db
      .select()
      .from(pushRequests)
      .where(eq(pushRequests.sessionId, pushed));
    expect(await receipt(ok?.pushReceiptId ?? "")).toMatchObject({
      operation: "push",
      status: "succeeded",
      result: {
        verdict: "allow",
        git_commit: COMMIT,
        remote_url: "https://example.invalid/app.git",
        remote_ref: `refs/heads/agent/${pushed}`,
        previous_commit: null,
        approved_by: POLICY_DECIDER,
      },
    });
    // A replay shows the request as it is now, still naming its approval.
    const approval = approvals.get(pushed);
    expect(
      await store.replayCreate({
        ownerId: OWNER,
        sessionId: pushed,
        idempotencyKey: "k-create",
        payloadHash: "h-create",
      }),
    ).toMatchObject({
      outcome: "replayed",
      request: {
        state: "pushed",
        resolved_by: POLICY_DECIDER,
        resolution_receipt_id: approval?.resolution_receipt_id,
        push_receipt_id: ok?.pushReceiptId,
      },
    });
  });

  test("a request left for a person is closed unpushed, with a refusal no one signed, and never claimed", async () => {
    const waiting = await session();
    const asked = written(await create(waiting));
    await leftForPerson(asked.id);
    const finished = await session();
    written(await create(finished));
    const drain = async () => {
      const seen: string[] = [];
      for (;;) {
        const next = await store.claimNextApproved(LEASE_MS);
        if (next === null) return seen;
        seen.push(next.sessionId);
        expect(await store.finish(next, PUSHED)).toBe(true);
      }
    };
    const first = await drain();
    expect(first).toContain(finished);
    expect(first).not.toContain(waiting);
    expect(await drain()).toEqual([]);
    const closed = await store.get(OWNER, waiting, asked.id);
    // A session without a release names its requester, keeping the
    // decision columns together.
    expect(closed).toMatchObject({
      state: "rejected",
      resolved_by: REQUESTER,
      resolution_reason: "push_approval_removed",
    });
    expect(await receipt(closed?.resolution_receipt_id ?? "")).toMatchObject({
      operation: "resolve_push",
      status: "failed",
      actor: null,
      requestId: null,
      result: {
        verdict: "refuse",
        refusal: "push_approval_removed",
        approved_by: null,
      },
    });
    // Closed, it no longer holds the branch.
    written(await create(waiting, "k-after"));
  });

  test("a person's approval from before is closed on a session without a release, which no policy stands for", async () => {
    const sessionId = await session();
    const approved = written(await create(sessionId));
    await db
      .update(pushRequests)
      .set({ approvalBasis: "human", decidedBy: REQUESTER })
      .where(eq(pushRequests.id, approved.id));
    const claimed: string[] = [];
    for (;;) {
      const next = await store.claimNextApproved(LEASE_MS);
      if (next === null) break;
      claimed.push(next.sessionId);
      expect(await store.finish(next, PUSHED)).toBe(true);
    }
    expect(claimed).not.toContain(sessionId);
    expect(await store.get(OWNER, sessionId, approved.id)).toMatchObject({
      state: "rejected",
      resolution_reason: "repository_not_allowed",
    });
  });

  test("a push refused for attribution says which commits in its receipt", async () => {
    const sessionId = await session();
    const request = written(await create(sessionId));
    const job = await store.claimNextApproved(LEASE_MS);
    if (job === null) throw new Error("not claimed");
    const mismatches = [
      { commit: "c".repeat(40), problems: ["author" as const] },
    ];
    expect(
      await store.finish(job, {
        state: "failed",
        refusal: "attribution_mismatch",
        mismatches,
      }),
    ).toBe(true);
    const [row] = await db
      .select()
      .from(pushRequests)
      .where(eq(pushRequests.id, request.id));
    expect(row?.state).toBe("failed");
    const stored = await receipt(row?.pushReceiptId ?? "");
    expect(stored).toMatchObject({
      status: "failed",
      result: {
        refusal: "attribution_mismatch",
        verdict: "refuse",
        mismatches,
      },
    });
  });

  test("a pusher that died loses its row once the lease runs out, and cannot finish it after", async () => {
    const sessionId = await session();
    const request = written(await create(sessionId));
    const first = await store.claimNextApproved(LEASE_MS);
    expect(first).toMatchObject({ id: request.id, attempt: 1 });
    expect(await store.claimNextApproved(LEASE_MS)).toBeNull();
    await db
      .update(pushRequests)
      .set({ leaseExpiresAt: sql`now() - interval '1 second'` })
      .where(eq(pushRequests.id, request.id));
    const second = await store.claimNextApproved(LEASE_MS);
    expect(second).toMatchObject({ id: request.id, attempt: 2 });
    if (!first || !second) throw new Error("not claimed");
    expect(await store.finish(first, PUSHED)).toBe(false);
    expect(await store.finish(second, PUSHED)).toBe(true);
    written(await create(sessionId, "k-again"));
  });

  test("the table refuses a branch other than agent/<session-id> and a decision without its decider", async () => {
    const sessionId = await session();
    const request = written(await create(sessionId));
    const update = async (set: Partial<typeof pushRequests.$inferInsert>) => {
      await db
        .update(pushRequests)
        .set(set)
        .where(eq(pushRequests.id, request.id));
    };
    await expect(update({ targetBranch: "main" })).rejects.toThrow();
    await expect(update({ decidedBy: null })).rejects.toThrow();
  });
});
