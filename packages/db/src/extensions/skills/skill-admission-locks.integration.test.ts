import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { AcceptSessionInput } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { createSessionUnitOfWorkWithoutSurface } from "../../index.ts";
import type { Database } from "../../queries.ts";
import * as schema from "../../schema.ts";
import {
  skillGitSources,
  skillRepositories,
  skillRepositorySkills,
} from "../../schema.ts";
import { waitsOn } from "../../testing/lock-wait.ts";
import { idOf, person } from "../../testing/people.ts";
import { slackAcceptanceStage } from "../../testing/slack-acceptance.ts";
import { plainStart } from "../../testing/start-askers.ts";
import { createPostgresSkillRepositoryStore } from "./skill-repositories.ts";

// What only separate connections show: a session's start holds the rows of
// its repository skills, so a switch off or a removal and the start wait for
// each other. PGlite runs one statement at a time.

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("a session's start and its skills' switch on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "skill_admission_it" });
    pool = new Pool({
      connectionString: database.url,
      max: 8,
      options: "-c lock_timeout=10000",
    });
    db = drizzle(pool, { schema }) as unknown as Database;
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  async function repositorySkill() {
    const stage = await slackAcceptanceStage(db);
    const { workspaceId } = stage;
    const owner = await person(db, workspaceId, "owner");
    const connectionId = randomUUID();
    await pool.query(
      `INSERT INTO github_apps (id, workspace_id, role, app_id, slug, name, html_url, api_base)
       VALUES ($1, $2, 'author', 54, 's', 'n', 'https://github.com/apps/s', 'https://api.github.com')`,
      [connectionId, workspaceId],
    );
    const repositoryId = randomUUID();
    await db.insert(skillRepositories).values({
      id: repositoryId,
      workspaceId,
      repositoryId: 7,
      repository: "anthropics/skills",
      sourceName: "skills",
      ref: "main",
      connectionId,
      installationId: 40,
      ownerId: 70,
      createdBy: idOf(owner),
    });
    const skillId = randomUUID();
    await db.insert(skillRepositorySkills).values({
      id: skillId,
      skillRepositoryId: repositoryId,
      path: "skills/pdf",
      name: "pdf",
      treeSha: "c".repeat(40),
      fileCount: 1,
      totalBytes: 10,
      hasScripts: false,
      enabled: true,
      enabledBy: idOf(owner),
      enabledAt: new Date(),
      enableGrantId: randomUUID(),
    });
    await db.insert(skillGitSources).values({
      workspaceId,
      name: "skills:pdf",
      connectionId,
      installationId: 40,
      access: "public",
      repositoryId: 7,
      repository: "anthropics/skills",
      path: "skills/pdf",
      ref: "main",
      syncEnabled: false,
      repositorySourceId: repositoryId,
      createdBy: idOf(owner),
    });
    const extensions = [
      {
        bundle_id: randomUUID(),
        name: "skills:pdf",
        digest: `sha256:${"a".repeat(64)}`,
        scope: "agent" as const,
      },
    ];
    const start = (): AcceptSessionInput => ({
      ...plainStart(stage, stage.caller),
      extensions,
    });
    return { workspaceId, owner, repositoryId, skillId, extensions, start };
  }

  const accept = async (input: AcceptSessionInput) => {
    const made =
      await createSessionUnitOfWorkWithoutSurface(db).acceptInputAtomic(input);
    if (made.outcome !== "accepted") throw new Error(made.outcome);
    return made.response;
  };

  test.each([
    [
      "switch off",
      "UPDATE skill_repository_skills SET enabled = false, enabled_by = NULL, enabled_at = NULL, enable_grant_id = NULL WHERE skill_repository_id = $1",
    ],
    [
      "removal",
      "UPDATE skill_repositories SET removed_at = now(), removed_by = created_by WHERE id = $1",
    ],
  ])(
    "a start waits for a %s still to commit, and leaves the skill out",
    async (_name, change) => {
      const s = await repositorySkill();
      const writer = await pool.connect();
      let starting: ReturnType<typeof accept> | undefined;
      try {
        await writer.query("BEGIN");
        const { rows } = await writer.query<{ pid: number }>(
          "SELECT pg_backend_pid() AS pid",
        );
        await writer.query(change, [s.repositoryId]);
        let settled = false;
        starting = accept(s.start()).finally(() => {
          settled = true;
        });
        expect(await waitsOn(db, rows[0]?.pid ?? 0, () => settled)).toBe(true);
        await writer.query("COMMIT");
        expect((await starting).extensions).toBeUndefined();
      } finally {
        await writer.query("ROLLBACK").catch(() => {});
        writer.release();
        await starting?.catch(() => {});
      }
    },
    60_000,
  );

  test("starts, a switch off and a removal at once all end without deadlock", async () => {
    for (let round = 0; round < 10; round++) {
      const s = await repositorySkill();
      const store = createPostgresSkillRepositoryStore(db);
      const results = await Promise.allSettled([
        accept(s.start()),
        accept(s.start()),
        store.setSwitch({
          receiptId: randomUUID(),
          workspaceId: s.workspaceId,
          principal: s.owner,
          id: s.repositoryId,
          skillId: s.skillId,
          enabled: false,
        }),
        store.remove({
          receiptId: randomUUID(),
          workspaceId: s.workspaceId,
          principal: s.owner,
          id: s.repositoryId,
        }),
        accept(s.start()),
      ]);
      expect(results.filter((one) => one.status === "rejected")).toEqual([]);
      expect((await accept(s.start())).extensions).toBeUndefined();
    }
  }, 120_000);
});
