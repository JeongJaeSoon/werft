import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { SecretKey, type SnapshotLookup } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  installationConfig,
  providerConnections,
  workspaces,
} from "../schema.ts";
import { writeSecretInTx } from "../secrets/secret-values.ts";
import {
  carrySnapshotModelRates,
  MODEL_RATES_CARRIED_KEY,
} from "./settings-document.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

const lookup: SnapshotLookup = (model) =>
  model === "acme/flat-1"
    ? {
        input: 2,
        output: 8,
        cacheRead: 0.2,
        cacheWrite: 2.5,
        cacheWriteLong: 5,
      }
    : undefined;

/** Long enough for a statement that does not wait to have finished. */
const SETTLE_MS = 400;

async function waits(work: Promise<unknown>): Promise<"waited" | "done"> {
  return Promise.race([
    work.then(() => "done" as const),
    Bun.sleep(SETTLE_MS).then(() => "waited" as const),
  ]);
}

// Two migrates at once, with real connections: the unit tests run them one
// after the other on one.
integration(
  "migrate's carry of the snapshot's rates under a second carrier",
  () => {
    let database: TempDatabase;
    let pool: Pool;
    let db: NodePgDatabase<typeof schema>;
    let workspaceId: string;
    const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "test key");

    beforeAll(async () => {
      database = await createTempDatabase({ prefix: "model_rates_carry_it" });
      pool = new Pool({ connectionString: database.url, max: 6 });
      db = drizzle(pool, { schema });
      workspaceId = randomUUID();
      await db
        .insert(workspaces)
        .values({ id: workspaceId, slug: "acme", name: "acme" });
    });

    afterAll(async () => {
      await pool.end();
      await database.drop();
    });

    beforeEach(async () => {
      await db
        .delete(installationConfig)
        .where(eq(installationConfig.key, MODEL_RATES_CARRIED_KEY));
      await db.delete(providerConnections);
      // A console connection commits with its value, as the console makes it.
      await db.transaction(async (tx) => {
        await tx.insert(providerConnections).values({
          id: "relay",
          definition: {
            kind: "litellm",
            endpoint: "http://litellm:4000",
            auth: { kind: "api_key", stored: "connection:relay" },
          },
          credentialSource: "stored",
          origin: "console",
          models: ["acme/flat-1"],
        });
        await writeSecretInTx(
          tx as unknown as Database,
          key,
          {
            workspaceId,
            owner: { kind: "connection", id: "relay" },
            purpose: "settings_credential",
          },
          `value-${randomUUID()}`,
          null,
        );
      });
    });

    const overrides = async () => {
      const [row] = await db
        .select({ overrides: providerConnections.billingOverrides })
        .from(providerConnections)
        .where(eq(providerConnections.id, "relay"));
      return row?.overrides as Record<string, unknown> | undefined;
    };

    test("two at once: one carries, the other finds it carried", async () => {
      const outcomes = await Promise.all([
        carrySnapshotModelRates(db as unknown as Database, lookup),
        carrySnapshotModelRates(db as unknown as Database, lookup),
      ]);
      expect(outcomes.map((one) => one.outcome).sort()).toEqual([
        "already_carried",
        "carried",
      ]);
      expect(Object.keys((await overrides()) ?? {})).toEqual(["acme/flat-1"]);
    });

    test("one that read the calls before the other committed waits on the settings lock, then writes nothing", async () => {
      const holder = await pool.connect();
      try {
        await holder.query("BEGIN");
        await holder.query(
          "SELECT pg_advisory_xact_lock(hashtext('catalog-repositories'))",
        );
        const late = carrySnapshotModelRates(db as unknown as Database, lookup);
        expect(await waits(late)).toBe("waited");
        // The other carrier's commit, as it lands while this one waits.
        await holder.query(
          "INSERT INTO installation_config (key, value) VALUES ($1, $2)",
          [MODEL_RATES_CARRIED_KEY, JSON.stringify({ connections: 0 })],
        );
        await holder.query("COMMIT");
        expect(await late).toEqual({ outcome: "already_carried" });
        expect(await overrides()).toEqual({});
      } finally {
        holder.release();
      }
      const [mark] = await db
        .execute(
          sql`SELECT count(*)::int AS n FROM installation_config WHERE key = ${MODEL_RATES_CARRIED_KEY}`,
        )
        .then((result) => result.rows as { n: number }[]);
      expect(mark).toEqual({ n: 1 });
    });
  },
);
