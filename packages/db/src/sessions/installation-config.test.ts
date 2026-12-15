import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { installationConfig, receipts, workspaces } from "../schema.ts";
import { createPostgresInstallationConfigStore } from "./installation-config.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

const workspaceId = crypto.randomUUID();
const userId = crypto.randomUUID();
const audit = () => ({
  userId,
  workspaceId,
  receiptId: crypto.randomUUID(),
  requestId: crypto.randomUUID(),
});

const previousOf = async (): Promise<unknown[]> => {
  const rows = await db
    .select({ result: receipts.result })
    .from(receipts)
    .where(eq(receipts.operation, "update_installation_config"))
    .orderBy(receipts.createdAt);
  return rows.map((row) => (row.result as { previous: unknown }).previous);
};

test("the first save of conversation_cells names the conversation_slots value it replaces in the receipt's previous", async () => {
  await db
    .insert(workspaces)
    .values({ id: workspaceId, name: "W", slug: `w-${workspaceId}` });
  await db
    .insert(installationConfig)
    .values({ key: "conversation_slots", value: 6 });
  const store = createPostgresInstallationConfigStore(db);

  await store.setValues({ values: { conversation_cells: 9 }, audit: audit() });
  expect(await previousOf()).toEqual([{ conversation_cells: 6 }]);

  // Now the new key has its own row, which previous names, not the old one.
  await store.setValues({ values: { conversation_cells: 12 }, audit: audit() });
  expect(await previousOf()).toEqual([
    { conversation_cells: 6 },
    { conversation_cells: 9 },
  ]);
});

test("turning the cleanup of unused sessions on, changing its period and turning it off each leave a receipt with the value and the one before", async () => {
  await db
    .insert(workspaces)
    .values({ id: workspaceId, name: "W", slug: `w-${workspaceId}` });
  const store = createPostgresInstallationConfigStore(db);
  const written: unknown[] = [];
  for (const days of [30, 90, 90, 0]) {
    const save = audit();
    await store.setValues({
      values: { session_cleanup_after_days: days },
      audit: save,
    });
    const [row] = await db
      .select({ result: receipts.result })
      .from(receipts)
      .where(eq(receipts.id, save.receiptId));
    if (row) written.push(row.result);
  }
  // Saving the value it already holds changes nothing and writes none.
  expect(written).toEqual([
    {
      values: { session_cleanup_after_days: 30 },
      previous: { session_cleanup_after_days: null },
    },
    {
      values: { session_cleanup_after_days: 90 },
      previous: { session_cleanup_after_days: 30 },
    },
    {
      values: { session_cleanup_after_days: 0 },
      previous: { session_cleanup_after_days: 90 },
    },
  ]);
});

test("turning trace content off and on again leaves a receipt naming the admin, the value and the one before, as any installation setting", async () => {
  await db
    .insert(workspaces)
    .values({ id: workspaceId, name: "W", slug: `w-${workspaceId}` });
  const store = createPostgresInstallationConfigStore(db);
  const written: unknown[] = [];
  for (const mode of ["metadata", "full"]) {
    const save = audit();
    await store.setValues({
      values: { trace_content_mode: mode },
      audit: save,
    });
    const [row] = await db
      .select({
        operation: receipts.operation,
        actor: receipts.actor,
        result: receipts.result,
      })
      .from(receipts)
      .where(eq(receipts.id, save.receiptId));
    written.push(row);
  }
  const actor = {
    principal: { kind: "user", id: userId },
    actor_user_id: userId,
    agent_id: null,
  };
  expect(written).toEqual([
    {
      operation: "update_installation_config",
      actor,
      result: {
        values: { trace_content_mode: "metadata" },
        previous: { trace_content_mode: null },
      },
    },
    {
      operation: "update_installation_config",
      actor,
      result: {
        values: { trace_content_mode: "full" },
        previous: { trace_content_mode: "metadata" },
      },
    },
  ]);
});

test("a save of conversation_cells with no row under either key has a previous of null", async () => {
  await db
    .insert(workspaces)
    .values({ id: workspaceId, name: "W", slug: `w-${workspaceId}` });
  const store = createPostgresInstallationConfigStore(db);

  await store.setValues({ values: { conversation_cells: 9 }, audit: audit() });
  expect(await previousOf()).toEqual([{ conversation_cells: null }]);
});
