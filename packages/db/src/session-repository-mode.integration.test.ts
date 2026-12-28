import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { AcceptSessionInput } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import {
  createPostgresSessionReader,
  createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork,
} from "./index.ts";
import * as schema from "./schema.ts";
import { sessions } from "./schema.ts";
import { fixtureRelease, TEST_MODEL } from "./testing/spec-pins.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

const LIMITS = { storageLimitBytes: 1e15 };

integration("sessions.repository_mode", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;

  beforeEach(async () => {
    database = await createTempDatabase({ prefix: "repository_mode_it" });
    pool = new Pool({ connectionString: database.url, max: 2 });
    db = drizzle(pool, { schema });
  }, 60_000);

  afterEach(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  test("the CHECK refuses a row whose columns disagree with its mode", async () => {
    const insert = (row: {
      mode: string;
      repositoryId: string | null;
      repoUrl: string | null;
      branch: string | null;
    }) =>
      pool.query(
        `INSERT INTO sessions (id, owner_id, repository_mode, repository_id, repo_url, branch)
         VALUES ($1, 'owner', $2, $3, $4, $5)`,
        [randomUUID(), row.mode, row.repositoryId, row.repoUrl, row.branch],
      );
    const url = "https://example.invalid/a.git";

    await insert({
      mode: "none",
      repositoryId: null,
      repoUrl: null,
      branch: null,
    });
    await insert({
      mode: "repository",
      repositoryId: null,
      repoUrl: url,
      branch: "main",
    });

    for (const refused of [
      {
        mode: "repository",
        repositoryId: "repo-a",
        repoUrl: null,
        branch: "main",
      },
      {
        mode: "repository",
        repositoryId: "repo-a",
        repoUrl: url,
        branch: null,
      },
      { mode: "none", repositoryId: "repo-a", repoUrl: null, branch: null },
      { mode: "none", repositoryId: null, repoUrl: url, branch: null },
      { mode: "none", repositoryId: null, repoUrl: null, branch: "main" },
      { mode: "other", repositoryId: null, repoUrl: null, branch: null },
    ]) {
      await expect(insert(refused)).rejects.toThrow(
        "sessions_repository_mode_check",
      );
    }
    expect(await db.select({ id: sessions.id }).from(sessions)).toHaveLength(2);
  });

  test('"none" is accepted as a session without a repository, a refused pair is not', async () => {
    const inputs = createPostgresSessionUnitOfWork(db);
    const accept = async (repository: AcceptSessionInput["repository"]) =>
      inputs.acceptInputAtomic({
        principal: { ownerId: randomUUID() },
        idempotencyKey: randomUUID(),
        payloadHash: randomUUID(),
        agentReleaseId: await fixtureRelease(db),
        model: TEST_MODEL,
        repository,
        message: "hello",
        limits: LIMITS,
      });

    expect(await accept(null)).toEqual({ outcome: "unsupported" });
    expect(await db.select().from(sessions)).toEqual([]);

    const without = await accept("none");
    if (without.outcome !== "accepted") throw new Error(without.outcome);
    const [none] = await db
      .select({
        repositoryMode: sessions.repositoryMode,
        repositoryId: sessions.repositoryId,
        repoUrl: sessions.repoUrl,
        branch: sessions.branch,
      })
      .from(sessions)
      .where(eq(sessions.id, without.response.session_id));
    expect(none).toEqual({
      repositoryMode: "none",
      repositoryId: null,
      repoUrl: null,
      branch: null,
    });

    const accepted = await accept({
      id: "repo-a",
      url: "https://example.invalid/a.git",
      branch: "main",
    });
    if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
    const [row] = await db
      .select({ repositoryMode: sessions.repositoryMode })
      .from(sessions)
      .where(eq(sessions.id, accepted.response.session_id));
    expect(row).toEqual({ repositoryMode: "repository" });
  });

  test("the attached list is written as given and read back, null when not given", async () => {
    const inputs = createPostgresSessionUnitOfWork(db);
    const reader = createPostgresSessionReader(db);
    const ownerId = randomUUID();
    const accept = async (attachedRepositoryIds?: string[]) =>
      inputs.acceptInputAtomic({
        principal: { ownerId },
        idempotencyKey: randomUUID(),
        payloadHash: randomUUID(),
        agentReleaseId: await fixtureRelease(db),
        model: TEST_MODEL,
        repository: {
          id: "repo-a",
          url: "https://example.invalid/a.git",
          branch: "main",
        },
        ...(attachedRepositoryIds === undefined
          ? {}
          : { attachedRepositoryIds }),
        message: "hello",
        limits: LIMITS,
      });
    const read = async (attached?: string[]) => {
      const accepted = await accept(attached);
      if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
      return (await reader.getSession(ownerId, accepted.response.session_id))
        ?.attached_repository_ids;
    };

    expect(await read(["repo-b", "repo-c"])).toEqual(["repo-b", "repo-c"]);
    expect(await read([])).toEqual([]);
    expect(await read()).toBeNull();
  });

  test("a session without a repository keeps an attached list", async () => {
    const inputs = createPostgresSessionUnitOfWork(db);
    const reader = createPostgresSessionReader(db);
    const ownerId = randomUUID();
    const read = async (attachedRepositoryIds?: string[]) => {
      const accepted = await inputs.acceptInputAtomic({
        principal: { ownerId },
        idempotencyKey: randomUUID(),
        payloadHash: randomUUID(),
        agentReleaseId: await fixtureRelease(db),
        model: TEST_MODEL,
        repository: "none",
        ...(attachedRepositoryIds === undefined
          ? {}
          : { attachedRepositoryIds }),
        message: "hello",
        limits: LIMITS,
      });
      if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
      const session = await reader.getSession(
        ownerId,
        accepted.response.session_id,
      );
      return {
        repository: session?.repository_id,
        attached: session?.attached_repository_ids,
      };
    };

    expect(await read(["repo-b"])).toEqual({
      repository: null,
      attached: ["repo-b"],
    });
    expect(await read()).toEqual({ repository: null, attached: null });
  });
});
