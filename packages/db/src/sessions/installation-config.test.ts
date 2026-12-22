import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { installationConfig, receipts, workspaces } from "../schema.ts";
import { fixtureEgressEntry } from "../testing/egress-entry.ts";
import { insertInstallationManager } from "../testing/installation-manager.ts";
import { createPostgresInstallationConfigStore } from "./installation-config.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  await db
    .insert(workspaces)
    .values({ id: workspaceId, name: "W", slug: `w-${workspaceId}` });
  await insertInstallationManager(db, workspaceId, userId);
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

test("a manager who lost the role cannot commit even part of a mixed save", async () => {
  const other = crypto.randomUUID();
  await insertInstallationManager(db, workspaceId, other);
  await db
    .update(schema.memberships)
    .set({ role: "member" })
    .where(eq(schema.memberships.userId, userId));
  const store = createPostgresInstallationConfigStore(db);
  await expect(
    store.setValues({
      values: { session_cleanup_after_days: 30, conversation_cells: 9 },
      audit: audit(),
    }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(await store.readAll()).toEqual({});
  expect(await previousOf()).toEqual([]);
});

test("the first save of conversation_cells names the conversation_slots value it replaces in the receipt's previous", async () => {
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

const namePrimaryOwner = () =>
  db.update(workspaces).set({ primaryOwnerUserId: userId });

test("an admin who is not the primary owner saves other settings but not the cleanup period", async () => {
  const store = createPostgresInstallationConfigStore(db);
  await expect(
    store.setValues({
      values: { session_cleanup_after_days: 30, conversation_cells: 9 },
      audit: audit(),
    }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(await store.readAll()).toEqual({});
  await store.setValues({ values: { conversation_cells: 9 }, audit: audit() });
  expect(await store.readAll()).toEqual({ conversation_cells: 9 });
});

test("turning the cleanup of unused sessions on, changing its period and turning it off each leave a receipt with the value and the one before", async () => {
  await namePrimaryOwner();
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
  const store = createPostgresInstallationConfigStore(db);

  await store.setValues({ values: { conversation_cells: 9 }, audit: audit() });
  expect(await previousOf()).toEqual([{ conversation_cells: null }]);
});

describe("package download hosts saved over allowed addresses that already overlap them (PM 12-15)", () => {
  const saved = [
    "cdn.example.test:443",
    "[fd00::15]:8443",
    "free.example.test:443",
  ];
  const overlapping = async () => {
    await fixtureEgressEntry(db, { workspaceId, host: "cdn.example.test" });
    await fixtureEgressEntry(db, { workspaceId, host: "fd00::15", port: 8443 });
    await fixtureEgressEntry(db, { workspaceId, host: "10.0.3.15" });
    await db
      .insert(installationConfig)
      .values({ key: "packages_redirect_hosts", value: saved });
    return createPostgresInstallationConfigStore(db);
  };

  test("the store reads every workspace's allowed addresses, each once", async () => {
    const store = await overlapping();
    const other = crypto.randomUUID();
    await db
      .insert(workspaces)
      .values({ id: other, name: "O", slug: `o-${other}` });
    await fixtureEgressEntry(db, {
      workspaceId: other,
      host: "cdn.example.test",
    });
    expect(
      (await store.allowedAddresses()).sort((a, b) =>
        a.host.localeCompare(b.host),
      ),
    ).toEqual([
      { host: "10.0.3.15", port: 443 },
      { host: "cdn.example.test", port: 443 },
      { host: "fd00::15", port: 8443 },
    ]);
  });

  test("taking one overlapping entry off while another stays is saved", async () => {
    const store = await overlapping();
    const after = ["[fd00::15]:8443", "free.example.test:443"];
    expect(
      await store.setValues({
        values: { packages_redirect_hosts: after },
        audit: audit(),
      }),
    ).toEqual({ changed: true });
    expect(await store.readAll()).toEqual({ packages_redirect_hosts: after });
  });

  test("adding an entry that overlaps nothing is saved", async () => {
    const store = await overlapping();
    const after = [...saved, "mirror.example.test:443"];
    expect(
      await store.setValues({
        values: { packages_redirect_hosts: after },
        audit: audit(),
      }),
    ).toEqual({ changed: true });
    expect(await store.readAll()).toEqual({ packages_redirect_hosts: after });
  });

  test("[보안] adding an entry that newly overlaps refuses the whole save, naming only it, and writes nothing", async () => {
    const store = await overlapping();
    expect(
      await store.setValues({
        values: {
          packages_redirect_hosts: [...saved, "10.0.3.15:443"],
          session_archive_dry_run: true,
        },
        audit: audit(),
      }),
    ).toEqual({ changed: false, redirectOverlaps: ["10.0.3.15:443"] });
    expect(await store.readAll()).toEqual({ packages_redirect_hosts: saved });
    expect(await previousOf()).toEqual([]);
  });
});
