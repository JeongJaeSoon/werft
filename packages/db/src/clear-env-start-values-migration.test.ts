import { afterAll, beforeAll, expect, test } from "bun:test";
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
    entry.tag.endsWith("_clear_env_start_values"),
  )?.tag ?? "clear_env_start_values";

let client: PGlite;
let before: string;
// No later one: the column is dropped since.
let through: string;

const value = `FAKE-SECRET-${randomUUID()}`;
const entry = { name: "REGION", scope: "agent", kind: "plain", version: 3 };
const copy = {
  entries: [{ ...entry, value }],
  skipped: [],
  captured_at: "2026-11-01T00:00:00.000Z",
};
const stripped = { ...copy, entries: [entry] };

const held = {
  open: { admission: "active", envStart: copy, left: stripped },
  closed: { admission: "closed", envStart: copy, left: stripped },
  // Not the shape the accept wrote, so it goes whole.
  unreadable: { admission: "active", envStart: { value }, left: null },
  alreadyStripped: {
    admission: "active",
    envStart: stripped,
    left: stripped,
  },
  none: { admission: "active", envStart: null, left: null },
};
const ids = Object.fromEntries(
  Object.keys(held).map((name) => [name, randomUUID()]),
);

const envStarts = async () =>
  Object.fromEntries(
    (
      await client.query<{ id: string; env_start: unknown }>(
        "SELECT id, env_start FROM sessions",
      )
    ).rows.map((row) => [row.id, row.env_start]),
  );

beforeAll(async () => {
  client = new PGlite();
  before = migrationsThrough(TAG, { exclusive: true });
  await migrate(drizzle(client), { migrationsFolder: before });
  for (const [name, { admission, envStart }] of Object.entries(held)) {
    await client.query(
      `INSERT INTO sessions (id, owner_id, repo_url, branch, admission_state, env_start)
       VALUES ($1, 'owner', 'https://example.invalid/repo.git', $2, $3, $4)`,
      [ids[name], `session/${name}`, admission, envStart],
    );
  }
  expect(JSON.stringify(await envStarts())).toContain(value);
  through = migrationsThrough(TAG);
  await migrate(drizzle(client), { migrationsFolder: through });
});

afterAll(async () => {
  await client.close();
  rmSync(before, { recursive: true, force: true });
  rmSync(through, { recursive: true, force: true });
});

test("no session keeps a copied value, open or closed, and the names and versions stay", async () => {
  expect(await envStarts()).toEqual(
    Object.fromEntries(
      Object.entries(held).map(([name, { left }]) => [ids[name], left]),
    ),
  );
});

test("the statements the release before this one sends still run", async () => {
  const id = randomUUID();
  await client.query(
    `INSERT INTO sessions (id, owner_id, repo_url, branch, env_start)
     VALUES ($1, 'owner', 'https://example.invalid/repo.git', 'session/old', $2)`,
    [id, copy],
  );
  await client.query(
    "UPDATE sessions SET admission_state = 'closed' WHERE id = $1",
    [id],
  );
  expect((await envStarts())[id]).toEqual(stripped);
  const { rows } = await client.query(
    "SELECT v.id FROM env_variables v LEFT JOIN env_variable_grants g ON g.variable_id = v.id",
  );
  expect(rows).toEqual([]);
});
