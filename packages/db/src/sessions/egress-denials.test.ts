import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  egressDenialReasonSchema,
  listSessionEgressDenialsResponseSchema,
} from "@werft-ai/contracts";
import type { SessionCatalog, WorkerGateway } from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, inArray } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { agentIdOfRelease } from "../agents/index.ts";
import * as schema from "../schema.ts";
import { attempts, egressDenials, workerCredentials } from "../schema.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { claimedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import {
  createPostgresEgressDenialRead,
  recordEgressDenial,
} from "./egress-denials.ts";

/**
 * Whose refusals are kept: the attempt that still holds its session. Each
 * scene sets one of the attempt's columns by hand and leaves the rest as
 * they were, since whatever moves a generation or an auth revision on a
 * bound session moves its epoch or revokes the token too, and that would
 * answer first.
 */

const OWNER = testCaller(crypto.randomUUID());

// The reasons the api knew before rows kept a cut host (main 9feb750653),
// frozen here: a reason added later must not be one such a row holds.
const OLDER_API_REASONS = [
  "not_listed",
  "blocked",
  "method",
  "path",
  "traversal",
  "rule_error",
  "websocket",
  "tls_handshake_failed",
] as const;
const CATALOG: SessionCatalog = testSessionCatalog({
  provider: {
    kind: "litellm",
    endpoint: "https://litellm.invalid",
    auth: {
      kind: "api_key",
      value: "provider-key",
      ref: { stored: "connection:test-connection" },
    },
  },
  models: ["claude-sonnet-5"],
  repositories: {
    "sample-app": {
      url: "https://example.invalid/app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
  },
});

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let gateway: WorkerGateway;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  gateway = testWorkerGateway(db, CATALOG);
});

afterEach(async () => {
  await client.close();
});

/** A claimed attempt, and the proxy reporting a refusal with its token. */
async function reporting() {
  const worker = await claimedSession(db, gateway, OWNER);
  const attemptId = worker.scope.attempt_id;
  const [credential] = await db
    .select({ tokenHash: workerCredentials.tokenHash })
    .from(workerCredentials)
    .where(
      and(
        eq(workerCredentials.attemptId, attemptId),
        eq(workerCredentials.purpose, "egress_report"),
      ),
    );
  if (!credential) throw new Error("no egress report credential");
  const report = async (
    host = "example.com",
    why: Pick<
      Parameters<typeof recordEgressDenial>[1],
      "reason" | "method" | "hint"
    > = {},
  ) =>
    (
      await recordEgressDenial(db, {
        tokenHash: credential.tokenHash,
        host,
        port: 443,
        ...why,
      })
    ).outcome;
  return { worker, attemptId, report };
}

const hostsOf = async (attemptId: string) =>
  (
    await db
      .select({ host: egressDenials.host })
      .from(egressDenials)
      .where(eq(egressDenials.attemptId, attemptId))
      .orderBy(egressDenials.host)
  ).map((row) => row.host);

async function set(
  attemptId: string,
  columns: (
    attempt: typeof attempts.$inferSelect,
  ) => Partial<typeof attempts.$inferInsert>,
) {
  const [attempt] = await db
    .select()
    .from(attempts)
    .where(eq(attempts.id, attemptId));
  if (!attempt) throw new Error("attempt vanished");
  await db
    .update(attempts)
    .set(columns(attempt))
    .where(eq(attempts.id, attemptId));
}

describe("a refusal the proxy reports", () => {
  test("is recorded for the attempt that holds its session", async () => {
    const { report } = await reporting();
    expect(await report()).toBe("recorded");
  });

  test("is one row per turn and destination however often it is refused", async () => {
    const { attemptId, report } = await reporting();
    expect(await report("api.example.com")).toBe("recorded");
    expect(await report("api.example.com")).toBe("duplicate");
    expect(await report("other.example.com")).toBe("recorded");
    expect(await hostsOf(attemptId)).toEqual([
      "api.example.com",
      "other.example.com",
    ]);
  });

  test("of a name longer than DNS allows is kept cut to 253 characters and marked host_truncated, its reason kept", async () => {
    const { attemptId, report } = await reporting();
    const long = Array.from({ length: 6 }, () => "a".repeat(60)).join(".");
    expect(long.length).toBeGreaterThan(253);
    expect(await report(long, { reason: "path" })).toBe("recorded");
    expect(await report("api.example.com")).toBe("recorded");
    expect(
      await db
        .select({
          host: egressDenials.host,
          hostTruncated: egressDenials.hostTruncated,
          reason: egressDenials.reason,
        })
        .from(egressDenials)
        .where(eq(egressDenials.attemptId, attemptId))
        .orderBy(egressDenials.host),
    ).toEqual([
      { host: long.slice(0, 253), hostTruncated: true, reason: "path" },
      { host: "api.example.com", hostTruncated: false, reason: null },
    ]);
  });

  test("a cut host's refusal reads under the contract of an api from before the cut", async () => {
    const { worker, report } = await reporting();
    const long = Array.from({ length: 6 }, () => "b".repeat(60)).join(".");
    expect(await report(long)).toBe("recorded");
    expect(await report(`x${long}`, { reason: "method" })).toBe("recorded");
    const { items, nextCursor } = await createPostgresEgressDenialRead(
      db,
    ).listOfSession({ sessionId: worker.sessionId, limit: 10 });
    expect(items).toHaveLength(2);
    // An older api pod reads these rows during a rollout, or after a
    // rollback until audit retention takes them, and answers 500 on any
    // reason its contract does not list.
    const olderReason = egressDenialReasonSchema.extract(OLDER_API_REASONS);
    for (const item of items) {
      expect([item.reason, olderReason.safeParse(item.reason).success]).toEqual(
        [item.reason, true],
      );
    }
    expect(
      listSessionEgressDenialsResponseSchema.safeParse({
        items,
        next_cursor: nextCursor,
      }).success,
    ).toBe(true);
  });

  test("of a host longer than 253 characters written straight to the table is refused", async () => {
    const { worker, attemptId } = await reporting();
    const insert = (host: string) =>
      client.query(
        "INSERT INTO egress_denials (id, session_id, attempt_id, host, port) VALUES ($1, $2, $3, $4, 443)",
        [crypto.randomUUID(), worker.sessionId, attemptId, host],
      );
    await expect(insert("a".repeat(254))).rejects.toThrow(
      /egress_denials_host_check/,
    );
    await insert("a".repeat(253));
    expect(await hostsOf(attemptId)).toEqual(["a".repeat(253)]);
  });

  test("keeps why a request to an allowed address was refused, its method and its hint, and the first of a turn and destination stands", async () => {
    const { worker, report } = await reporting();
    expect(
      await report("git.example.com", {
        reason: "method",
        method: "POST",
        hint: "git_fetch",
      }),
    ).toBe("recorded");
    expect(
      await report("git.example.com", { reason: "path", method: "GET" }),
    ).toBe("duplicate");
    expect(await report("off.example.com")).toBe("recorded");
    const read = createPostgresEgressDenialRead(db);
    const { items } = await read.listOfSession({
      sessionId: worker.sessionId,
      limit: 10,
    });
    expect(
      items
        .map(({ host, reason, method, hint }) => ({
          host,
          reason,
          method,
          hint,
        }))
        .sort((a, b) => a.host.localeCompare(b.host)),
    ).toEqual([
      {
        host: "git.example.com",
        reason: "method",
        method: "POST",
        hint: "git_fetch",
      },
      {
        host: "off.example.com",
        reason: "not_listed",
        method: undefined,
        hint: undefined,
      },
    ]);
  });

  test("a line of refusals says each reason, method and hint among them once, in their lists' order", async () => {
    const first = await reporting();
    const second = await reporting();
    await first.report("git.example.com", {
      reason: "method",
      method: "POST",
      hint: "git_fetch",
    });
    await second.report("git.example.com", {
      reason: "blocked",
      method: "DELETE",
    });
    await second.report("off.example.com");
    // Both sessions are one agent's, in its workspace: one line an address.
    const { sessions, agents } = schema;
    const [agent] = await db
      .select({
        releaseId: sessions.agentReleaseId,
        workspaceId: agents.workspaceId,
      })
      .from(sessions)
      .innerJoin(
        agents,
        eq(agents.id, agentIdOfRelease(sessions.agentReleaseId)),
      )
      .where(eq(sessions.id, first.worker.sessionId));
    if (!agent) throw new Error("the session has no agent");
    await db
      .update(sessions)
      .set({ workspaceId: agent.workspaceId, agentReleaseId: agent.releaseId })
      .where(
        inArray(sessions.id, [first.worker.sessionId, second.worker.sessionId]),
      );
    const lines = await createPostgresEgressDenialRead(db).summaries({
      workspaceId: agent.workspaceId,
      limit: 10,
    });
    expect(
      (lines?.items ?? [])
        .map(({ host, denied_turns, reasons, methods, hints }) => ({
          host,
          denied_turns,
          reasons,
          methods,
          hints,
        }))
        .sort((a, b) => a.host.localeCompare(b.host)),
    ).toEqual([
      {
        host: "git.example.com",
        denied_turns: 2,
        reasons: ["blocked", "method"],
        methods: ["DELETE", "POST"],
        hints: ["git_fetch"],
      },
      {
        host: "off.example.com",
        denied_turns: 1,
        reasons: ["not_listed"],
        methods: [],
        hints: [],
      },
    ]);
  });

  test("the table holds no reason, method or hint off their lists", async () => {
    const { worker, attemptId } = await reporting();
    const row = {
      sessionId: worker.sessionId,
      attemptId,
      turnId: null,
      port: 443,
    };
    for (const off of [
      { reason: "because" },
      { method: "M-SEARCH" },
      { method: "A".repeat(33) },
      { hint: "git_push" },
    ]) {
      const kept = await db
        .insert(egressDenials)
        .values({
          ...row,
          id: crypto.randomUUID(),
          host: `h${crypto.randomUUID().slice(0, 8)}.example.com`,
          ...(off as object),
        })
        .then(
          () => "kept",
          () => "refused",
        );
      expect([off, kept]).toEqual([off, "refused"]);
    }
    await db.insert(egressDenials).values({
      ...row,
      id: crypto.randomUUID(),
      host: "ws.example.com",
      reason: "websocket",
      method: "GET",
    });
  });

  test("stays on record after the attempt ends and its token is revoked", async () => {
    const { worker, attemptId, report } = await reporting();
    expect(await report("api.example.com")).toBe("recorded");
    await gateway.release(worker.principal, {
      ...worker.scope,
      reason: "idle_timeout",
    });
    expect(await report("api.example.com")).toBe("invalid_token");
    expect(await hostsOf(attemptId)).toEqual(["api.example.com"]);
  });

  test("is stale once the attempt's lease ran out", async () => {
    const { attemptId, report } = await reporting();
    await set(attemptId, () => ({
      leaseExpiresAt: new Date(Date.now() - 1_000),
    }));
    expect(await report()).toBe("stale");
  });

  test("is stale once the attempt's generation is not its session's", async () => {
    const { attemptId, report } = await reporting();
    await set(attemptId, (attempt) => ({
      executionGeneration: attempt.executionGeneration + 1,
    }));
    expect(await report()).toBe("stale");
  });

  test("is stale once the attempt's auth revision is not its session's", async () => {
    const { attemptId, report } = await reporting();
    await set(attemptId, (attempt) => ({
      authRevision: attempt.authRevision + 1,
    }));
    expect(await report()).toBe("stale");
  });
});
