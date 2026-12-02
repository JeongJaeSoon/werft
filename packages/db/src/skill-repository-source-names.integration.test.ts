import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { scopesForRole } from "@werft-ai/contracts";
import {
  callerFor,
  EXTENSION_MANAGER_ROLES,
  sourceKeyOf,
  sourceNamesFor,
} from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { createPostgresSkillRepositoryStore } from "./extensions/skills/skill-repositories.ts";
import * as schema from "./schema.ts";
import { memberships, skillRepositories, users, workspaces } from "./schema.ts";

// Registrations sent at once, on connections of their own: the workspace's
// source-name lock is what keeps two of them from taking names of one key.
// Without it they read the same rows, and either both write (two names, one
// key) or the unique index refuses one (an error, not a 409).

const integration = testDatabaseUrl() ? describe : describe.skip;
const ROUNDS = 8;
const A62 = "a".repeat(62);

integration("source names of registrations sent at once", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;
  let repositoryId = 1_000;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "source_names_it" });
    pool = new Pool({ connectionString: database.url, max: 12 });
    db = drizzle(pool, { schema });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  async function workspace() {
    const workspaceId = randomUUID();
    const slug = `ws-${workspaceId.slice(0, 8)}`;
    await db.insert(workspaces).values({ id: workspaceId, slug, name: slug });
    const connectionId = randomUUID();
    await pool.query(
      `INSERT INTO github_apps (id, workspace_id, role, app_id, slug, name, html_url, api_base)
       VALUES ($1, $2, 'author', 54, 's', 'n', 'https://github.com/apps/s', 'https://api.github.com')`,
      [connectionId, workspaceId],
    );
    const userId = randomUUID();
    await db.insert(users).values({
      id: userId,
      email: `admin-${userId}@example.invalid`,
      displayName: "admin",
    });
    await db.insert(memberships).values({ workspaceId, userId, role: "admin" });
    const principal = callerFor(
      {
        kind: "user",
        id: userId,
        workspace_id: workspaceId,
        role: "admin",
        scopes: [...scopesForRole("admin")],
      },
      { kind: "web" },
      randomUUID(),
    );
    return { workspaceId, connectionId, principal };
  }

  /** Each registration's outcome, or the error it threw. */
  async function atOnce(repositories: string[]) {
    const store = createPostgresSkillRepositoryStore(db);
    const at = await workspace();
    const outcomes = await Promise.all(
      repositories.map((repository) => {
        repositoryId += 1;
        return store
          .register({
            workspaceId: at.workspaceId,
            id: randomUUID(),
            receiptId: randomUUID(),
            principal: at.principal,
            managerRoles: EXTENSION_MANAGER_ROLES,
            url: `https://github.com/${repository}`,
            github: { repositoryId, repository, ownerId: repositoryId },
            sourceNames: sourceNamesFor(repository),
            ref: "main",
            connectionId: at.connectionId,
            installationId: 40,
            access: "public",
            read: {
              discovery: "folders" as const,
              plugins: [],
              commit: "a".repeat(40),
              license: null,
              entries: [],
            },
            at: new Date(),
          })
          .then(
            (result) => result.outcome,
            (error: unknown) => `threw: ${String(error).slice(0, 120)}`,
          );
      }),
    );
    const names = (
      await db
        .select({ sourceName: skillRepositories.sourceName })
        .from(skillRepositories)
        .where(eq(skillRepositories.workspaceId, at.workspaceId))
    ).map((row) => row.sourceName);
    return { outcomes: outcomes.sort(), keys: names.map(sourceKeyOf) };
  }

  test.each([
    [
      "first names of one key: each takes a name of its own",
      ["a1/tools", "b2/Tools", "c3/TOOLS", "d4/tools_"],
      ["registered", "registered", "registered", "registered"],
    ],
    [
      "both names of one key: two are refused",
      ["acme/tools", "ACME/Tools", "Acme/TOOLS", "acme/tools."],
      ["registered", "registered", "source_name_taken", "source_name_taken"],
    ],
    [
      "names of one key only once cut to 63",
      [`one/${A62}-tail`, `acme/${A62}`],
      ["registered", "registered"],
    ],
  ])(
    "%s, never two names of one key and never an error",
    async (_case, repositories, expected) => {
      for (let round = 0; round < ROUNDS; round++) {
        const { outcomes, keys } = await atOnce(repositories);
        expect(outcomes).toEqual(expected);
        expect(keys.length).toBe(new Set(keys).size);
      }
    },
    120_000,
  );
});
