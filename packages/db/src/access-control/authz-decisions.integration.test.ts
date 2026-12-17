import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { AuthorizationRequest, Principal } from "@werft-ai/contracts";
import {
  AuthorizationUndecidedError,
  callerFor,
  createAuthorizationPolicy,
} from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { and, eq, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { findPgError } from "../control-shared.ts";
import * as schema from "../schema.ts";
import {
  authzDecisions,
  memberships,
  receipts,
  users,
  workspaces,
} from "../schema.ts";
import {
  createPostgresAuditRetention,
  createPostgresDecisionLog,
  expireAuthzDecisions,
} from "./authz-decisions.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("authz_decisions on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "authz_it" });
    pool = new Pool({ connectionString: database.url, max: 4 });
    db = drizzle(pool, { schema });
  });

  afterAll(async () => {
    await pool?.end();
    await database?.drop();
  });

  async function workspace(settings: Record<string, unknown> = {}) {
    const id = randomUUID();
    await db
      .insert(workspaces)
      .values({ id, slug: `ws-${id.slice(0, 8)}`, name: "Acme", settings });
    return id;
  }

  function member(workspaceId: string): Principal {
    return {
      kind: "user",
      id: randomUUID(),
      workspace_id: workspaceId,
      role: "member",
      scopes: ["sessions:read"],
    };
  }

  async function rowsFor(requestId: string) {
    return db
      .select()
      .from(authzDecisions)
      .where(eq(authzDecisions.requestId, requestId));
  }

  async function backdate(id: string, days: number) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "ALTER TABLE authz_decisions DISABLE TRIGGER authz_decisions_append_only",
      );
      await client.query(
        "UPDATE authz_decisions SET at = clock_timestamp() - make_interval(days => $1) WHERE id = $2",
        [days, id],
      );
      await client.query(
        "ALTER TABLE authz_decisions ENABLE TRIGGER authz_decisions_append_only",
      );
      await client.query("COMMIT");
    } finally {
      client.release();
    }
  }

  test("a refusal leaves one row naming who asked, for what, and the request", async () => {
    const workspaceId = await workspace();
    const principal = member(workspaceId);
    const policy = createAuthorizationPolicy({
      decisions: createPostgresDecisionLog(db),
    });
    const caller = callerFor(principal, { kind: "web" }, randomUUID());
    const decision = await policy.authorize({
      subject: caller.subject,
      action: "session.recover",
      resource: { kind: "session", id: null, owner_scope: caller.ownerId },
      request_id: caller.requestId,
    });
    expect(decision).toMatchObject({ outcome: "deny", reason_code: "role" });

    const rows = await rowsFor(caller.requestId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: decision.decision_id,
      ownerId: workspaceId,
      workspaceId,
      principalKind: "user",
      principalId: principal.id,
      actorUserId: principal.id,
      surface: { kind: "web" },
      action: "session.recover",
      resourceKind: "session",
      resourceId: null,
      outcome: "deny",
      reasonCode: "role",
      policyVersion: decision.policy_version,
    });
  });

  test("an allow nothing else asks to keep leaves one row, marked an ordinary allow", async () => {
    const workspaceId = await workspace();
    const policy = createAuthorizationPolicy({
      decisions: createPostgresDecisionLog(db),
    });
    const caller = callerFor(
      member(workspaceId),
      { kind: "api" },
      randomUUID(),
    );
    const decision = await policy.authorize({
      subject: caller.subject,
      action: "session.read",
      resource: { kind: "session", id: null, owner_scope: caller.ownerId },
      request_id: caller.requestId,
    });
    expect(decision.outcome).toBe("allow");
    expect(await rowsFor(caller.requestId)).toMatchObject([
      {
        id: decision.decision_id,
        action: "session.read",
        outcome: "allow",
        ordinaryAllow: true,
      },
    ]);
  });

  /** A member's allowed read, as the policy hands it to the log. */
  function readEntry(requestId: string) {
    const caller = callerFor(member(randomUUID()), { kind: "api" }, requestId);
    return {
      request: {
        subject: caller.subject,
        action: "session.read",
        resource: { kind: "session", id: null, owner_scope: caller.ownerId },
        request_id: caller.requestId,
      } satisfies AuthorizationRequest,
      decision: {
        outcome: "allow" as const,
        reason_code: "ok" as const,
        effective_scopes: ["sessions:read" as const],
        policy_version: "m17",
        decision_id: randomUUID(),
      },
      ordinary: true,
    };
  }

  /** The statements of this database now waiting on a lock, by their start. */
  async function lockWaiters() {
    const { rows } = await pool.query<{ started: string }>(
      "SELECT query_start::text AS started FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
    );
    return rows.map((row) => row.started);
  }

  async function waitForLockWaiters(count: number) {
    for (let tries = 0; tries < 500; tries++) {
      if ((await lockWaiters()).length >= count) return;
      await Bun.sleep(10);
    }
    throw new Error(`fewer than ${count} lock waiters`);
  }

  /** A transaction that keeps every insert into the table waiting until `end`. */
  async function blockWrites() {
    const client = await pool.connect();
    await client.query("BEGIN");
    await client.query(
      "LOCK TABLE authz_decisions IN SHARE ROW EXCLUSIVE MODE",
    );
    return {
      async end() {
        try {
          await client.query("COMMIT");
        } finally {
          client.release();
        }
      },
    };
  }

  test("decisions made while a write waits are written by one statement after it, in one transaction, and none is granted before its row is committed", async () => {
    const log = createPostgresDecisionLog(db);
    const requestId = randomUUID();
    const granted: number[] = [];
    const blocked = await blockWrites();
    let all: Promise<number>[];
    try {
      all = Array.from({ length: 20 }, (_, index) =>
        log.record(readEntry(requestId)).then(() => granted.push(index)),
      );
      await waitForLockWaiters(1);
      await Bun.sleep(100);
      // One statement waits on the lock; the other 19 decisions wait for it
      // in memory, each on its own request.
      expect(await lockWaiters()).toHaveLength(1);
      expect(granted).toEqual([]);
    } finally {
      await blocked.end();
    }
    await Promise.all(all);
    expect(granted).toHaveLength(20);
    const { rows } = await pool.query<{ transactions: number; n: number }>(
      "SELECT count(DISTINCT xmin::text)::int AS transactions, count(*)::int AS n FROM authz_decisions WHERE request_id = $1",
      [requestId],
    );
    // The first alone, then the 19 that waited: two statements, two commits.
    expect(rows[0]).toEqual({ transactions: 2, n: 20 });
  }, 30_000);

  describe("a write that times out on a lock", () => {
    let timed: Pool;
    let timedDb: NodePgDatabase<typeof schema>;

    beforeAll(() => {
      // As a lock_timeout the installation sets would end the wait.
      timed = new Pool({
        connectionString: database.url,
        max: 2,
        options: "-c lock_timeout=1000",
      });
      timedDb = drizzle(timed, { schema });
    });

    afterAll(async () => {
      await timed?.end();
    });

    test("is sent once more, and kept in one row when the second try gets through", async () => {
      const requestId = randomUUID();
      const blocked = await blockWrites();
      let kept: Promise<void>;
      try {
        kept = createPostgresDecisionLog(timedDb).record(readEntry(requestId));
        kept.catch(() => {});
        await waitForLockWaiters(1);
        const [first] = await lockWaiters();
        // The first try times out; the lock is given up once the second waits.
        for (let tries = 0; tries < 500; tries++) {
          const [now] = await lockWaiters();
          if (now !== undefined && now !== first) break;
          await Bun.sleep(10);
        }
        const [second] = await lockWaiters();
        expect(second).toBeDefined();
        expect(second).not.toBe(first);
      } finally {
        await blocked.end();
      }
      await kept;
      expect(await rowsFor(requestId)).toHaveLength(1);
    }, 30_000);

    test("twice is not sent a third time: the request is undecided, not allowed, and no row is left", async () => {
      let sent = 0;
      const counted = new Proxy(timedDb, {
        get(target, property, receiver) {
          // A read is written by the statement that counts it.
          if (property === "execute") sent += 1;
          return Reflect.get(target, property, receiver);
        },
      });
      const policy = createAuthorizationPolicy({
        decisions: createPostgresDecisionLog(counted),
        storageUnavailable: (error) =>
          findPgError(error, "55P03") !== undefined,
      });
      const caller = callerFor(
        member(randomUUID()),
        { kind: "api" },
        randomUUID(),
      );
      const blocked = await blockWrites();
      let undecided: unknown;
      try {
        undecided = await policy
          .authorize({
            subject: caller.subject,
            action: "session.read",
            resource: {
              kind: "session",
              id: null,
              owner_scope: caller.ownerId,
            },
            request_id: caller.requestId,
          })
          .then(
            () => null,
            (error: unknown) => error,
          );
      } finally {
        await blocked.end();
      }
      expect(undecided).toBeInstanceOf(AuthorizationUndecidedError);
      expect(sent).toBe(2);
      expect(await rowsFor(caller.requestId)).toEqual([]);
    }, 30_000);
  });

  test("a row cannot be rewritten", async () => {
    const workspaceId = await workspace();
    const caller = callerFor(
      member(workspaceId),
      { kind: "web" },
      randomUUID(),
    );
    await createAuthorizationPolicy({
      decisions: createPostgresDecisionLog(db),
    }).authorize({
      subject: caller.subject,
      action: "session.recover",
      resource: { kind: "session", id: null, owner_scope: caller.ownerId },
      request_id: caller.requestId,
    });
    const refused = await db
      .update(authzDecisions)
      .set({ outcome: "allow" })
      .where(eq(authzDecisions.requestId, caller.requestId))
      .then(
        () => null,
        (error: Error) => error,
      );
    expect(String((refused?.cause as Error | undefined)?.message)).toContain(
      "append-only",
    );
    const [row] = await rowsFor(caller.requestId);
    expect(row?.outcome).toBe("deny");
  });

  /** One member's allowed read of one session, as often as asked. */
  function sameRead() {
    const caller = callerFor(
      member(randomUUID()),
      { kind: "api" },
      randomUUID(),
    );
    const sessionId = randomUUID();
    return () => ({
      request: {
        subject: caller.subject,
        action: "session.read",
        resource: {
          kind: "session",
          id: sessionId,
          owner_scope: caller.ownerId,
        },
        request_id: randomUUID(),
      } satisfies AuthorizationRequest,
      decision: {
        outcome: "allow" as const,
        reason_code: "ok" as const,
        effective_scopes: ["sessions:read" as const],
        policy_version: "m17",
        decision_id: randomUUID(),
      },
      ordinary: true,
    });
  }

  const countsOf = async (principalId: string | undefined) =>
    (
      await pool.query<{ id: string; count: number | null }>(
        "SELECT d.id, r.count FROM authz_decisions d LEFT JOIN authz_decision_repeats r ON r.decision_id = d.id WHERE d.principal_id = $1",
        [principalId],
      )
    ).rows;

  test("reads of one member made at once through two logs, as two api processes write them, are one decision row whose count is all of them", async () => {
    const read = sameRead();
    const first = read();
    const logs = [createPostgresDecisionLog(db), createPostgresDecisionLog(db)];
    await logs[0]?.record(first);
    await Promise.all(
      Array.from({ length: 80 }, (_, index) => logs[index % 2]?.record(read())),
    );
    expect(await countsOf(first.request.subject.principal?.id)).toEqual([
      { id: first.decision.decision_id, count: 81 },
    ]);
  }, 30_000);

  test("a count is not lowered, kept or moved, and what it counts is not changed: the table's trigger refuses, and the decision row beside it takes no update", async () => {
    const read = sameRead();
    const first = read();
    const log = createPostgresDecisionLog(db);
    await log.record(first);
    await log.record(read());
    const id = first.decision.decision_id;
    const refusal = (statement: string) =>
      pool.query(statement, [id]).then(
        () => null,
        (error: Error) => error.message,
      );
    for (const set of [
      "count = count - 1",
      "count = count",
      "count = count + 1, last_at = last_at - interval '1 microsecond'",
      "count = count + 1, decision_id = gen_random_uuid()",
      "count = count + 1, window_start = window_start - interval '1 hour'",
    ]) {
      expect(
        await refusal(
          `UPDATE authz_decision_repeats SET ${set} WHERE decision_id = $1`,
        ),
        set,
      ).toBe("authz_decision_repeats only counts up");
    }
    expect(
      await refusal("UPDATE authz_decisions SET at = now() WHERE id = $1"),
    ).toBe("authz_decisions is append-only");
    expect(await countsOf(first.request.subject.principal?.id)).toEqual([
      { id, count: 2 },
    ]);
  });

  test("an access decision keeps its axis, turn, grant and rule; others leave them null", async () => {
    const workspaceId = await workspace();
    const caller = callerFor(
      member(workspaceId),
      { kind: "web" },
      randomUUID(),
    );
    const sessionId = randomUUID();
    const serverId = randomUUID();
    const ruleId = randomUUID();
    const request: AuthorizationRequest = {
      subject: caller.subject,
      action: "mcp.use",
      resource: {
        kind: "mcp_server",
        id: serverId,
        owner_scope: caller.ownerId,
      },
      request_id: caller.requestId,
      access: {
        axis: "mcp",
        server_id: serverId,
        tool: "search",
        session_id: sessionId,
        turn_id: 2,
        attempt_id: "att-1",
      },
    };
    const granted = {
      axis: "mcp",
      credential: { kind: "agent" },
      fallback: true,
    } as const;
    await createPostgresDecisionLog(db).record({
      request,
      decision: {
        outcome: "allow",
        reason_code: "ok",
        effective_scopes: [],
        policy_version: "m1",
        decision_id: randomUUID(),
        access: {
          rule: { mode: "policy", revision: 3, rule_id: ruleId, position: 1 },
          granted,
        },
      },
    });
    expect(await rowsFor(caller.requestId)).toMatchObject([
      {
        action: "mcp.use",
        resourceKind: "mcp_server",
        resourceId: serverId,
        accessAxis: "mcp",
        sessionId,
        turnId: 2,
        granted,
        ruleMode: "policy",
        accessPolicyRevision: 3,
        ruleId,
        rulePosition: 1,
        via: null,
        teamSnapshot: null,
      },
    ]);

    // Today's policy has no rule for the axis yet: a refusal, kept with
    // its ask and nothing granted.
    const refusal = callerFor(
      member(workspaceId),
      { kind: "web" },
      randomUUID(),
    );
    await createAuthorizationPolicy({
      decisions: createPostgresDecisionLog(db),
    }).authorize({
      ...request,
      subject: refusal.subject,
      request_id: refusal.requestId,
    });
    expect(await rowsFor(refusal.requestId)).toMatchObject([
      {
        outcome: "deny",
        reasonCode: "error",
        accessAxis: "mcp",
        sessionId,
        turnId: 2,
        granted: null,
        ruleMode: null,
      },
    ]);

    const plain = callerFor(member(workspaceId), { kind: "web" }, randomUUID());
    await createAuthorizationPolicy({
      decisions: createPostgresDecisionLog(db),
    }).authorize({
      subject: plain.subject,
      action: "session.recover",
      resource: { kind: "session", id: null, owner_scope: plain.ownerId },
      request_id: plain.requestId,
    });
    const [other] = await rowsFor(plain.requestId);
    expect(other).toMatchObject({
      accessAxis: null,
      sessionId: null,
      turnId: null,
      granted: null,
      ruleMode: null,
    });
  });

  test("rows past their workspace's retention are deleted, younger ones stay", async () => {
    const kept30 = await workspace({ audit_retention_days: 30 });
    const kept90 = await workspace();
    const log = createPostgresDecisionLog(db);
    const policy = createAuthorizationPolicy({ decisions: log });
    async function refusalIn(workspaceId: string, ageDays: number) {
      const caller = callerFor(
        member(workspaceId),
        { kind: "web" },
        randomUUID(),
      );
      const decision = await policy.authorize({
        subject: caller.subject,
        action: "session.recover",
        resource: { kind: "session", id: null, owner_scope: caller.ownerId },
        request_id: caller.requestId,
      });
      await backdate(decision.decision_id, ageDays);
      return decision.decision_id;
    }
    const old30 = await refusalIn(kept30, 31);
    const young30 = await refusalIn(kept30, 29);
    const old90 = await refusalIn(kept90, 91);
    const young90 = await refusalIn(kept90, 89);

    expect(await expireAuthzDecisions(db, { limit: 100, dryRun: true })).toBe(
      2,
    );
    expect(await expireAuthzDecisions(db, { limit: 100, dryRun: false })).toBe(
      2,
    );
    const left = new Set(
      (await db.select({ id: authzDecisions.id }).from(authzDecisions)).map(
        (row) => row.id,
      ),
    );
    expect(left.has(old30)).toBe(false);
    expect(left.has(old90)).toBe(false);
    expect(left.has(young30)).toBe(true);
    expect(left.has(young90)).toBe(true);
  });

  test("a setting under the floor written around the API still keeps 30 days", async () => {
    const workspaceId = await workspace({ audit_retention_days: 1 });
    const caller = callerFor(
      member(workspaceId),
      { kind: "web" },
      randomUUID(),
    );
    const decision = await createAuthorizationPolicy({
      decisions: createPostgresDecisionLog(db),
    }).authorize({
      subject: caller.subject,
      action: "session.recover",
      resource: { kind: "session", id: null, owner_scope: caller.ownerId },
      request_id: caller.requestId,
    });
    await backdate(decision.decision_id, 10);
    await expireAuthzDecisions(db, { limit: 100, dryRun: false });
    expect(await rowsFor(caller.requestId)).toHaveLength(1);
  });

  test("the pass deletes at most its limit, oldest first", async () => {
    await db.execute(sql`DELETE FROM authz_decisions`);
    const workspaceId = await workspace();
    const policy = createAuthorizationPolicy({
      decisions: createPostgresDecisionLog(db),
    });
    const ids: string[] = [];
    for (const age of [200, 150, 100]) {
      const caller = callerFor(
        member(workspaceId),
        { kind: "web" },
        randomUUID(),
      );
      const decision = await policy.authorize({
        subject: caller.subject,
        action: "session.recover",
        resource: { kind: "session", id: null, owner_scope: caller.ownerId },
        request_id: caller.requestId,
      });
      await backdate(decision.decision_id, age);
      ids.push(decision.decision_id);
    }
    expect(await expireAuthzDecisions(db, { limit: 2, dryRun: false })).toBe(2);
    const left = await db
      .select({ id: authzDecisions.id })
      .from(authzDecisions);
    expect(left.map((row) => row.id)).toEqual(ids.slice(2));
  });

  async function joined(
    workspaceId: string,
    role: string,
    disabled = false,
  ): Promise<string> {
    const userId = randomUUID();
    await db.insert(users).values({
      id: userId,
      email: `${userId}@example.test`,
      passwordHash: "x",
      displayName: role,
    });
    await db.insert(memberships).values({
      workspaceId,
      userId,
      role,
      disabledAt: disabled ? new Date() : null,
    });
    return userId;
  }

  test("only an active admin writes the retention into the workspace settings", async () => {
    const workspaceId = await workspace({ kill_switch: true });
    const store = createPostgresAuditRetention(db);
    const set = (adminUserId: string, days: number, id = workspaceId) =>
      store.setAuditRetentionDays({
        workspaceId: id,
        adminUserId,
        principal: callerFor(
          {
            kind: "user",
            id: adminUserId,
            workspace_id: id,
            role: "admin",
            scopes: [],
          },
          { kind: "web" },
          randomUUID(),
        ),
        days,
      });
    const retentionReceipts = () =>
      db
        .select()
        .from(receipts)
        .where(
          and(
            eq(receipts.ownerId, workspaceId),
            eq(receipts.operation, "set_audit_retention"),
          ),
        )
        .orderBy(receipts.createdAt);
    const owner = await joined(workspaceId, "admin");
    expect(await set(await joined(workspaceId, "member"), 60)).toBe(false);
    expect(await set(await joined(workspaceId, "admin", true), 60)).toBe(false);
    for (const days of [29, 3651, 30.5]) {
      await expect(set(owner, days)).rejects.toThrow();
    }
    // A refused change leaves no receipt.
    expect(await retentionReceipts()).toEqual([]);
    expect(await set(owner, 45)).toBe(true);
    const [row] = await db
      .select({ settings: workspaces.settings })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId));
    expect(row?.settings).toEqual({
      kill_switch: true,
      audit_retention_days: 45,
    });
    const [first, ...rest] = await retentionReceipts();
    expect(rest).toEqual([]);
    expect(first).toMatchObject({
      status: "succeeded",
      targetRef: {
        resource: { kind: "workspace", id: workspaceId },
        workspace_id: workspaceId,
      },
      actor: { actor_user_id: owner },
      result: {
        audit_retention_days_before: null,
        audit_retention_days_after: 45,
      },
    });
    expect(await set(owner, 60)).toBe(true);
    expect((await retentionReceipts()).map((r) => r.result)).toEqual([
      { audit_retention_days_before: null, audit_retention_days_after: 45 },
      { audit_retention_days_before: 45, audit_retention_days_after: 60 },
    ]);
    expect(await set(owner, 45, await workspace())).toBe(false);
  });
});
