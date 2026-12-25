import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresMemoryRefusalListStore } from "./memory/refusal-list.ts";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER } from "./migration-journal.ts";
import type { Database } from "./queries.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";

const CAUSE = "0448_memory_harvest_refusal_cause";
const workspaceId = randomUUID();
const agentId = randomUUID();

// The columns a control host from before the cause writes, as it writes them.
const oldInsert = (client: PGlite, path: string, sha: string, reason: string) =>
  client.query(
    `INSERT INTO memory_harvest_refusals
       (workspace_id, agent_id, path, body_sha256, reason, session_id, turn_id)
     VALUES ($1, $2, $3, $4, $5, NULL, NULL)
     ON CONFLICT (agent_id, path, body_sha256)
     DO UPDATE SET reason = excluded.reason, session_id = excluded.session_id,
       turn_id = excluded.turn_id, last_at = now()`,
    [workspaceId, agentId, path, sha.repeat(64), reason],
  );

const causes = async (client: PGlite) =>
  Object.fromEntries(
    (
      await client.query<{ path: string; cause: string | null }>(
        "SELECT path, cause FROM memory_harvest_refusals WHERE agent_id = $1",
        [agentId],
      )
    ).rows.map((row) => [row.path, row.cause]),
  );

const refusedBy = async (statement: Promise<unknown>) =>
  (
    (await statement.then(
      () => undefined,
      (error: unknown) => error,
    )) as { code?: string; constraint?: string } | undefined
  )?.constraint;

describe("0448 memory harvest refusal cause", () => {
  let client: PGlite;
  let older: PGlite;
  let before: string;

  beforeAll(async () => {
    before = migrationsThrough(CAUSE, { exclusive: true });
    client = new PGlite();
    await migrate(drizzle(client), { migrationsFolder: before });
    await client.exec("SET session_replication_role = replica");
    await oldInsert(client, "big.md", "a", "size");
    await oldInsert(client, "keys.md", "b", "secret");
    await oldInsert(client, "(turn)", "c", "no_turn");
    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
    older = new PGlite();
    await migrate(drizzle(older), { migrationsFolder: before });
  }, 120_000);

  afterAll(async () => {
    await client?.close();
    await older?.close();
    rmSync(before, { recursive: true, force: true });
  });

  test("every row from before stays, with no cause", async () => {
    expect(await causes(client)).toEqual({
      "(turn)": null,
      "big.md": null,
      "keys.md": null,
    });
  });

  test("a control host from before writes beside it, its rows with no cause, and its upsert keeps a cause a newer one recorded", async () => {
    await oldInsert(client, "late.md", "d", "size");
    await client.query(
      `INSERT INTO memory_harvest_refusals
         (workspace_id, agent_id, path, body_sha256, reason, cause)
       VALUES ($1, $2, 'merged.md', $3, 'size', 'merged')`,
      [workspaceId, agentId, "e".repeat(64)],
    );
    await oldInsert(client, "merged.md", "e", "size");
    expect(await causes(client)).toMatchObject({
      "late.md": null,
      "merged.md": "merged",
    });
  });

  test("a cause is one of three, and only on a size refusal", async () => {
    const insert = (path: string, reason: string, cause: string) =>
      client.query(
        `INSERT INTO memory_harvest_refusals
           (workspace_id, agent_id, path, body_sha256, reason, cause)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [workspaceId, agentId, path, "f".repeat(64), reason, cause],
      );
    for (const [path, cause] of [
      ["c1.md", "handed_in"],
      ["c2.md", "merged"],
      ["c3.md", "held_apart"],
    ] as const) {
      await insert(path, "size", cause);
    }
    expect(await refusedBy(insert("c4.md", "secret", "merged"))).toBe(
      "memory_harvest_refusals_cause_check",
    );
    expect(await refusedBy(insert("c5.md", "size", "other"))).toBe(
      "memory_harvest_refusals_cause_check",
    );
  });

  test("the migration runs again over itself", async () => {
    const statements = readFileSync(
      join(MIGRATIONS_FOLDER, `${CAUSE}.sql`),
      "utf8",
    ).split("--> statement-breakpoint");
    for (const statement of statements) await client.exec(statement);
    expect(await causes(client)).toMatchObject({ "merged.md": "merged" });
  });

  test("a control host with the cause reads a database from before as an error, never as rows with no cause", async () => {
    const store = createPostgresMemoryRefusalListStore(
      drizzle(older) as unknown as Database,
      "disabled",
    );
    await expect(
      store.page({
        workspaceId,
        agentId,
        cursor: undefined,
        limit: 50,
        viewer: { userId: null, apiKeyId: null, agentIds: [] },
      }),
    ).rejects.toThrow();
  });
});
