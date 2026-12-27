import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  EGRESS_CONNECTION_DENIAL_REASONS,
  egressDenialReasonSchema,
  listSessionEgressDenialsResponseSchema,
} from "@werft-ai/contracts";
import type { SessionCatalog, WorkerGateway } from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, inArray } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { agentIdOfRelease } from "../agents/index.ts";
import { recordEgressDenial } from "../index.ts";
import * as schema from "../schema.ts";
import { attempts, egressDenials, workerCredentials } from "../schema.ts";
import { slackSessionThreadNotices } from "../surface/model-cut-notices.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { claimedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import {
  createPostgresEgressDenialRead,
  keepEgressDenial,
} from "./egress-denials.ts";

const TELLING = { notices: slackSessionThreadNotices };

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

const keptOf = (attemptId: string) =>
  db
    .select({
      id: egressDenials.id,
      turnId: egressDenials.turnId,
      host: egressDenials.host,
      count: egressDenials.count,
      createdAt: egressDenials.createdAt,
      firstAt: egressDenials.firstAt,
      lastAt: egressDenials.lastAt,
    })
    .from(egressDenials)
    .where(eq(egressDenials.attemptId, attemptId))
    .orderBy(egressDenials.createdAt, egressDenials.id);

/** Puts the sessions under the first one's agent, in its workspace. */
async function oneAgents(...sessionIds: string[]): Promise<string> {
  const { sessions, agents } = schema;
  const [agent] = await db
    .select({
      releaseId: sessions.agentReleaseId,
      workspaceId: agents.workspaceId,
    })
    .from(sessions)
    .innerJoin(agents, eq(agents.id, agentIdOfRelease(sessions.agentReleaseId)))
    .where(eq(sessions.id, sessionIds[0] ?? ""));
  if (!agent) throw new Error("the session has no agent");
  await db
    .update(sessions)
    .set({ workspaceId: agent.workspaceId, agentReleaseId: agent.releaseId })
    .where(inArray(sessions.id, sessionIds));
  return agent.workspaceId;
}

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

  test("that comes again is counted on its one row: a hundred of the same refusal are one row that says a hundred, its first time kept and its last time moved", async () => {
    const { attemptId, report } = await reporting();
    expect(await report("api.example.com")).toBe("recorded");
    const [first] = await keptOf(attemptId);
    expect(first).toMatchObject({ host: "api.example.com", count: 1 });
    expect([first?.firstAt, first?.lastAt]).toEqual([
      first?.createdAt ?? null,
      first?.createdAt ?? null,
    ]);
    for (let again = 2; again <= 100; again += 1) {
      expect([again, await report("api.example.com")]).toEqual([
        again,
        "counted",
      ]);
    }
    expect(await report("other.example.com")).toBe("recorded");
    const kept = await keptOf(attemptId);
    expect(kept.map(({ host, count }) => [host, count])).toEqual([
      ["api.example.com", 100],
      ["other.example.com", 1],
    ]);
    expect([kept[0]?.id, kept[0]?.createdAt, kept[0]?.firstAt]).toEqual([
      first?.id,
      first?.createdAt,
      first?.createdAt ?? null,
    ]);
    expect(kept[0]?.lastAt?.getTime()).toBeGreaterThan(
      first?.createdAt.getTime() ?? Number.NaN,
    );
  });

  test("is kept however many the attempt already holds: sixty refusals of sixty destinations are sixty rows", async () => {
    const { attemptId, report } = await reporting();
    const hosts = Array.from(
      { length: 60 },
      (_, n) => `h${String(n).padStart(2, "0")}.example.com`,
    );
    for (const host of hosts) {
      expect([host, await report(host)]).toEqual([host, "recorded"]);
    }
    expect(await hostsOf(attemptId)).toEqual(hosts);
  });

  test("of another host, method or reason is a row of its own, and so is another attempt's", async () => {
    const { attemptId, report } = await reporting();
    const other = await reporting();
    const refusals = [
      ["api.example.com", {}],
      ["other.example.com", {}],
      ["api.example.com", { method: "GET" }],
      ["api.example.com", { method: "POST" }],
      ["api.example.com", { reason: "method", method: "POST" }],
      ["api.example.com", { reason: "path", method: "POST" }],
    ] as const;
    for (const [host, why] of refusals) {
      expect([host, why, await report(host, why)]).toEqual([
        host,
        why,
        "recorded",
      ]);
    }
    expect(await other.report("api.example.com")).toBe("recorded");
    // Each again: the row it came back to, none new.
    for (const [host, why] of refusals) {
      expect([host, why, await report(host, why)]).toEqual([
        host,
        why,
        "counted",
      ]);
    }
    expect((await keptOf(attemptId)).map(({ count }) => count)).toEqual([
      2, 2, 2, 2, 2, 2,
    ]);
    expect(
      (await keptOf(other.attemptId)).map(({ host, count }) => [host, count]),
    ).toEqual([["api.example.com", 1]]);
  });

  test("outside a turn is counted on its row as one inside is: no turn matches no turn", async () => {
    const { worker, attemptId } = await reporting();
    const refusal = {
      sessionId: worker.sessionId,
      attemptId,
      turnId: null,
      host: "api.example.com",
      port: 443,
    };
    expect(await keepEgressDenial(db, refusal, TELLING)).toBe("recorded");
    expect(await keepEgressDenial(db, refusal, TELLING)).toBe("counted");
    expect(
      (await keptOf(attemptId)).map(({ turnId, count }) => [turnId, count]),
    ).toEqual([[null, 2]]);
  });

  test("on a row from before refusals were counted reads one with its times at created_at, and coming again counts two from it", async () => {
    const { worker, attemptId, report } = await reporting();
    await report("probe.example.com");
    const [probe] = await keptOf(attemptId);
    const before = new Date(Date.now() - 3_600_000);
    // As the api before this wrote it: no count and neither time.
    await client.query(
      "INSERT INTO egress_denials (id, session_id, attempt_id, turn_id, host, port, created_at) VALUES ($1, $2, $3, $4, 'old.example.com', 443, $5)",
      [
        crypto.randomUUID(),
        worker.sessionId,
        attemptId,
        probe?.turnId ?? null,
        before,
      ],
    );
    const old = async () =>
      (await keptOf(attemptId)).find((row) => row.host === "old.example.com");
    expect(await old()).toMatchObject({
      count: 1,
      firstAt: null,
      lastAt: null,
      createdAt: before,
    });
    const workspaceId = await oneAgents(worker.sessionId);
    const line = async () => {
      const lines = await createPostgresEgressDenialRead(db).summaries({
        workspaceId,
        address: { host: "old.example.com", port: 443 },
        limit: 10,
      });
      return lines?.items[0];
    };
    expect(await line()).toMatchObject({
      first_denied_at: before.toISOString(),
      last_denied_at: before.toISOString(),
      denied_turns: 1,
    });

    expect(await report("old.example.com")).toBe("counted");
    const counted = await old();
    expect(counted).toMatchObject({ count: 2, firstAt: null });
    expect(counted?.lastAt?.getTime()).toBeGreaterThan(before.getTime());
    expect(await line()).toMatchObject({
      first_denied_at: before.toISOString(),
      last_denied_at: counted?.lastAt?.toISOString(),
      denied_turns: 1,
    });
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

  test("a connection's refusal is read with its reason, and by an api from before it as one with none", async () => {
    const { worker, attemptId } = await reporting();
    const at = (host: string) => ({
      sessionId: worker.sessionId,
      attemptId,
      turnId: null,
      host,
      port: 443,
      method: "POST",
    });
    for (const reason of EGRESS_CONNECTION_DENIAL_REASONS) {
      await keepEgressDenial(
        db,
        { ...at(`${reason.replace(/_/g, "-")}.example`), reason },
        TELLING,
      );
    }
    // An api from before the column selects `reason` alone.
    const olderRead = await db
      .select({ reason: egressDenials.reason })
      .from(egressDenials)
      .where(eq(egressDenials.attemptId, attemptId));
    expect(olderRead.map((row) => row.reason)).toEqual(
      EGRESS_CONNECTION_DENIAL_REASONS.map(() => null),
    );
    const read = createPostgresEgressDenialRead(db);
    const { items } = await read.listOfSession({
      sessionId: worker.sessionId,
      limit: 20,
    });
    expect(items.map((item) => `${item.reason}`).sort()).toEqual(
      [...EGRESS_CONNECTION_DENIAL_REASONS].sort(),
    );
    const lines = await read.summaries({
      workspaceId: await oneAgents(worker.sessionId),
      address: { host: "foreign-key.example", port: 443 },
      limit: 10,
    });
    expect(lines?.items[0]?.reasons).toEqual(["foreign_key"]);
    await expect(
      client.query(
        "UPDATE egress_denials SET reason = 'method' WHERE connection_reason = 'place'",
      ),
    ).rejects.toThrow("egress_denials_connection_reason_check");
    await expect(
      client.query(
        "UPDATE egress_denials SET reason = connection_reason, connection_reason = NULL WHERE connection_reason = 'place'",
      ),
    ).rejects.toThrow("egress_denials_reason_check");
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

  test("keeps why a request to an allowed address was refused, its method and its hint, and the session's list says a turn and destination once, by the first refused there, however often and for whatever else it was refused again", async () => {
    const { worker, report } = await reporting();
    expect(
      await report("git.example.com", {
        reason: "method",
        method: "POST",
        hint: "git_fetch",
      }),
    ).toBe("recorded");
    // A row of its own, and no second line.
    expect(
      await report("git.example.com", { reason: "path", method: "GET" }),
    ).toBe("recorded");
    expect(
      await report("git.example.com", { reason: "path", method: "GET" }),
    ).toBe("counted");
    expect(
      await report("git.example.com", {
        reason: "method",
        method: "POST",
        hint: "git_fetch",
      }),
    ).toBe("counted");
    expect(await report("off.example.com")).toBe("recorded");
    const read = createPostgresEgressDenialRead(db);
    const { items } = await read.listOfSession({
      sessionId: worker.sessionId,
      limit: 10,
    });
    // Paged one by one, the same two lines and then the end.
    const paged: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 5; page += 1) {
      const one = await read.listOfSession({
        sessionId: worker.sessionId,
        limit: 1,
        ...(cursor === undefined ? {} : { cursor }),
      });
      paged.push(...one.items.map((item) => item.host));
      if (one.nextCursor === null) break;
      cursor = one.nextCursor;
    }
    expect(paged).toEqual(items.map((item) => item.host));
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

  test("a line of refusals says each reason, method and hint among them once, in their lists' order, and counts a turn once whatever was refused in it", async () => {
    const first = await reporting();
    const second = await reporting();
    await first.report("git.example.com", {
      reason: "method",
      method: "POST",
      hint: "git_fetch",
    });
    // The same turn's again, and its other row for the address: no turn more.
    await first.report("git.example.com", {
      reason: "method",
      method: "POST",
      hint: "git_fetch",
    });
    await first.report("git.example.com", { reason: "path", method: "GET" });
    await second.report("git.example.com", {
      reason: "blocked",
      method: "DELETE",
    });
    await second.report("off.example.com");
    const lines = await createPostgresEgressDenialRead(db).summaries({
      workspaceId: await oneAgents(
        first.worker.sessionId,
        second.worker.sessionId,
      ),
      limit: 10,
    });
    expect(
      (lines?.items ?? [])
        .map(
          ({ host, denied_turns, reasons, last_reason, methods, hints }) => ({
            host,
            denied_turns,
            reasons,
            last_reason,
            methods,
            hints,
          }),
        )
        .sort((a, b) => a.host.localeCompare(b.host)),
    ).toEqual([
      {
        host: "git.example.com",
        denied_turns: 2,
        reasons: ["blocked", "method", "path"],
        last_reason: "blocked",
        methods: ["DELETE", "GET", "POST"],
        hints: ["git_fetch"],
      },
      {
        host: "off.example.com",
        denied_turns: 1,
        reasons: ["not_listed"],
        last_reason: "not_listed",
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
