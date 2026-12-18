import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { apiKeys, loginSettings, receipts, workspaces } from "../schema.ts";
import { idOf, person } from "../testing/people.ts";
import { createPostgresLoginSettingsStore } from "./login-settings.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("an admin's apply of the key lifetimes on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;
  let workspaceId: string;
  let adminId: string;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "credential_lifetimes" });
    pool = new Pool({ connectionString: database.url, max: 8 });
    db = drizzle(pool, { schema }) as unknown as Database;
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await database?.drop();
  });

  beforeEach(async () => {
    workspaceId = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: workspaceId, name: "Acme" });
    adminId = idOf(await person(db, workspaceId, "admin"));
    await db
      .update(loginSettings)
      .set({ personalKeyMaxDays: 365, agentKeyMaxDays: 365 });
  });

  const store = () => createPostgresLoginSettingsStore(db);
  const apply = () =>
    store().applyCredentialLifetimes({
      userId: adminId,
      workspaceId,
      receiptId: randomUUID(),
      requestId: randomUUID(),
    });

  async function personalKey(lastUsedAt: Date | null = null) {
    const id = randomUUID();
    await db.insert(apiKeys).values({
      id,
      keyHash: new Uint8Array(randomBytes(32)),
      scopes: ["sessions:read"],
      kind: "personal",
      ownerId: workspaceId,
      workspaceId,
      createdByUserId: adminId,
      lastUsedAt,
    });
    return id;
  }

  const expiryOf = async (id: string) =>
    (
      await db
        .select({ expiresAt: apiKeys.expiresAt })
        .from(apiKeys)
        .where(eq(apiKeys.id, id))
    )[0]?.expiresAt;

  const applyReceipts = () =>
    db.$count(
      receipts,
      and(
        eq(receipts.ownerId, workspaceId),
        eq(receipts.operation, "apply_credential_lifetimes"),
      ),
    );

  /** Resolves once `count` transactions of this database wait on a lock. */
  const lockWaiters = async (count: number) => {
    for (let i = 0; i < 300; i += 1) {
      const { rows } = await pool.query(
        "select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
      );
      if (rows[0].n >= count) return;
      await Bun.sleep(20);
    }
    throw new Error(`no ${count} lock waiters`);
  };

  test("an apply waits for a save turning the personal maximum off, then moves no personal key", async () => {
    const usedAt = new Date(Date.now() - 86_400_000);
    const id = await personalKey(usedAt);
    expect(
      (await store().previewCredentialLifetimeApply(workspaceId)).personal,
    ).toEqual({
      count: 1,
      last_used_at: usedAt.toISOString(),
    });

    const holder = await pool.connect();
    let applied: Awaited<ReturnType<typeof apply>>;
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM login_settings FOR UPDATE");
      const pending = apply();
      // The apply reads the maximum under a lock a save conflicts with.
      await lockWaiters(1);
      await holder.query(
        "UPDATE login_settings SET personal_key_max_days = NULL",
      );
      await holder.query("COMMIT");
      applied = await pending;
    } finally {
      await holder.query("ROLLBACK").catch(() => {});
      holder.release();
    }

    expect([applied.personal, applied.receipt_id]).toEqual([0, null]);
    expect(await expiryOf(id)).toBeNull();
    expect(await applyReceipts()).toBe(0);
    expect(
      (await store().previewCredentialLifetimeApply(workspaceId)).personal,
    ).toBeNull();
  }, 30_000);

  test("two applies at once move the key once and leave one receipt", async () => {
    const id = await personalKey();

    const holder = await pool.connect();
    let both: Awaited<ReturnType<typeof apply>>[];
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM api_keys WHERE id = $1 FOR UPDATE", [
        id,
      ]);
      const pending = Promise.all([apply(), apply()]);
      await lockWaiters(2);
      await holder.query("ROLLBACK");
      both = await pending;
    } finally {
      holder.release();
    }

    const winner = both.find((result) => result.receipt_id !== null);
    expect(both.map((result) => result.personal).sort()).toEqual([0, 1]);
    expect(both.filter((result) => result.receipt_id === null)).toHaveLength(1);
    expect((await expiryOf(id))?.toISOString()).toBe(winner?.expires_at);
    expect(await applyReceipts()).toBe(1);
  }, 30_000);
});
