import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { parseSettingsDocument, SecretKey } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema.ts";
import { providerConnections, workspaces } from "./schema.ts";
import { writeSecretInTx } from "./secrets/secret-values.ts";
import { createPostgresSettingsDocumentStore } from "./sessions/settings-document.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

const KEY = SecretKey.fromHex(randomBytes(32).toString("hex"), "test key");

type Refused = { code: string | undefined; constraint: string | undefined };

function refusedBy(error: unknown): Refused {
  const { code, constraint } = error as Partial<Refused>;
  return { code, constraint };
}

function refusal(
  pool: Pool,
  text: string,
  values: unknown[] = [],
): Promise<Refused | "accepted"> {
  return pool.query(text, values).then(() => "accepted" as const, refusedBy);
}

integration("only stored credentials", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;
  let workspaceId: string;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "stored_credentials_it" });
    pool = new Pool({ connectionString: database.url, max: 4 });
    db = drizzle(pool, { schema });
    workspaceId = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: "acme", name: "acme" });
  });
  afterAll(async () => {
    await pool.end();
    await database.drop();
  });

  const connection = (id: string, auth: object, source = "stored") =>
    refusal(
      pool,
      `INSERT INTO provider_connections (id, definition, credential_source, origin)
       VALUES ($1, $2, $3, 'import')`,
      [
        id,
        JSON.stringify({
          kind: "anthropic",
          endpoint: "https://api.anthropic.invalid",
          auth,
        }),
        source,
      ],
    );
  const repository = (
    id: string,
    authKind: string,
    auth: object | null,
    source: string | null,
  ) =>
    refusal(
      pool,
      `INSERT INTO catalog_repositories (id, owner, name, url, branch, auth_kind, auth, credential_source, source)
       VALUES ($1, 'acme', $1, 'https://git.example.invalid/acme/' || $1 || '.git', 'main', $2, $3, $4, 'import')`,
      [id, authKind, auth === null ? null : JSON.stringify(auth), source],
    );

  test("a connection holds only its stored value, never an env or Secrets Manager reference", async () => {
    const check = {
      code: "23514",
      constraint: "provider_connections_credential_source_check",
    };
    expect(
      await connection(
        "c-external",
        { kind: "api_key", stored: "connection:c-external" },
        "external",
      ),
    ).toEqual(check);
    for (const [id, other] of [
      ["c-env", "value_env"],
      ["c-sm", "secret_id"],
    ] as const) {
      expect(
        await connection(id, {
          kind: "api_key",
          stored: `connection:${id}`,
          [other]: "elsewhere",
        }),
      ).toEqual(check);
    }
    expect(
      await connection("c-none", { kind: "api_key", value_env: "elsewhere" }),
    ).toEqual(check);
    expect(
      await connection("c-ok", { kind: "api_key", stored: "connection:c-ok" }),
    ).toBe("accepted");
  });

  test("a repository with a credential of its own holds it stored; the console App's and a public one hold none", async () => {
    const check = {
      code: "23514",
      constraint: "catalog_repositories_credential_check",
    };
    expect(
      await repository(
        "r-env",
        "bearer",
        { kind: "bearer", value_env: "elsewhere" },
        "stored",
      ),
    ).toEqual(check);
    expect(
      await repository(
        "r-external",
        "basic",
        { kind: "basic", username: "u", stored: "repository:r-external" },
        "external",
      ),
    ).toEqual(check);
    const app = (id: string) => ({
      kind: "github_app",
      app_id: 1,
      installation_id: 2,
      stored: `repository:${id}`,
    });
    expect(
      await repository(
        "r-app-sm",
        "github_app_explicit",
        { ...app("r-app-sm"), secret_id: "elsewhere" },
        "stored",
      ),
    ).toEqual(check);
    expect(await repository("r-null", "bearer", null, null)).toEqual(check);
    expect(
      await repository("r-ok", "github_app_explicit", app("r-ok"), "stored"),
    ).toBe("accepted");
    expect(await repository("r-public", "none", null, null)).toBe("accepted");
    expect(
      await repository(
        "r-public-stored",
        "none",
        { kind: "bearer", stored: "repository:r-public-stored" },
        "stored",
      ),
    ).toEqual(check);
  });

  const exists = async (table: string, id: string) =>
    (await pool.query(`SELECT 1 FROM ${table} WHERE id = $1`, [id]))
      .rowCount === 1;

  test("a console row in provider_connections without its value fails at commit, not at the insert", async () => {
    const id = `console-${randomUUID().slice(0, 8)}`;
    const client = await pool.connect();
    let failed: Refused | "committed";
    try {
      await client.query("BEGIN");
      // The insert itself passes: the value may still be sealed after it.
      await client.query(
        `INSERT INTO provider_connections (id, definition, credential_source, origin)
         VALUES ($1, $2, 'stored', 'console')`,
        [
          id,
          JSON.stringify({
            kind: "anthropic",
            endpoint: "https://api.anthropic.invalid",
            auth: { kind: "api_key", stored: `connection:${id}` },
          }),
        ],
      );
      failed = await client
        .query("COMMIT")
        .then(() => "committed" as const, refusedBy);
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
    expect(failed).toEqual({
      code: "23514",
      constraint: "provider_connections_console_value",
    });
    expect(await exists("provider_connections", id)).toBe(false);
  });

  test("a console connection sealed in the same transaction commits", async () => {
    const id = `console-${randomUUID().slice(0, 8)}`;
    await db.transaction(async (tx) => {
      await tx.insert(providerConnections).values({
        id,
        definition: {
          kind: "anthropic",
          endpoint: "https://api.anthropic.invalid",
          auth: { kind: "api_key", stored: `connection:${id}` },
        },
        credentialSource: "stored",
        origin: "console",
      });
      await writeSecretInTx(
        tx,
        KEY,
        {
          workspaceId,
          owner: { kind: "connection", id },
          purpose: "settings_credential",
        },
        randomBytes(16).toString("hex"),
        null,
      );
    });
    expect(await exists("provider_connections", id)).toBe(true);
  });

  test("an imported row without its value commits and needs one", async () => {
    expect(
      await connection("imported", {
        kind: "api_key",
        stored: "connection:imported",
      }),
    ).toBe("accepted");
    const plan = await createPostgresSettingsDocumentStore(
      db,
      KEY,
    ).importEntries(
      parseSettingsDocument({
        version: 1,
        connections: {
          imported: {
            kind: "anthropic",
            endpoint: "https://api.anthropic.invalid",
            auth: { kind: "api_key", stored: true },
          },
        },
        repositories: {},
        mcp_servers: {},
      }),
      { dryRun: true, actor: null },
    );
    expect(plan).toMatchObject({
      outcome: "dry_run",
      conflicts: [],
      needs_value: ["connection:imported"],
    });
  });
});
