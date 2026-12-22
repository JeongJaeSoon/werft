import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER, readJournal } from "./migration-journal.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";

// By name: db:restack renumbers the migration and not this file.
const TAG =
  readJournal(MIGRATIONS_FOLDER).find((entry) =>
    entry.tag.endsWith("_first_experience_proactive"),
  )?.tag ?? "first_experience_proactive";

let client: PGlite;
let before: string;

afterEach(async () => {
  await client.close();
  rmSync(before, { recursive: true, force: true });
});

const bind = (id: string, extra = "") =>
  client.query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
       installation_id, external_surface_id, surface_kind, mode, listen,
       ceiling_actions, ceiling_disclosure, status${extra ? ", listen_changed_at, listen_changed_by, listen_changed_via" : ""})
     VALUES ($1, gen_random_uuid(), gen_random_uuid(), 'slack',
       gen_random_uuid(), $2, 'public_channel', 'on', 'free', '{}', 'full',
       'ready'${extra})`,
    [id, `C${id.slice(0, 8)}`],
  );

const outbox = (kind: string) =>
  client.query(
    `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
       installation_id, kind, channel_id, thread_ts, body, dedupe_key, status)
     VALUES (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
       gen_random_uuid(), gen_random_uuid(), $1, 'C0ROOM', '1.1', '{"text":"x"}',
       $2, 'sent')`,
    [kind, `k:${randomUUID()}`],
  );

describe("surface_binding_listen_changed", () => {
  test("rows already there get no stamp, the three columns go in together or not at all, and the listen_change kind is allowed", async () => {
    client = new PGlite();
    before = migrationsThrough(TAG, { exclusive: true });
    await migrate(drizzle(client), { migrationsFolder: before });
    await client.exec("SET session_replication_role = replica");
    const old = randomUUID();
    await bind(old);
    await expect(outbox("listen_change")).rejects.toThrow(
      /slack_outbox_kind_check/,
    );

    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });

    const { rows } = await client.query<{
      at: Date | null;
      by: string | null;
      via: string | null;
    }>(
      "SELECT listen_changed_at AS at, listen_changed_by AS by, listen_changed_via AS via FROM surface_bindings WHERE id = $1",
      [old],
    );
    expect(rows).toEqual([{ at: null, by: null, via: null }]);
    await bind(randomUUID(), `, now(), '${randomUUID()}', 'slack'`);
    await client
      .query(
        "UPDATE surface_bindings SET listen_changed_via = 'web' WHERE id = $1",
        [old],
      )
      .then(
        () => {
          throw new Error("a lone column was accepted");
        },
        (error: unknown) =>
          expect(String(error)).toMatch(
            /surface_bindings_listen_changed_check/,
          ),
      );
    await expect(
      bind(randomUUID(), `, now(), '${randomUUID()}', 'phone'`),
    ).rejects.toThrow(/surface_bindings_listen_changed_check/);
    await outbox("listen_change");
  }, 60_000);
});
