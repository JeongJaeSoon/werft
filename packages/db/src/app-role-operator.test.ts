import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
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
      // The database the setting is stored for is named; none where it is stored for every one.
      if (inThisOne)
        expect(error?.message).toContain(
          `ALTER ROLE ${APP_ROLE} ${database} RESET ALL`,
        );
      else expect(error?.message).not.toContain("IN DATABASE");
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

/** What werft_app may do past reading and writing rows. */
const beyondRows = (db: PGlite) =>
  row(
    db,
    `SELECT has_table_privilege($1, 'public.authz_decisions', 'TRUNCATE') AS audit_truncate,
       has_table_privilege($1, 'public.authz_decisions', 'TRIGGER') AS audit_trigger,
       has_table_privilege($1, 'public.receipts', 'TRUNCATE') AS receipt_truncate,
       has_schema_privilege($1, 'public', 'CREATE') AS makes_objects`,
    [APP_ROLE],
  );

describe("what werft_app was given before the run", () => {
  const superuser = async () => {
    const db = await migratedPGlite();
    open.push(db);
    await db.query(`CREATE ROLE ${APP_ROLE} LOGIN`);
    return db;
  };

  test.each([
    ["the chart's migrating role", () => owned("LOGIN")],
    ["a superuser (Compose's)", superuser],
  ])("past the rows is taken back, run by %s", async (_who, made) => {
    const db = await made();
    await db.exec(
      `GRANT ALL ON ALL TABLES IN SCHEMA public TO ${APP_ROLE}; GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO ${APP_ROLE}; GRANT CREATE ON SCHEMA public TO ${APP_ROLE}`,
    );
    // The control: as given, it holds all of it.
    expect(await beyondRows(db)).toEqual({
      audit_truncate: true,
      audit_trigger: true,
      receipt_truncate: true,
      makes_objects: true,
    });
    expect(await run(db)).toBeNull();
    expect(await beyondRows(db)).toEqual({
      audit_truncate: false,
      audit_trigger: false,
      receipt_truncate: false,
      makes_objects: false,
    });
    expect(await rights(db)).toEqual({
      audit_delete: false,
      rows_delete: true,
      rows_insert: true,
    });
  });

  test("a run that fails after taking the rights back gives them back: the apps never hold the tables without them", async () => {
    const db = await superuser();
    expect(await run(db)).toBeNull();
    await db.query("DROP SCHEMA drizzle CASCADE");
    expect(await run(db)).toBeInstanceOf(Error);
    expect(await rights(db)).toEqual({
      audit_delete: false,
      rows_delete: true,
      rows_insert: true,
    });
  });
});

describe("what a hand gave werft_app that the run's REVOKEs cannot take back", () => {
  const THIRD = "third_grantor";

  /** Run `statements` as the superuser, then as the migrating role again. */
  const asAdmin = async (db: PGlite, statements: string) => {
    await db.query("RESET ROLE");
    await db.exec(statements);
    await db.query(`SET ROLE ${MIGRATOR}`);
  };

  test.each([
    [
      "a third role's TRUNCATE on the authorization decisions",
      `CREATE ROLE ${THIRD}; GRANT TRUNCATE ON public.authz_decisions TO ${THIRD} WITH GRANT OPTION`,
      `SET ROLE ${THIRD}; GRANT TRUNCATE ON public.authz_decisions TO ${APP_ROLE}`,
      "public.authz_decisions TRUNCATE",
      `SET ROLE "${THIRD}"; REVOKE TRUNCATE ON "public"."authz_decisions" FROM ${APP_ROLE}; RESET ROLE`,
    ],
    [
      "a third role's DELETE on the receipts",
      `CREATE ROLE ${THIRD}; GRANT DELETE ON public.receipts TO ${THIRD} WITH GRANT OPTION`,
      `SET ROLE ${THIRD}; GRANT DELETE ON public.receipts TO ${APP_ROLE}`,
      "public.receipts DELETE",
      `SET ROLE "${THIRD}"; REVOKE DELETE ON "public"."receipts" FROM ${APP_ROLE}; RESET ROLE`,
    ],
    [
      "a third role's TRIGGER on a table of rows",
      `CREATE ROLE ${THIRD}; GRANT TRIGGER ON public.sessions TO ${THIRD} WITH GRANT OPTION`,
      `SET ROLE ${THIRD}; GRANT TRIGGER ON public.sessions TO ${APP_ROLE}`,
      "public.sessions TRIGGER",
      `SET ROLE "${THIRD}"; REVOKE TRIGGER ON "public"."sessions" FROM ${APP_ROLE}; RESET ROLE`,
    ],
    [
      "a third role's REFERENCES on a table of rows",
      `CREATE ROLE ${THIRD}; GRANT REFERENCES ON public.sessions TO ${THIRD} WITH GRANT OPTION`,
      `SET ROLE ${THIRD}; GRANT REFERENCES ON public.sessions TO ${APP_ROLE}`,
      "public.sessions REFERENCES",
      `SET ROLE "${THIRD}"; REVOKE REFERENCES ON "public"."sessions" FROM ${APP_ROLE}; RESET ROLE`,
    ],
    [
      "a third role's REFERENCES on one column of the receipts",
      `CREATE ROLE ${THIRD}; GRANT REFERENCES (id) ON public.receipts TO ${THIRD} WITH GRANT OPTION`,
      `SET ROLE ${THIRD}; GRANT REFERENCES (id) ON public.receipts TO ${APP_ROLE}`,
      "public.receipts REFERENCES",
      `SET ROLE "${THIRD}"; REVOKE REFERENCES ("id") ON "public"."receipts" FROM ${APP_ROLE}; RESET ROLE`,
    ],
    [
      "a write to the migration journal",
      "",
      `GRANT INSERT ON drizzle.__drizzle_migrations TO ${APP_ROLE}`,
      "drizzle.__drizzle_migrations INSERT",
      `REVOKE INSERT ON "drizzle"."__drizzle_migrations" FROM ${APP_ROLE}`,
    ],
    [
      "an UPDATE of one column of the migration journal",
      "",
      `GRANT UPDATE (created_at) ON drizzle.__drizzle_migrations TO ${APP_ROLE}`,
      "drizzle.__drizzle_migrations UPDATE",
      `REVOKE UPDATE ON "drizzle"."__drizzle_migrations" FROM ${APP_ROLE}`,
    ],
    [
      "a third role's UPDATE of one column of the migration journal",
      `CREATE ROLE ${THIRD}; GRANT USAGE ON SCHEMA drizzle TO ${THIRD}; GRANT UPDATE (created_at) ON drizzle.__drizzle_migrations TO ${THIRD} WITH GRANT OPTION`,
      `SET ROLE ${THIRD}; GRANT UPDATE (created_at) ON drizzle.__drizzle_migrations TO ${APP_ROLE}`,
      "drizzle.__drizzle_migrations UPDATE",
      `SET ROLE "${THIRD}"; REVOKE UPDATE ("created_at") ON "drizzle"."__drizzle_migrations" FROM ${APP_ROLE}; RESET ROLE`,
    ],
    [
      "an INSERT of one column of the migration journal",
      "",
      `GRANT INSERT (hash) ON drizzle.__drizzle_migrations TO ${APP_ROLE}`,
      "drizzle.__drizzle_migrations INSERT",
      `REVOKE INSERT ON "drizzle"."__drizzle_migrations" FROM ${APP_ROLE}`,
    ],
    [
      "CREATE on the drizzle schema",
      "",
      `GRANT CREATE ON SCHEMA drizzle TO ${APP_ROLE}`,
      "schema drizzle CREATE",
      `REVOKE CREATE ON SCHEMA "drizzle" FROM ${APP_ROLE}`,
    ],
    [
      "USAGE on the schema of the audit export's key",
      "",
      `GRANT USAGE ON SCHEMA werft_private TO ${APP_ROLE}`,
      "schema werft_private USAGE",
      `REVOKE USAGE ON SCHEMA "werft_private" FROM ${APP_ROLE}`,
    ],
    [
      "CREATE on the database",
      "",
      `GRANT CREATE ON DATABASE "$DATABASE" TO ${APP_ROLE}`,
      "database $DATABASE CREATE",
      `REVOKE CREATE ON DATABASE "$DATABASE" FROM ${APP_ROLE}`,
    ],
    [
      "a table it owns",
      "",
      `CREATE TABLE public.made_by_hand (id int); ALTER TABLE public.made_by_hand OWNER TO ${APP_ROLE}`,
      "relation public.made_by_hand",
      `REASSIGN OWNED BY ${APP_ROLE} TO "${MIGRATOR}"`,
    ],
  ])(
    "%s stops the run, with what to revoke, and the apps are granted nothing",
    async (_what, setup, give, named, statement) => {
      const db = await owned("LOGIN");
      const name = String(
        (await row(db, "SELECT current_database()::text AS name")).name,
      );
      const here = (text: string) => text.replaceAll("$DATABASE", name);
      // Made as the administrator, as a hand on a managed database makes it.
      await asAdmin(db, setup === "" ? "SELECT 1" : setup);
      await asAdmin(db, here(give));
      const error = await run(db);
      expect(error).toBeInstanceOf(AppRoleError);
      expect(error?.message).toContain(here(named));
      expect(error?.message).toContain(here(statement));
      // The whole run is undone: the grants it made are not left behind.
      expect(await rights(db)).toEqual({
        audit_delete: false,
        rows_delete: false,
        rows_insert: false,
      });
      // What the message says to run is what lets the next run through.
      await asAdmin(db, here(statement));
      expect(await run(db)).toBeNull();
    },
  );
});

describe("the migrate Job's key check, before any migration", () => {
  const ROOT = join(import.meta.dir, "../../..");
  const ROLE_STEP = join(import.meta.dir, "app-role.ts");
  const NOWHERE = "postgresql://migrator@127.0.0.1:1/sessions";
  const appUrl = (secret: string) =>
    `postgresql://${APP_ROLE}:${encodeURIComponent(secret)}@db.internal:5432/sessions`;

  /** The chart's migrate command, as the folded block renders it. */
  const jobScript = async () => {
    const lines = (
      await Bun.file(
        join(ROOT, "deploy/helm/werft/templates/migrate-job.yaml"),
      ).text()
    ).split("\n");
    const start = lines.findIndex((line) => line.trim() === "- >-") + 1;
    const end = lines.findIndex(
      (line, i) => i >= start && !line.trim().endsWith("&&"),
    );
    return lines
      .slice(start, end + 1)
      .map((line) => line.trim())
      .join(" ");
  };

  // Only what bun needs to run: no key of the caller's reaches the child.
  const spawn = async (command: string[], environment: object) => {
    const child = Bun.spawn(command, {
      cwd: ROOT,
      env: {
        PATH: process.env.PATH ?? "",
        HOME: process.env.HOME ?? "",
        ...environment,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [code, stderr, stdout] = await Promise.all([
      child.exited,
      new Response(child.stderr).text(),
      new Response(child.stdout).text(),
    ]);
    return { code, stderr, stdout };
  };

  test.each([
    ["no APP_DATABASE_URL: refused, and the database never reached", false],
    ["the control, with it: the migration goes on to connect", true],
  ])(
    "%s",
    async (_what, withKey) => {
      const sockets: Socket[] = [];
      const server = createServer((socket) => {
        sockets.push(socket);
        socket.destroy();
      });
      await new Promise<void>((resolve) =>
        server.listen(0, "127.0.0.1", resolve),
      );
      const { port } = server.address() as { port: number };
      try {
        const script = await jobScript();
        expect(script).toContain("db:migrate");
        const result = await spawn(["sh", "-c", script], {
          DATABASE_URL: `postgresql://migrator@127.0.0.1:${port}/sessions`,
          ...(withKey ? { APP_DATABASE_URL: appUrl(fresh()) } : {}),
        });
        expect(result.code).not.toBe(0);
        if (withKey) {
          expect(sockets.length).toBeGreaterThan(0);
        } else {
          expect(result.stderr).toContain("APP_DATABASE_URL is required");
          // No connection: no migration ran, so the schema is as it was.
          expect(sockets.length).toBe(0);
        }
      } finally {
        server.close();
      }
    },
    60_000,
  );

  test.each([
    [
      "an APP_DATABASE_URL whose password a URL must escape",
      (secret: string) => ({
        DATABASE_URL: NOWHERE,
        APP_DATABASE_URL: appUrl(`${secret}@`),
      }),
      "APP_DATABASE_URL may hold only",
      "POSTGRES_APP_PASSWORD may hold only",
    ],
    [
      "an APP_DATABASE_URL with the migrating role's password",
      (secret: string) => ({
        DATABASE_URL: `postgresql://migrator:${secret}@127.0.0.1:1/sessions`,
        APP_DATABASE_URL: appUrl(secret),
      }),
      "APP_DATABASE_URL must differ",
      "POSTGRES_APP_PASSWORD must differ",
    ],
    [
      "Compose's POSTGRES_APP_PASSWORD that a URL must escape",
      (secret: string) => ({
        DATABASE_URL: NOWHERE,
        POSTGRES_APP_PASSWORD: `${secret}@`,
      }),
      "POSTGRES_APP_PASSWORD may hold only",
      "APP_DATABASE_URL may hold only",
    ],
  ])(
    "%s is refused by --check under the name it was read from, the value unprinted, before any connection",
    async (_what, environment, named, misnamed) => {
      const secret = fresh();
      const result = await spawn(
        ["bun", ROLE_STEP, "--check"],
        environment(secret),
      );
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain(named);
      expect(result.stderr).not.toContain(misnamed);
      expect(result.stderr).not.toContain("ECONNREFUSED");
      expect(result.stderr).not.toContain(secret);
    },
    30_000,
  );

  test("--check passes a key the role step can use, and stops there", async () => {
    const result = await spawn(["bun", ROLE_STEP, "--check"], {
      DATABASE_URL: NOWHERE,
      APP_DATABASE_URL: appUrl(fresh()),
    });
    expect(result).toEqual({ code: 0, stderr: "", stdout: "" });
  }, 30_000);

  test.each([
    [
      "a bracket host that never closes",
      (s: string) => `migrator:${s}@[::1/sessions`,
    ],
    [
      "a port of letters",
      (s: string) => `migrator:${s}@127.0.0.1:abc/sessions`,
    ],
    [
      "a space in the host",
      (s: string) => `migrator:${s}@127.0.0.1 x:1/sessions`,
    ],
    [
      "a # the password does not escape",
      (s: string) => `migrator:${s}#x@127.0.0.1:1/sessions`,
    ],
    [
      "a / the password does not escape",
      (s: string) => `migrator:${s}/x@127.0.0.1:1/sessions`,
    ],
  ])(
    "a DATABASE_URL with %s is refused by --check without its password in either stream",
    async (_what, authority) => {
      const secret = fresh();
      const result = await spawn(["bun", ROLE_STEP, "--check"], {
        DATABASE_URL: `postgresql://${authority(secret)}`,
        APP_DATABASE_URL: appUrl(fresh()),
      });
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain("DATABASE_URL is not a URL");
      expect(result.stderr).not.toContain(secret);
      expect(result.stdout).not.toContain(secret);
    },
    30_000,
  );
});
