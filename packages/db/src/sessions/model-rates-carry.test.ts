import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { installationConfig, providerConnections } from "../schema.ts";
import {
  MODEL_RATES_CARRIED_KEY,
  markSnapshotCarry,
  snapshotCarryBeforeMigrate,
} from "./settings-document.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

async function connection(id: string, kind: string): Promise<void> {
  await db.insert(providerConnections).values({
    id,
    definition: {
      kind,
      endpoint: "https://models.example.invalid",
      auth: { kind: "api_key", stored: `connection:${id}` },
    },
    credentialSource: "stored",
    origin: "import",
    models: ["acme/flat-1"],
  });
}

const marker = async () =>
  (
    await db
      .select({ value: installationConfig.value })
      .from(installationConfig)
      .where(eq(installationConfig.key, MODEL_RATES_CARRIED_KEY))
  ).map((row) => row.value);

describe("the v0.6.15 snapshot carry migrate requires", () => {
  test("a database without the tables is a new installation: nothing to carry", async () => {
    const empty = new PGlite();
    try {
      const bare = drizzle(empty, { schema }) as unknown as Database;
      expect(await snapshotCarryBeforeMigrate(bare)).toBe("nothing_to_carry");
    } finally {
      await empty.close();
    }
  });

  test("an installation v0.6.15 carried goes on, whatever it lists", async () => {
    await connection("gateway", "litellm");
    await db
      .insert(installationConfig)
      .values({ key: MODEL_RATES_CARRIED_KEY, value: { connections: 1 } });
    expect(await snapshotCarryBeforeMigrate(db)).toBe("carried");
    expect(await markSnapshotCarry(db)).toBe("carried");
    expect(await marker()).toEqual([{ connections: 1 }]);
  });

  test("one with no connection has nothing to carry and is marked after the migration, so a connection added later does not stop it", async () => {
    expect(await snapshotCarryBeforeMigrate(db)).toBe("nothing_to_carry");
    expect(await marker()).toEqual([]);
    expect(await markSnapshotCarry(db)).toBe("nothing_to_carry");
    expect(await marker()).toEqual([
      { connections: 0, models: 0, not_carried: 0 },
    ]);
    await connection("gateway", "litellm");
    expect(await snapshotCarryBeforeMigrate(db)).toBe("carried");
  });

  test("the judge's connection, or one of a kind no longer run, has no calls to carry", async () => {
    await connection("judge", "openai_decisions");
    await connection("retired", "kind_this_release_never_ran");
    expect(await snapshotCarryBeforeMigrate(db)).toBe("nothing_to_carry");
    expect(await markSnapshotCarry(db)).toBe("nothing_to_carry");
  });

  test("a connection whose calls are priced, with no carry, skipped v0.6.15 and is not marked", async () => {
    await connection("judge", "openai_decisions");
    await connection("gateway", "litellm");
    expect(await snapshotCarryBeforeMigrate(db)).toBe("skipped");
    expect(await markSnapshotCarry(db)).toBe("skipped");
    expect(await marker()).toEqual([]);
  });
});
