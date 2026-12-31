import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { WorkerGateway } from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  createTempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { and, asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { getTableConfig } from "drizzle-orm/pg-core";
import { drizzle as drizzlePGlite } from "drizzle-orm/pglite";
import { Pool } from "pg";
import { agentIdOfRelease } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  egressAccesses,
  sessions,
  turns,
  workerCredentials,
  workspaces,
} from "../schema.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { CATALOG } from "../testing/litellm-catalog.ts";
import { claimedSession } from "../testing/sessions.ts";
import {
  addEgressAccessBatch,
  type EgressAccessAddress,
  type EgressAccessTally,
  recordEgressAccess,
} from "./egress-accesses.ts";

const FORWARD: EgressAccessAddress = {
  route: "forward",
  routeRef: null,
  host: "api.example.com",
  port: 443,
  network: "public",
};

// On PostgreSQL where the run has one, else on PGlite.
describe("what an attempt reached outside, allowed", () => {
  let db: Database;
  let gateway: WorkerGateway;
  let close: () => Promise<void>;
  // Set on PostgreSQL only: PGlite has one connection, so nothing races.
  let pool: Pool | undefined;

  beforeAll(async () => {
    if (testDatabaseUrl()) {
      const database = await createTempDatabase({ prefix: "egress_accesses" });
      const opened = new Pool({ connectionString: database.url, max: 6 });
      pool = opened;
      db = drizzle(opened, { schema }) as unknown as Database;
      close = async () => {
        await opened.end();
        await database.drop();
      };
    } else {
      const client = await migratedPGlite();
      db = drizzlePGlite(client, { schema }) as unknown as Database;
      close = () => client.close();
    }
    gateway = testWorkerGateway(db, CATALOG);
  }, 60_000);

  afterAll(async () => {
    await close();
  }, 60_000);

  /** A claimed attempt, with no turn handed to it unless `running`. */
  async function attempt(options: { running?: boolean } = {}) {
    const worker = await claimedSession(db, gateway, testCaller(randomUUID()));
    if (options.running) {
      const next = await gateway.nextInput(worker.principal, worker.scope);
      if (!next.input) throw new Error("no input delivered");
    }
    const attemptId = worker.scope.attempt_id;
    const tokenOf = async (purpose: "egress_report" | "repository") => {
      const [credential] = await db
        .select({ tokenHash: workerCredentials.tokenHash })
        .from(workerCredentials)
        .where(
          and(
            eq(workerCredentials.attemptId, attemptId),
            eq(workerCredentials.purpose, purpose),
          ),
        );
      if (!credential) throw new Error(`no ${purpose} credential`);
      return credential.tokenHash;
    };
    const record = (address: Partial<EgressAccessAddress> = {}) =>
      recordEgressAccess(db, { ...FORWARD, ...address, attemptId });
    return { worker, attemptId, sessionId: worker.sessionId, tokenOf, record };
  }

  const rowsOf = (attemptId: string) =>
    db
      .select({
        turnId: egressAccesses.turnId,
        route: egressAccesses.route,
        routeRef: egressAccesses.routeRef,
        host: egressAccesses.host,
        port: egressAccesses.port,
        connections: egressAccesses.connections,
        bytesSent: egressAccesses.bytesSent,
        bytesReceived: egressAccesses.bytesReceived,
        allowedBy: egressAccesses.allowedBy,
      })
      .from(egressAccesses)
      .where(eq(egressAccesses.attemptId, attemptId))
      // Turn first, no turn last: the PGlite clock may give two rows one time.
      .orderBy(
        asc(egressAccesses.turnId),
        asc(egressAccesses.route),
        asc(egressAccesses.routeRef),
        asc(egressAccesses.host),
      );

  /** The turn the attempt runs now. */
  async function runningTurn(sessionId: string): Promise<number> {
    const [turn] = await db
      .select({ id: turns.id })
      .from(turns)
      .where(and(eq(turns.sessionId, sessionId), eq(turns.status, "running")));
    if (!turn) throw new Error("no running turn");
    return Number(turn.id);
  }

  /** Ends the running turn and starts the next one on the same attempt. */
  async function nextTurn(sessionId: string, attemptId: string) {
    await db
      .update(turns)
      .set({ status: "completed", endedAt: new Date() })
      .where(and(eq(turns.sessionId, sessionId), eq(turns.status, "running")));
    await db.execute(sql`
      INSERT INTO turns (session_id, sequence, message, status, attempt_id)
      VALUES (${sessionId}::uuid, 2, 'next', 'running', ${attemptId})`);
    return runningTurn(sessionId);
  }

  const tally = (
    tokenHash: Uint8Array,
    counts: Partial<EgressAccessTally> = {},
  ): EgressAccessTally => ({
    ...FORWARD,
    tokenHash,
    connections: 1,
    bytesSent: 100,
    bytesReceived: 1_000,
    ...counts,
  });

  describe("the first row, written before the way out opens", () => {
    test("a turn's first meeting with an address writes one row, with the session's workspace and agent", async () => {
      const a = await attempt({ running: true });
      const turnId = await runningTurn(a.sessionId);
      expect(await a.record()).toEqual({ turnId, recorded: true });
      expect(await rowsOf(a.attemptId)).toEqual([
        {
          turnId,
          route: "forward",
          routeRef: null,
          host: "api.example.com",
          port: 443,
          connections: 0,
          bytesSent: 0,
          bytesReceived: 0,
          allowedBy: null,
        },
      ]);
      const [owner] = await db
        .select({
          workspaceId: sessions.workspaceId,
          agentId: agentIdOfRelease(sessions.agentReleaseId),
        })
        .from(sessions)
        .where(eq(sessions.id, a.sessionId));
      expect(owner?.agentId).toEqual(expect.any(String));
      const [row] = await db
        .select({
          sessionId: egressAccesses.sessionId,
          workspaceId: egressAccesses.workspaceId,
          agentId: egressAccesses.agentId,
          network: egressAccesses.network,
        })
        .from(egressAccesses)
        .where(eq(egressAccesses.attemptId, a.attemptId));
      expect(row).toEqual({
        sessionId: a.sessionId,
        workspaceId: owner?.workspaceId ?? null,
        agentId: owner?.agentId ?? null,
        network: "public",
      });
    });

    test("the same turn meeting the address again writes nothing", async () => {
      const a = await attempt({ running: true });
      const turnId = await runningTurn(a.sessionId);
      await a.record();
      expect(await a.record()).toEqual({ turnId, recorded: false });
      expect(await rowsOf(a.attemptId)).toHaveLength(1);
    });

    test("a new turn meeting the same address gets a row of its own", async () => {
      const a = await attempt({ running: true });
      const first = await runningTurn(a.sessionId);
      await a.record();
      const second = await nextTurn(a.sessionId, a.attemptId);
      expect(await a.record()).toEqual({ turnId: second, recorded: true });
      expect((await rowsOf(a.attemptId)).map((row) => row.turnId)).toEqual([
        first,
        second,
      ]);
    });

    test("outside a turn the row names no turn, and is written once", async () => {
      const a = await attempt();
      expect(await a.record()).toEqual({ turnId: null, recorded: true });
      expect(await a.record()).toEqual({ turnId: null, recorded: false });
      expect((await rowsOf(a.attemptId)).map((row) => row.turnId)).toEqual([
        null,
      ]);
    });

    test("the same address by another route, or of another repository, is another row", async () => {
      const a = await attempt({ running: true });
      const github = { host: "github.com", port: 443 };
      await a.record(github);
      await a.record({ ...github, route: "repository", routeRef: "app-one" });
      await a.record({ ...github, route: "repository", routeRef: "app-two" });
      await a.record({ ...github, route: "repository", routeRef: "app-one" });
      await a.record({ ...github, route: "packages", routeRef: "npm" });
      expect(
        (await rowsOf(a.attemptId)).map((row) => [row.route, row.routeRef]),
      ).toEqual([
        ["forward", null],
        ["packages", "npm"],
        ["repository", "app-one"],
        ["repository", "app-two"],
      ]);
    });

    test("an attempt that does not exist writes nothing and throws", async () => {
      await expect(
        recordEgressAccess(db, {
          ...FORWARD,
          attemptId: `att-${randomUUID()}`,
        }),
      ).rejects.toThrow();
    });
  });

  describe("the proxy's batches of counts", () => {
    test("a batch adds its counts to the row, and the next batch adds again", async () => {
      const a = await attempt({ running: true });
      await a.record();
      const token = await a.tokenOf("egress_report");
      const instanceId = randomUUID();
      expect(
        await addEgressAccessBatch(db, {
          instanceId,
          sequence: 1,
          tallies: [tally(token)],
        }),
      ).toEqual({ outcome: "added", rows: 1, skipped: 0 });
      expect(
        await addEgressAccessBatch(db, {
          instanceId,
          sequence: 2,
          tallies: [
            tally(token, { connections: 2, bytesSent: 5, bytesReceived: 7 }),
          ],
        }),
      ).toEqual({ outcome: "added", rows: 1, skipped: 0 });
      expect(await rowsOf(a.attemptId)).toMatchObject([
        { connections: 3, bytesSent: 105, bytesReceived: 1_007 },
      ]);
    });

    test("two tallies of one row in one batch are both added", async () => {
      const a = await attempt({ running: true });
      const token = await a.tokenOf("egress_report");
      expect(
        await addEgressAccessBatch(db, {
          instanceId: randomUUID(),
          sequence: 1,
          tallies: [tally(token), tally(token)],
        }),
      ).toEqual({ outcome: "added", rows: 1, skipped: 0 });
      expect(await rowsOf(a.attemptId)).toMatchObject([
        { connections: 2, bytesSent: 200, bytesReceived: 2_000 },
      ]);
    });

    test("a batch writes its rows in one order, whichever way it was gathered", async () => {
      const written = async (hosts: string[]) => {
        const a = await attempt({ running: true });
        const token = await a.tokenOf("egress_report");
        await addEgressAccessBatch(db, {
          instanceId: randomUUID(),
          sequence: 1,
          tallies: hosts.map((host) => tally(token, { host })),
        });
        const rows = await db
          .select({ host: egressAccesses.host })
          .from(egressAccesses)
          .where(eq(egressAccesses.attemptId, a.attemptId))
          .orderBy(sql`ctid`);
        return rows.map(({ host }) => host);
      };
      const hosts = ["a.example.com", "b.example.com", "c.example.com"];
      expect(
        await written(["b.example.com", "c.example.com", "a.example.com"]),
      ).toEqual(hosts);
      expect(await written(hosts)).toEqual(hosts);
    });

    test("a batch sent twice by the same process under the same number is added once", async () => {
      const a = await attempt({ running: true });
      const batch = {
        instanceId: randomUUID(),
        sequence: 7,
        tallies: [tally(await a.tokenOf("egress_report"))],
      };
      expect((await addEgressAccessBatch(db, batch)).outcome).toBe("added");
      expect(await addEgressAccessBatch(db, batch)).toEqual({
        outcome: "already_added",
      });
      expect(await rowsOf(a.attemptId)).toMatchObject([
        { connections: 1, bytesSent: 100, bytesReceived: 1_000 },
      ]);
    });

    test("a batch numbered below the process's last is ignored; another process's own numbers count", async () => {
      const a = await attempt({ running: true });
      const tallies = [tally(await a.tokenOf("egress_report"))];
      const instanceId = randomUUID();
      await addEgressAccessBatch(db, { instanceId, sequence: 5, tallies });
      expect(
        await addEgressAccessBatch(db, { instanceId, sequence: 4, tallies }),
      ).toEqual({ outcome: "already_added" });
      expect(
        (
          await addEgressAccessBatch(db, {
            instanceId: randomUUID(),
            sequence: 1,
            tallies,
          })
        ).outcome,
      ).toBe("added");
      expect(await rowsOf(a.attemptId)).toMatchObject([{ connections: 2 }]);
    });

    test("a tally of a token found nowhere is skipped and the rest are added", async () => {
      const a = await attempt({ running: true });
      expect(
        await addEgressAccessBatch(db, {
          instanceId: randomUUID(),
          sequence: 1,
          tallies: [
            tally(randomBytes(32)),
            tally(await a.tokenOf("egress_report")),
          ],
        }),
      ).toEqual({ outcome: "added", rows: 1, skipped: 1 });
      expect(await rowsOf(a.attemptId)).toMatchObject([{ connections: 1 }]);
    });

    test("a revoked token still finds its attempt, and its last counts are added", async () => {
      const a = await attempt({ running: true });
      await a.record();
      const token = await a.tokenOf("egress_report");
      await gateway.release(a.worker.principal, {
        ...a.worker.scope,
        reason: "idle_timeout",
      });
      const [revoked] = await db
        .select({ revokedAt: workerCredentials.revokedAt })
        .from(workerCredentials)
        .where(eq(workerCredentials.tokenHash, token));
      expect(revoked?.revokedAt).toBeInstanceOf(Date);
      expect(
        await addEgressAccessBatch(db, {
          instanceId: randomUUID(),
          sequence: 1,
          tallies: [tally(token)],
        }),
      ).toEqual({ outcome: "added", rows: 1, skipped: 0 });
      expect(await rowsOf(a.attemptId)).toMatchObject([{ connections: 1 }]);
    });

    test("counts that come once the turn ended go to the attempt's row outside a turn, with what allowed the address", async () => {
      const a = await attempt({ running: true });
      await a.record({ allowedBy: "*.example.com" });
      await db
        .update(turns)
        .set({ status: "completed", endedAt: new Date() })
        .where(eq(turns.sessionId, a.sessionId));
      await addEgressAccessBatch(db, {
        instanceId: randomUUID(),
        sequence: 1,
        tallies: [tally(await a.tokenOf("egress_report"))],
      });
      expect(
        (await rowsOf(a.attemptId)).map((row) => [
          row.turnId === null,
          row.connections,
          row.allowedBy,
        ]),
      ).toEqual([
        [false, 0, "*.example.com"],
        [true, 1, "*.example.com"],
      ]);
    });

    test("a repository tally with no route name is the session's own repository", async () => {
      const a = await attempt({ running: true });
      const github = { host: "github.com", port: 443 };
      await a.record({
        ...github,
        route: "repository",
        routeRef: "sample-app",
      });
      expect(
        await addEgressAccessBatch(db, {
          instanceId: randomUUID(),
          sequence: 1,
          tallies: [
            tally(await a.tokenOf("repository"), {
              ...github,
              route: "repository",
              routeRef: null,
            }),
          ],
        }),
      ).toEqual({ outcome: "added", rows: 1, skipped: 0 });
      expect(await rowsOf(a.attemptId)).toMatchObject([
        { route: "repository", routeRef: "sample-app", connections: 1 },
      ]);
    });

    test("a batch adds to its own token's rows only, not to another workspace's row for the same address", async () => {
      const mine = await attempt({ running: true });
      const theirs = await attempt({ running: true });
      const elsewhere = randomUUID();
      await db.insert(workspaces).values({
        id: elsewhere,
        slug: `elsewhere-${elsewhere}`,
        name: "elsewhere",
      });
      await db
        .update(sessions)
        .set({ workspaceId: elsewhere })
        .where(eq(sessions.id, theirs.sessionId));
      await mine.record();
      await theirs.record();
      await addEgressAccessBatch(db, {
        instanceId: randomUUID(),
        sequence: 1,
        tallies: [tally(await mine.tokenOf("egress_report"))],
      });
      expect(await rowsOf(mine.attemptId)).toMatchObject([{ connections: 1 }]);
      expect(await rowsOf(theirs.attemptId)).toMatchObject([
        { connections: 0, bytesSent: 0, bytesReceived: 0 },
      ]);
      const [theirRow] = await db
        .select({ workspaceId: egressAccesses.workspaceId })
        .from(egressAccesses)
        .where(eq(egressAccesses.attemptId, theirs.attemptId));
      expect(theirRow?.workspaceId).toBe(elsewhere);
    });
  });

  describe("a host longer than a DNS name may be", () => {
    const long = Array.from({ length: 6 }, () => "a".repeat(60)).join(".");
    const truncatedOf = (attemptId: string) =>
      db
        .select({
          host: egressAccesses.host,
          hostTruncated: egressAccesses.hostTruncated,
          connections: egressAccesses.connections,
        })
        .from(egressAccesses)
        .where(eq(egressAccesses.attemptId, attemptId))
        .orderBy(asc(egressAccesses.host));

    test("is kept cut to 253 characters and marked, by the first row and by the batches that add to it", async () => {
      const a = await attempt({ running: true });
      expect(long.length).toBeGreaterThan(253);
      expect(await a.record({ host: long })).toMatchObject({ recorded: true });
      expect(await a.record({ host: long })).toMatchObject({
        recorded: false,
      });
      await a.record();
      const token = await a.tokenOf("egress_report");
      expect(
        await addEgressAccessBatch(db, {
          instanceId: randomUUID(),
          sequence: 1,
          tallies: [tally(token, { host: long })],
        }),
      ).toEqual({ outcome: "added", rows: 1, skipped: 0 });
      expect(await truncatedOf(a.attemptId)).toEqual([
        { host: long.slice(0, 253), hostTruncated: true, connections: 1 },
        { host: "api.example.com", hostTruncated: false, connections: 0 },
      ]);
    });

    test("is cut and marked on a row a batch makes where no first row was written", async () => {
      const a = await attempt({ running: true });
      const token = await a.tokenOf("egress_report");
      expect(
        await addEgressAccessBatch(db, {
          instanceId: randomUUID(),
          sequence: 1,
          tallies: [tally(token, { host: long }), tally(token)],
        }),
      ).toEqual({ outcome: "added", rows: 2, skipped: 0 });
      expect(await truncatedOf(a.attemptId)).toEqual([
        { host: long.slice(0, 253), hostTruncated: true, connections: 1 },
        { host: "api.example.com", hostTruncated: false, connections: 1 },
      ]);
    });

    test("written straight to the table is refused", async () => {
      const a = await attempt();
      const insert = (host: string) =>
        db
          .execute(sql`
            INSERT INTO egress_accesses
              (id, session_id, attempt_id, route, host, port, network)
            VALUES (${randomUUID()}, ${a.sessionId}::uuid, ${a.attemptId},
              'forward', ${host}, 443, 'public')`)
          .then(
            () => "inserted",
            (error: unknown) =>
              String(error instanceof Error ? (error.cause ?? error) : error),
          );
      expect(await insert("a".repeat(254))).toContain(
        "egress_accesses_host_check",
      );
      expect(await insert("a".repeat(253))).toBe("inserted");
    });
  });

  // Each race is held at its start by another connection's uncommitted
  // insert of the same key, so both racers are seen waiting before it goes.
  describe.skipIf(!testDatabaseUrl())(
    "two writers at once, on PostgreSQL",
    () => {
      async function waitForLockWaiters(count: number) {
        const deadline = Date.now() + 10_000;
        for (;;) {
          const waiting = await pool?.query<{ waiting: number }>(
            `SELECT count(*)::int AS waiting FROM pg_stat_activity
           WHERE datname = current_database() AND wait_event_type = 'Lock'`,
          );
          if (waiting?.rows[0]?.waiting === count) return;
          if (Date.now() > deadline) {
            throw new Error(`${count} backends never waited on a lock`);
          }
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      }

      /** Runs `race` while another connection holds `statement` uncommitted. */
      async function heldBy<T>(
        statement: string,
        values: unknown[],
        race: () => Promise<T>[],
      ): Promise<T[]> {
        if (!pool) throw new Error("no PostgreSQL pool");
        const other = await pool.connect();
        try {
          await other.query("BEGIN");
          await other.query(statement, values);
          const racing = race();
          await waitForLockWaiters(racing.length);
          await other.query("ROLLBACK");
          return await Promise.all(racing);
        } finally {
          await other.query("ROLLBACK").catch(() => {});
          other.release();
        }
      }

      test("the same first row written twice at once is one row, recorded once", async () => {
        const a = await attempt();
        const outcomes = await heldBy(
          `INSERT INTO egress_accesses
           (id, session_id, attempt_id, route, host, port, network)
         VALUES ($1, $2, $3, 'forward', 'api.example.com', 443, 'public')`,
          [randomUUID(), a.sessionId, a.attemptId],
          () => [a.record(), a.record()],
        );
        expect(outcomes.map((one) => one.recorded).sort()).toEqual([
          false,
          true,
        ]);
        expect(await rowsOf(a.attemptId)).toMatchObject([
          { turnId: null, host: "api.example.com", connections: 0 },
        ]);
      }, 30_000);

      test("the same batch sent twice at once is added once", async () => {
        const a = await attempt({ running: true });
        await a.record();
        const batch = {
          instanceId: randomUUID(),
          sequence: 3,
          tallies: [tally(await a.tokenOf("egress_report"))],
        };
        const outcomes = await heldBy(
          `INSERT INTO egress_access_reporters (instance_id, last_sequence)
         VALUES ($1, 0)`,
          [batch.instanceId],
          () => [
            addEgressAccessBatch(db, batch),
            addEgressAccessBatch(db, batch),
          ],
        );
        expect(outcomes.map((one) => one.outcome).sort()).toEqual([
          "added",
          "already_added",
        ]);
        expect(await rowsOf(a.attemptId)).toMatchObject([
          { connections: 1, bytesSent: 100, bytesReceived: 1_000 },
        ]);
      }, 30_000);
    },
  );

  test("the table has no column for a path, a query, a header or a body", () => {
    expect(
      getTableConfig(egressAccesses)
        .columns.map((column) => column.name)
        .sort(),
    ).toEqual([
      "agent_id",
      "allowed_by",
      "attempt_id",
      "bytes_received",
      "bytes_sent",
      "connections",
      "first_allowed_at",
      "host",
      "host_truncated",
      "id",
      "last_at",
      "network",
      "port",
      "route",
      "route_ref",
      "session_id",
      "turn_id",
      "workspace_id",
    ]);
  });
});
