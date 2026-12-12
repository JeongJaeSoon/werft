import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  makeFixtureRelease,
  SESSION_PIN_SQL_COLUMNS,
  sessionPinSqlValues,
} from "../testing/spec-pins.ts";
import { countUserVariables } from "./env-variables.ts";

let client: PGlite;
let db: Database;
const workspaceId = randomUUID();

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  await client.query(
    "INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, 'ws')",
    [workspaceId, `ws-${workspaceId}`],
  );
});
afterAll(async () => {
  await client.close();
});

const entry = (kind: "plain" | "secret") => ({
  name: kind === "plain" ? "DEPLOY_REGION" : "DEPLOY_TOKEN",
  scope: "agent",
  kind,
  version: 1,
  ...(kind === "plain" ? { value: "eu-central-7a" } : {}),
});

async function session(
  releaseId: string,
  admissionState: string,
  entries: unknown[] | null,
) {
  await client.query(
    `INSERT INTO sessions (id, owner_id, workspace_id, agent_release_id, admission_state, env_start, repository_mode, ${SESSION_PIN_SQL_COLUMNS}) VALUES ($1, $2::text, $2::uuid, $3, $4, $5, 'none', ${sessionPinSqlValues()})`,
    [
      randomUUID(),
      workspaceId,
      releaseId,
      admissionState,
      entries === null
        ? null
        : JSON.stringify({
            entries,
            skipped: [],
            captured_at: new Date().toISOString(),
          }),
    ],
  );
}

test("a database that holds no variable and no copy counts none", async () => {
  expect(await countUserVariables(db)).toEqual({
    registered: 0,
    openSessionsWithValues: 0,
  });
});

test("counts the variables still registered and the open sessions that hold a copied value", async () => {
  for (const name of ["REGION", "TEAM"]) {
    await client.query(
      "INSERT INTO env_variables (id, workspace_id, name, kind, value) VALUES ($1, $2, $3, 'plain', 'v')",
      [randomUUID(), workspaceId, name],
    );
  }
  // A deleted variable keeps its row without the value.
  await client.query(
    "INSERT INTO env_variables (id, workspace_id, name, kind, value, deleted_at, deleted_by) VALUES ($1, $2, 'GONE', 'plain', NULL, now(), $3)",
    [randomUUID(), workspaceId, randomUUID()],
  );
  const releaseId = await makeFixtureRelease(db, { workspaceId });
  await session(releaseId, "active", [entry("plain")]);
  await session(releaseId, "paused", [entry("plain"), entry("secret")]);
  // No value to stop using: a secret entry holds none, and no copy at all.
  await session(releaseId, "active", [entry("secret")]);
  await session(releaseId, "active", null);
  // Closed sessions do not run again.
  await session(releaseId, "closed", [entry("plain")]);

  expect(await countUserVariables(db)).toEqual({
    registered: 2,
    openSessionsWithValues: 2,
  });
});

test("a database from before variables existed counts none instead of failing", async () => {
  const blank = new PGlite();
  try {
    expect(
      await countUserVariables(drizzle(blank) as unknown as Database),
    ).toEqual({ registered: 0, openSessionsWithValues: 0 });
  } finally {
    await blank.close();
  }
});
