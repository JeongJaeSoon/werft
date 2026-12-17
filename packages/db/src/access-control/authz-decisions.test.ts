import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { AuthorizationRequest, Principal } from "@werft-ai/contracts";
import {
  AuthorizationUndecidedError,
  callerFor,
  createAuthorizationPolicy,
  type DecisionEntry,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { findPgError } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { authzDecisions } from "../schema.ts";
import {
  createPostgresDecisionLog,
  DECISION_ROWS_PER_STATEMENT,
} from "./authz-decisions.ts";

/**
 * The decision log on PGlite: what a decision leaves, how decisions made
 * together are written, and what a failed write does to them. Who waits on
 * whom across connections is authz-decisions.integration.test.ts.
 */
describe("the decision log", () => {
  let client: PGlite;
  let db: Database;

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
  });
  afterAll(async () => {
    await client.close();
  });
  afterEach(async () => {
    await client.exec(
      "DROP TRIGGER IF EXISTS write_fault ON authz_decisions; DROP FUNCTION IF EXISTS write_fault(); DROP SEQUENCE IF EXISTS write_fault_calls;",
    );
  });

  const member = (): Principal => ({
    kind: "user",
    id: randomUUID(),
    workspace_id: randomUUID(),
    role: "member",
    scopes: ["sessions:read"],
  });

  /** A member's read of a session: allowed, and no more than that. */
  function read(requestId = randomUUID()): AuthorizationRequest {
    const caller = callerFor(member(), { kind: "api" }, requestId);
    return {
      subject: caller.subject,
      action: "session.read",
      resource: { kind: "session", id: null, owner_scope: caller.ownerId },
      request_id: caller.requestId,
    };
  }

  function entry(requestId = randomUUID()): DecisionEntry {
    return {
      request: read(requestId),
      decision: {
        outcome: "allow",
        reason_code: "ok",
        effective_scopes: ["sessions:read"],
        policy_version: "m17",
        decision_id: randomUUID(),
      },
      ordinary: true,
    };
  }

  const rowsOf = (requestId: string) =>
    db
      .select()
      .from(authzDecisions)
      .where(eq(authzDecisions.requestId, requestId));

  /**
   * Every write of the table's first `failures` statements fails with
   * `sqlstate`. The count is a sequence, which a failed statement does not
   * roll back, so it is also how many statements were sent.
   */
  async function failWrites(sqlstate: string, failures: number) {
    await client.exec(`
      CREATE SEQUENCE write_fault_calls;
      CREATE FUNCTION write_fault() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF nextval('write_fault_calls') <= ${failures} THEN
          RAISE EXCEPTION 'write fault' USING ERRCODE = '${sqlstate}';
        END IF;
        RETURN NULL;
      END $$;
      CREATE TRIGGER write_fault BEFORE INSERT ON authz_decisions
        FOR EACH STATEMENT EXECUTE FUNCTION write_fault();`);
  }

  const statementsSent = async () =>
    Number(
      (
        await client.query<{ n: string }>(
          "SELECT last_value::text AS n FROM write_fault_calls",
        )
      ).rows[0]?.n,
    );

  /**
   * `db` with every decision insert counted (its rows) as it is sent, held
   * while `hold` is pending, and followed by `after` once it has landed.
   */
  function watched(options: { after?: () => void } = {}) {
    const sent: number[] = [];
    let held: Promise<void> = Promise.resolve();
    let release = () => {};
    const through = new Proxy(db, {
      get(target, property, receiver) {
        if (property !== "insert") {
          return Reflect.get(target, property, receiver);
        }
        return (table: typeof authzDecisions) => ({
          values: (rows: (typeof authzDecisions.$inferInsert)[]) => ({
            onConflictDoNothing: (
              config: Parameters<
                ReturnType<
                  ReturnType<Database["insert"]>["values"]
                >["onConflictDoNothing"]
              >[0],
            ) => ({
              // biome-ignore lint/suspicious/noThenProperty: stands in for the query builder, which is awaited.
              then(
                resolve: (value: unknown) => void,
                reject: (error: unknown) => void,
              ) {
                sent.push(rows.length);
                return held
                  .then(() =>
                    target
                      .insert(table)
                      .values(rows)
                      .onConflictDoNothing(config),
                  )
                  .then(() => options.after?.())
                  .then(resolve, reject);
              },
            }),
          }),
        });
      },
    }) as Database;
    return {
      db: through,
      sent,
      hold() {
        held = new Promise<void>((resolve) => {
          release = resolve;
        });
      },
      release: () => release(),
    };
  }

  test("an ordinary allow leaves one row marked as one; a refusal and an allow kept for its own sake are not marked", async () => {
    const policy = createAuthorizationPolicy({
      decisions: createPostgresDecisionLog(db),
    });
    const asked = read();
    const allowed = await policy.authorize(asked);
    expect(allowed.outcome).toBe("allow");
    expect(await rowsOf(asked.request_id)).toMatchObject([
      {
        id: allowed.decision_id,
        action: "session.read",
        outcome: "allow",
        reasonCode: "ok",
        ordinaryAllow: true,
        justification: null,
        surface: { kind: "api" },
      },
    ]);

    const refused = { ...read(), action: "session.recover" as const };
    expect((await policy.authorize(refused)).outcome).toBe("deny");
    expect(await rowsOf(refused.request_id)).toMatchObject([
      { action: "session.recover", outcome: "deny", ordinaryAllow: false },
    ]);

    const kept = entry();
    await createPostgresDecisionLog(db).record({ ...kept, ordinary: false });
    expect(await rowsOf(kept.request.request_id)).toMatchObject([
      { outcome: "allow", ordinaryAllow: false },
    ]);
  });

  test("a row written without the mark, as an older api writes it, reads as no ordinary allow", async () => {
    const requestId = randomUUID();
    await client.query(
      "INSERT INTO authz_decisions (id, owner_id, surface, action, resource_kind, outcome, reason_code, policy_version, request_id) VALUES ($1, 'owner', '{\"kind\":\"api\"}', 'session.read', 'session', 'allow', 'ok', 'm16', $2)",
      [randomUUID(), requestId],
    );
    expect(await rowsOf(requestId)).toMatchObject([{ ordinaryAllow: false }]);
  });

  test("a row holds who asked for what and how it was answered: no path, query, body, address or user agent of the request", async () => {
    const columns = await client.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'authz_decisions' ORDER BY column_name",
    );
    expect(columns.rows.map((row) => row.column_name)).toEqual([
      "access_axis",
      "access_policy_revision",
      "action",
      "actor_user_id",
      "agent_id",
      "agent_release_id",
      "at",
      "granted",
      "id",
      "justification",
      "linked_account_id",
      "linked_account_revision",
      "ordinary_allow",
      "outcome",
      "owner_id",
      "policy_version",
      "principal_id",
      "principal_kind",
      "reason_code",
      "request_id",
      "resource_id",
      "resource_kind",
      "rule_id",
      "rule_mode",
      "rule_position",
      "session_id",
      "surface",
      "team_snapshot",
      "turn_id",
      "via",
      "workspace_id",
    ]);
  });

  test("decisions made while a write is under way are written together by the next statement, and none is granted before its row has landed", async () => {
    const through = watched();
    const log = createPostgresDecisionLog(through.db);
    const requestId = randomUUID();
    const granted: number[] = [];
    through.hold();
    const all = Array.from({ length: 100 }, (_, index) =>
      log.record(entry(requestId)).then(() => granted.push(index)),
    );
    // The first went out alone at once; the other 99 wait for it in memory.
    await Bun.sleep(20);
    expect(through.sent).toEqual([1]);
    expect(granted).toEqual([]);
    expect(await rowsOf(requestId)).toEqual([]);

    through.release();
    await Promise.all(all);
    expect(through.sent).toEqual([1, 99]);
    expect(granted).toHaveLength(100);
    expect(await rowsOf(requestId)).toHaveLength(100);
  });

  test("decisions past what one statement carries go in the next one: none is dropped", async () => {
    const through = watched();
    const log = createPostgresDecisionLog(through.db);
    const requestId = randomUUID();
    through.hold();
    const all = Array.from({ length: DECISION_ROWS_PER_STATEMENT + 2 }, () =>
      log.record(entry(requestId)),
    );
    through.release();
    await Promise.all(all);
    expect(through.sent).toEqual([1, DECISION_ROWS_PER_STATEMENT, 1]);
    expect(await rowsOf(requestId)).toHaveLength(
      DECISION_ROWS_PER_STATEMENT + 2,
    );
  }, 60_000);

  test("a decision made alone is written at once, with no wait for others", async () => {
    const through = watched();
    const log = createPostgresDecisionLog(through.db);
    const first = entry();
    await log.record(first);
    const second = entry();
    await log.record(second);
    expect(through.sent).toEqual([1, 1]);
  });

  // 40001 serialization failure, 40P01 deadlock, 55P03 lock timeout.
  for (const sqlstate of ["40001", "40P01", "55P03"]) {
    test(`a write lost once to a concurrent transaction (${sqlstate}) is sent once more: the request is allowed and has one row`, async () => {
      await failWrites(sqlstate, 1);
      const policy = createAuthorizationPolicy({
        decisions: createPostgresDecisionLog(db),
        storageUnavailable: (error) =>
          findPgError(error, sqlstate) !== undefined,
      });
      const asked = read();
      expect((await policy.authorize(asked)).outcome).toBe("allow");
      expect(await rowsOf(asked.request_id)).toHaveLength(1);
      expect(await statementsSent()).toBe(2);
    });
  }

  test("a write lost twice is not sent a third time: the request is undecided (a 503), not allowed, and no row is left", async () => {
    await failWrites("40001", 2);
    const policy = createAuthorizationPolicy({
      decisions: createPostgresDecisionLog(db),
      storageUnavailable: (error) => findPgError(error, "40001") !== undefined,
    });
    const asked = read();
    await expect(policy.authorize(asked)).rejects.toBeInstanceOf(
      AuthorizationUndecidedError,
    );
    expect(await statementsSent()).toBe(2);
    expect(await rowsOf(asked.request_id)).toEqual([]);
    // The fault is spent: the same request asked again is allowed.
    expect((await policy.authorize(asked)).outcome).toBe("allow");
  });

  // 08006 a lost connection, 53100 a full disk, 42501 a right not held.
  for (const sqlstate of ["08006", "53100", "42501"]) {
    test(`a write that failed for another cause (${sqlstate}) is not sent again, and every decision of its statement fails`, async () => {
      const through = watched();
      const log = createPostgresDecisionLog(through.db);
      const requestId = randomUUID();
      await failWrites(sqlstate, 1);
      through.hold();
      const outcomes = Array.from({ length: 3 }, () =>
        log.record(entry(requestId)).then(
          () => "kept",
          (error: unknown) =>
            findPgError(error, sqlstate) === undefined ? "other" : sqlstate,
        ),
      );
      through.release();
      // The first decision's statement met the fault alone; the two behind
      // it went out together afterwards and landed.
      expect(await Promise.all(outcomes)).toEqual([sqlstate, "kept", "kept"]);
      expect(through.sent).toEqual([1, 2]);
      expect(await statementsSent()).toBe(2);
      expect(await rowsOf(requestId)).toHaveLength(2);
    });
  }

  test("sent once more after a first write that had landed all the same, a decision still has one row", async () => {
    // The statement commits and its answer is lost as a serialization
    // failure would be reported: the second write meets the first's row.
    let answers = 0;
    const through = watched({
      after() {
        answers += 1;
        if (answers === 1) {
          throw Object.assign(new Error("lost"), { code: "40001" });
        }
      },
    });
    const kept = entry();
    await createPostgresDecisionLog(through.db).record(kept);
    expect(through.sent).toEqual([1, 1]);
    expect(await rowsOf(kept.request.request_id)).toHaveLength(1);
  });

  test("a statement refused for one row's own values is written again row by row: that decision alone fails and its neighbours are kept", async () => {
    const through = watched();
    const log = createPostgresDecisionLog(through.db);
    const requestId = randomUUID();
    const refused = entry(requestId);
    through.hold();
    const head = log.record(entry(requestId));
    const outcomes = [
      entry(requestId),
      {
        ...refused,
        // No outcome the table's check knows.
        decision: { ...refused.decision, outcome: "maybe" as "allow" },
      },
      entry(requestId),
    ].map((one) =>
      log.record(one).then(
        () => "kept",
        (error: unknown) =>
          findPgError(error, "23514") === undefined ? "other" : "23514",
      ),
    );
    through.release();
    await head;
    expect(await Promise.all(outcomes)).toEqual(["kept", "23514", "kept"]);
    // The first alone, the three together, then each of the three.
    expect(through.sent).toEqual([1, 3, 1, 1, 1]);
    expect(await rowsOf(requestId)).toHaveLength(3);
  });
});
