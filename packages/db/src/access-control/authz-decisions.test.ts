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
import type {
  AuthorizationReason,
  AuthorizationRequest,
  AuthorizationSurface,
  Principal,
} from "@werft-ai/contracts";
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

  /**
   * An ordinary allow by a member no other entry names: of a message sent
   * unless `action` says a read, so a row of its own, in a statement that
   * counts nothing.
   */
  function entry(
    requestId = randomUUID(),
    action: AuthorizationRequest["action"] = "session.submit",
  ): DecisionEntry {
    return {
      request: { ...read(requestId), action },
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
    let counting = 0;
    let held: Promise<void> = Promise.resolve();
    let release = () => {};
    const through = new Proxy(db, {
      get(target, property, receiver) {
        // A statement that counts reads is raw SQL: held like an insert, and
        // counted by itself, as its rows are not to be read off it.
        if (property === "execute") {
          return (query: Parameters<Database["execute"]>[0]) => {
            counting += 1;
            return held.then(() => target.execute(query));
          };
        }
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
      counting: () => counting,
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

  test("an audit read's category and reference are kept, and a category this release does not know is read back as stored", async () => {
    const log = createPostgresDecisionLog(db);
    const asked = entry();
    asked.request.subject = {
      ...asked.request.subject,
      justification: "incident 42",
      justification_category: "security_incident",
      justification_reference: "SEC-42",
    };
    await log.record(asked);
    const [row] = await rowsOf(asked.request.request_id);
    expect([
      row?.justification,
      row?.justificationCategory,
      row?.justificationReference,
    ]).toEqual(["incident 42", "security_incident", "SEC-42"]);

    // A later release's row: no CHECK holds the column to today's list.
    const later = randomUUID();
    await db.insert(authzDecisions).values({
      ...row!,
      id: randomUUID(),
      requestId: later,
      justificationCategory: "added_later",
    });
    expect((await rowsOf(later))[0]?.justificationCategory).toBe("added_later");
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
      "justification_category",
      "justification_reference",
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

  describe("reads, counted by the hour", () => {
    /**
     * One member's ordinary allow of `action` on one session, as often as
     * asked: the same each time but for its decision and its request.
     */
    function asker(action = "session.read") {
      const caller = callerFor(member(), { kind: "api" }, randomUUID());
      const sessionId = randomUUID();
      return (on: { sessionId?: string } = {}): DecisionEntry => ({
        request: {
          subject: caller.subject,
          action: action as AuthorizationRequest["action"],
          resource: {
            kind: "session",
            id: on.sessionId ?? sessionId,
            owner_scope: caller.ownerId,
          },
          request_id: randomUUID(),
        },
        decision: {
          outcome: "allow",
          reason_code: "ok",
          effective_scopes: ["sessions:read"],
          policy_version: "m17",
          decision_id: randomUUID(),
        },
        ordinary: true,
      });
    }

    /**
     * The decision rows of who `asked`, each with the count kept beside it
     * (null where none is), whether that count's hour is the UTC hour of the
     * row's own time, and whether its last time is no earlier than that.
     */
    async function keptWhere(where: string, param: unknown) {
      const { rows } = await client.query<{
        id: string;
        request_id: string;
        count: number | null;
        in_hour: boolean | null;
        last_after: boolean | null;
      }>(
        `SELECT d.id, d.request_id, r.count,
                r.window_start = date_trunc('hour', d.at, 'UTC') AS in_hour,
                r.last_at >= d.at AS last_after
         FROM authz_decisions d
         LEFT JOIN authz_decision_repeats r ON r.decision_id = d.id
         WHERE ${where}`,
        [param],
      );
      return rows.sort((a, b) => (a.id < b.id ? -1 : 1));
    }
    const keptOf = (asked: DecisionEntry) =>
      keptWhere("d.principal_id = $1", asked.request.subject.principal?.id);
    /** The rows of these decisions alone, whoever asked. */
    const keptOfDecisions = (...asked: DecisionEntry[]) =>
      keptWhere(
        "d.id = ANY($1::uuid[])",
        asked.map((one) => one.decision.decision_id),
      );

    /** The columns two decisions' rows differ in, but for the id, the request's and the time. */
    async function columnsApart(a: DecisionEntry, b: DecisionEntry) {
      const { rows } = await client.query<{ differs: string[] }>(
        `SELECT array_agg(k ORDER BY k) AS differs
         FROM authz_decisions x
         JOIN authz_decisions y ON x.id = $1 AND y.id = $2,
         LATERAL jsonb_object_keys(to_jsonb(x) - 'id' - 'request_id' - 'at') k
         WHERE to_jsonb(x) -> k IS DISTINCT FROM to_jsonb(y) -> k`,
        [a.decision.decision_id, b.decision.decision_id],
      );
      return rows[0]?.differs ?? [];
    }

    const counted = (asked: DecisionEntry, count: number) => ({
      id: asked.decision.decision_id,
      request_id: asked.request.request_id,
      count,
      in_hour: true,
      last_after: true,
    });
    const alone = (asked: DecisionEntry) => ({
      id: asked.decision.decision_id,
      request_id: asked.request.request_id,
      count: null,
      in_hour: null,
      last_after: null,
    });
    const byId = <Kept extends { id: string }>(rows: Kept[]) =>
      rows.sort((a, b) => (a.id < b.id ? -1 : 1));

    /**
     * One person's ordinary allow of reading one agent through one API key, as
     * often as asked: the same each time but for its decision and its request,
     * unless `as` names what this one changes.
     */
    function agentReads() {
      const owner = `owner-${randomUUID()}`;
      const workspaceId = randomUUID();
      const person = randomUUID();
      const agentId = randomUUID();
      const keyId = randomUUID();
      return (
        as: {
          action?: AuthorizationRequest["action"];
          keyId?: string;
          surface?: AuthorizationSurface;
        } = {},
      ): DecisionEntry => ({
        request: {
          subject: {
            principal: {
              kind: "api_key",
              id: as.keyId ?? keyId,
              owner_id: owner,
              workspace_id: workspaceId,
              scopes: ["sessions:read"],
            },
            actor_user_id: person,
            linked_account: { id: "linked-1", revision: 1 },
            agent: { agent_id: agentId, release_id: "release-1" },
            surface: as.surface ?? { kind: "api" },
            justification: "an audit",
          },
          action: as.action ?? "agent.read",
          resource: { kind: "agent", id: agentId, owner_scope: owner },
          request_id: randomUUID(),
        },
        decision: {
          outcome: "allow",
          reason_code: "ok",
          effective_scopes: ["sessions:read"],
          policy_version: "m17",
          decision_id: randomUUID(),
        },
        ordinary: true,
      });
    }

    const subjectOf = (
      one: DecisionEntry,
      subject: Partial<DecisionEntry["request"]["subject"]>,
    ): DecisionEntry => ({
      ...one,
      request: {
        ...one.request,
        subject: { ...one.request.subject, ...subject },
      },
    });
    const resourceOf = (
      one: DecisionEntry,
      resource: Partial<DecisionEntry["request"]["resource"]>,
    ): DecisionEntry => ({
      ...one,
      request: {
        ...one.request,
        resource: { ...one.request.resource, ...resource },
      },
    });
    const decisionOf = (
      one: DecisionEntry,
      decision: Partial<DecisionEntry["decision"]>,
    ): DecisionEntry => ({
      ...one,
      decision: { ...one.decision, ...decision },
    });
    /** `one` refused, as a request that reads unless `reads` is false. */
    const refusalOf = (
      one: DecisionEntry,
      reason: AuthorizationReason = "role",
      reads = true,
    ): DecisionEntry => ({
      ...(reads ? subjectOf(one, { read_only: true }) : one),
      decision: { ...one.decision, outcome: "deny", reason_code: reason },
      ordinary: false,
    });
    const principalOf = (one: DecisionEntry, principal: Partial<Principal>) =>
      subjectOf(one, {
        principal: {
          ...one.request.subject.principal,
          ...principal,
        } as Principal,
      });
    const agentOf = (
      one: DecisionEntry,
      agent: { agent_id?: string; release_id?: string },
    ) =>
      subjectOf(one, {
        agent: {
          agent_id: "",
          release_id: "",
          ...one.request.subject.agent,
          ...agent,
        },
      });

    /**
     * What a read can differ in, one per column the decision row holds: the
     * entry it leaves of a read of `agentReads`, whose other columns are the
     * same. A pair where the column can only differ from a value other than the
     * base's: a reason other than "ok" goes with a deny.
     */
    const agentReadChanges: Record<
      string,
      [
        from: (one: DecisionEntry) => DecisionEntry,
        to: (one: DecisionEntry) => DecisionEntry,
      ]
    > = {
      owner_id: [
        (one) => one,
        (one) => resourceOf(one, { owner_scope: `owner-${randomUUID()}` }),
      ],
      workspace_id: [
        (one) => one,
        (one) => principalOf(one, { workspace_id: randomUUID() }),
      ],
      principal_kind: [
        (one) => one,
        (one) => principalOf(one, { kind: "user", role: "member" }),
      ],
      principal_id: [
        (one) => one,
        (one) => principalOf(one, { id: randomUUID() }),
      ],
      actor_user_id: [
        (one) => one,
        (one) => subjectOf(one, { actor_user_id: randomUUID() }),
      ],
      agent_id: [
        (one) => one,
        (one) => agentOf(one, { agent_id: randomUUID() }),
      ],
      agent_release_id: [
        (one) => one,
        (one) => agentOf(one, { release_id: "release-2" }),
      ],
      linked_account_id: [
        (one) => one,
        (one) =>
          subjectOf(one, { linked_account: { id: "linked-2", revision: 1 } }),
      ],
      linked_account_revision: [
        (one) => one,
        (one) =>
          subjectOf(one, { linked_account: { id: "linked-1", revision: 2 } }),
      ],
      surface: [
        (one) => one,
        (one) => subjectOf(one, { surface: { kind: "web" } }),
      ],
      action: [
        (one) => one,
        (one) => ({
          ...one,
          request: { ...one.request, action: "agent.settings_read" },
        }),
      ],
      resource_kind: [
        (one) => one,
        (one) => resourceOf(one, { kind: "agent_release" }),
      ],
      resource_id: [
        (one) => one,
        (one) => resourceOf(one, { id: randomUUID() }),
      ],
      outcome: [(one) => one, (one) => decisionOf(one, { outcome: "redact" })],
      reason_code: [
        (one) => refusalOf(one),
        (one) => refusalOf(one, "agent_private"),
      ],
      justification: [
        (one) => one,
        (one) => subjectOf(one, { justification: "another audit" }),
      ],
      justification_category: [
        (one) => subjectOf(one, { justification_category: "other" }),
        (one) => subjectOf(one, { justification_category: "legal_request" }),
      ],
      justification_reference: [
        (one) => subjectOf(one, { justification_reference: "SEC-1" }),
        (one) => subjectOf(one, { justification_reference: "SEC-2" }),
      ],
      policy_version: [
        (one) => one,
        (one) => decisionOf(one, { policy_version: "m18" }),
      ],
    };

    test("a read that comes again within the hour is counted on the hour's one row, its first request's, with how often and when last", async () => {
      const log = createPostgresDecisionLog(db);
      const ask = asker();
      const first = ask();
      await log.record(first);
      expect(await keptOf(first)).toEqual([counted(first, 1)]);
      await log.record(ask());
      await log.record(ask());
      expect(await keptOf(first)).toEqual([counted(first, 3)]);
    });

    test("the policy's allowed reads are counted so: two requests of one member for one read are one row that says two", async () => {
      const policy = createAuthorizationPolicy({
        decisions: createPostgresDecisionLog(db),
      });
      const principal = member();
      const asked = () => {
        const caller = callerFor(principal, { kind: "api" }, randomUUID());
        return {
          subject: caller.subject,
          action: "session.read" as const,
          resource: {
            kind: "session" as const,
            id: null,
            owner_scope: caller.ownerId,
          },
          request_id: caller.requestId,
        };
      };
      const first = asked();
      const allowed = await policy.authorize(first);
      expect((await policy.authorize(asked())).outcome).toBe("allow");
      const { rows } = await client.query(
        "SELECT d.id, d.request_id, d.ordinary_allow, r.count FROM authz_decisions d LEFT JOIN authz_decision_repeats r ON r.decision_id = d.id WHERE d.principal_id = $1",
        [principal.id],
      );
      expect(rows).toEqual([
        {
          id: allowed.decision_id,
          request_id: first.request_id,
          ordinary_allow: true,
          count: 2,
        },
      ]);
    });

    test("a read in the next hour is a row of its own: the hour is the clock's, in UTC whatever zone the session reads times in", async () => {
      const log = createPostgresDecisionLog(db);
      const ask = asker();
      const first = ask();
      // Half an hour off UTC: an hour cut in this zone begins at :30 there.
      await client.exec("SET TimeZone = 'Asia/Kolkata'");
      try {
        await log.record(first);
        expect(await keptOf(first)).toEqual([counted(first, 1)]);
        // An hour passes: both rows moved an hour back, as their owner alone
        // can with the triggers off.
        await client.exec(
          "ALTER TABLE authz_decisions DISABLE TRIGGER authz_decisions_append_only; ALTER TABLE authz_decision_repeats DISABLE TRIGGER authz_decision_repeats_count_up",
        );
        await client.query(
          "UPDATE authz_decisions SET at = at - interval '1 hour' WHERE id = $1",
          [first.decision.decision_id],
        );
        await client.query(
          "UPDATE authz_decision_repeats SET window_start = window_start - interval '1 hour', last_at = last_at - interval '1 hour' WHERE decision_id = $1",
          [first.decision.decision_id],
        );
        await client.exec(
          "ALTER TABLE authz_decisions ENABLE TRIGGER authz_decisions_append_only; ALTER TABLE authz_decision_repeats ENABLE TRIGGER authz_decision_repeats_count_up",
        );
        const second = ask();
        await log.record(second);
        await log.record(ask());
        expect(await keptOf(first)).toEqual(
          byId([counted(first, 1), counted(second, 2)]),
        );
      } finally {
        await client.exec("RESET TimeZone");
      }
    });

    test("an ordinary allow of a change is a row each time, and so is one of an action the rules do not know", async () => {
      const log = createPostgresDecisionLog(db);
      for (const action of [
        "session.submit",
        "session.control",
        "session.recover",
        "session.rename",
        "session.peek",
      ]) {
        const ask = asker(action);
        const [first, second, third] = [ask(), ask(), ask()];
        await log.record(first);
        // Made at once, the two share a statement and are still two rows.
        await Promise.all([log.record(second), log.record(third)]);
        expect(await keptOf(first), action).toEqual(
          byId([alone(first), alone(second), alone(third)]),
        );
      }
    });

    test("the same settings screen opened again is counted on one row; a change under the same permission is a row of its own", async () => {
      const log = createPostgresDecisionLog(db);
      const ask = asker("workspace.manage");
      const opened = (): DecisionEntry => {
        const one = ask();
        return {
          ...one,
          request: {
            ...one.request,
            subject: { ...one.request.subject, read_only: true },
          },
        };
      };
      const [first, again] = [opened(), opened()];
      const changed = { ...ask(), ordinary: false };
      for (const one of [first, again, changed]) await log.record(one);
      expect(await keptOf(first)).toEqual(
        byId([counted(first, 2), alone(changed)]),
      );
    });

    test("a refused read asked again within the hour is counted on the hour's one row; another reason, action or target is a row of its own", async () => {
      const log = createPostgresDecisionLog(db);
      const ask = asker();
      const first = refusalOf(ask());
      for (const one of [first, refusalOf(ask()), refusalOf(ask())]) {
        await log.record(one);
      }
      const reason = refusalOf(ask(), "agent_private");
      const elsewhere = refusalOf(ask({ sessionId: randomUUID() }));
      const settings = refusalOf(ask());
      settings.request = { ...settings.request, action: "workspace.manage" };
      const allowed = ask();
      for (const one of [reason, elsewhere, settings, allowed]) {
        await log.record(one);
      }
      expect(await keptOf(first)).toEqual(
        byId([
          counted(first, 3),
          counted(reason, 1),
          counted(elsewhere, 1),
          counted(settings, 1),
          counted(allowed, 1),
        ]),
      );
    });

    test("one person's refused reads through two keys and a sign-in are three rows, each with its own count", async () => {
      const log = createPostgresDecisionLog(db);
      const ask = agentReads();
      const otherKey = randomUUID();
      const byKey = () => refusalOf(ask());
      const byOtherKey = () => refusalOf(ask({ keyId: otherKey }));
      const signedIn = () =>
        refusalOf(
          principalOf(ask({ surface: { kind: "web" } }), {
            kind: "user",
            id: "the-person",
            role: "member",
          }),
        );
      const firsts = [byKey(), byOtherKey(), signedIn()];
      for (const one of [...firsts, byKey(), byOtherKey(), signedIn()]) {
        await log.record(one);
      }
      expect(await keptOfDecisions(...firsts)).toEqual(
        byId(firsts.map((first) => counted(first, 2))),
      );
    });

    test("a refused request that may have changed something, and an allowed read kept for its own sake, is a row each time", async () => {
      const log = createPostgresDecisionLog(db);
      const ask = asker();
      const entries = [
        refusalOf(ask(), "role", false),
        refusalOf(ask(), "role", false),
        { ...ask(), ordinary: false },
        { ...ask(), ordinary: false },
      ];
      for (const one of entries) await log.record(one);
      expect(await keptOf(ask())).toEqual(byId(entries.map(alone)));
    });

    test("a poll the policy refuses is one row that says how often; the same person's refused changes are a row each", async () => {
      const policy = createAuthorizationPolicy({
        decisions: createPostgresDecisionLog(db),
      });
      const principal = { ...member(), scopes: [] };
      const ask = (
        action: "session.read" | "session.submit",
        reads: boolean,
      ) => {
        const caller = callerFor(principal, { kind: "api" }, randomUUID());
        return policy.authorize({
          subject: {
            ...caller.subject,
            ...(reads ? { read_only: true as const } : {}),
          },
          action,
          resource: { kind: "session", id: null, owner_scope: caller.ownerId },
          request_id: caller.requestId,
        });
      };
      for (let poll = 0; poll < 3; poll += 1) {
        expect((await ask("session.read", true)).outcome).toBe("deny");
      }
      for (let sent = 0; sent < 2; sent += 1) {
        expect((await ask("session.submit", false)).outcome).toBe("deny");
      }
      const { rows } = await client.query(
        "SELECT d.action, d.outcome, r.count FROM authz_decisions d LEFT JOIN authz_decision_repeats r ON r.decision_id = d.id WHERE d.principal_id = $1 ORDER BY d.action",
        [principal.id],
      );
      expect(rows).toEqual([
        { action: "session.read", outcome: "deny", count: 3 },
        { action: "session.submit", outcome: "deny", count: null },
        { action: "session.submit", outcome: "deny", count: null },
      ]);
    });

    test("another member's read, and the same member's read of another session, are rows of their own", async () => {
      const log = createPostgresDecisionLog(db);
      const ask = asker();
      const another = asker();
      const mine = ask();
      const elsewhere = ask({ sessionId: randomUUID() });
      const theirs = another();
      for (const one of [mine, theirs, elsewhere, ask(), another()]) {
        await log.record(one);
      }
      expect(await keptOf(mine)).toEqual(
        byId([counted(mine, 2), counted(elsewhere, 1)]),
      );
      expect(await keptOf(theirs)).toEqual([counted(theirs, 2)]);

      // The same person, on the same agent: another action, another key, and
      // another surface are each a row of their own.
      const reads = agentReads();
      const first = reads();
      const settings = reads({ action: "agent.settings_read" });
      const otherKey = reads({ keyId: randomUUID() });
      const onWeb = reads({ surface: { kind: "web" } });
      for (const one of [first, settings, otherKey, onWeb, reads()]) {
        await log.record(one);
      }
      expect(await keptOfDecisions(first, settings, otherKey, onWeb)).toEqual(
        byId([
          counted(first, 2),
          counted(settings, 1),
          counted(otherKey, 1),
          counted(onWeb, 1),
        ]),
      );
    });

    test("a read that differs from another in any one column the row holds is a row of its own, and the columns tried are all it holds", async () => {
      const log = createPostgresDecisionLog(db);
      const tried = new Set<string>();
      for (const [column, [from, to]] of Object.entries(agentReadChanges)) {
        // Each column's pair is of a reader of its own, else the next pair's first read counts on this pair's.
        const reads = agentReads();
        const first = from(reads());
        const second = to(reads());
        await log.record(first);
        await log.record(second);
        expect(await keptOfDecisions(first, second), column).toEqual(
          byId([counted(first, 1), counted(second, 1)]),
        );
        expect(await columnsApart(first, second), column).toEqual([column]);
        tried.add(column);
      }
      const { rows } = await client.query<{ column_name: string }>(
        "SELECT column_name FROM information_schema.columns WHERE table_name = 'authz_decisions'",
      );
      // What no read of an agent carries is left to the other actions' rows.
      const unread = new Set([
        "id",
        "at",
        "request_id",
        "ordinary_allow",
        "access_axis",
        "session_id",
        "turn_id",
        "via",
        "granted",
        "rule_mode",
        "access_policy_revision",
        "rule_id",
        "rule_position",
        "team_snapshot",
      ]);
      expect(
        rows
          .map((r) => r.column_name)
          .filter((c) => !unread.has(c))
          .sort(),
      ).toEqual([...tried].sort());
    });

    test("reads made while a write is under way are counted by the one statement after it, which carries that moment's other decisions too", async () => {
      const through = watched();
      const log = createPostgresDecisionLog(through.db);
      const ask = asker();
      const another = asker();
      const [first, theirs, sent] = [ask(), another(), entry()];
      through.hold();
      const all = [
        log.record(first),
        ...Array.from({ length: 5 }, () => log.record(ask())),
        log.record(theirs),
        log.record(sent),
      ];
      // The first went out alone; the other seven wait for it in memory.
      await Bun.sleep(20);
      expect(through.counting()).toBe(1);
      expect(await keptOf(first)).toEqual([]);

      through.release();
      await Promise.all(all);
      expect([through.counting(), through.sent]).toEqual([2, []]);
      expect(await keptOf(first)).toEqual([counted(first, 6)]);
      expect(await keptOf(theirs)).toEqual([counted(theirs, 1)]);
      expect(await rowsOf(sent.request.request_id)).toHaveLength(1);
    });

    test("a counting statement lost once is sent once more and counts once; lost twice it counts nothing, and the read asked again is the hour's first", async () => {
      const log = createPostgresDecisionLog(db);
      const ask = asker();
      const first = ask();
      await failWrites("40001", 1);
      await log.record(first);
      expect(await statementsSent()).toBe(2);
      expect(await keptOf(first)).toEqual([counted(first, 1)]);

      await client.exec(
        "DROP TRIGGER write_fault ON authz_decisions; DROP FUNCTION write_fault(); DROP SEQUENCE write_fault_calls;",
      );
      const lost = asker();
      const twice = lost();
      await failWrites("40001", 2);
      await expect(log.record(twice)).rejects.toBeDefined();
      expect(await statementsSent()).toBe(2);
      expect(await keptOf(twice)).toEqual([]);
      expect(
        (
          await client.query(
            "SELECT 1 FROM authz_decision_repeats WHERE decision_id = $1",
            [twice.decision.decision_id],
          )
        ).rows,
      ).toEqual([]);
      const again = lost();
      await log.record(again);
      expect(await keptOf(again)).toEqual([counted(again, 1)]);
    });

    test("a counting statement refused for one row's own values is written again decision by decision: the reads are counted, and that decision alone fails", async () => {
      const through = watched();
      const log = createPostgresDecisionLog(through.db);
      const ask = asker();
      const [first, second, refused] = [ask(), ask(), entry()];
      through.hold();
      const head = log.record(entry());
      const outcomes = [
        first,
        {
          ...refused,
          // No outcome the table's check knows.
          decision: { ...refused.decision, outcome: "maybe" as "allow" },
        },
        second,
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
      // The three together, then the two reads each; the other went alone.
      expect([through.counting(), through.sent]).toEqual([3, [1, 1]]);
      expect(await keptOf(first)).toEqual([counted(first, 2)]);
      expect(await rowsOf(refused.request.request_id)).toEqual([]);
    });

    test("a count only goes up: an update that lowers or keeps it, moves its last time back or changes what it counts is refused, and the decision row beside it takes no update at all", async () => {
      const log = createPostgresDecisionLog(db);
      const ask = asker();
      const first = ask();
      await log.record(first);
      await log.record(ask());
      const id = first.decision.decision_id;
      const refusal = (table: string, key: string, set: string) =>
        client.query(`UPDATE ${table} SET ${set} WHERE ${key} = $1`, [id]).then(
          () => null,
          (error: Error) => error.message,
        );
      for (const set of [
        "count = count - 1",
        "count = count",
        "last_at = last_at + interval '1 second'",
        "count = count + 1, last_at = last_at - interval '1 microsecond'",
        "count = count + 1, decision_id = gen_random_uuid()",
        "count = count + 1, read_key = '\\x00'",
        "count = count + 1, window_start = window_start - interval '1 hour'",
      ]) {
        expect(
          await refusal("authz_decision_repeats", "decision_id", set),
          set,
        ).toBe("authz_decision_repeats only counts up");
      }
      expect(await keptOf(first)).toEqual([counted(first, 2)]);
      expect(
        await refusal(
          "authz_decision_repeats",
          "decision_id",
          "count = count + 1, last_at = last_at + interval '1 second'",
        ),
      ).toBeNull();
      expect(await keptOf(first)).toEqual([counted(first, 3)]);
      expect(await refusal("authz_decisions", "id", "at = now()")).toBe(
        "authz_decisions is append-only",
      );
    });
  });
});
