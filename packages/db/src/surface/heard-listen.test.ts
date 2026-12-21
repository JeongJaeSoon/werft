import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { BindingListen } from "@werft-ai/contracts";
import { effectiveListen } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { heardListen } from "./dm-rows.ts";
import { createPostgresSurfaceBindingStore } from "./surface-bindings.ts";

// What a channel hears is its own listen setting, except that an agent that
// does not speak first hears mentions alone where the channel would hear
// every message; the stored setting stays what the person chose.

let client: PGlite;
let db: Database;
const WORKSPACE = crypto.randomUUID();
const INSTALL = crypto.randomUUID();
const LISTENS = ["free", "mention", "off"] as const;

/** An agent with `proactiveEnabled` and a ready Slack channel set to `listen`. */
async function bound(listen: BindingListen, proactiveEnabled: boolean) {
  const agentId = crypto.randomUUID();
  const channelId = `C${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  await client.query(
    `INSERT INTO agents (id, workspace_id, managing_team_id, slug, name,
       status, proactive_enabled)
     VALUES ($1, $2, $3, $4, 'heard', 'active', $5)`,
    [
      agentId,
      WORKSPACE,
      crypto.randomUUID(),
      `heard-${agentId}`,
      proactiveEnabled,
    ],
  );
  await client.query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
       installation_id, external_surface_id, surface_kind, mode, listen,
       ceiling_actions, ceiling_disclosure, status)
     VALUES ($1, $2, $3, 'slack', $4, $5, 'public_channel', 'on', $6, '{}',
       'full', 'ready')`,
    [crypto.randomUUID(), WORKSPACE, agentId, INSTALL, channelId, listen],
  );
  return { agentId, channelId };
}

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  // The rows a row names are not what is under test; skip their foreign keys.
  await client.exec("SET session_replication_role = replica");
});

afterAll(async () => {
  await client.close();
});

describe("what a Slack channel hears", () => {
  test("an agent made before speaking first was a setting speaks first", async () => {
    const [column] = rowsOf<{ column_default: string; is_nullable: string }>(
      await db.execute(sql`
        SELECT column_default, is_nullable FROM information_schema.columns
        WHERE table_name = 'agents' AND column_name = 'proactive_enabled'`),
    );
    expect(column).toEqual({ column_default: "true", is_nullable: "NO" });
  });

  for (const listen of LISTENS) {
    for (const enabled of [true, false]) {
      test(`set to ${listen}, speaking first ${enabled}: the SQL hears what the platform says`, async () => {
        const { agentId } = await bound(listen, enabled);
        const [row] = rowsOf<{ heard: BindingListen }>(
          await db.execute(sql`
            SELECT ${heardListen("b")} AS heard FROM surface_bindings b
            WHERE b.agent_id = ${agentId}::uuid`),
        );
        expect(row?.heard).toBe(effectiveListen(listen, enabled));
      });
    }
  }

  test("an agent that does not speak first reads its every-message channel as mentions; the settings list keeps every message", async () => {
    const { agentId, channelId } = await bound("free", false);
    const store = createPostgresSurfaceBindingStore(db);
    expect((await store.findLiveSlackChannel(INSTALL, channelId))?.listen).toBe(
      "mention",
    );
    expect((await store.resolveSlackChannel(INSTALL, channelId))?.listen).toBe(
      "mention",
    );
    const [listed] = await store.list(WORKSPACE, agentId, 10);
    expect(listed?.listen).toBe("free");
  });

  test("an agent that speaks first reads its every-message channel as it is", async () => {
    const { channelId } = await bound("free", true);
    const store = createPostgresSurfaceBindingStore(db);
    expect((await store.findLiveSlackChannel(INSTALL, channelId))?.listen).toBe(
      "free",
    );
  });
});
