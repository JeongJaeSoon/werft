import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { type EgressDestinationId, scopesForRole } from "@werft-ai/contracts";
import { callerFor } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { memberships, users, workspaces } from "../schema.ts";
import { addEgressDestination } from "./egress-destinations.ts";

// An allowed address added inside a caller's transaction lands or goes with
// whatever else that transaction writes: what asked for it is closed in the
// same commit or not at all.

let pool: PGlite;
let db: Database;
const ws = crypto.randomUUID();
const adminId = crypto.randomUUID();

const change = () => ({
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
  id: crypto.randomUUID() as EgressDestinationId,
  agentId: null,
  host: "api.example.com",
  port: 443,
  network: "public" as const,
});

const counts = async () => {
  const { rows } = await pool.query<{ rows: number; receipts: number }>(
    "SELECT (SELECT count(*)::int FROM workspace_egress_destinations) AS rows, (SELECT count(*)::int FROM receipts WHERE operation = 'allow_egress_destination') AS receipts",
  );
  return rows[0];
};

beforeEach(async () => {
  pool = await migratedPGlite();
  db = drizzle(pool, { schema }) as unknown as Database;
  await db
    .insert(workspaces)
    .values({ id: ws, slug: "egress", name: "egress" });
  await db.insert(users).values({
    id: adminId,
    email: "admin@example.com",
    displayName: "admin",
  });
  await db
    .insert(memberships)
    .values({ workspaceId: ws, userId: adminId, role: "admin" });
});

afterEach(async () => {
  await pool.close();
});

describe("adding an allowed address inside a caller's transaction", () => {
  test("commits with the caller: the row and its receipt", async () => {
    const outcome = await db.transaction(async (tx) => {
      const added = await addEgressDestination(tx, change());
      // The caller's own write after the add, in the same transaction.
      await tx
        .update(workspaces)
        .set({ name: "closed" })
        .where(eq(workspaces.id, ws));
      return added.outcome;
    });
    expect(outcome).toBe("added");
    expect(await counts()).toEqual({ rows: 1, receipts: 1 });
  });

  test("rolls back with the caller: neither the row nor its receipt stays", async () => {
    const failed = await db
      .transaction(async (tx) => {
        expect((await addEgressDestination(tx, change())).outcome).toBe(
          "added",
        );
        throw new Error("the caller's own write failed");
      })
      .catch((error: Error) => error.message);
    expect(failed).toBe("the caller's own write failed");
    expect(await counts()).toEqual({ rows: 0, receipts: 0 });
  });

  test("a refusal inside leaves the caller's transaction usable", async () => {
    await db.transaction(async (tx) => {
      expect(
        (
          await addEgressDestination(tx, {
            ...change(),
            agentId: crypto.randomUUID(),
          })
        ).outcome,
      ).toBe("agent_not_found");
      await tx
        .update(workspaces)
        .set({ name: "still usable" })
        .where(eq(workspaces.id, ws));
    });
    const { rows } = await pool.query<{ name: string }>(
      "SELECT name FROM workspaces WHERE id = $1",
      [ws],
    );
    expect(rows[0]?.name).toBe("still usable");
    expect(await counts()).toEqual({ rows: 0, receipts: 0 });
  });
});
