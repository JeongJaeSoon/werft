import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "../schema.ts";
import { sessions } from "../schema.ts";
import { createPostgresPullRequests } from "./pull-requests.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("postgres pull requests", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "pull_requests_it" });
    pool = new Pool({ connectionString: database.url, max: 4 });
    db = drizzle(pool, { schema });
  });

  afterAll(async () => {
    await pool?.end();
    await database?.drop();
  });

  test("two calls saving the same pull request at once record it once, and both answer it", async () => {
    const store = createPostgresPullRequests(db);
    const sessionId = crypto.randomUUID();
    await db.insert(sessions).values({
      id: sessionId,
      ownerId: "owner-pull",
      repoUrl: "https://github.com/acme/app.git",
      branch: "main",
      repositoryId: "app",
    });
    const save = () =>
      store.savePullRequest({
        ownerId: "owner-pull",
        sessionId,
        actor: {
          principal: { kind: "api_key", id: "key-asker" },
          actor_user_id: null,
          agent_id: null,
        },
        repositoryId: "app",
        number: 21,
        url: "https://github.com/acme/app/pull/21",
        title: null,
        head: "fix/retry",
        base: "main",
        created: true,
      });
    const saved = await Promise.all([save(), save(), save()]);
    expect(saved.map(({ created }) => created).sort()).toEqual([
      false,
      false,
      true,
    ]);
    const pulls = await store.listPullRequests("owner-pull", sessionId);
    expect(pulls).toHaveLength(1);
    expect(saved.map(({ pullRequest }) => pullRequest)).toEqual(
      saved.map(() => pulls[0]) as never,
    );
  });
});
