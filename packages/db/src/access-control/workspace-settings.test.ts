import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "../schema.ts";
import { memberships, receipts, users, workspaces } from "../schema.ts";
import { createPostgresAuditLogReader } from "./audit-events.ts";
import {
  createPostgresPersonalMcpReviewSetting,
  createPostgresWorkspaceNameStore,
} from "./workspace-settings.ts";

let client: PGlite;
let db: PgliteDatabase<typeof schema>;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
});

afterEach(async () => {
  await client.close();
});

async function workspace(settings: Record<string, unknown> = {}) {
  const id = crypto.randomUUID();
  await db
    .insert(workspaces)
    .values({ id, slug: `ws-${id.slice(0, 8)}`, name: "Acme", settings });
  return id;
}

async function joined(workspaceId: string, role: string, disabled = false) {
  const userId = crypto.randomUUID();
  await db.insert(users).values({
    id: userId,
    email: `${userId}@example.invalid`,
    displayName: role,
  });
  await db.insert(memberships).values({
    workspaceId,
    userId,
    role,
    disabledAt: disabled ? new Date() : null,
  });
  return userId;
}

test("the personal connection review is off until a stored true says otherwise", async () => {
  const setting = createPostgresPersonalMcpReviewSetting(db);
  expect(await setting.reviewAll(await workspace())).toBe(false);
  expect(
    await setting.reviewAll(
      await workspace({ personal_mcp_review_all: "true" }),
    ),
  ).toBe(false);
  expect(
    await setting.reviewAll(await workspace({ personal_mcp_review_all: true })),
  ).toBe(true);
  expect(await setting.reviewAll(crypto.randomUUID())).toBe(false);
});

test("only an active admin turns the review on and off, beside the other settings, with a receipt naming them", async () => {
  const setting = createPostgresPersonalMcpReviewSetting(db);
  const workspaceId = await workspace({ slack_guest_enabled: true });
  const set = (actorUserId: string, enabled: boolean, id = workspaceId) =>
    setting.setReviewAll({
      workspaceId: id,
      actorUserId,
      principal: {
        ownerId: id,
        requestId: "req-1",
        actor: {
          principal: { kind: "user", id: actorUserId },
          userId: actorUserId,
          workspaceId: id,
          apiKeyId: null,
        },
      },
      enabled,
    });
  const stored = async () => {
    const [row] = await db
      .select({ settings: workspaces.settings })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId));
    return row?.settings;
  };

  expect(await set(await joined(workspaceId, "member"), true)).toBeNull();
  expect(await set(await joined(workspaceId, "admin", true), true)).toBeNull();
  expect(await stored()).toEqual({ slack_guest_enabled: true });
  expect(await db.select().from(receipts)).toEqual([]);

  const admin = await joined(workspaceId, "admin");
  const receiptId = await set(admin, true);
  expect(receiptId).toEqual(expect.any(String));
  expect(await stored()).toEqual({
    slack_guest_enabled: true,
    personal_mcp_review_all: true,
  });
  expect(await setting.reviewAll(workspaceId)).toBe(true);
  const [receipt] = await db
    .select()
    .from(receipts)
    .where(eq(receipts.id, receiptId ?? ""));
  expect(receipt).toMatchObject({
    ownerId: workspaceId,
    operation: "set_personal_mcp_review_all",
    status: "succeeded",
    requestId: "req-1",
    actor: expect.objectContaining({ actor_user_id: admin }),
    targetRef: {
      resource: { kind: "workspace", id: workspaceId },
      workspace_id: workspaceId,
    },
    result: { personal_mcp_review_all: true },
  });

  const offReceiptId = await set(admin, false);
  expect(offReceiptId).toEqual(expect.any(String));
  expect(await setting.reviewAll(workspaceId)).toBe(false);
  // Turning review off is what the audit log must show.
  const [offReceipt] = await db
    .select()
    .from(receipts)
    .where(eq(receipts.id, offReceiptId ?? ""));
  expect(offReceipt).toMatchObject({
    operation: "set_personal_mcp_review_all",
    actor: expect.objectContaining({ actor_user_id: admin }),
    result: { personal_mcp_review_all: false },
  });
  // An admin of one workspace is no one in another, and nothing is recorded.
  expect(await set(admin, true, await workspace())).toBeNull();
  expect((await db.select().from(receipts)).length).toBe(2);
});

test("only an active admin renames the workspace, from the name they read, and only the name changes", async () => {
  const workspaceId = await workspace({ slack_guest_enabled: true });
  const admin = await joined(workspaceId, "admin");
  const rename = (
    actorUserId: string,
    name: string,
    expectedName: string,
    id = workspaceId,
  ) =>
    createPostgresWorkspaceNameStore(db).rename({
      workspaceId: id,
      actorUserId,
      principal: {
        ownerId: id,
        requestId: "req-1",
        actor: {
          principal: { kind: "user", id: actorUserId },
          userId: actorUserId,
          workspaceId: id,
          apiKeyId: null,
        },
      },
      name,
      expectedName,
    });
  const all = () => db.select().from(workspaces);
  const other = await workspace();
  const before = await all();

  const refused = { outcome: "not_found" } as const;
  expect(
    await rename(await joined(workspaceId, "member"), "New", "Acme"),
  ).toEqual(refused);
  expect(
    await rename(await joined(workspaceId, "admin", true), "New", "Acme"),
  ).toEqual(refused);
  expect(await rename(admin, "New", "Acme", other)).toEqual(refused);
  expect(await rename(admin, "New", "Old")).toEqual({ outcome: "stale" });
  expect(await rename(admin, "Acme", "Acme")).toEqual({
    outcome: "renamed",
    receiptId: null,
  });
  expect(await all()).toEqual(before);
  expect(await db.select().from(receipts)).toEqual([]);

  const renamed = await rename(admin, "New", "Acme");
  expect(renamed).toEqual({
    outcome: "renamed",
    receiptId: expect.any(String),
  });
  const byId = (rows: typeof before) =>
    new Map(rows.map((row) => [row.id, row]));
  expect(byId(await all())).toEqual(
    byId(
      before.map((row) =>
        row.id === workspaceId ? { ...row, name: "New" } : row,
      ),
    ),
  );
  expect(await db.select().from(receipts)).toMatchObject([
    {
      operation: "rename_workspace",
      status: "succeeded",
      actor: { actor_user_id: admin },
      targetRef: { resource: { kind: "workspace", id: workspaceId } },
      result: { name_before: "Acme", name_after: "New" },
    },
  ]);
  const log = await createPostgresAuditLogReader(db).page(
    workspaceId,
    {},
    undefined,
    10,
  );
  expect(log.items.map((row) => row.renamed)).toEqual([
    { before: "Acme", after: "New" },
  ]);
});
