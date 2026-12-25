import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { AUDIT_RETENTION_DEFAULT_DAYS } from "@werft-ai/contracts";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client, Pool } from "pg";
import { ensureAppRole } from "./app-role.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import { auditExportProof } from "./sessions/audit-export-key.ts";
import { databaseServerAddresses } from "./sessions/database-server-addresses.ts";

// A real server reached over TCP as its superuser, as compose's migrate
// reaches it: the role logs in with its password here, which nothing
// in-process checks.
const integration = testDatabaseUrl() ? describe : describe.skip;
const INSUFFICIENT_PRIVILEGE = "42501";
const WRONG_PASSWORD = "28P01";

integration("the role the apps connect as, on a real server", () => {
  let database: TempDatabase;
  let migrating: Pool;
  // Roles are the server's, not the database's: named for this run, dropped
  // after it.
  const role = `app_role_${randomBytes(4).toString("hex")}`;
  const first = randomBytes(12).toString("hex");
  const second = randomBytes(12).toString("hex");
  const third = `third_${randomBytes(4).toString("hex")}`;

  const prepare = async (password: string) => {
    const client = await migrating.connect();
    try {
      await ensureAppRole(client, { role, password });
    } finally {
      client.release();
    }
  };

  const asApp = async <T>(
    password: string,
    run: (client: Client) => Promise<T>,
  ): Promise<T> => {
    const url = new URL(database.url);
    url.username = role;
    url.password = password;
    const client = new Client({ connectionString: url.toString() });
    await client.connect();
    try {
      return await run(client);
    } finally {
      await client.end();
    }
  };

  const refusal = (statement: string) =>
    asApp(first, (client) =>
      client.query(statement).then(
        () => null,
        (error: { code?: string }) => error.code ?? String(error),
      ),
    );

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "app_role" });
    migrating = new Pool({ connectionString: database.url, max: 1 });
    await prepare(first);
  });
  afterAll(async () => {
    await migrating?.end();
    // The role's grants go with the database; only then can it be dropped.
    await database?.drop();
    const admin = new Pool({ connectionString: testDatabaseUrl(), max: 1 });
    try {
      await admin.query(`DROP ROLE IF EXISTS ${role}`);
      await admin.query(`DROP ROLE IF EXISTS ${third}`);
    } finally {
      await admin.end();
    }
  });

  test("it logs in with its password and is no superuser; another password is refused", async () => {
    const who = await asApp(first, (client) =>
      client.query(
        "SELECT session_user::text AS session, current_user::text AS acting, current_setting('is_superuser') AS superuser",
      ),
    );
    expect(who.rows).toEqual([
      { session: role, acting: role, superuser: "off" },
    ]);
    const error = await asApp(`${first}x`, async () => null).catch(
      (thrown: { code?: string }) => thrown,
    );
    expect(error?.code).toBe(WRONG_PASSWORD);
  });

  test("it reads and writes rows, reads the journal, and is told the server's addresses", async () => {
    await asApp(first, async (client) => {
      const instance = "00000000-0000-4000-8000-0000000000a1";
      await client.query(
        "INSERT INTO installation_component_addresses (instance_id, component, addresses) VALUES ($1, 'api', '{192.0.2.1}')",
        [instance],
      );
      await client.query(
        "UPDATE installation_component_addresses SET addresses = '{192.0.2.2}' WHERE instance_id = $1",
        [instance],
      );
      const { rows } = await client.query(
        "DELETE FROM installation_component_addresses WHERE instance_id = $1 RETURNING addresses",
        [instance],
      );
      expect(rows).toEqual([{ addresses: ["192.0.2.2"] }]);
      const journal = await client.query(
        'SELECT count(*)::int AS applied FROM "drizzle"."__drizzle_migrations"',
      );
      expect(journal.rows[0]?.applied).toBeGreaterThan(0);
      const db = drizzle(client, { schema }) as unknown as Database;
      expect(await databaseServerAddresses(db)).toContain("127.0.0.1");
    });
  });

  test.each([
    ["reading a file of the server", "SELECT pg_read_file('/etc/passwd')"],
    ["listing a directory of the server", "SELECT pg_ls_dir('/')"],
    ["importing a file of the server", "SELECT lo_import('/etc/passwd')"],
    ["writing a file of the server", "COPY sessions TO '/tmp/sessions.copy'"],
    ["running a program on the server", "COPY sessions FROM PROGRAM 'id'"],
    [
      "changing the server's settings",
      "ALTER SYSTEM SET log_statement = 'none'",
    ],
    ["making a role", "CREATE ROLE another_app_role"],
    ["making itself a superuser", `ALTER ROLE ${role} SUPERUSER`],
    [
      "becoming the migrating role",
      `SET ROLE "${new URL(testDatabaseUrl() ?? "postgres://postgres@localhost").username}"`,
    ],
    ["making a table", "CREATE TABLE made_by_app (id int)"],
    ["making a schema", "CREATE SCHEMA made_by_app"],
    ["changing a table", "ALTER TABLE sessions ADD COLUMN made_by_app int"],
    ["dropping a table", "DROP TABLE sessions"],
    ["truncating a table", "TRUNCATE sessions CASCADE"],
    ["deleting a receipt", "DELETE FROM receipts"],
    ["deleting an authorization decision", "DELETE FROM authz_decisions"],
    ["deleting the count of a read", "DELETE FROM authz_decision_repeats"],
    ["truncating the counts of reads", "TRUNCATE authz_decision_repeats"],
    ["deleting a tool call audit", "DELETE FROM tool_call_audits"],
    ["deleting a refused egress destination", "DELETE FROM egress_denials"],
    ["deleting an egress access", "DELETE FROM egress_accesses"],
    [
      "moving the audit export past rows from before it started",
      "UPDATE audit_export_backfills SET done_at = now()",
    ],
    ["rewriting what a receipt was for", "UPDATE receipts SET operation = 'x'"],
    ["rewriting who asked for a receipt", "UPDATE receipts SET actor = NULL"],
    ["redating a receipt", "UPDATE receipts SET created_at = now()"],
    [
      "writing the migration journal",
      'INSERT INTO "drizzle"."__drizzle_migrations" (hash, created_at) VALUES (\'x\', 1)',
    ],
  ])("%s is refused it", async (_what, statement) => {
    expect(await refusal(statement)).toBe(INSUFFICIENT_PRIVILEGE);
  });

  test("[보안] without the audit export's key it adds no mark and confirms no bundle, and it cannot read the key from the database", async () => {
    await migrating.query(
      "INSERT INTO werft_private.audit_export_key (value) VALUES ($1)",
      [randomBytes(32).toString("hex")],
    );
    const { rows: held } = await migrating.query<{
      id: string;
      version: string;
    }>(
      "INSERT INTO audit_export_marks (table_name, row_id, version) VALUES ('receipts', gen_random_uuid(), nextval('audit_export_version_seq')) RETURNING row_id::text AS id, version::text AS version",
    );
    const now = new Date().toISOString();
    const bundle = JSON.stringify({
      object_key: `audit-log/${randomUUID()}`,
      version_id: "v1",
      sha256: "sha",
      table: "receipts",
      workspace_id: null,
      first_at: now,
      last_at: now,
      rows: held,
    });
    const forged = auditExportProof(
      randomBytes(32).toString("hex"),
      "confirm",
      bundle,
    );
    expect({
      mark: await refusal(
        "INSERT INTO audit_export_marks (table_name, row_id, version) VALUES ('receipts', gen_random_uuid(), 1)",
      ),
      confirm: await refusal(
        `SELECT audit_export_confirm('${bundle}', '${forged}')`,
      ),
      read: await refusal("SELECT value FROM werft_private.audit_export_key"),
    }).toEqual({
      mark: INSUFFICIENT_PRIVILEGE,
      confirm: "WX001",
      read: INSUFFICIENT_PRIVILEGE,
    });
    const { rows: left } = await migrating.query(
      "SELECT row_id::text AS id, version::text AS version FROM audit_export_marks",
    );
    expect(left).toEqual(held);
  });

  const settle = (db: Database, id: string) =>
    db
      .update(schema.receipts)
      .set({
        status: "failed",
        result: sql`coalesce(${schema.receipts.result}, '{}'::jsonb) || ${JSON.stringify({ failure: "gone" })}::jsonb`,
        error: { code: "BACKEND_UNAVAILABLE", message: "gone" },
        updatedAt: new Date(),
      })
      .where(
        and(eq(schema.receipts.id, id), eq(schema.receipts.status, "accepted")),
      )
      .returning({
        status: schema.receipts.status,
        result: schema.receipts.result,
      });

  test("it settles a receipt it wrote, as the apps do: what became of it, its result, its error and when", async () => {
    await asApp(first, async (client) => {
      const db = drizzle(client, { schema }) as unknown as Database;
      const id = randomUUID();
      await db.insert(schema.receipts).values({
        id,
        ownerId: "owner",
        operation: "session.terminate",
        targetRef: {},
        result: { asked: true },
      });
      expect(await settle(db, id)).toEqual([
        { status: "failed", result: { asked: true, failure: "gone" } },
      ]);
    });
  });

  test("a receipt written before the role existed, as under v0.6.5 whose apps connected as the superuser, is settled after the upgrade and keeps what it was", async () => {
    const id = randomUUID();
    const upgraded = await createTempDatabase({ prefix: "app_role_upgrade" });
    const before = new Pool({ connectionString: upgraded.url, max: 1 });
    try {
      await before.query(
        "INSERT INTO receipts (id, owner_id, operation, target_ref) VALUES ($1, 'owner', 'session.terminate', '{}')",
        [id],
      );
      const client = await before.connect();
      try {
        await ensureAppRole(client, { role, password: first });
      } finally {
        client.release();
      }
      const url = new URL(upgraded.url);
      url.username = role;
      url.password = first;
      const app = new Client({ connectionString: url.toString() });
      await app.connect();
      try {
        const db = drizzle(app, { schema }) as unknown as Database;
        expect(await settle(db, id)).toEqual([
          { status: "failed", result: { failure: "gone" } },
        ]);
        const rewritten = await app
          .query("UPDATE receipts SET operation = 'x' WHERE id = $1", [id])
          .then(
            () => null,
            (error: { code?: string }) => error.code ?? String(error),
          );
        expect(rewritten).toBe(INSUFFICIENT_PRIVILEGE);
      } finally {
        await app.end();
      }
    } finally {
      await before.end();
      await upgraded.drop();
    }
  });

  test("a role an earlier run left with UPDATE on every column of receipts is narrowed by the next run", async () => {
    await migrating.query(`GRANT UPDATE ON receipts TO ${role}`);
    expect(
      await refusal("UPDATE receipts SET operation = operation"),
    ).toBeNull();
    await prepare(first);
    expect(await refusal("UPDATE receipts SET operation = operation")).toBe(
      INSUFFICIENT_PRIVILEGE,
    );
  });

  test("an audit row past retention stays over its own connection: the old retention functions return no row and delete none", async () => {
    await asApp(first, async (client) => {
      const old = AUDIT_RETENTION_DEFAULT_DAYS + 100;
      const decision = await client.query<{ id: string }>(
        "INSERT INTO authz_decisions (id, at, owner_id, surface, action, resource_kind, outcome, reason_code, policy_version, request_id) VALUES (gen_random_uuid(), now() - make_interval(days => $1::int), 'owner', '{\"kind\":\"api\"}', 'session.read', 'session', 'deny', 'role', 'v1', 'req') RETURNING id",
        [old],
      );
      const audit = await client.query<{ id: string }>(
        "INSERT INTO tool_call_audits (at, owner_id, session_id, turn_id, attempt_id, call_key, phase, tool_name, decision, basis, source, record_version) VALUES (now() - make_interval(days => $1::int), 'owner', gen_random_uuid(), 1, 'att_1', gen_random_uuid()::text, 'decided', 'Bash', 'allow', 'trusted_tool', 'worker_report', 1) RETURNING id",
        [old],
      );
      for (const name of ["authz_decisions", "tool_call_audits"]) {
        const returned = await client.query(
          `SELECT id FROM ${name}_expire(100) AS id`,
        );
        expect(returned.rows, name).toEqual([]);
      }
      const left = await client.query<{ id: string }>(
        "SELECT id FROM authz_decisions WHERE id = $1 UNION ALL SELECT id FROM tool_call_audits WHERE id = $2",
        [decision.rows[0]?.id, audit.rows[0]?.id],
      );
      expect(left.rows).toHaveLength(2);
    });
  });

  describe("a right a hand gave that the run's REVOKEs cannot take back", () => {
    // The statement the refusal tells the administrator to run, between its
    // "run" and the "before" that follows.
    const toRun = (error: Error | null) =>
      /have a database administrator run (.*) before the apps connect/.exec(
        error?.message ?? "",
      )?.[1] ?? "";
    const refused = () =>
      prepare(second).then(
        () => null,
        (thrown: Error) => thrown,
      );

    test("with nothing given past the grants, the run goes through", async () => {
      expect(await refused()).toBeNull();
    });

    test.each([
      [
        "a third role's TRUNCATE on the authorization decisions",
        (_database: string) => [
          `CREATE ROLE ${third}`,
          `GRANT TRUNCATE ON public.authz_decisions TO ${third} WITH GRANT OPTION`,
          `SET ROLE ${third}`,
          `GRANT TRUNCATE ON public.authz_decisions TO ${role}`,
          "RESET ROLE",
        ],
        "public.authz_decisions TRUNCATE",
      ],
      [
        "a write to the migration journal",
        (_database: string) => [
          `GRANT INSERT ON drizzle.__drizzle_migrations TO ${role}`,
        ],
        "drizzle.__drizzle_migrations INSERT",
      ],
      [
        "an UPDATE of one column of the migration journal",
        (_database: string) => [
          `GRANT UPDATE (created_at) ON drizzle.__drizzle_migrations TO ${role}`,
        ],
        "drizzle.__drizzle_migrations UPDATE",
      ],
      [
        "CREATE on the database",
        (name: string) => [`GRANT CREATE ON DATABASE "${name}" TO ${role}`],
        "CREATE",
      ],
    ])(
      "%s stops the run, and what it tells the administrator to run lets the next one through",
      async (_what, give, named) => {
        const name = (
          await migrating.query<{ name: string }>(
            "SELECT current_database()::text AS name",
          )
        ).rows[0]?.name;
        await migrating.query(give(name ?? "").join("; "));
        const error = await refused();
        expect(error?.message).toContain(`role ${role} holds more than`);
        expect(error?.message).toContain(named);
        await migrating.query(toRun(error));
        expect(await refused()).toBeNull();
      },
    );
  });

  test("prepared again with another password, the first no longer logs in and the new one does", async () => {
    await prepare(second);
    const error = await asApp(first, async () => null).catch(
      (thrown: { code?: string }) => thrown,
    );
    expect(error?.code).toBe(WRONG_PASSWORD);
    const who = await asApp(second, (client) =>
      client.query("SELECT current_user::text AS acting"),
    );
    expect(who.rows).toEqual([{ acting: role }]);
    // The test above this one in file order ran on the first password.
    await prepare(first);
  });
});
