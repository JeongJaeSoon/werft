import { expect, test } from "bun:test";
import { readWerftConfig } from "@werft-ai/platform";
import { testDatabaseUrl, withTempDatabase } from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "../schema.ts";
import { createPostgresWerftConfigMemory } from "./repository-configs.ts";

test.skipIf(!testDatabaseUrl())(
  "PostgreSQL keeps a newer config when a slow earlier lookup reports absence last",
  async () => {
    await withTempDatabase(async ({ url }) => {
      const pool = new Pool({ connectionString: url });
      try {
        const db = drizzle(pool, { schema });
        const id = crypto.randomUUID();
        const key = { workspaceId: id, repositoryId: "web", branch: "main" };
        await db
          .insert(schema.workspaces)
          .values({ id, slug: id, name: "test" });
        await db.insert(schema.catalogRepositories).values({
          id: "web",
          owner: "acme",
          name: "web",
          branch: "main",
          url: "https://github.com/acme/web.git",
          source: "seed",
        });
        const memory = createPostgresWerftConfigMemory(db);
        const started = Promise.withResolvers<void>();
        const resume = Promise.withResolvers<void>();
        const earlier = readWerftConfig(
          {
            memory,
            logger: { warn: () => {} },
            now: () => new Date(1000),
            repository: async () => ({
              async getBranchHead() {
                started.resolve();
                await resume.promise;
                return { commitSha: "old", treeSha: "root" };
              },
              readTree: async () => ({ entries: [], truncated: false }),
              readBlob: async () => {
                throw new Error("no file");
              },
            }),
          },
          key,
        );
        await started.promise;
        const config = {
          version: 1,
          docker: true,
          tools: {},
          env: {},
          setup: [],
          start: [],
        } as const;
        await memory.record(key, {
          startedAt: new Date(2000),
          outcome: "ok",
          reason: null,
          line: null,
          headCommit: "new",
          good: { kind: "set", commit: "new", config, at: new Date(2000) },
        });
        resume.resolve();
        expect((await earlier).outcome).toBe("absent");
        expect(await memory.read(key)).toMatchObject({
          outcome: "ok",
          headCommit: "new",
          good: { commit: "new", config },
        });
      } finally {
        await pool.end();
      }
    });
  },
  60_000,
);
