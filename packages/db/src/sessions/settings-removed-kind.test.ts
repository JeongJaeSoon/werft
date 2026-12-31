import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { scopesForRole } from "@werft-ai/contracts";
import {
  callerFor,
  parseSettingsDocument,
  SecretKey,
  type SettingsImportAdd,
  type TeamActor,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "../schema.ts";
import {
  memberships,
  providerConnections,
  users,
  workspaces,
} from "../schema.ts";
import { createPostgresSettingsDocumentStore } from "./settings-document.ts";

/**
 * A stored connection of a kind this build no longer runs (left before the
 * purge, or written again by an older replica) is judged on its locked row:
 * it takes no new key, models or enabling, only disabling, so no replica that
 * still reads it is handed it again.
 */

const KEY = SecretKey.fromHex("ef".repeat(32), "test key");

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let owner: TeamActor;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  const workspaceId = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: "acme", name: "acme" });
  const userId = randomUUID();
  await db.insert(users).values({
    id: userId,
    email: `${userId}@example.invalid`,
    passwordHash: "argon2id$placeholder",
    displayName: "owner",
  });
  await db.insert(memberships).values({ workspaceId, userId, role: "owner" });
  owner = {
    principal: callerFor(
      {
        kind: "user",
        id: userId,
        workspace_id: workspaceId,
        role: "owner",
        scopes: [...scopesForRole("owner")],
      },
      { kind: "web" },
      randomUUID(),
    ),
    workspaceId,
    userId,
  };
});

afterEach(async () => {
  await client.close();
});

const store = () => createPostgresSettingsDocumentStore(db, KEY);

function connection(id: string): SettingsImportAdd {
  const parsed = parseSettingsDocument({
    version: 1,
    connections: {
      [id]: {
        kind: "anthropic",
        endpoint: "https://api.anthropic.invalid",
        auth: { kind: "api_key", stored: true },
      },
    },
    repositories: {},
  });
  return { kind: "connection", id, entry: parsed.connections[id] as never };
}

async function stored(id: string, kind?: string): Promise<void> {
  expect(
    (await store().create(connection(id), "example-key-1234", owner)).outcome,
  ).toBe("done");
  if (kind !== undefined) {
    await db
      .update(providerConnections)
      .set({
        definition: sql`jsonb_set(${providerConnections.definition}, '{kind}', to_jsonb(${kind}::text))`,
      })
      .where(eq(providerConnections.id, id));
  }
}

async function row(id: string) {
  const [held] = await db
    .select({
      models: providerConnections.models,
      disabledAt: providerConnections.disabledAt,
    })
    .from(providerConnections)
    .where(eq(providerConnections.id, id));
  return held;
}

const REFUSED = {
  outcome: "conflict",
  reason: "kind_unsupported",
} as const;

test("a stored connection of a removed kind takes no key, models or enabling, but is still disabled", async () => {
  await stored("codex", "openai_responses");
  const before = await row("codex");
  expect(
    await store().setValue(
      { kind: "connection", id: "codex" },
      "example-key-5678",
      owner,
    ),
  ).toEqual(REFUSED);
  expect(
    await store().setConnectionModels(
      "codex",
      { add: ["gpt-5"], remove: [] },
      owner,
    ),
  ).toEqual(REFUSED);
  expect(await row("codex")).toEqual(before);
  expect(
    (await store().disable({ kind: "connection", id: "codex" }, owner)).outcome,
  ).toBe("done");
  expect(await store().enableConnection("codex", owner)).toEqual(REFUSED);
  expect((await row("codex"))?.disabledAt).not.toBeNull();
  // Disabled, it still takes no key.
  expect(
    await store().setValue(
      { kind: "connection", id: "codex" },
      "example-key-5678",
      owner,
    ),
  ).toEqual(REFUSED);
});

test("a connection of a current kind takes all four", async () => {
  await stored("kept");
  const done = (result: { outcome: string }) => result.outcome;
  expect(
    done(
      await store().setValue(
        { kind: "connection", id: "kept" },
        "example-key-5678",
        owner,
      ),
    ),
  ).toBe("done");
  expect(
    done(
      await store().setConnectionModels(
        "kept",
        { add: ["claude-sonnet-4-5"], remove: [] },
        owner,
      ),
    ),
  ).toBe("done");
  expect(
    done(await store().disable({ kind: "connection", id: "kept" }, owner)),
  ).toBe("done");
  expect(done(await store().enableConnection("kept", owner))).toBe("done");
  expect(await row("kept")).toEqual({
    models: ["claude-sonnet-4-5"],
    disabledAt: null,
  });
});
