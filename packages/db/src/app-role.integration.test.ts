import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { AUDIT_RETENTION_DEFAULT_DAYS } from "@werft-ai/contracts";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client, Pool } from "pg";
import { ensureAppRole } from "./app-role.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import { databaseServerAddresses } from "./sessions/database-server-addresses.ts";
import { expireToolCallAudits } from "./sessions/tool-call-audit.ts";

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
    ["deleting a tool call audit", "DELETE FROM tool_call_audits"],
    [
      "writing the migration journal",
      'INSERT INTO "drizzle"."__drizzle_migrations" (hash, created_at) VALUES (\'x\', 1)',
    ],
  ])("%s is refused it", async (_what, statement) => {
    expect(await refusal(statement)).toBe(INSUFFICIENT_PRIVILEGE);
  });

  test("an audit row past retention is deleted over its own connection, by the function, and a newer one stays", async () => {
    await asApp(first, async (client) => {
      const audit = (ageDays: number) =>
        client
          .query<{ id: string }>(
            "INSERT INTO tool_call_audits (at, owner_id, session_id, turn_id, attempt_id, call_key, phase, tool_name, decision, basis, source, record_version) VALUES (now() - make_interval(days => $1::int), 'owner', gen_random_uuid(), 1, 'att_1', gen_random_uuid()::text, 'decided', 'Bash', 'allow', 'trusted_tool', 'worker_report', 1) RETURNING id",
            [ageDays],
          )
          .then(({ rows }) => rows[0]?.id ?? "");
      const expired = await audit(AUDIT_RETENTION_DEFAULT_DAYS + 1);
      const kept = await audit(AUDIT_RETENTION_DEFAULT_DAYS - 1);
      const db = drizzle(client, { schema }) as unknown as Database;
      expect(
        await expireToolCallAudits(db, { limit: 100, dryRun: false }),
      ).toBe(1);
      const left = await client.query<{ id: string }>(
        "SELECT id FROM tool_call_audits WHERE id = ANY($1::uuid[])",
        [[expired, kept]],
      );
      expect(left.rows).toEqual([{ id: kept }]);
    });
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
