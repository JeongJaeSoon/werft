import { expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { SecretKey } from "@werft-ai/platform";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "../migrate.ts";
import { MIGRATIONS_FOLDER } from "../migration-journal.ts";
import type { Database } from "../queries.ts";
import { migrationsThrough } from "../testing/migrations-through.ts";
import { createPostgresSlackAppStore } from "./slack-apps.ts";

test("an upgrade keeps a leftover `manual` app's row, and nothing lists or finds it", async () => {
  const workspaceId = randomUUID();
  const manual = randomUUID();
  const link = randomUUID();
  const client = new PGlite();
  const before = migrationsThrough("20261226193415_baseline");
  try {
    await migrate(drizzle(client), { migrationsFolder: before });
    // The workspace the rows name is not what is under test.
    await client.exec("SET session_replication_role = replica");
    for (const [id, kind] of [
      [manual, "manual"],
      [link, "link"],
    ])
      await client.query(
        `INSERT INTO slack_apps (id, workspace_id, kind, state, app_id, client_id, redirect_url)
         VALUES ($1, $2, $3, 'created', $4, '2000.1', 'https://console.example.test')`,
        [id, workspaceId, kind, `A0${kind}`],
      );
    const stored = async () =>
      (
        await client.query(
          "SELECT id, kind, state, app_id FROM slack_apps ORDER BY kind",
        )
      ).rows;
    const rows = await stored();
    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
    expect(await stored()).toEqual(rows);

    const store = createPostgresSlackAppStore(
      drizzle(client) as unknown as Database,
      SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
    );
    expect(await store.find(workspaceId, manual)).toBeNull();
    expect((await store.find(workspaceId, link))?.id).toBe(link);
    expect(
      (await store.listMade(workspaceId)).map(({ app }) => app.id),
    ).toEqual([link]);
    await client.exec("UPDATE slack_apps SET state = 'deleting'");
    expect(
      (await store.listLeftInSlack(workspaceId)).map(({ app }) => app.id),
    ).toEqual([link]);
  } finally {
    await client.close();
    rmSync(before, { recursive: true, force: true });
  }
});
