import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { type EgressDestinationId, scopesForRole } from "@werft-ai/contracts";
import { callerFor } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "../schema.ts";
import {
  installationConfig,
  memberships,
  receipts,
  users,
  workspaces,
} from "../schema.ts";
import { createPostgresEgressDestinationStore } from "./egress-destinations.ts";
import { createPostgresInstallationConfigStore } from "./installation-config.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("the installation's config by key", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;
  let store: ReturnType<typeof createPostgresInstallationConfigStore>;
  const workspaceId = randomUUID();
  const userId = randomUUID();
  const audit = () => ({
    userId,
    workspaceId,
    receiptId: randomUUID(),
    requestId: randomUUID(),
  });
  const configReceipts = () =>
    db
      .select({ result: receipts.result, actor: receipts.actor })
      .from(receipts)
      .where(eq(receipts.operation, "update_installation_config"))
      .orderBy(receipts.createdAt);

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "installation_config" });
    pool = new Pool({ connectionString: database.url, max: 8 });
    db = drizzle(pool, { schema });
    store = createPostgresInstallationConfigStore(db);
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await database?.drop();
  });

  beforeEach(async () => {
    await db.delete(receipts);
    await db.delete(installationConfig);
  });

  const withWorkspace = () =>
    db
      .insert(workspaces)
      .values({ id: workspaceId, name: "W", slug: `w-${workspaceId}` })
      .onConflictDoNothing();

  test("nothing is saved until a key is", async () => {
    expect(await store.readAll()).toEqual({});
  });

  test("a save keeps each key with one receipt naming only the changed ones; the same values again leave none", async () => {
    await withWorkspace();
    expect(
      await store.setValues({ values: { a: 60, b: "x" }, audit: audit() }),
    ).toEqual({ changed: true });
    expect(
      await store.setValues({ values: { a: 60, b: "x" }, audit: audit() }),
    ).toEqual({ changed: false });
    expect(
      await store.setValues({ values: { a: 90, b: "x" }, audit: audit() }),
    ).toEqual({ changed: true });
    expect(await store.readAll()).toEqual({ a: 90, b: "x" });
    const written = await configReceipts();
    expect(written.map((row) => row.result)).toEqual([
      { values: { a: 60, b: "x" }, previous: { a: null, b: null } },
      { values: { a: 90 }, previous: { a: 60 } },
    ]);
    expect(written[0]?.actor).toMatchObject({ actor_user_id: userId });
  });

  test("an empty save changes nothing", async () => {
    expect(await store.setValues({ values: {}, audit: audit() })).toEqual({
      changed: false,
    });
    expect(await configReceipts()).toEqual([]);
  });

  test("two saves at once each name the value the other replaced", async () => {
    await withWorkspace();
    await Promise.all([
      store.setValues({ values: { a: 1 }, audit: audit() }),
      store.setValues({ values: { a: 2 }, audit: audit() }),
    ]);
    const results = (await configReceipts()).map(
      (row) =>
        row.result as {
          values: { a: number };
          previous: { a: number | null };
        },
    );
    expect(results).toHaveLength(2);
    // Not by created_at: that is when each transaction began.
    const first = results.find((result) => result.previous.a === null);
    const second = results.find((result) => result !== first);
    expect(second?.previous.a).toBe(first?.values.a ?? -1);
  });

  test("an import lands once across processes, with an actor-less receipt, and never over a saved key", async () => {
    await withWorkspace();
    const landed = await Promise.all(
      [1, 2, 3].map(() => store.importValue("a", 90)),
    );
    expect(landed.filter(Boolean)).toHaveLength(1);
    expect(await store.readAll()).toEqual({ a: 90 });
    expect(await store.importValue("a", 30)).toBe(false);
    expect(await store.readAll()).toEqual({ a: 90 });
    expect(await configReceipts()).toEqual([
      {
        result: { values: { a: 90 }, previous: { a: null }, by: "env_import" },
        actor: null,
      },
    ]);
  });

  test("an import and a save at once leave receipts that agree with the order they landed in", async () => {
    await withWorkspace();
    for (let round = 0; round < 10; round++) {
      await db.delete(receipts);
      await db.delete(installationConfig);
      await Promise.all([
        store.importValue("a", 90),
        store.setValues({ values: { a: 60 }, audit: audit() }),
      ]);
      expect(await store.readAll()).toEqual({ a: 60 });
      // created_at is when each transaction began, not when it landed past
      // the lock, so the rows are put in landing order by what they say.
      const results: unknown = (await configReceipts())
        .map((row) => row.result as { by?: string })
        .sort(
          (x, y) => Number(x.by === undefined) - Number(y.by === undefined),
        );
      // Import first: the save names it. Save first: the import is skipped.
      expect<unknown[]>([
        [
          { values: { a: 90 }, previous: { a: null }, by: "env_import" },
          { values: { a: 60 }, previous: { a: 90 } },
        ],
        [{ values: { a: 60 }, previous: { a: null } }],
      ]).toContainEqual(results);
    }
  });

  test("an import before the first workspace keeps the value without a receipt", async () => {
    await db.delete(workspaces);
    expect(await store.importValue("a", 90)).toBe(true);
    expect(await store.readAll()).toEqual({ a: 90 });
    expect(await configReceipts()).toEqual([]);
  });

  // Last: its workspace keeps a member and an allowed address.
  test("[보안] a package download host and the same allowed address saved at once queue on one lock: exactly one stands, the other is refused", async () => {
    await withWorkspace();
    await db
      .insert(users)
      .values({ id: userId, email: "admin@example.com", displayName: "admin" })
      .onConflictDoNothing();
    await db
      .insert(memberships)
      .values({ workspaceId, userId, role: "admin" })
      .onConflictDoNothing();
    const holder = await pool.connect();
    await holder.query("BEGIN");
    await holder.query(
      "SELECT pg_advisory_xact_lock(hashtext('installation_config'))",
    );
    let settled = 0;
    const save = store
      .setValues({
        values: { packages_redirect_hosts: ["CDN.example.test:443"] },
        audit: audit(),
      })
      .finally(() => settled++);
    const add = createPostgresEgressDestinationStore(db)
      .add({
        principal: callerFor(
          {
            kind: "user",
            id: userId,
            workspace_id: workspaceId,
            role: "admin",
            scopes: [...scopesForRole("admin")],
          },
          { kind: "web" },
          randomUUID(),
        ),
        actorUserId: userId,
        workspaceId,
        id: randomUUID() as EgressDestinationId,
        agentId: null,
        host: "cdn.example.test",
        port: 443,
        network: "public",
      })
      .finally(() => settled++);
    // Both wait on the lock, neither having read what the other writes.
    const waiting = async () => {
      const { rows } = await pool.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())",
      );
      return rows[0]?.n ?? 0;
    };
    try {
      for (let tries = 0; (await waiting()) < 2; tries++) {
        if (tries > 500) throw new Error("the two saves never queued");
        await Bun.sleep(20);
      }
      expect(settled).toBe(0);
    } finally {
      await holder.query("COMMIT");
      holder.release();
    }
    const [saved, added] = await Promise.all([save, add]);
    const stood = {
      config: await store.readAll(),
      entries: (
        await pool.query<{ host: string }>(
          "SELECT host FROM egress_bundle_entries WHERE workspace_id = $1",
          [workspaceId],
        )
      ).rows,
    };
    expect<unknown[]>([
      // The save landed first: the add finds the host saved.
      {
        saved: { changed: true },
        added: "packages_redirect_host",
        stood: {
          config: { packages_redirect_hosts: ["CDN.example.test:443"] },
          entries: [],
        },
      },
      // The add landed first: the save finds the address allowed.
      {
        saved: { changed: false, redirectOverlaps: ["CDN.example.test:443"] },
        added: "added",
        stood: { config: {}, entries: [{ host: "cdn.example.test" }] },
      },
    ]).toContainEqual({ saved, added: added.outcome, stood });
  });
});
