import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { WorkerCapabilities } from "@werft-ai/contracts";
import {
  createEgressForwardService,
  type EgressClientAddress,
  type EgressForwardMove,
  egressClientAddressOf,
  type SessionCatalog,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { and, eq, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient } from "pg";
import { agentIdOfRelease } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agents,
  egressDenials,
  receipts,
  sessions,
  workerCredentials,
} from "../schema.ts";
import { fixtureEgressEntry } from "../testing/egress-entry.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { claimedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import { placedBundle } from "./egress-destinations.ts";
import {
  createPostgresEgressForwardBinding,
  createPostgresEgressForwardRead,
} from "./egress-forward.ts";
import { createPostgresEgressForwardMark } from "./forward-allowed-turn.ts";

/**
 * Two first questions about one forward token on separate connections: the
 * one that binds holds the token's row until it commits, and the others wait
 * on that lock. PGlite runs one statement at a time, so no question there
 * ever waits on another's uncommitted binding.
 */

const OWNER = testCaller(crypto.randomUUID());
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

const WORKER = "10.0.3.2";
const THIEF = "10.0.9.9";

/** Long enough for a statement that does not wait to have finished. */
const SETTLE_MS = 400;

function peer(text: string): EgressClientAddress {
  const parsed = egressClientAddressOf(text);
  if (parsed === null) throw new Error(`${text} is no address`);
  return parsed;
}

async function waits(work: Promise<unknown>): Promise<"waited" | "done"> {
  return Promise.race([
    work.then(() => "done" as const),
    Bun.sleep(SETTLE_MS).then(() => "waited" as const),
  ]);
}

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("a forward token's first questions on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;
  const asDb = () => db as unknown as Database;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "egress_forward_it" });
    pool = new Pool({ connectionString: database.url, max: 8 });
    db = drizzle(pool, { schema });
  });

  afterAll(async () => {
    await pool.end();
    await database.drop();
  });

  /**
   * A claimed attempt whose workspace allows api.example.com:443, its
   * unbound forward token, and the API's answers to the proxy over the pool.
   */
  async function forwarding(capabilities?: WorkerCapabilities) {
    const worker = await claimedSession(
      asDb(),
      testWorkerGateway(asDb(), CATALOG),
      OWNER,
      capabilities === undefined ? {} : { capabilities },
    );
    const attemptId = worker.scope.attempt_id;
    const [agent] = await db
      .select({ workspaceId: agents.workspaceId })
      .from(sessions)
      .innerJoin(
        agents,
        eq(agents.id, agentIdOfRelease(sessions.agentReleaseId)),
      )
      .where(eq(sessions.id, worker.sessionId));
    if (!agent) throw new Error("the session has no agent");
    await db
      .update(sessions)
      .set({ workspaceId: agent.workspaceId })
      .where(eq(sessions.id, worker.sessionId));
    // Every claimed session here is the same fixture agent's: one row serves all.
    await fixtureEgressEntry(db as unknown as Database, {
      workspaceId: agent.workspaceId,
      host: "api.example.com",
    });
    const [credential] = await db
      .select({ tokenHash: workerCredentials.tokenHash })
      .from(workerCredentials)
      .where(
        and(
          eq(workerCredentials.attemptId, attemptId),
          eq(workerCredentials.purpose, "egress_report"),
        ),
      );
    if (!credential) throw new Error("no egress_report credential");
    const { tokenHash } = credential;
    const moves: EgressForwardMove[] = [];
    const service = createEgressForwardService({
      read: createPostgresEgressForwardRead(asDb()),
      binding: createPostgresEgressForwardBinding(asDb()),
      mark: createPostgresEgressForwardMark(asDb()),
      recordAccess: async () => {},
      revoked: (move) => moves.push(move),
      credentialRoute: async () => false,
      modelEndpoint: async () => false,
      credentialHosts: async () => [],
      installationHosts: async () => ["db.internal"],
      recordDenial: async () => {},
      recordFailed: () => {},
    });
    const answer = async (client: string) => {
      const outcome = await service.answer({
        tokenHash,
        host: "api.example.com",
        port: 443,
        client: peer(client),
        entryRules: false,
      });
      if (outcome.kind !== "answer") throw new Error("not judged");
      return outcome.answer.decision === "allow"
        ? "allow"
        : outcome.answer.reason;
    };
    const start = (client: string) =>
      service.start({ tokenHash, client: peer(client) });
    const report = async () => {
      const [row] = await db
        .select({
          binding: workerCredentials.binding,
          revoked: sql<boolean>`${workerCredentials.revokedAt} IS NOT NULL`,
        })
        .from(workerCredentials)
        .where(
          and(
            eq(workerCredentials.attemptId, attemptId),
            eq(workerCredentials.purpose, "egress_report"),
          ),
        );
      return row;
    };
    const revocations = async () =>
      (
        await db
          .select({ targetRef: receipts.targetRef, result: receipts.result })
          .from(receipts)
          .where(eq(receipts.operation, "revoke_egress_token"))
      ).filter(
        (one) =>
          (one.targetRef as { session_id?: string }).session_id ===
          worker.sessionId,
      );
    const refusals = () =>
      db
        .select({ host: egressDenials.host, port: egressDenials.port })
        .from(egressDenials)
        .where(eq(egressDenials.attemptId, attemptId));
    return {
      worker,
      attemptId,
      tokenHash,
      moves,
      answer,
      start,
      report,
      revocations,
      refusals,
    };
  }

  /**
   * The first question's binding, or the worker's bind at the start, written
   * on its own connection and not committed until `end` is called: the
   * token's row stays locked.
   */
  async function bindingHeld(
    tokenHash: Uint8Array,
    client: string,
    by: "bind" | "start" = "bind",
  ): Promise<{ outcome: string; end(): Promise<void> }> {
    const connection: PoolClient = await pool.connect();
    await connection.query("BEGIN");
    try {
      const binding = createPostgresEgressForwardBinding(
        drizzle(connection, { schema }) as unknown as Database,
      );
      const question = { tokenHash, client: peer(client) };
      const bound = await (by === "start"
        ? binding.start(question)
        : binding.bind(question));
      return {
        outcome: bound.outcome,
        async end() {
          await connection.query("COMMIT");
          connection.release();
        },
      };
    } catch (error) {
      await connection.query("ROLLBACK");
      connection.release();
      throw error;
    }
  }

  /** Lock requests of this database not granted yet, once `expected` or 5 s. */
  async function waitingOnLocks(expected: number): Promise<number> {
    const deadline = Date.now() + 5_000;
    for (;;) {
      const result = await pool.query<{ waiting: string }>(
        `SELECT count(*) AS waiting FROM pg_locks l
         JOIN pg_stat_activity a ON a.pid = l.pid
         WHERE NOT l.granted AND a.datname = current_database()`,
      );
      const waiting = Number(result.rows[0]?.waiting ?? 0);
      if (waiting === expected || Date.now() > deadline) return waiting;
      await Bun.sleep(25);
    }
  }

  test("the thief's questions wait on the worker's binding, read moved, and revoke the token once", async () => {
    const {
      worker,
      attemptId,
      tokenHash,
      moves,
      answer,
      report,
      revocations,
      refusals,
    } = await forwarding();
    const holder = await bindingHeld(tokenHash, WORKER);
    let asked: Promise<string[]> | undefined;
    try {
      expect(holder.outcome).toBe("held");
      asked = Promise.all([answer(THIEF), answer(THIEF)]);
      expect(await waits(asked)).toBe("waited");
      expect(await waitingOnLocks(2)).toBe(2);
    } finally {
      await holder.end();
    }
    expect(await asked).toEqual(["stale", "stale"]);
    expect(await report()).toEqual({ binding: WORKER, revoked: true });
    expect(moves).toEqual([
      {
        attemptId,
        sessionId: worker.sessionId,
        firstAddress: peer(WORKER),
        otherAddress: peer(THIEF),
        via: "forward",
        host: "api.example.com",
        port: 443,
      },
    ]);
    expect(await revocations()).toEqual([
      {
        targetRef: {
          session_id: worker.sessionId,
          turn_id: null,
          request_id: null,
        },
        result: {
          attempt_id: attemptId,
          reason: "source_address_changed",
          via: "forward",
          host: "api.example.com",
          port: 443,
        },
      },
    ]);
    expect(await refusals()).toEqual([{ host: "api.example.com", port: 443 }]);
    // The worker that bound it is refused too, and nothing is revoked again.
    expect(await answer(WORKER)).toBe("stale");
    expect(moves).toHaveLength(1);
    expect(await revocations()).toHaveLength(1);
  }, 20_000);

  test("questions from the same address wait on the binding and read held", async () => {
    const { tokenHash, moves, answer, report, revocations, refusals } =
      await forwarding();
    const holder = await bindingHeld(tokenHash, WORKER);
    let asked: Promise<string[]> | undefined;
    try {
      expect(holder.outcome).toBe("held");
      // The same peer as a proxy listening on `::` sees it.
      asked = Promise.all([answer(WORKER), answer(`::ffff:${WORKER}`)]);
      expect(await waits(asked)).toBe("waited");
      expect(await waitingOnLocks(2)).toBe(2);
    } finally {
      await holder.end();
    }
    expect(await asked).toEqual(["allow", "allow"]);
    expect(await report()).toEqual({ binding: WORKER, revoked: false });
    expect(moves).toEqual([]);
    expect(await revocations()).toEqual([]);
    expect(await refusals()).toEqual([]);
  }, 20_000);

  test("a start bind from another address waits on the first, reads moved, and revokes the token with no refused row", async () => {
    const {
      worker,
      attemptId,
      tokenHash,
      moves,
      answer,
      start,
      report,
      revocations,
      refusals,
    } = await forwarding({ egress_start_bind: true });
    const holder = await bindingHeld(tokenHash, THIEF, "start");
    let started: ReturnType<typeof start> | undefined;
    try {
      expect(holder.outcome).toBe("held");
      // One loser only: a second would read the token already revoked.
      started = start(WORKER);
      expect(await waits(started)).toBe("waited");
      expect(await waitingOnLocks(1)).toBe(1);
    } finally {
      await holder.end();
    }
    expect(await started).toEqual({ bound: false, elsewhere: true });
    expect(await report()).toEqual({ binding: THIEF, revoked: true });
    expect(moves).toEqual([
      {
        attemptId,
        sessionId: worker.sessionId,
        firstAddress: peer(THIEF),
        otherAddress: peer(WORKER),
        via: "start_bind",
      },
    ]);
    expect(await revocations()).toEqual([
      {
        targetRef: {
          session_id: worker.sessionId,
          turn_id: null,
          request_id: null,
        },
        result: {
          attempt_id: attemptId,
          reason: "source_address_changed",
          via: "start_bind",
        },
      },
    ]);
    expect(await refusals()).toEqual([]);
    expect(await answer(WORKER)).toBe("stale");
  }, 20_000);

  test("start binds from the same address wait on the first and read held", async () => {
    const { tokenHash, moves, answer, start, report, revocations, refusals } =
      await forwarding({ egress_start_bind: true });
    const holder = await bindingHeld(tokenHash, WORKER, "start");
    let started: Promise<unknown[]> | undefined;
    try {
      expect(holder.outcome).toBe("held");
      started = Promise.all([start(WORKER), start(`::ffff:${WORKER}`)]);
      expect(await waits(started)).toBe("waited");
      expect(await waitingOnLocks(2)).toBe(2);
    } finally {
      await holder.end();
    }
    expect(await started).toEqual([{ bound: true }, { bound: true }]);
    expect(await report()).toEqual({ binding: WORKER, revoked: false });
    expect(moves).toEqual([]);
    expect(await revocations()).toEqual([]);
    expect(await refusals()).toEqual([]);
    expect(await answer(WORKER)).toBe("allow");
  }, 20_000);

  test("an address's entry rules are read off PostgreSQL's arrays for a proxy keeping them", async () => {
    const { worker, tokenHash } = await forwarding();
    const [session] = await db
      .select({ workspaceId: sessions.workspaceId })
      .from(sessions)
      .where(eq(sessions.id, worker.sessionId));
    const workspaceId = session?.workspaceId;
    if (!workspaceId) throw new Error("the session has no workspace");
    const bundleId = await placedBundle(asDb(), workspaceId, null);
    const host = `rules-${crypto.randomUUID().slice(0, 8)}.example.com`;
    const address = { bundleId, workspaceId, host, port: 443 };
    await db.insert(schema.egressBundleEntries).values([
      {
        ...address,
        id: crypto.randomUUID(),
        kind: "allow",
        network: "public",
        methods: ["GET", "HEAD", "OPTIONS"],
      },
      {
        ...address,
        id: crypto.randomUUID(),
        kind: "block",
        network: null,
        pathPatterns: ["^/admin", "^/v1/keys$"],
      },
    ]);
    const read = createPostgresEgressForwardRead(asDb());
    const found = await read.find({
      tokenHash,
      host,
      port: 443,
      entryRules: true,
    });
    if (found.outcome !== "listed") throw new Error(found.outcome);
    expect(
      [...(found.rules ?? [])].sort((a, b) => a.kind.localeCompare(b.kind)),
    ).toEqual([
      { kind: "allow", methods: ["GET", "HEAD", "OPTIONS"], pathPatterns: [] },
      { kind: "block", methods: null, pathPatterns: ["^/admin", "^/v1/keys$"] },
    ]);
    expect(
      await read.find({ tokenHash, host, port: 443, entryRules: false }),
    ).toEqual({ outcome: "unlisted" });
  });

  test("a first allow waits on a fenced writer's session lock, holding nothing the writer takes next", async () => {
    const { worker, attemptId, answer, start } = await forwarding({
      egress_start_bind: true,
    });
    expect(await start(WORKER)).toEqual({ bound: true });
    // A fenced write takes the session row, then the attempt row (lockFenceRows).
    const writer: PoolClient = await pool.connect();
    await writer.query("BEGIN");
    let asked: Promise<string> | undefined;
    let writerError: unknown = null;
    try {
      await writer.query("SELECT id FROM sessions WHERE id = $1 FOR UPDATE", [
        worker.sessionId,
      ]);
      asked = answer(WORKER);
      expect(await waitingOnLocks(1)).toBe(1);
      try {
        await writer.query("SELECT id FROM attempts WHERE id = $1 FOR UPDATE", [
          attemptId,
        ]);
      } catch (error) {
        writerError = error;
      }
    } finally {
      await writer.query(writerError === null ? "COMMIT" : "ROLLBACK");
      writer.release();
    }
    expect(String(writerError)).toBe("null");
    expect(await asked).toBe("allow");
  }, 20_000);

  test("two first allows of one attempt queue on its row, and the attempt keeps the first one's time", async () => {
    const { worker, attemptId, answer, start } = await forwarding({
      egress_start_bind: true,
    });
    expect(await start(WORKER)).toEqual({ bound: true });
    const next = await testWorkerGateway(asDb(), CATALOG).nextInput(
      worker.principal,
      worker.scope,
    );
    if (!next.input) throw new Error("no input delivered");
    // Both read the attempt unmarked, then wait on its row. Were they not
    // queued there, each would hold a share lock the other's write waits on.
    const holder: PoolClient = await pool.connect();
    await holder.query("BEGIN");
    let asked: Promise<string[]> | undefined;
    try {
      await holder.query("SELECT id FROM attempts WHERE id = $1 FOR UPDATE", [
        attemptId,
      ]);
      asked = Promise.all([answer(WORKER), answer(WORKER)]);
      expect(await waitingOnLocks(2)).toBe(2);
    } finally {
      await holder.query("COMMIT");
      holder.release();
    }
    expect(await asked).toEqual(["allow", "allow"]);
    // The first allow marks the attempt, then its turn; the second keeps both.
    const { rows } = await pool.query<{ kept: boolean }>(
      `SELECT a.forward_allowed_at <= t.forward_allowed_at AS kept
       FROM attempts a JOIN turns t ON t.attempt_id = a.id
       WHERE a.id = $1`,
      [attemptId],
    );
    expect(rows).toEqual([{ kept: true }]);
  }, 20_000);
});
