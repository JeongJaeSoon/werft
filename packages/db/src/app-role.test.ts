import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { imageVersion } from "@werft-ai/observability";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  APP_ROLE,
  AppRoleError,
  appRoleReadyLine,
  ensureAppRole,
  scramVerifier,
} from "./app-role.ts";

const ROLE = APP_ROLE;
const PASSWORD = randomBytes(12).toString("base64url").concat("-._~");
const INSUFFICIENT_PRIVILEGE = "42501";

// The first database of a process pays for every migration.
beforeAll(async () => {
  await (await migratedPGlite()).close();
}, 60_000);

let open: PGlite[] = [];
afterEach(async () => {
  await Promise.all(open.map((db) => db.close()));
  open = [];
});
const database = async () => {
  const db = await migratedPGlite();
  open.push(db);
  return db;
};

/** The SQLSTATE a statement ends with when the apps' role runs it; null when it ran. */
const refusal = async (db: PGlite, statement: string, role = ROLE) => {
  await db.query(`SET ROLE ${role}`);
  try {
    await db.query(statement);
    return null;
  } catch (error) {
    return (error as { code?: string }).code ?? String(error);
  } finally {
    await db.query("RESET ROLE");
  }
};

// Not generic: a type parameter here would be inferred from what expect()
// takes, which is undefined.
const one = async (
  db: PGlite,
  text: string,
  values: unknown[] = [],
): Promise<Record<string, unknown>> =>
  (await db.query<Record<string, unknown>>(text, values)).rows[0] ?? {};

const stored = (db: PGlite, role = ROLE) =>
  one(db, "SELECT rolpassword AS secret FROM pg_authid WHERE rolname = $1", [
    role,
  ]).then((row) => (typeof row.secret === "string" ? row.secret : null));

// RFC 7677 section 3: user "user", password "pencil".
const RFC_SALT = "W22ZaJ0SNY7soEsUEjb6gQ==";
const RFC_AUTH_MESSAGE = [
  "n=user,r=rOprNGfwEbeRWgbNEkqO",
  `r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,s=${RFC_SALT},i=4096`,
  "c=biws,r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0",
].join(",");
const RFC_CLIENT_PROOF = "dHzbZapWIk4jUhN+Ute9ytag9zjfMHgsqmmiz7AndVQ=";
const RFC_SERVER_SIGNATURE = "6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4=";

test("the verifier holds the keys the RFC's example exchange proves, for its password and salt", () => {
  const verifier = scramVerifier("pencil", Buffer.from(RFC_SALT, "base64"));
  expect(verifier.startsWith(`SCRAM-SHA-256$4096:${RFC_SALT}$`)).toBe(true);
  const [stored, server] = (verifier.split("$")[2] ?? "")
    .split(":")
    .map((key) => Buffer.from(key, "base64"));
  if (stored === undefined || server === undefined)
    throw new Error("the verifier has no two keys");
  // What a server holding these keys signs is what the RFC's server sent.
  expect(
    createHmac("sha256", server).update(RFC_AUTH_MESSAGE).digest("base64"),
  ).toBe(RFC_SERVER_SIGNATURE);
  // And the proof the RFC's client sent opens to the client key it stores.
  const signature = createHmac("sha256", stored)
    .update(RFC_AUTH_MESSAGE)
    .digest();
  const clientKey = Buffer.from(RFC_CLIENT_PROOF, "base64").map(
    (byte, index) => byte ^ (signature[index] ?? 0),
  );
  expect(createHash("sha256").update(clientKey).digest("base64")).toBe(
    stored.toString("base64"),
  );
});

test("the step's ready line names werft-migrate and the image's version, in the platform logger's order", () => {
  const line = JSON.parse(
    appRoleReadyLine({ WERFT_VERSION: " v7.7.7 " }),
  ) as Record<string, unknown>;

  expect(Object.keys(line)).toEqual([
    "timestamp",
    "level",
    "service",
    "version",
    "message",
    "fields",
  ]);
  expect(line).toMatchObject({
    level: "info",
    service: "werft-migrate",
    version: "v7.7.7",
    message: "db.app_role.ready",
    fields: { role: "werft_app" },
  });
  for (const environment of [{ WERFT_VERSION: "" }, {}]) {
    expect(JSON.parse(appRoleReadyLine(environment)).version).toBe(
      imageVersion(environment),
    );
  }
});

describe("the role the apps connect as", () => {
  test("it is the one compose's apps name in their URL", async () => {
    const compose = await Bun.file(
      join(import.meta.dir, "../../../infra/compose.core.yml"),
    ).text();
    expect(compose).toContain(
      `x-app-database-url: &app-database-url postgresql://${APP_ROLE}:`,
    );
  });

  test("its file stands on pg and Node's own modules alone: compose runs it inside the image of the release before, which has no other file of this one", async () => {
    const source = await Bun.file(join(import.meta.dir, "app-role.ts")).text();
    const imports = new Bun.Transpiler({ loader: "ts" }).scanImports(source);
    const loaded = (kind: string) =>
      imports
        .filter((found) => found.kind === kind)
        .map(({ path }) => path)
        .sort();
    expect(loaded("import-statement")).toEqual(["node:crypto", "pg"]);
    // Done without in an image that has no such package or no such name.
    expect(loaded("dynamic-import")).toEqual(["@werft-ai/observability"]);
    expect(source).toContain(
      'await import("@werft-ai/observability").catch(() => ({}));\n  startProcess?.(',
    );
  });

  test("its run ends with the ready line, once the role is prepared", async () => {
    const source = await Bun.file(join(import.meta.dir, "app-role.ts")).text();
    const entry = source.slice(source.indexOf("if (import.meta.main) {"));
    expect(entry).toContain("await ensureAppRole(client, options);");
    expect(entry.trimEnd()).toEndWith(
      "console.log(appRoleReadyLine(process.env));\n}",
    );
  });

  test("it may log in and holds no attribute past that; its password is stored as the verifier made here, never as text", async () => {
    const db = await database();
    await ensureAppRole(db, { role: ROLE, password: PASSWORD });
    expect(
      await one(
        db,
        "SELECT rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls FROM pg_roles WHERE rolname = $1",
        [ROLE],
      ),
    ).toEqual({
      rolcanlogin: true,
      rolsuper: false,
      rolcreatedb: false,
      rolcreaterole: false,
      rolreplication: false,
      rolbypassrls: false,
    });
    const secret = (await stored(db)) ?? "";
    expect(secret).not.toContain(PASSWORD);
    // The server kept what it was sent: a text password it would have
    // hashed again, under a salt of its own.
    const salt = /^SCRAM-SHA-256\$4096:([^$]+)\$/.exec(secret)?.[1] ?? "";
    expect(salt).not.toBe("");
    expect(secret).toBe(scramVerifier(PASSWORD, Buffer.from(salt, "base64")));
    expect(secret).not.toBe(
      scramVerifier(`${PASSWORD}x`, Buffer.from(salt, "base64")),
    );
  });

  test("every table is its to read and write and none to truncate, the sequences and functions are its to use, and the journal to read", async () => {
    const db = await database();
    await ensureAppRole(db, { role: ROLE, password: PASSWORD });
    const tables = await one(
      db,
      `SELECT count(*)::int AS total,
         count(*) FILTER (WHERE has_table_privilege($1, c.oid, 'SELECT') AND has_table_privilege($1, c.oid, 'INSERT')
           AND has_table_privilege($1, c.oid, 'UPDATE') AND has_table_privilege($1, c.oid, 'DELETE'))::int AS rows,
         count(*) FILTER (WHERE has_table_privilege($1, c.oid, 'TRUNCATE') OR has_table_privilege($1, c.oid, 'REFERENCES')
           OR has_table_privilege($1, c.oid, 'TRIGGER'))::int AS more
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm')`,
      [ROLE],
    );
    expect(Number(tables.total)).toBeGreaterThan(50);
    // All but the ten audit tables, which are not its to delete, and the
    // audit export's marks, bundles, start and progress and the applied
    // deletion records, not its to change or delete (app-role-audit.test.ts).
    expect(tables).toEqual({
      total: tables.total,
      rows: Number(tables.total) - 15,
      more: 0,
    });
    expect(
      await one(
        db,
        `SELECT has_function_privilege($1, 'public.installation_database_network_files()', 'EXECUTE') AS addresses,
           has_table_privilege($1, 'drizzle.__drizzle_migrations', 'SELECT') AS journal,
           has_table_privilege($1, 'drizzle.__drizzle_migrations', 'INSERT') AS journal_written,
           has_schema_privilege($1, 'public', 'CREATE') AS makes_objects,
           has_database_privilege($1, current_database(), 'CREATE') AS makes_schemas`,
        [ROLE],
      ),
    ).toEqual({
      addresses: true,
      journal: true,
      journal_written: false,
      makes_objects: false,
      makes_schemas: false,
    });
    expect(await refusal(db, "SELECT count(*) FROM sessions")).toBeNull();
    expect(
      await refusal(
        db,
        'SELECT count(*) FROM "drizzle"."__drizzle_migrations"',
      ),
    ).toBeNull();
  });

  test("before it is prepared, a role of that name can do none of it", async () => {
    const db = await database();
    await db.query(`CREATE ROLE ${ROLE}`);
    expect(await refusal(db, "SELECT count(*) FROM sessions")).toBe(
      INSUFFICIENT_PRIVILEGE,
    );
    expect(
      await refusal(
        db,
        'SELECT count(*) FROM "drizzle"."__drizzle_migrations"',
      ),
    ).toBe(INSUFFICIENT_PRIVILEGE);
    expect(
      await one(
        db,
        "SELECT has_function_privilege($1, 'public.installation_database_network_files()', 'EXECUTE') AS addresses",
        [ROLE],
      ),
    ).toEqual({ addresses: false });
  });

  test("a table and a sequence a later migration adds are its to use with no second run", async () => {
    const db = await database();
    await ensureAppRole(db, { role: ROLE, password: PASSWORD });
    await db.query(
      "CREATE TABLE later_rows (id bigserial PRIMARY KEY, note text NOT NULL)",
    );
    for (const statement of [
      "INSERT INTO later_rows (note) VALUES ('a')",
      "UPDATE later_rows SET note = 'b'",
      "SELECT note FROM later_rows",
      "DELETE FROM later_rows",
    ]) {
      expect(await refusal(db, statement), statement).toBeNull();
    }
    expect(await refusal(db, "TRUNCATE later_rows")).toBe(
      INSUFFICIENT_PRIVILEGE,
    );
  });

  test.each([
    ["reading a file of the server", "SELECT pg_read_file('/etc/hostname')"],
    ["listing a directory of the server", "SELECT pg_ls_dir('/')"],
    ["writing a file of the server", "COPY sessions TO '/tmp/sessions.copy'"],
    ["running a program on the server", "COPY sessions FROM PROGRAM 'id'"],
    ["making a role", "CREATE ROLE another_role"],
    ["making itself a superuser", `ALTER ROLE ${ROLE} SUPERUSER`],
    ["making a table", "CREATE TABLE made_by_app (id int)"],
    ["making a schema", "CREATE SCHEMA made_by_app"],
    ["changing a table", "ALTER TABLE sessions ADD COLUMN made_by_app int"],
    ["dropping a table", "DROP TABLE sessions"],
    ["truncating a table", "TRUNCATE sessions CASCADE"],
    [
      "writing the migration journal",
      'INSERT INTO "drizzle"."__drizzle_migrations" (hash, created_at) VALUES (\'x\', 1)',
    ],
  ])("%s is refused it", async (_what, statement) => {
    const db = await database();
    await ensureAppRole(db, { role: ROLE, password: PASSWORD });
    expect(await refusal(db, statement)).toBe(INSUFFICIENT_PRIVILEGE);
  });

  test("a database that still lets every role make objects in public stops letting it", async () => {
    const db = await database();
    await db.query("GRANT CREATE ON SCHEMA public TO PUBLIC");
    await db.query(`CREATE ROLE ${ROLE}`);
    // The control: as such a database stands, the role makes a table.
    expect(await refusal(db, "CREATE TABLE made_before (id int)")).toBeNull();
    // A table the role made is one it owns, which the run refuses.
    await db.query("DROP TABLE made_before");
    await ensureAppRole(db, { role: ROLE, password: PASSWORD });
    expect(await refusal(db, "CREATE TABLE made_by_app (id int)")).toBe(
      INSUFFICIENT_PRIVILEGE,
    );
  });

  test("run again it changes the password to the one given and nothing else; a role that held more is brought down to this", async () => {
    const db = await database();
    await db.query(
      `CREATE ROLE ${ROLE} SUPERUSER CREATEDB CREATEROLE REPLICATION BYPASSRLS`,
    );
    expect(await refusal(db, "CREATE ROLE made_before")).toBeNull();
    await ensureAppRole(db, { role: ROLE, password: PASSWORD });
    const first = await stored(db);
    expect(await refusal(db, "CREATE ROLE another_role")).toBe(
      INSUFFICIENT_PRIVILEGE,
    );
    expect(await refusal(db, "SELECT pg_read_file('/etc/hostname')")).toBe(
      INSUFFICIENT_PRIVILEGE,
    );
    await ensureAppRole(db, { role: ROLE, password: "another-one" });
    const second = (await stored(db)) ?? "";
    expect(second).not.toBe(first);
    const salt = /^SCRAM-SHA-256\$4096:([^$]+)\$/.exec(second)?.[1] ?? "";
    expect(second).toBe(
      scramVerifier("another-one", Buffer.from(salt, "base64")),
    );
    expect(await refusal(db, "SELECT count(*) FROM sessions")).toBeNull();
  });

  test("a role that is a member of another is refused, named, and left as it was", async () => {
    const db = await database();
    await ensureAppRole(db, { role: ROLE, password: PASSWORD });
    const before = await stored(db);
    await db.query(`GRANT pg_read_server_files TO ${ROLE}`);
    const error = await ensureAppRole(db, {
      role: ROLE,
      password: "another-one",
    }).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(AppRoleError);
    expect((error as Error).message).toContain("pg_read_server_files");
    expect(await stored(db)).toBe(before);
    // Nothing is held open: the next statement is not in a failed transaction.
    expect(await one(db, "SELECT 1 AS alive")).toEqual({ alive: 1 });
  });

  test("a role first made in a run that is refused is not left behind", async () => {
    const db = await database();
    const error = await ensureAppRole(db, {
      role: "postgres",
      password: PASSWORD,
    }).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(AppRoleError);
    expect((error as Error).message).toContain("migrating role");
    expect(
      await one(db, "SELECT rolsuper FROM pg_roles WHERE rolname = 'postgres'"),
    ).toEqual({ rolsuper: true });

    await db.query("DROP SCHEMA drizzle CASCADE");
    await expect(
      ensureAppRole(db, { role: ROLE, password: PASSWORD }),
    ).rejects.toThrow();
    expect(
      await one(
        db,
        "SELECT count(*)::int AS made FROM pg_roles WHERE rolname = $1",
        [ROLE],
      ),
    ).toEqual({ made: 0 });
  });

  test.each([
    [
      "a name that is more than a name",
      { role: 'app"; DROP TABLE sessions; --' },
    ],
    ["a name with a capital", { role: "Werft_App" }],
    ["an empty name", { role: "" }],
    [
      "a password with a quote",
      { password: randomBytes(6).toString("base64url").concat("'x") },
    ],
    [
      "a password with a space",
      { password: randomBytes(6).toString("base64url").concat(" x") },
    ],
    [
      "a password a URL would read as something else",
      { password: randomBytes(6).toString("base64url").concat("@/#") },
    ],
    ["an empty password", { password: "" }],
    [
      "the migrating role's own password",
      ((same) => ({ password: same, migratingPassword: same }))(
        randomBytes(12).toString("base64url"),
      ),
    ],
  ])(
    "%s is refused before anything is asked of the database",
    async (_what, given) => {
      let asked = 0;
      const error = await ensureAppRole(
        {
          query: async () => {
            asked += 1;
            return { rows: [] };
          },
        },
        { role: ROLE, password: PASSWORD, ...given },
      ).catch((thrown: unknown) => thrown);
      expect(error).toBeInstanceOf(AppRoleError);
      expect(asked).toBe(0);
    },
  );

  test("a password that differs from the migrating role's passes", async () => {
    const db = await database();
    await ensureAppRole(db, {
      role: ROLE,
      password: PASSWORD,
      migratingPassword: randomBytes(12).toString("base64url"),
    });
    expect(await stored(db)).not.toBeNull();
  });
});
