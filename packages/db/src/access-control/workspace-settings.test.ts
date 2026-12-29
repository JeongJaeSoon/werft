import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type {
  ChannelReadingRequest,
  SharedChannelsRequest,
} from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "../schema.ts";
import { memberships, receipts, users, workspaces } from "../schema.ts";
import { createPostgresAuditLogReader } from "./audit-events.ts";
import {
  createPostgresChannelReadingSetting,
  createPostgresSharedChannelsSetting,
  createPostgresSlackGuestSetting,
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

test("the Slack guest setting reads as off whatever is stored, and turning it off adds nothing to a workspace that never had it", async () => {
  const setting = createPostgresSlackGuestSetting(db);
  const stored = async (id: string) =>
    (
      await db
        .select({ settings: workspaces.settings })
        .from(workspaces)
        .where(eq(workspaces.id, id))
    )[0]?.settings;
  const on = await workspace({ slack_guest_enabled: true });
  expect(await setting.enabled(on)).toBe(false);
  expect(await stored(on)).toEqual({ slack_guest_enabled: true });

  const never = await workspace({ audit_retention_days: 45 });
  const off = { workspaceId: never, enabled: false };
  expect(
    await setting.setSlackGuestEnabled({
      ...off,
      actorUserId: await joined(never, "owner"),
    }),
  ).toBe(true);
  expect(await stored(never)).toEqual({ audit_retention_days: 45 });
});

test("only an active owner sets how Slack channels are read, each value on its own, with what changed before and after", async () => {
  const workspaceId = await workspace({ slack_guest_enabled: true });
  const set = (actorUserId: string, change: ChannelReadingRequest) =>
    createPostgresChannelReadingSetting(db).setChannelReading({
      workspaceId,
      actorUserId,
      principal: {
        ownerId: workspaceId,
        requestId: "req-1",
        actor: {
          principal: { kind: "user", id: actorUserId },
          userId: actorUserId,
          workspaceId,
          apiKeyId: null,
        },
      },
      change,
    });
  const stored = async () =>
    (
      await db
        .select({ settings: workspaces.settings })
        .from(workspaces)
        .where(eq(workspaces.id, workspaceId))
    )[0]?.settings;

  const all = {
    channel_history_days: 14,
    channel_history_posts: 50,
    channel_search: false,
  };
  expect(await set(await joined(workspaceId, "member"), all)).toBeNull();
  expect(await stored()).toEqual({ slack_guest_enabled: true });
  const first = await set(await joined(workspaceId, "owner"), all);
  expect(first?.setting).toEqual(all);
  const second = await set(await joined(workspaceId, "owner"), {
    channel_history_posts: 20,
  });
  const after = { ...all, channel_history_posts: 20 };
  expect(second?.setting).toEqual(after);
  expect(await stored()).toEqual({ slack_guest_enabled: true, ...after });
  expect(
    await db
      .select({ id: receipts.id, result: receipts.result })
      .from(receipts)
      .where(eq(receipts.operation, "set_channel_reading"))
      .orderBy(receipts.createdAt),
  ).toEqual([
    {
      id: first?.receiptId as string,
      // The posts were sent as they already were.
      result: {
        channel_history_days_before: 7,
        channel_history_days_after: 14,
        channel_search_before: true,
        channel_search_after: false,
      },
    },
    {
      id: second?.receiptId as string,
      result: {
        channel_history_posts_before: 50,
        channel_history_posts_after: 20,
      },
    },
  ]);
});

test("only an active owner sets what channels shared with another organization may do, each switch on its own, with what changed before and after", async () => {
  const workspaceId = await workspace({ slack_guest_enabled: true });
  const set = (actorUserId: string, change: SharedChannelsRequest) =>
    createPostgresSharedChannelsSetting(db).setSharedChannels({
      workspaceId,
      actorUserId,
      principal: {
        ownerId: workspaceId,
        requestId: "req-1",
        actor: {
          principal: { kind: "user", id: actorUserId },
          userId: actorUserId,
          workspaceId,
          apiKeyId: null,
        },
      },
      change,
    });
  const stored = async () =>
    (
      await db
        .select({ settings: workspaces.settings })
        .from(workspaces)
        .where(eq(workspaces.id, workspaceId))
    )[0]?.settings;

  const tools = { shared_channel_tools: true };
  expect(await set(await joined(workspaceId, "member"), tools)).toBeNull();
  expect(await set(await joined(workspaceId, "owner", true), tools)).toBeNull();
  expect(await stored()).toEqual({ slack_guest_enabled: true });
  const first = await set(await joined(workspaceId, "owner"), tools);
  const second = await set(await joined(workspaceId, "owner"), {
    shared_channel_calls: false,
  });
  expect(second?.setting).toEqual({
    shared_channel_calls: false,
    shared_channel_tools: true,
    shared_channel_files: false,
  });
  expect(await stored()).toEqual({
    slack_guest_enabled: true,
    shared_channel_calls: false,
    shared_channel_tools: true,
  });
  expect(
    await db
      .select({ id: receipts.id, result: receipts.result })
      .from(receipts)
      .where(eq(receipts.operation, "set_shared_channels"))
      .orderBy(receipts.createdAt),
  ).toEqual([
    {
      id: first?.receiptId as string,
      result: {
        shared_channel_tools_before: false,
        shared_channel_tools_after: true,
      },
    },
    {
      id: second?.receiptId as string,
      result: {
        shared_channel_calls_before: true,
        shared_channel_calls_after: false,
      },
    },
  ]);
});

test("only an active owner renames the workspace, from the name they read, and only the name changes", async () => {
  const workspaceId = await workspace({ slack_guest_enabled: true });
  const admin = await joined(workspaceId, "owner");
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
    await rename(await joined(workspaceId, "owner", true), "New", "Acme"),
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
