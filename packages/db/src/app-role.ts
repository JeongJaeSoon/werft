import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { Client } from "pg";

// Compose mounts this file from the checkout into the migrate container, so
// that an upgrade's compose file prepares the role even while the container
// still runs the image of the release before it. It therefore needs only
// what every such image has: pg and Node's own modules.

/**
 * The role an installation's apps connect as. The migrating role owns the
 * tables; this one can read and write rows and nothing more, so a statement
 * that reaches the database through an app cannot read the server's files,
 * make a role, or change the schema. Nor can it delete an audit row, change
 * a receipt past settling it, write the mark of an audit row not yet
 * exported, or undo the export's start. Run after every migrate: a table a
 * migration added is granted here. A superuser migrating role (Compose) also makes the
 * role and puts back its password, connection limit and stored settings; any
 * other (the chart's, on a managed database) may not, so the operator makes
 * the role, and this run refuses one that holds more than a login.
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
  /** Where the password was read, as a refusal names it. */
  readonly passwordFrom?: "APP_DATABASE_URL" | "POSTGRES_APP_PASSWORD";
}

/** The role compose's x-app-database-url and the chart's APP_DATABASE_URL name. */
export const APP_ROLE = "werft_app";

/**
 * What only a superuser may take off a role, by pg_roles column. A role the
 * operator made must hold none of them.
 */
const SUPERUSER_ATTRIBUTES: Readonly<Record<string, string>> = {
  rolsuper: "SUPERUSER",
  rolcreaterole: "CREATEROLE",
  rolcreatedb: "CREATEDB",
  rolreplication: "REPLICATION",
  rolbypassrls: "BYPASSRLS",
};

/** The `service` of the migrate step's lines, as migrate.ts names them. */
export const MIGRATE_SERVICE = "werft-migrate";

/**
 * The line the role step ends with, in the platform logger's key order. Made
 * by hand, as this file imports no logger; the version is read as
 * observability's imageVersion reads it.
 */
export function appRoleReadyLine(environment: NodeJS.ProcessEnv): string {
  return migrateStepLine(environment, "db.app_role.ready", { role: APP_ROLE });
}

export function migrateStepLine(
  environment: NodeJS.ProcessEnv,
  message: string,
  fields: Record<string, string>,
): string {
  return JSON.stringify({
    timestamp: new Date().toISOString(),
    level: "info",
    service: MIGRATE_SERVICE,
    version: environment.WERFT_VERSION?.trim() || "0.0.0-unknown",
    message,
    fields,
  });
}

/**
 * Has what a migrate step does not catch written as a log line, where the
 * image can: that of the release before may have no `startProcess`.
 */
export async function startMigrateStep(): Promise<void> {
  const { startProcess }: Partial<typeof import("@werft-ai/observability")> =
    await import("@werft-ai/observability").catch(() => ({}));
  startProcess?.({ service: MIGRATE_SERVICE });
}

const ROLE_NAME = /^[a-z_][a-z0-9_]*$/;
/** RFC 3986 unreserved: what a Compose-built DATABASE_URL carries unescaped. */
const URL_SAFE = /^[A-Za-z0-9._~-]+$/;
const SCRAM_ITERATIONS = 4096;
const LOCK_KEY = "db:app-role";
/**
 * The comment the kept-rows migration puts on the retention functions. The
 * check reads it as an exact string: a later migration that rewrites this
 * comment must not change its text, or egress_denials gets its DELETE back
 * without any error.
 */
const KEPT_MARK = "audit rows kept: deletes nothing";
/**
 * The audit tables, none of whose rows is ever deleted. A release before
 * deleted some itself, and this file runs under that release's image too, so
 * a table's right stays until the migration that stopped that release's
 * deleting has left its sign: the function named, and the comment on it when
 * one is named.
 *
 * A missing function reads as that earlier release. The release that drops
 * authz_decisions_expire and tool_call_audits_expire must therefore set these
 * three `after` entries to null in the same change, or the tables are granted
 * DELETE again once the functions are gone.
 *
 * Written out though records.ts says the same, for this file imports nothing
 * of ours; cleanup-tables.test.ts compares the two.
 */
export const AUDIT_TABLES: readonly {
  table: string;
  after: { fn: string; mark: string | null } | null;
}[] = [
  { table: "receipts", after: null },
  { table: "authz_decision_repeats", after: null },
  {
    table: "authz_decisions",
    after: { fn: "authz_decisions_expire(integer)", mark: null },
  },
  {
    table: "tool_call_audits",
    after: { fn: "tool_call_audits_expire(integer)", mark: null },
  },
  {
    table: "egress_denials",
    after: { fn: "authz_decisions_expire(integer)", mark: KEPT_MARK },
  },
  { table: "egress_accesses", after: null },
  { table: "egress_requests", after: null },
  { table: "launch_plans", after: null },
  { table: "slack_uninstall_purges", after: null },
  { table: "inbound_events", after: null },
];
/**
 * What settling a receipt writes: what became of the operation and when.
 * What the operation was, whom it was for, who asked and when stay as written.
 */
const RECEIPT_SETTLE_COLUMNS = ["status", "result", "error", "updated_at"];
/**
 * What a launch plan fills in once: the launch it was used for, the time a
 * newer plan replaced it, and the launch record the reservation and the claim
 * add. What it decided stays as written.
 */
const LAUNCH_PLAN_FILL_COLUMNS = [
  "worker_launch_id",
  "superseded_at",
  "generation",
  "image",
  "runtime_class_name",
  "disk",
  "extensions",
  "launched_at",
];
/** What is learned after a request was allowed: how it ended. */
const EGRESS_REQUEST_END_COLUMNS = [
  "ended_at",
  "status",
  "bytes_sent",
  "bytes_received",
  "end_reason",
];
/**
 * What the role loses on the audit export's tables and its version sequence.
 * A mark says an audit row is not yet in the bucket: a trigger puts it up,
 * and it comes down only through audit_export_confirm, which records the
 * bundle that holds the row; a bundle is written by that function alone, and
 * it asks for a proof made with the audit export key, kept in the schema
 * werft_private, where the role has nothing (sessions/audit-export-key.ts).
 * All run by their owner's right. So the role reads the two tables and writes
 * neither, and the sequence only counts on for it. The start, without which
 * the triggers mark nothing, is written by audit_export_start alone, and how
 * far the rows from before are marked by audit_export_start and
 * audit_export_backlog alone: the role reads both.
 */
const AUDIT_EXPORT_REVOKES: readonly {
  kind: "TABLE" | "SEQUENCE";
  name: string;
  rights: string;
}[] = [
  {
    kind: "TABLE",
    name: "audit_export_marks",
    rights: "INSERT, UPDATE, DELETE",
  },
  {
    kind: "TABLE",
    name: "audit_export_bundles",
    rights: "INSERT, UPDATE, DELETE",
  },
  {
    kind: "TABLE",
    name: "audit_export_start",
    rights: "INSERT, UPDATE, DELETE",
  },
  {
    kind: "TABLE",
    name: "audit_export_backfills",
    rights: "INSERT, UPDATE, DELETE",
  },
  { kind: "SEQUENCE", name: "audit_export_version_seq", rights: "UPDATE" },
  // Not the audit export's: a row taken away would have the next start carry
  // the deletion out again.
  { kind: "TABLE", name: "applied_deletion_records", rights: "UPDATE, DELETE" },
];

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
  // What an earlier run or a release before gave on the tables and
  // sequences of public, and CREATE on public, goes first; this runs in the
  // grants' transaction, so the apps never see the table without them. What
  // a hand gave that these cannot take back (another grantor's rights, the
  // drizzle schema, the database, what the role owns) is looked for last by
  // refuseOtherRights, which stops the run. Default privileges are not
  // looked for: the next run takes back the tables they give.
  `REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${role}`,
  `REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM ${role}`,
  `REVOKE CREATE ON SCHEMA public FROM ${role}`,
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

/** What is refused before any statement; the run's --check stops after it. */
export function checkAppRoleOptions(options: AppRoleOptions): void {
  const { role, password, passwordFrom = "POSTGRES_APP_PASSWORD" } = options;
  if (!ROLE_NAME.test(role))
    throw new AppRoleError(
      "the apps' role must have a lower-case name (letters, digits and _)",
    );
  if (!URL_SAFE.test(password))
    throw new AppRoleError(
      `${passwordFrom} may hold only letters, digits and . _ ~ - (it goes into DATABASE_URL unescaped)`,
    );
  if (password === options.migratingPassword)
    throw new AppRoleError(
      `${passwordFrom} must differ from the migrating role's password: an app that holds that one can connect as the migrating role`,
    );
}

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;
const TABLE_RIGHTS = [
  "INSERT",
  "UPDATE",
  "DELETE",
  "TRUNCATE",
  "TRIGGER",
  "REFERENCES",
] as const;
/** The table rights PostgreSQL also grants on a single column. */
const COLUMN_RIGHTS: readonly string[] = ["INSERT", "UPDATE", "REFERENCES"];

/**
 * Ends the run, naming what to take back, when the role holds more than the
 * grants above give it. The REVOKEs above take back only what the migrating
 * role gave; a right another role gave with its grant option, one on the
 * drizzle schema or the database, stays. So it is looked for by what the
 * server answers for the role, and left for a database administrator.
 */
async function refuseOtherRights(
  db: AppRoleSession,
  role: string,
  deleteRevoked: readonly string[],
): Promise<void> {
  const found: { what: string; fix: string }[] = [];
  // A REVOKE by the owner takes back only what the owner gave, so a right
  // another role gave is revoked as that role.
  const others = (
    await db.query(
      "SELECT 'table' AS kind, n.nspname::text || '.' || c.relname::text AS object, a.privilege_type::text AS privilege, g.rolname::text AS grantor, NULL::text AS col FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace CROSS JOIN LATERAL aclexplode(c.relacl) a JOIN pg_roles g ON g.oid = a.grantor WHERE a.grantee = $1::regrole AND a.grantor <> c.relowner AND c.relkind IN ('r', 'p') AND n.nspname IN ('public', 'drizzle') UNION ALL SELECT 'table', n.nspname::text || '.' || c.relname::text, a.privilege_type::text, g.rolname::text, t.attname::text FROM pg_attribute t JOIN pg_class c ON c.oid = t.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace CROSS JOIN LATERAL aclexplode(t.attacl) a JOIN pg_roles g ON g.oid = a.grantor WHERE a.grantee = $1::regrole AND a.grantor <> c.relowner AND c.relkind IN ('r', 'p') AND n.nspname IN ('public', 'drizzle') UNION ALL SELECT 'schema', n.nspname::text, a.privilege_type::text, g.rolname::text, NULL FROM pg_namespace n CROSS JOIN LATERAL aclexplode(n.nspacl) a JOIN pg_roles g ON g.oid = a.grantor WHERE a.grantee = $1::regrole AND a.grantor <> n.nspowner AND n.nspname IN ('public', 'drizzle', 'werft_private') UNION ALL SELECT 'database', d.datname::text, a.privilege_type::text, g.rolname::text, NULL FROM pg_database d CROSS JOIN LATERAL aclexplode(d.datacl) a JOIN pg_roles g ON g.oid = a.grantor WHERE a.grantee = $1::regrole AND a.grantor <> d.datdba AND d.datname = current_database()",
      [role],
    )
  ).rows as {
    kind: string;
    object: string;
    privilege: string;
    grantor: string;
    col: string | null;
  }[];
  const revoke = (
    kind: string,
    object: string,
    privileges: readonly string[],
    target: string,
  ) => {
    const statement = (rights: string) =>
      `REVOKE ${rights} ON ${target} FROM ${role}`;
    // A role that gave a right on a column alone may not revoke on the whole
    // table, so what it gave is named column by column.
    const byGrantor = new Map<string, Set<string>>();
    for (const other of others) {
      if (
        other.kind !== kind ||
        other.object !== object ||
        !privileges.includes(other.privilege)
      )
        continue;
      const rights = byGrantor.get(other.grantor) ?? new Set<string>();
      rights.add(
        other.col === null
          ? other.privilege
          : `${other.privilege} (${quoted(other.col)})`,
      );
      byGrantor.set(other.grantor, rights);
    }
    return [
      statement(privileges.join(", ")),
      ...[...byGrantor].map(
        ([grantor, rights]) =>
          `SET ROLE ${quoted(grantor)}; ${statement([...rights].join(", "))}; RESET ROLE`,
      ),
    ].join("; ");
  };
  // A right on one column counts as on the table: the owner's REVOKE on the
  // table takes the columns' back with it.
  const tables = (
    await db.query(
      `SELECT n.nspname::text AS schema, c.relname::text AS name, ${TABLE_RIGHTS.map((right) => `${COLUMN_RIGHTS.includes(right) ? "has_any_column_privilege" : "has_table_privilege"}($1::name, c.oid, '${right}') AS ${right}`).join(", ")} FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind IN ('r', 'p') AND n.nspname IN ('public', 'drizzle') ORDER BY 1, 2`,
      [role],
    )
  ).rows as ({ schema: string; name: string } & Record<string, unknown>)[];
  for (const table of tables) {
    // The journal is read, and nothing else of the drizzle schema is written.
    const never: readonly string[] =
      table.schema === "drizzle"
        ? TABLE_RIGHTS
        : [
            "TRUNCATE",
            "TRIGGER",
            "REFERENCES",
            ...(deleteRevoked.includes(table.name) ? ["DELETE"] : []),
          ];
    const held = TABLE_RIGHTS.filter(
      (right) => never.includes(right) && table[right.toLowerCase()],
    );
    if (held.length > 0)
      found.push({
        what: `${table.schema}.${table.name} ${held.join(", ")}`,
        fix: revoke(
          "table",
          `${table.schema}.${table.name}`,
          held,
          `${quoted(table.schema)}.${quoted(table.name)}`,
        ),
      });
  }
  const schemas = await db.query(
    "SELECT nspname::text AS name, held FROM pg_namespace, unnest(ARRAY['CREATE', 'USAGE']) AS held WHERE (nspname = 'werft_private' OR (nspname IN ('public', 'drizzle') AND held = 'CREATE')) AND has_schema_privilege($1::name, oid, held) ORDER BY 1, 2",
    [role],
  );
  for (const { name, held } of schemas.rows as { name: string; held: string }[])
    found.push({
      what: `schema ${name} ${held}`,
      fix: revoke("schema", name, [held], `SCHEMA ${quoted(name)}`),
    });
  const database = await db.query(
    "SELECT current_database()::text AS name WHERE has_database_privilege($1::name, current_database(), 'CREATE')",
    [role],
  );
  for (const { name } of database.rows as { name: string }[])
    found.push({
      what: `database ${name} CREATE`,
      fix: revoke("database", name, ["CREATE"], `DATABASE ${quoted(name)}`),
    });
  refuse(role, found);
}

/** Before the grants: the migrating role cannot grant on what the role owns. */
async function refuseOwned(
  db: AppRoleSession,
  role: string,
  migrating: string,
): Promise<void> {
  const owned = await db.query(
    "SELECT 'relation ' || n.nspname::text || '.' || c.relname::text AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relowner = $1::regrole UNION ALL SELECT 'schema ' || nspname::text FROM pg_namespace WHERE nspowner = $1::regrole UNION ALL SELECT 'function ' || n.nspname::text || '.' || p.proname::text FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE p.proowner = $1::regrole UNION ALL SELECT 'database ' || datname::text FROM pg_database WHERE datdba = $1::regrole ORDER BY 1",
    [role],
  );
  refuse(
    role,
    owned.rows.length === 0
      ? []
      : [
          {
            what: `owns ${(owned.rows as { name: string }[]).map(({ name }) => name).join(", ")}`,
            fix: `REASSIGN OWNED BY ${role} TO ${quoted(migrating)}`,
          },
        ],
  );
}

function refuse(role: string, found: { what: string; fix: string }[]): void {
  if (found.length > 0)
    throw new AppRoleError(
      `role ${role} holds more than the apps may (${found.map(({ what }) => what).join("; ")}); have a database administrator run ${found.map(({ fix }) => fix).join("; ")} before the apps connect as it (a right PUBLIC holds is taken back FROM PUBLIC)`,
    );
}

export async function ensureAppRole(
  db: AppRoleSession,
  options: AppRoleOptions,
): Promise<void> {
  checkAppRoleOptions(options);
  const { role, password } = options;
  await db.query("BEGIN");
  try {
    await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [LOCK_KEY]);
    const { rows } = await db.query(
      "SELECT current_user::text AS migrating, rolsuper AS superuser FROM pg_roles WHERE rolname = current_user",
    );
    const found = rows[0] as { migrating: string; superuser: boolean };
    if (found.migrating === role)
      throw new AppRoleError(
        `role ${role} is the migrating role; the apps' role must be another`,
      );
    const existing = (
      await db.query(
        `SELECT ${Object.keys(SUPERUSER_ATTRIBUTES).join(", ")} FROM pg_roles WHERE rolname = $1`,
        [role],
      )
    ).rows[0] as Record<string, boolean> | undefined;
    if (found.superuser) {
      if (existing === undefined) await db.query(`CREATE ROLE ${role}`);
      await db.query(
        `ALTER ROLE ${role} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT -1 PASSWORD '${scramVerifier(password)}'`,
      );
    } else {
      if (existing === undefined)
        throw new AppRoleError(
          `role ${role} does not exist, and the migrating role ${found.migrating} is no superuser to make it: have a database administrator make it as the Kubernetes installation page of the docs site shows (self-hosting/kubernetes), then upgrade again`,
        );
      const held = Object.entries(SUPERUSER_ATTRIBUTES)
        .filter(([column]) => existing[column])
        .map(([, attribute]) => attribute);
      if (held.length > 0)
        throw new AppRoleError(
          `role ${role} holds ${held.join(", ")}; have a database administrator run ALTER ROLE ${role} ${held.map((attribute) => `NO${attribute}`).join(" ")} before the apps connect as it`,
        );
    }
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
    // open would start with them. Only a superuser here may take them off.
    const stored = await db.query(
      "SELECT d.datname::text AS database FROM pg_db_role_setting s JOIN pg_roles r ON r.oid = s.setrole JOIN pg_database d ON d.oid = s.setdatabase WHERE r.rolname = $1 ORDER BY 1",
      [role],
    );
    const resets = [
      `ALTER ROLE ${role} RESET ALL`,
      ...(stored.rows as { database: string }[]).map(
        ({ database }) =>
          `ALTER ROLE ${role} IN DATABASE "${database.replaceAll('"', '""')}" RESET ALL`,
      ),
    ];
    if (!found.superuser) {
      const settings = await db.query(
        "SELECT DISTINCT split_part(setting, '=', 1) AS name FROM pg_db_role_setting s JOIN pg_roles r ON r.oid = s.setrole, unnest(s.setconfig) AS setting WHERE r.rolname = $1 ORDER BY 1",
        [role],
      );
      if (settings.rows.length > 0)
        throw new AppRoleError(
          `role ${role} stores settings (${(settings.rows as { name: string }[]).map(({ name }) => name).join(", ")}); have a database administrator run ${resets.join("; ")} before the apps connect as it`,
        );
    } else for (const reset of resets) await db.query(reset);
    await refuseOwned(db, role, found.migrating);
    for (const statement of grants(role)) await db.query(statement);
    const noDelete: string[] = [];
    for (const { table, after } of AUDIT_TABLES) {
      // A table may not exist yet under the release before: this file runs
      // under that release's image too.
      const made =
        after === null
          ? await db.query("SELECT to_regclass($1) IS NOT NULL AS made", [
              `public.${table}`,
            ])
          : await db.query(
              "SELECT to_regprocedure($1) IS NOT NULL AND ($2::text IS NULL OR obj_description(to_regprocedure($1), 'pg_proc') = $2) AS made",
              [`public.${after.fn}`, after.mark],
            );
      if (!(made.rows[0] as { made: boolean }).made) continue;
      await db.query(`REVOKE DELETE ON public.${table} FROM ${role}`);
      noDelete.push(table);
    }
    // Taking UPDATE off the table takes it off every column too, so a column
    // granted before and no longer listed does not stay.
    await db.query(`REVOKE UPDATE ON public.receipts FROM ${role}`);
    await db.query(
      `GRANT UPDATE (${RECEIPT_SETTLE_COLUMNS.join(", ")}) ON public.receipts TO ${role}`,
    );
    for (const [table, columns] of [
      ["launch_plans", LAUNCH_PLAN_FILL_COLUMNS],
      ["egress_requests", EGRESS_REQUEST_END_COLUMNS],
    ] as const) {
      // The release before has no such table, and this file runs under its
      // image too.
      const made = await db.query(
        "SELECT to_regclass($1) IS NOT NULL AS made",
        [`public.${table}`],
      );
      if (!(made.rows[0] as { made: boolean }).made) continue;
      await db.query(`REVOKE UPDATE ON public.${table} FROM ${role}`);
      await db.query(
        `GRANT UPDATE (${columns.join(", ")}) ON public.${table} TO ${role}`,
      );
    }
    for (const { kind, name, rights } of AUDIT_EXPORT_REVOKES) {
      // The release before has none of these, and this file runs under its
      // image too.
      const made = await db.query(
        "SELECT to_regclass($1) IS NOT NULL AS made",
        [`public.${name}`],
      );
      if (!(made.rows[0] as { made: boolean }).made) continue;
      await db.query(`REVOKE ${rights} ON ${kind} public.${name} FROM ${role}`);
      if (kind === "TABLE") noDelete.push(name);
    }
    await refuseOtherRights(db, role, noDelete);
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK").catch(() => {});
    throw error;
  }
}

/**
 * The apps' password: from the URL the chart's apps connect with, or from
 * Compose's POSTGRES_APP_PASSWORD. No message carries either value.
 */
export function appPassword(environment: NodeJS.ProcessEnv): string {
  const appUrl = environment.APP_DATABASE_URL;
  if (appUrl) {
    let url: URL;
    try {
      url = new URL(appUrl);
    } catch {
      throw new AppRoleError("APP_DATABASE_URL is not a URL");
    }
    if (decodeURIComponent(url.username) !== APP_ROLE)
      throw new AppRoleError(`APP_DATABASE_URL must connect as ${APP_ROLE}`);
    if (url.password === "")
      throw new AppRoleError("APP_DATABASE_URL carries no password");
    return decodeURIComponent(url.password);
  }
  if (environment.POSTGRES_APP_PASSWORD)
    return environment.POSTGRES_APP_PASSWORD;
  throw new AppRoleError(
    `APP_DATABASE_URL is required: add it to the chart's Secret, the URL the apps connect with as role ${APP_ROLE} (the Kubernetes upgrade page of the docs site, self-hosting/upgrade-kubernetes). Compose passes POSTGRES_APP_PASSWORD instead`,
  );
}

if (import.meta.main) {
  await startMigrateStep();
  const required = (name: string, value: string | undefined): string => {
    if (!value)
      throw new Error(`${name} is required to prepare the apps' database role`);
    return value;
  };
  const databaseUrl = required("DATABASE_URL", process.env.DATABASE_URL);
  const password = appPassword(process.env);
  let url: URL;
  try {
    url = new URL(databaseUrl);
  } catch {
    // The parser's own error carries the whole URL, password included.
    throw new AppRoleError("DATABASE_URL is not a URL");
  }
  // pg reads the URL's parameters last, over the limits set below.
  if (url.search !== "")
    throw new Error(
      "DATABASE_URL must carry no parameters to prepare the apps' database role",
    );
  const options: AppRoleOptions = {
    role: APP_ROLE,
    password,
    migratingPassword: decodeURIComponent(url.password),
    passwordFrom: process.env.APP_DATABASE_URL
      ? "APP_DATABASE_URL"
      : "POSTGRES_APP_PASSWORD",
  };
  checkAppRoleOptions(options);
  // The chart's migrate Job runs this first with --check: a Secret that
  // cannot prepare the role refuses the upgrade before any migration.
  if (process.argv.includes("--check")) process.exit(0);
  const client = new Client({
    connectionString: databaseUrl,
    application_name: "werft:app-role",
    connectionTimeoutMillis: 5_000,
    statement_timeout: 60_000,
    query_timeout: 90_000,
  });
  await client.connect();
  try {
    await ensureAppRole(client, options);
  } finally {
    await client.end();
  }
  console.log(appRoleReadyLine(process.env));
}
