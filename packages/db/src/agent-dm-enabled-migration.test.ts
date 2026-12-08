import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER, readJournal } from "./migration-journal.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";

// By name: db:restack renumbers the migration and not this file.
const TAG =
  readJournal(MIGRATIONS_FOLDER).find((entry) =>
    entry.tag.endsWith("_agent_dm_enabled"),
  )?.tag ?? "agent_dm_enabled";

let client: PGlite;
let before: string;

const insertAgent = async (slug: string) =>
  (
    await client.query<{ id: string }>(
      `INSERT INTO agents (id, workspace_id, slug, name, managing_team_id)
       VALUES (gen_random_uuid(), gen_random_uuid(), $1, $1, gen_random_uuid())
       RETURNING id`,
      [slug],
    )
  ).rows[0]?.id as string;

const insertBinding = (
  agentId: string,
  row: { kind: "dm" | "public_channel"; mode: "on" | "off"; revoked?: true },
) =>
  client.query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
       installation_id, external_surface_id, surface_kind, mode,
       ceiling_actions, ceiling_disclosure, status, revoked_at)
     SELECT gen_random_uuid(), a.workspace_id, a.id, 'slack', gen_random_uuid(),
       $2, $3, $4, ARRAY[]::text[], 'summary', $5, $6
     FROM agents a WHERE a.id = $1`,
    [
      agentId,
      row.kind === "dm" ? null : "C0CHANNEL",
      row.kind,
      row.mode,
      row.revoked ? "revoked" : "ready",
      row.revoked ? new Date().toISOString() : null,
    ],
  );

const settingOf = async (slug: string) =>
  (
    await client.query<{ dm_enabled: boolean }>(
      "SELECT dm_enabled FROM agents WHERE slug = $1",
      [slug],
    )
  ).rows;

beforeAll(async () => {
  client = new PGlite();
  before = migrationsThrough(TAG, { exclusive: true });
  await migrate(drizzle(client), { migrationsFolder: before });
  // The rows a binding names are not what is under test.
  await client.exec("SET session_replication_role = replica");
  await insertAgent("no-install");
  await insertBinding(await insertAgent("dm-on"), { kind: "dm", mode: "on" });
  await insertBinding(await insertAgent("dm-off"), { kind: "dm", mode: "off" });
  const both = await insertAgent("two-installs");
  await insertBinding(both, { kind: "dm", mode: "on" });
  await insertBinding(both, { kind: "dm", mode: "off" });
  const allOn = await insertAgent("two-installs-on");
  await insertBinding(allOn, { kind: "dm", mode: "on" });
  await insertBinding(allOn, { kind: "dm", mode: "on" });
  await insertBinding(await insertAgent("revoked-off"), {
    kind: "dm",
    mode: "off",
    revoked: true,
  });
  await insertBinding(await insertAgent("channel-off"), {
    kind: "public_channel",
    mode: "off",
  });
  await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
});

afterAll(async () => {
  await client.close();
  rmSync(before, { recursive: true, force: true });
});

describe("the agent's one-to-one conversation setting, moved from its DM rows", () => {
  test("an agent with no Slack install keeps it on", async () => {
    expect(await settingOf("no-install")).toEqual([{ dm_enabled: true }]);
  });

  test("a live DM row on keeps it on", async () => {
    expect(await settingOf("dm-on")).toEqual([{ dm_enabled: true }]);
  });

  test("a live DM row off turns it off", async () => {
    expect(await settingOf("dm-off")).toEqual([{ dm_enabled: false }]);
  });

  test("of two installs, one DM row off turns it off", async () => {
    expect(await settingOf("two-installs")).toEqual([{ dm_enabled: false }]);
  });

  test("of two installs, both DM rows on keep it on", async () => {
    expect(await settingOf("two-installs-on")).toEqual([{ dm_enabled: true }]);
  });

  test("a revoked DM row off is not read", async () => {
    expect(await settingOf("revoked-off")).toEqual([{ dm_enabled: true }]);
  });

  test("a channel row off is not read", async () => {
    expect(await settingOf("channel-off")).toEqual([{ dm_enabled: true }]);
  });

  test("an agent made after starts with it on", async () => {
    await insertAgent("made-after");
    expect(await settingOf("made-after")).toEqual([{ dm_enabled: true }]);
  });
});
