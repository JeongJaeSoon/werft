import { afterAll, describe, expect, test } from "bun:test";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { seedLoginProvider } from "@werft-ai/db/testing/login-provider";
import { databasePolicy } from "@werft-ai/db/testing/policy";
import {
  createTempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { staleAgentApp } from "../testing/stale-agent-app.ts";
import { main } from "./main.ts";
import { memberNoticeWorld } from "./test-support/member-notices.ts";

const { slack, keyHex, step, world } = memberNoticeWorld(databasePolicy);

afterAll(() => {
  slack.stop();
});

/** Runs `use` over a new database, with `count` pools of its own on it. */
async function withPools(
  count: number,
  use: (dbs: [Database, ...Database[]], url: string) => Promise<void>,
) {
  const database = await createTempDatabase({ prefix: "member_notices" });
  const pools = Array.from(
    { length: count },
    () => new Pool({ connectionString: database.url, max: 2 }),
  );
  try {
    const dbs = pools.map(
      (pool) => drizzle(pool, { schema: tables }) as unknown as Database,
    );
    await use(dbs as [Database, ...Database[]], database.url);
  } finally {
    await Promise.all(pools.map((pool) => pool.end()));
    await database.drop();
  }
}

describe.skipIf(testDatabaseUrl() === undefined)("member notices", () => {
  test("several `slack` roles at once send each notice once", async () => {
    await withPools(4, async (dbs) => {
      const w = await world(dbs[0]);
      await w.transfer();
      for (let i = 0; i < 6; i += 1) await w.revokeKey();
      await Promise.all(dbs.map((db) => step(db)));
      await step(dbs[0]);
      expect(w.told(w.from)).toHaveLength(1);
      expect(w.told(w.to)).toHaveLength(7);
      expect(new Set(await w.statuses())).toEqual(new Set(["sent"]));
    });
  }, 60_000);

  test("several `slack` roles of a new version at once tell each owner of the apps to approve once", async () => {
    await withPools(4, async (dbs) => {
      const w = await world(dbs[0]);
      for (let i = 0; i < 3; i += 1) await staleAgentApp(dbs[0], w.workspaceId);
      await Promise.all(dbs.map((db) => step(db)));
      await step(dbs[0]);
      expect(w.told(w.from)).toHaveLength(1);
      expect(w.told(w.to)).toHaveLength(1);
      expect(await w.statuses()).toEqual(["sent", "sent"]);
    });
  }, 60_000);

  test("the role's pass sends them, once", async () => {
    await withPools(1, async ([db], url) => {
      const w = await world(db);
      await w.transfer();
      const linked = await w.connectLogin(
        await seedLoginProvider(db, {
          issuer: "https://keycloak.example.invalid",
        }),
      );
      expect(linked.outcome).toBe("linked");
      const pass = () =>
        main({
          DATABASE_URL: url,
          PLATFORM_SECRET_KEY: keyHex,
          INSTALLATION_PROFILE: "test",
          MOCK_SLACK_API_URL: slack.url,
        });
      // The role waits until the API has carried out the recorded deletions.
      await schema.markDeletionsReplayed(db, await schema.servedBy(db));
      await pass();
      await pass();
      expect(w.told(w.from)).toHaveLength(1);
      expect(w.told(w.to)).toHaveLength(2);
    });
  }, 60_000);
});
