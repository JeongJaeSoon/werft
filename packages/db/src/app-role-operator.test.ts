import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  APP_ROLE,
  AppRoleError,
  appPassword,
  ensureAppRole,
} from "./app-role.ts";

// The chart's migrating role, as the Kubernetes page has it made: it owns the
// tables and may make no role. The operator makes werft_app.
const MIGRATOR = "chart_migrator";
const fresh = () => crypto.randomUUID().replaceAll("-", "");

beforeAll(async () => {
  await (await migratedPGlite()).close();
}, 60_000);

let open: PGlite[] = [];
afterEach(async () => {
  await Promise.all(open.map((db) => db.close()));
  open = [];
});

/** A database whose schema MIGRATOR owns, with werft_app made as `made` says (null: not made). */
const owned = async (made: string | null) => {
  const db = await migratedPGlite();
  open.push(db);
  await db.query(`CREATE ROLE ${MIGRATOR} LOGIN NOSUPERUSER NOCREATEROLE`);
  await db.exec(`DO $$ DECLARE s text; BEGIN
    FOR s IN
      SELECT format('ALTER TABLE %I.%I OWNER TO ${MIGRATOR}', schemaname, tablename) FROM pg_tables WHERE schemaname IN ('public', 'drizzle')
      UNION ALL SELECT format('ALTER VIEW %I.%I OWNER TO ${MIGRATOR}', schemaname, viewname) FROM pg_views WHERE schemaname = 'public'
      UNION ALL SELECT format('ALTER SEQUENCE %I.%I OWNER TO ${MIGRATOR}', s.schemaname, s.sequencename) FROM pg_sequences s
        WHERE s.schemaname IN ('public', 'drizzle') AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.objid = format('%I.%I', s.schemaname, s.sequencename)::regclass AND d.deptype IN ('a', 'i'))
      UNION ALL SELECT format('ALTER FUNCTION %s OWNER TO ${MIGRATOR}', p.oid::regprocedure) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public'
    LOOP EXECUTE s; END LOOP;
  END $$`);
  await db.exec(
    `ALTER SCHEMA public OWNER TO ${MIGRATOR}; ALTER SCHEMA drizzle OWNER TO ${MIGRATOR}`,
  );
  if (made !== null) await db.query(`CREATE ROLE ${APP_ROLE} ${made}`);
  await db.query(`SET ROLE ${MIGRATOR}`);
  return db;
};

const run = (db: PGlite) =>
  ensureAppRole(db, { role: APP_ROLE, password: fresh() }).then(
    () => null,
    (thrown: unknown) => thrown as Error,
  );

const row = async (db: PGlite, text: string, values: unknown[] = []) =>
  (await db.query<Record<string, unknown>>(text, values)).rows[0] ?? {};

/** What werft_app may do to an audit table and an ordinary one. */
const rights = (db: PGlite) =>
  row(
    db,
    `SELECT has_table_privilege($1, 'public.authz_decisions', 'DELETE') AS audit_delete,
       has_table_privilege($1, 'public.sessions', 'DELETE') AS rows_delete,
       has_table_privilege($1, 'public.sessions', 'INSERT') AS rows_insert`,
    [APP_ROLE],
  );

/** The public tables whose grants name werft_app: a superuser passes every privilege check without one. */
const granted = async (db: PGlite) =>
  (
    await row(
      db,
      "SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace, aclexplode(c.relacl) a WHERE n.nspname = 'public' AND a.grantee = $1::regrole",
      [APP_ROLE],
    )
  ).n;

describe("a migrating role that is no superuser (the chart's)", () => {
  test("makes no role: a missing werft_app is refused, named, with where to make it", async () => {
    const db = await owned(null);
    const error = await run(db);
    expect(error).toBeInstanceOf(AppRoleError);
    expect(error?.message).toContain(`role ${APP_ROLE} does not exist`);
    expect(error?.message).toContain("self-hosting/kubernetes");
    expect(
      await row(
        db,
        "SELECT count(*)::int AS n FROM pg_roles WHERE rolname = $1",
        [APP_ROLE],
      ),
    ).toEqual({ n: 0 });
  });

  test("grants the rows alone to the role the operator made, and leaves its password and attributes as made", async () => {
    const db = await owned("LOGIN CONNECTION LIMIT 40");
    const before = await row(
      db,
      "SELECT rolcanlogin, rolconnlimit FROM pg_roles WHERE rolname = $1",
      [APP_ROLE],
    );
    expect(await rights(db)).toEqual({
      audit_delete: false,
      rows_delete: false,
      rows_insert: false,
    });
    expect(await run(db)).toBeNull();
    expect(await granted(db)).toBeGreaterThan(0);
    expect(await rights(db)).toEqual({
      audit_delete: false,
      rows_delete: true,
      rows_insert: true,
    });
    expect(
      await row(
        db,
        "SELECT rolcanlogin, rolconnlimit FROM pg_roles WHERE rolname = $1",
        [APP_ROLE],
      ),
    ).toEqual(before);
  });

  test.each([
    "SUPERUSER",
    "CREATEROLE",
    "CREATEDB",
    "REPLICATION",
    "BYPASSRLS",
  ])(
    "a werft_app holding %s is refused, named, and granted nothing",
    async (attribute) => {
      const db = await owned(`LOGIN ${attribute}`);
      const error = await run(db);
      expect(error).toBeInstanceOf(AppRoleError);
      expect(error?.message).toContain(`holds ${attribute};`);
      expect(error?.message).toContain(`NO${attribute}`);
      expect(await granted(db)).toBe(0);
      expect(await row(db, "SELECT 1 AS alive")).toEqual({ alive: 1 });
    },
  );

  test.each([
    ["for every database", false],
    ["for this database", true],
  ])(
    "a setting werft_app stored %s is refused by its name, never its value",
    async (_where, inThisOne) => {
      const value = fresh();
      const db = await owned("LOGIN");
      await db.query("RESET ROLE");
      const database = inThisOne
        ? `IN DATABASE "${(await row(db, "SELECT current_database()::text AS name")).name}"`
        : "";
      await db.query(
        `ALTER ROLE ${APP_ROLE} ${database} SET application_name = '${value}'`,
      );
      await db.query(`SET ROLE ${MIGRATOR}`);
      const error = await run(db);
      expect(error).toBeInstanceOf(AppRoleError);
      expect(error?.message).toContain("stores settings (application_name)");
      expect(error?.message).toContain(`ALTER ROLE ${APP_ROLE} RESET ALL`);
      expect(error?.message).not.toContain(value);
      expect(await granted(db)).toBe(0);
    },
  );
});

describe("the password of the role, as the file's run reads it", () => {
  const url = (user: string, password: string) =>
    `postgresql://${user}:${password}@db.internal:5432/sessions`;

  test("the chart's APP_DATABASE_URL gives it, and wins over Compose's", () => {
    const password = fresh();
    expect(
      appPassword({
        APP_DATABASE_URL: url(APP_ROLE, password),
        POSTGRES_APP_PASSWORD: fresh(),
      }),
    ).toBe(password);
  });

  test("Compose's POSTGRES_APP_PASSWORD gives it where there is no URL", () => {
    const password = fresh();
    expect(appPassword({ POSTGRES_APP_PASSWORD: password })).toBe(password);
  });

  test.each([
    ["neither is set", {}, "APP_DATABASE_URL is required"],
    ["the URL is no URL", { APP_DATABASE_URL: "werft_app" }, "is not a URL"],
    [
      "the URL names another role",
      { APP_DATABASE_URL: url("postgres", fresh()) },
      `must connect as ${APP_ROLE}`,
    ],
    [
      "the URL carries no password",
      { APP_DATABASE_URL: `postgresql://${APP_ROLE}@db.internal/sessions` },
      "carries no password",
    ],
  ])("%s: refused, the value unprinted", (_what, environment, message) => {
    let error: unknown;
    try {
      appPassword(environment);
    } catch (thrown) {
      error = thrown;
    }
    expect(error).toBeInstanceOf(AppRoleError);
    expect((error as Error).message).toContain(message);
    for (const value of Object.values(environment))
      expect((error as Error).message).not.toContain(value);
  });

  test("with neither, the message says what to add and where the docs say how", () => {
    expect(() => appPassword({})).toThrow(
      "add it to the chart's Secret, the URL the apps connect with as role werft_app (the Kubernetes upgrade page of the docs site, self-hosting/upgrade-kubernetes)",
    );
  });
});
