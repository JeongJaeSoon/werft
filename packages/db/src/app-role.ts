import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { Client } from "pg";

// Compose mounts this file from the checkout into the migrate container, so
// that an upgrade's compose file prepares the role even while the container
// still runs the image of the release before it. It therefore imports only
// what every such image has: pg and Node's own modules.

/**
 * The role a Compose installation's apps connect as. The migrating role
 * owns the tables and, on Compose, is the server's superuser; this one can
 * read and write rows and nothing more, so a statement that reaches the
 * database through an app cannot read the server's files, make a role, or
 * change the schema. Nor can it delete an audit row, or change a receipt
 * past settling it. Run after every
 * migrate: a table a migration added is granted here, and the password, the
 * connection limit and the role's stored settings are put back.
 */
export class AppRoleError extends Error {
  override readonly name = "AppRoleError";
}

export interface AppRoleSession {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

export interface AppRoleOptions {
  readonly role: string;
  readonly password: string;
  /** The password the migrating role connected with, where there is one. */
  readonly migratingPassword?: string;
}

/** The role compose's x-app-database-url names. */
export const APP_ROLE = "werft_app";

/** The `service` of the migrate step's lines: migrate.ts's and this file's. */
export const MIGRATE_SERVICE = "werft-migrate";

/**
 * The line the role step ends with, in the platform logger's key order. Made
 * by hand, as this file imports no logger; the version is read as
 * observability's imageVersion reads it.
 */
export function appRoleReadyLine(
  environment: NodeJS.ProcessEnv,
  now = new Date(),
): string {
  return JSON.stringify({
    timestamp: now.toISOString(),
    level: "info",
    service: MIGRATE_SERVICE,
    version: environment.WERFT_VERSION?.trim() || "0.0.0-unknown",
    message: "db.app_role.ready",
    fields: { role: APP_ROLE },
  });
}

const ROLE_NAME = /^[a-z_][a-z0-9_]*$/;
/** RFC 3986 unreserved: what a Compose-built DATABASE_URL carries unescaped. */
const URL_SAFE = /^[A-Za-z0-9._~-]+$/;
const SCRAM_ITERATIONS = 4096;
const LOCK_KEY = "db:app-role";
/**
 * The audit tables, each with the function that deletes its rows past
 * retention. A receipt is never deleted.
 */
const AUDIT_TABLES: readonly { table: string; expire: string | null }[] = [
  { table: "receipts", expire: null },
  { table: "authz_decisions", expire: "authz_decisions_expire(integer)" },
  { table: "tool_call_audits", expire: "tool_call_audits_expire(integer)" },
];
/**
 * What settling a receipt writes: what became of the operation and when.
 * What the operation was, whom it was for, who asked and when stay as written.
 */
const RECEIPT_SETTLE_COLUMNS = ["status", "result", "error", "updated_at"];

/**
 * What PostgreSQL stores for a SCRAM-SHA-256 password. Made here so the
 * password is in no statement, and so in no server log.
 */
export function scramVerifier(
  password: string,
  salt: Buffer = randomBytes(16),
): string {
  const salted = pbkdf2Sync(password, salt, SCRAM_ITERATIONS, 32, "sha256");
  const keyed = (text: string) =>
    createHmac("sha256", salted).update(text).digest();
  const stored = createHash("sha256").update(keyed("Client Key")).digest();
  return `SCRAM-SHA-256$${SCRAM_ITERATIONS}:${salt.toString("base64")}$${stored.toString("base64")}:${keyed("Server Key").toString("base64")}`;
}

// Functions are granted whole: every one in public is the platform's own,
// and one a migration keeps from PUBLIC is still the apps' to call.
const grants = (role: string): readonly string[] => [
  // PostgreSQL 15 and later create no database that lets every role make
  // objects in public; one first made before that still does.
  "REVOKE CREATE ON SCHEMA public FROM PUBLIC",
  `GRANT USAGE ON SCHEMA public, drizzle TO ${role}`,
  `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${role}`,
  `GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO ${role}`,
  `GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO ${role}`,
  `GRANT SELECT ON drizzle.__drizzle_migrations TO ${role}`,
  `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${role}`,
  `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO ${role}`,
];

export async function ensureAppRole(
  db: AppRoleSession,
  options: AppRoleOptions,
): Promise<void> {
  const { role, password } = options;
  if (!ROLE_NAME.test(role))
    throw new AppRoleError(
      "the apps' role must have a lower-case name (letters, digits and _)",
    );
  if (!URL_SAFE.test(password))
    throw new AppRoleError(
      "POSTGRES_APP_PASSWORD may hold only letters, digits and . _ ~ - (it goes into DATABASE_URL unescaped)",
    );
  if (password === options.migratingPassword)
    throw new AppRoleError(
      "POSTGRES_APP_PASSWORD must differ from the migrating role's password: an app that holds that one can connect as the migrating role",
    );
  await db.query("BEGIN");
  try {
    await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [LOCK_KEY]);
    const { rows } = await db.query(
      "SELECT current_user::text AS migrating, EXISTS (SELECT FROM pg_roles WHERE rolname = $1) AS exists",
      [role],
    );
    const found = rows[0] as { migrating: string; exists: boolean };
    if (found.migrating === role)
      throw new AppRoleError(
        `role ${role} is the migrating role; the apps' role must be another`,
      );
    if (!found.exists) await db.query(`CREATE ROLE ${role}`);
    await db.query(
      `ALTER ROLE ${role} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT -1 PASSWORD '${scramVerifier(password)}'`,
    );
    // An attribute is reset above; a membership is the other way to more
    // than the grants below, and is left for whoever gave it to take back.
    const held = await db.query(
      "SELECT of.rolname::text AS name FROM pg_auth_members m JOIN pg_roles of ON of.oid = m.roleid JOIN pg_roles member ON member.oid = m.member WHERE member.rolname = $1 ORDER BY 1",
      [role],
    );
    if (held.rows.length > 0)
      throw new AppRoleError(
        `role ${role} is a member of ${(held.rows as { name: string }[]).map(({ name }) => name).join(", ")}; revoke that before the apps connect as it`,
      );
    // A role may store settings for itself, and every connection the apps
    // open would start with them.
    await db.query(`ALTER ROLE ${role} RESET ALL`);
    const stored = await db.query(
      "SELECT d.datname::text AS database FROM pg_db_role_setting s JOIN pg_roles r ON r.oid = s.setrole JOIN pg_database d ON d.oid = s.setdatabase WHERE r.rolname = $1 ORDER BY 1",
      [role],
    );
    for (const { database } of stored.rows as { database: string }[])
      await db.query(
        `ALTER ROLE ${role} IN DATABASE "${database.replaceAll('"', '""')}" RESET ALL`,
      );
    for (const statement of grants(role)) await db.query(statement);
    for (const { table, expire } of AUDIT_TABLES) {
      // The release before deletes expired rows itself, and until its
      // successor's migration has made the function the right stays: this
      // file runs under that release's image too.
      if (expire !== null) {
        const made = await db.query(
          "SELECT to_regprocedure($1) IS NOT NULL AS made",
          [`public.${expire}`],
        );
        if (!(made.rows[0] as { made: boolean }).made) continue;
      }
      await db.query(`REVOKE DELETE ON public.${table} FROM ${role}`);
    }
    // Taking UPDATE off the table takes it off every column too, so a column
    // granted before and no longer listed does not stay.
    await db.query(`REVOKE UPDATE ON public.receipts FROM ${role}`);
    await db.query(
      `GRANT UPDATE (${RECEIPT_SETTLE_COLUMNS.join(", ")}) ON public.receipts TO ${role}`,
    );
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK").catch(() => {});
    throw error;
  }
}

if (import.meta.main) {
  const required = (name: string, value: string | undefined): string => {
    if (!value)
      throw new Error(`${name} is required to prepare the apps' database role`);
    return value;
  };
  const databaseUrl = required("DATABASE_URL", process.env.DATABASE_URL);
  const password = required(
    "POSTGRES_APP_PASSWORD",
    process.env.POSTGRES_APP_PASSWORD,
  );
  const url = new URL(databaseUrl);
  // pg reads the URL's parameters last, over the limits set below.
  if (url.search !== "")
    throw new Error(
      "DATABASE_URL must carry no parameters to prepare the apps' database role",
    );
  const client = new Client({
    connectionString: databaseUrl,
    application_name: "werft:app-role",
    connectionTimeoutMillis: 5_000,
    statement_timeout: 60_000,
    query_timeout: 90_000,
  });
  await client.connect();
  try {
    await ensureAppRole(client, {
      role: APP_ROLE,
      password,
      migratingPassword: decodeURIComponent(url.password),
    });
  } finally {
    await client.end();
  }
  console.log(appRoleReadyLine(process.env));
}
