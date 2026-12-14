import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { generateKeyPairSync, randomBytes, X509Certificate } from "node:crypto";
import { scopesForRole } from "@werft-ai/contracts";
import { callerFor, SecretKey } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { memberships, users, workspaces } from "../schema.ts";
import { createPostgresEgressCaStore } from "./egress-ca.ts";

/**
 * Stores on separate connections asking at the same moment, as several API
 * processes do. PGlite runs one statement at a time, so nothing there ever
 * meets another's uncommitted authority or rotation.
 */

const ASKERS = 8;
const integration = testDatabaseUrl() ? describe : describe.skip;

integration(
  "the certificate authority under askers at once on PostgreSQL",
  () => {
    let database: TempDatabase;
    let pool: Pool;
    let db: NodePgDatabase<typeof schema>;
    const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "test");
    const ws = crypto.randomUUID();
    const adminId = crypto.randomUUID();
    // One store per asker, as one process each: none shares an opened key.
    const store = () =>
      createPostgresEgressCaStore(db as unknown as Database, () => key);
    const states = async () =>
      (
        await pool.query<{ state: string }>(
          "SELECT state FROM egress_cas ORDER BY state",
        )
      ).rows.map((row) => row.state);
    const systemReceipts = async (operation: string) =>
      Number(
        (
          await pool.query<{ count: string }>(
            "SELECT count(*)::text AS count FROM receipts WHERE operation = $1 AND actor IS NULL",
            [operation],
          )
        ).rows[0]?.count ?? "0",
      );

    beforeAll(async () => {
      database = await createTempDatabase({ prefix: "egress_ca_it" });
      pool = new Pool({ connectionString: database.url, max: ASKERS + 2 });
      db = drizzle(pool, { schema });
      await db
        .insert(workspaces)
        .values({ id: ws, slug: "egress-ca", name: "egress-ca" });
      await db.insert(users).values({
        id: adminId,
        email: "admin@example.com",
        displayName: "admin",
      });
      await db
        .insert(memberships)
        .values({ workspaceId: ws, userId: adminId, role: "admin" });
    });

    afterAll(async () => {
      await pool.end();
      await database.drop();
    });

    test("[보안] askers at once make one authority, and every one of them trusts that one", async () => {
      const trusted = await Promise.all(
        Array.from({ length: ASKERS }, () => store().trusted()),
      );
      expect(await states()).toEqual(["current"]);
      const fingerprints = new Set(
        trusted.flatMap((records) =>
          records.map((record) => record.fingerprint),
        ),
      );
      expect(fingerprints.size).toBe(1);
      expect(trusted.every((records) => records.length === 1)).toBe(true);
      expect(await systemReceipts("create_egress_ca")).toBe(1);
    }, 20_000);

    test("[보안] leaves asked at once move a staged rotation on once, all signed by the new authority", async () => {
      const rotated = await store().rotate({
        principal: callerFor(
          {
            kind: "user",
            id: adminId,
            workspace_id: ws,
            role: "admin",
            scopes: [...scopesForRole("admin")],
          },
          { kind: "web" },
          crypto.randomUUID(),
        ),
        actorUserId: adminId,
        workspaceId: ws,
        mode: "staged",
      });
      if (rotated.outcome !== "rotated") throw new Error(rotated.outcome);
      const next = rotated.view.records.find(
        (record) => record.state === "next",
      );
      if (!next) throw new Error("no next authority");
      const nextKey = new X509Certificate(next.certificate).publicKey;

      const leaves = await Promise.all(
        Array.from({ length: ASKERS }, () =>
          store().signLeaf({
            host: "api.example.com",
            subjectSpki: generateKeyPairSync("ec", {
              namedCurve: "P-256",
            }).publicKey.export({ format: "der", type: "spki" }),
          }),
        ),
      );
      expect(
        leaves.map((leaf) =>
          new X509Certificate(leaf.certificate).verify(nextKey),
        ),
      ).toEqual(Array.from({ length: ASKERS }, () => true));
      expect(await states()).toEqual(["current", "retired"]);
      expect(await systemReceipts("rotate_egress_ca")).toBe(1);
    }, 20_000);
  },
);
