import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionArchiving } from "@werft-ai/contracts";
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

describe("record archiving", () => {
  const move = { mode: "move", after_days: 90 } as const;
  const count = { mode: "count", after_days: 90 } as const;
  const unsaved = { mode: "count", after_days: 180 } as const;
  const save = (next: SessionArchiving, read?: SessionArchiving) =>
    createPostgresInstallationConfigStore(db).setValues({
      values: { session_archiving: next, warm_seats: 9 },
      audit: audit(),
      seen: {
        packages_redirect_hosts: { read: undefined },
        session_archiving: { read },
      },
    });
  const saved = () => createPostgresInstallationConfigStore(db).readAll();

  test("one put in the place of another than its sender read is refused with the whole save", async () => {
    // Nothing is saved: what the console shows is the starting value.
    for (const refused of [() => save(move), () => save(move, count)])
      await expect(refused()).rejects.toMatchObject({
        code: "REVISION_CONFLICT",
        details: { reason_code: "settings_changed" },
      });
    expect(await saved()).toEqual({});
    expect(await save(move, unsaved)).toEqual({ changed: true });
    // The same value needs no word of what was read.
    expect(await save(move)).toEqual({ changed: false });

    expect(await save(count, move)).toEqual({ changed: true });
    await expect(
      save({ mode: "move", after_days: 365 }, move),
    ).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
    expect(await saved()).toEqual({ session_archiving: count, warm_seats: 9 });
  });

  test("is judged by, and replaces, what the release before saved under its two settings", async () => {
    const store = createPostgresInstallationConfigStore(db);
    await store.importValue("session_archive_after_days", 90);
    await store.importValue("session_archive_dry_run", false);
    await expect(save(count, unsaved)).rejects.toMatchObject({
      code: "REVISION_CONFLICT",
    });
    // Another setting saved beside it unchanged takes nothing away.
    expect(await save(move, move)).toEqual({ changed: true });
    expect((await saved()).session_archiving).toEqual(move);
    expect(await save({ mode: "off" }, move)).toEqual({ changed: true });
    expect(await saved()).toEqual({
      session_archiving: { mode: "off" },
      warm_seats: 9,
    });
    expect(await previousOf()).toContainEqual({ session_archiving: move });
  });
});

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
      values: { session_cleanup_after_days: 30, warm_seats: 9 },
      audit: audit(),
    }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(await store.readAll()).toEqual({});
  expect(await previousOf()).toEqual([]);
});

const namePrimaryOwner = () =>
  db.update(workspaces).set({ primaryOwnerUserId: userId });

test("an owner who is not the primary owner saves other settings but not the cleanup period", async () => {
  const store = createPostgresInstallationConfigStore(db);
  await expect(
    store.setValues({
      values: { session_cleanup_after_days: 30, warm_seats: 9 },
      audit: audit(),
    }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(await store.readAll()).toEqual({});
  await store.setValues({ values: { warm_seats: 9 }, audit: audit() });
  expect(await store.readAll()).toEqual({ warm_seats: 9 });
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

test("changing a setting twice leaves receipts naming the owner, the value and the one before", async () => {
  const store = createPostgresInstallationConfigStore(db);
  const written: unknown[] = [];
  for (const mode of ["off", "fail"]) {
    const save = audit();
    await store.setValues({
      values: { workspace_enforce: mode },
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
        values: { workspace_enforce: "off" },
        previous: { workspace_enforce: null },
      },
    },
    {
      operation: "update_installation_config",
      actor,
      result: {
        values: { workspace_enforce: "fail" },
        previous: { workspace_enforce: "off" },
      },
    },
  ]);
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

  test("[보안] a list put in the place of another than its sender read is refused with the whole save", async () => {
    const store = await overlapping();
    const after = ["free.example.test:443"];
    const save = (hosts: string[], read?: string[]) =>
      store.setValues({
        values: {
          packages_redirect_hosts: hosts,
          checkpoint_gc_dry_run: true,
        },
        audit: audit(),
        seen: {
          packages_redirect_hosts: { read },
          session_archiving: { read: undefined },
        },
      });
    for (const refused of [() => save(after, []), () => save(after)])
      await expect(refused()).rejects.toMatchObject({
        code: "REVISION_CONFLICT",
        details: { reason_code: "settings_changed" },
      });
    expect(await store.readAll()).toEqual({ packages_redirect_hosts: saved });
    expect(await previousOf()).toEqual([]);

    // The same list needs no word of what was read.
    expect(await save(saved)).toEqual({ changed: true });
    expect(await save(after, saved)).toEqual({ changed: true });
    expect(await store.readAll()).toEqual({
      packages_redirect_hosts: after,
      checkpoint_gc_dry_run: true,
    });
  });

  test("[보안] adding an entry that newly overlaps refuses the whole save, naming only it, and writes nothing", async () => {
    const store = await overlapping();
    expect(
      await store.setValues({
        values: {
          packages_redirect_hosts: [...saved, "10.0.3.15:443"],
          checkpoint_gc_dry_run: true,
        },
        audit: audit(),
      }),
    ).toEqual({ changed: false, redirectOverlaps: ["10.0.3.15:443"] });
    expect(await store.readAll()).toEqual({ packages_redirect_hosts: saved });
    expect(await previousOf()).toEqual([]);
  });
});
