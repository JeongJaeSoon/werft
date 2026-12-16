import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { type EgressDestinationId, scopesForRole } from "@werft-ai/contracts";
import { callerFor } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { memberships, users, workspaces } from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import {
  addEgressDestination,
  createPostgresEgressDestinationStore,
  EGRESS_DELETE_SOURCE,
  insertEgressBundleEntries,
  placedBundle,
} from "./egress-destinations.ts";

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
    "SELECT (SELECT count(*)::int FROM egress_bundle_entries) AS rows, (SELECT count(*)::int FROM receipts WHERE operation = 'allow_egress_destination') AS receipts",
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

  test("an add naming no method stores every method (NULL) and no path, as an allow", async () => {
    await addEgressDestination(db, change());
    const { rows } = await pool.query<{
      kind: string;
      all_methods: boolean;
      paths: number;
    }>(
      "SELECT kind, methods IS NULL AS all_methods, cardinality(path_patterns) AS paths FROM egress_bundle_entries",
    );
    expect(rows).toEqual([{ kind: "allow", all_methods: true, paths: 0 }]);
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

  test("[보안] a saved package download host, however written, is refused with neither row nor receipt; another port is added", async () => {
    await pool.query(
      "INSERT INTO installation_config (key, value) VALUES ('packages_redirect_hosts', $1)",
      [JSON.stringify(["API.example.com.:443"])],
    );
    expect((await addEgressDestination(db, change())).outcome).toBe(
      "packages_redirect_host",
    );
    expect(await counts()).toEqual({ rows: 0, receipts: 0 });
    expect(
      (await addEgressDestination(db, { ...change(), port: 8443 })).outcome,
    ).toBe("added");
  });
});

const newAgent = async (workspaceId = ws) => {
  const id = crypto.randomUUID();
  await fixtureAgent(db, {
    id,
    workspaceId,
    managingTeamId: await fixtureTeam(db, workspaceId),
    slug: `agent-${id.slice(0, 8)}`,
    name: "agent",
  });
  return id;
};

const newWorkspace = async () => {
  const id = crypto.randomUUID();
  await db
    .insert(workspaces)
    .values({ id, slug: `ws-${id.slice(0, 8)}`, name: "other" });
  return id;
};

/** An entry in the bundle of the place: the whole workspace's or one agent's. */
const entry = async (
  over: {
    workspaceId?: string;
    agentId?: string | null;
    port?: number;
    kind?: "allow" | "block";
  } = {},
) => {
  const { workspaceId = ws, agentId = null, ...rest } = over;
  await insertEgressBundleEntries(db, [
    {
      id: crypto.randomUUID(),
      bundleId: await placedBundle(db, workspaceId, agentId),
      workspaceId,
      host: "api.example.com",
      port: 443,
      network: rest.kind === "block" ? null : "public",
      ...rest,
    },
  ]);
};

/** A row of the old table, as an older image wrote it. */
const oldRow = async (agentId: string | null, workspaceId = ws) => {
  const id = crypto.randomUUID();
  await pool.query(
    "INSERT INTO workspace_egress_destinations (id, workspace_id, agent_id, host, port, network) VALUES ($1, $2, $3, 'api.example.com', 443, 'public')",
    [id, workspaceId, agentId],
  );
  return id;
};

/** Every entry left, by workspace, bundle, port and kind. */
const left = async () =>
  (
    await pool.query<{ line: string }>(
      "SELECT concat_ws(' ', CASE WHEN e.workspace_id = $1 THEN 'ws' ELSE 'other' END, CASE WHEN b.name = 'default' THEN 'default' ELSE 'agent' END, e.port, e.kind) AS line FROM egress_bundle_entries e JOIN egress_bundles b ON b.id = e.bundle_id ORDER BY 1",
      [ws],
    )
  ).rows.map((row) => row.line);

describe("the one way in for a bundle entry", () => {
  const plain = () => ({
    id: crypto.randomUUID(),
    workspaceId: ws,
    host: "api.example.com",
    port: 443,
    network: "public" as const,
  });

  test("names no method or path while the proxy reads none; a block of a host:port goes in", async () => {
    const bundleId = await placedBundle(db, ws, null);
    for (const narrowed of [
      { methods: ["GET" as const] },
      { pathPatterns: ["^/docs/"] },
      { kind: "block" as const, network: null, methods: ["POST" as const] },
      { kind: "block" as const, network: null, pathPatterns: ["^/upload"] },
    ]) {
      await expect(
        insertEgressBundleEntries(db, [{ ...plain(), bundleId, ...narrowed }]),
      ).rejects.toThrow("names no method or path");
    }
    expect((await counts())?.rows).toBe(0);
    await insertEgressBundleEntries(db, [
      { ...plain(), bundleId, kind: "block", network: null },
    ]);
    expect(await left()).toEqual(["ws default 443 block"]);
  });

  test("the table takes a block with no network and an allow only with one", async () => {
    const bundleId = await placedBundle(db, ws, null);
    for (const wrong of [
      { kind: "block" as const, network: "public" as const },
      { kind: "block" as const, network: "private" as const },
      { kind: "allow" as const, network: null },
    ]) {
      await expect(
        insertEgressBundleEntries(db, [{ ...plain(), bundleId, ...wrong }]),
      ).rejects.toThrow();
    }
    expect((await counts())?.rows).toBe(0);
  });
});

test("the store and the migration's trigger name one delete source", () => {
  const migrations = join(import.meta.dir, "../../migrations");
  const [file] = readdirSync(migrations).filter((name) =>
    name.endsWith("_egress_bundles.sql"),
  );
  if (file === undefined) throw new Error("no egress bundles migration");
  const { setting, bundleApi } = EGRESS_DELETE_SOURCE;
  expect(readFileSync(join(migrations, file), "utf8")).toContain(
    `IF current_setting('${setting}', true) = '${bundleApi}' THEN\n    RETURN NULL;`,
  );
});

describe("a row taken from the old table, by an older image or this one", () => {
  // The address allowed in every place there is, next to what must stay:
  // a block, another port, another workspace.
  const everywhere = async () => {
    const agentId = await newAgent();
    const other = await newWorkspace();
    await entry();
    await entry({ agentId });
    await entry({ port: 8443 });
    await entry({ kind: "block" });
    await entry({ workspaceId: other });
    return { agentId, other };
  };
  const STAYS = [
    "other default 443 allow",
    "ws default 443 block",
    "ws default 8443 allow",
  ];

  test("takes the host:port's allows out of every bundle of its workspace", async () => {
    const { agentId } = await everywhere();
    const id = await oldRow(agentId);
    await pool.query(
      "DELETE FROM workspace_egress_destinations WHERE id = $1",
      [id],
    );
    expect(await left()).toEqual(STAYS);
  });

  test("as the older store took it away, under its lock, the same holds", async () => {
    await everywhere();
    const id = await oldRow(null);
    await pool.transaction(async (tx) => {
      await tx.query(
        "SELECT id FROM workspace_egress_destinations WHERE workspace_id = $1 AND id = $2 FOR UPDATE",
        [ws, id],
      );
      await tx.query(
        "DELETE FROM workspace_egress_destinations WHERE id = $1",
        [id],
      );
    });
    expect(await left()).toEqual(STAYS);
  });

  test("this store taking one bundle's entry takes both tables' row of that place, fails on nothing and leaves the other bundle's", async () => {
    const { agentId } = await everywhere();
    await oldRow(null);
    await oldRow(agentId);
    const store = createPostgresEgressDestinationStore(db);
    const [whole] = (await store.list(ws)).filter(
      (row) => row.agentId === null && row.port === 443,
    );
    if (whole === undefined) throw new Error("no row of the whole workspace");
    expect(
      await store.remove({
        principal: change().principal,
        actorUserId: adminId,
        workspaceId: ws,
        id: whole.id,
      }),
    ).toEqual({ outcome: "removed" });
    expect(await left()).toEqual([
      "other default 443 allow",
      "ws agent 443 allow",
      "ws default 443 block",
      "ws default 8443 allow",
    ]);
    // The old table keeps only the other place's row.
    const { rows } = await pool.query<{ agent_id: string | null }>(
      "SELECT agent_id FROM workspace_egress_destinations",
    );
    expect(rows).toEqual([{ agent_id: agentId }]);
    // The setting was the removal's transaction's alone.
    const { rows: after } = await pool.query<{ source: string | null }>(
      "SELECT current_setting($1, true) AS source",
      [EGRESS_DELETE_SOURCE.setting],
    );
    expect(after[0]?.source ?? "").toBe("");
  });
});
