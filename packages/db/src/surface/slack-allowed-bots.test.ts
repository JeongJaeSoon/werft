import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { createPostgresSlackAppStore } from "./slack-apps.ts";

let client: PGlite;
let db: Database;
const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");

beforeAll(async () => {
  client = await migratedPGlite();
  // The rows the agent row names are not what is under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client.close();
});

test("the operator's allow adds a 21st bot on top of 20 saved", async () => {
  const workspaceId = randomUUID();
  const agentId = randomUUID();
  const twenty = Array.from({ length: 20 }, (_, i) => `U0BOT${i}`);
  await client.query(
    "INSERT INTO agents (id, workspace_id, slug, name, managing_team_id, slack_allowed_bot_user_ids) VALUES ($1, $2, 'notes', 'notes', $3, $4)",
    [agentId, workspaceId, randomUUID(), twenty],
  );
  const store = createPostgresSlackAppStore(db, key);
  const saved = await store.changeAllowedBotAsOperator({
    workspaceId,
    agentId,
    change: { action: "allow", botUserId: "U0BOT20" },
  });
  expect(saved).toEqual({ before: twenty, after: [...twenty, "U0BOT20"] });
  expect(
    (await store.getAllowedBots(workspaceId, agentId))?.allowedBotUserIds,
  ).toEqual([...twenty, "U0BOT20"]);
});
