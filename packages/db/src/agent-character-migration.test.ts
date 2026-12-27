import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import {
  AGENT_CHARACTER_KIND_VALUES,
  agentCharacterSchema,
} from "@werft-ai/contracts";
import { drizzle } from "drizzle-orm/pglite";
import { characterFor, characterOf } from "./agents/agent-character.ts";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER, readJournal } from "./migration-journal.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";

const TAG =
  readJournal(MIGRATIONS_FOLDER).find((entry) =>
    entry.tag.endsWith("_agent_character"),
  )?.tag ?? "agent_character";
const KINDS = AGENT_CHARACTER_KIND_VALUES.length;
const workspaceId = randomUUID();

let client: PGlite;
let before: string;

/** As an API before the columns writes one. */
const insertAgent = async (slug: string, status = "active") => {
  const id = randomUUID();
  await client.query(
    `INSERT INTO agents (id, workspace_id, slug, name, managing_team_id, status, created_at)
     VALUES ($1, $2, $3, $3, gen_random_uuid(), $4, now())`,
    [id, workspaceId, slug, status],
  );
  return id;
};

const stored = async () =>
  (
    await client.query<{
      id: string;
      status: string;
      kind: string | null;
      color: string | null;
    }>(
      `SELECT id, status, character_kind AS kind, character_color AS color
       FROM agents ORDER BY created_at, id`,
    )
  ).rows;

beforeAll(async () => {
  client = new PGlite();
  before = migrationsThrough(TAG, { exclusive: true });
  await migrate(drizzle(client), { migrationsFolder: before });
  // The rows an agent names are not what is under test.
  await client.exec("SET session_replication_role = replica");
  await insertAgent("archived", "archived");
  for (let at = 0; at < 2 * KINDS; at += 1) await insertAgent(`agent-${at}`);
  await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
});

afterAll(async () => {
  await client.close();
  rmSync(before, { recursive: true, force: true });
});

test("every agent there was has one, and no two in use share it", async () => {
  const agents = await stored();
  expect(agents).toHaveLength(2 * KINDS + 1);
  const [inUse = [], archived = []] = [true, false].map((active) =>
    agents
      .filter(({ status }) => (status === "active") === active)
      .map(({ kind, color }) => agentCharacterSchema.parse({ kind, color })),
  );
  expect(archived).toHaveLength(1);
  expect(new Set(inUse.map(({ kind, color }) => `${kind} ${color}`)).size).toBe(
    2 * KINDS,
  );
  // All 20 kinds, each in its own color, before any comes again.
  const first = inUse.slice(0, KINDS);
  expect(new Set(first.map(({ kind }) => kind)).size).toBe(KINDS);
  for (const { kind, color } of first) {
    const at = AGENT_CHARACTER_KIND_VALUES.indexOf(kind);
    const id = `${at.toString(16).padStart(8, "0")}-0000-4000-8000-000000000000`;
    expect(characterFor(id)).toEqual({ kind, color });
  }
});

test("migrating again changes none", async () => {
  const agents = await stored();
  await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
  expect(await stored()).toEqual(agents);
});

test("an agent an older API makes is stored without one and always reads as the same", async () => {
  const id = await insertAgent("made-by-older");
  const row = (await stored()).find((agent) => agent.id === id);
  expect(row).toMatchObject({ kind: null, color: null });
  const read = () =>
    characterOf({ id, characterKind: null, characterColor: null });
  expect(agentCharacterSchema.parse(read())).toEqual(read());
});

test.each([
  ["a kind not on the list", "dragon", "red"],
  ["a color not on the list", "boat", "#dd3b3d"],
  ["a kind without a color", "boat", null],
  ["a color without a kind", null, "red"],
])("%s is refused", async (_, kind, color) => {
  await expect(
    client.query(
      "UPDATE agents SET character_kind = $1, character_color = $2",
      [kind, color],
    ),
  ).rejects.toThrow("agents_character_check");
});
