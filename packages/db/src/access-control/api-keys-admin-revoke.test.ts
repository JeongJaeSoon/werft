import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { Principal } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "../schema.ts";
import {
  apiKeys,
  memberships,
  receipts,
  users,
  workspaces,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { memberManageAllow } from "../testing/member-manage-allow.ts";
import {
  createPostgresWorkspaceKeyStore,
  keysRevokedByAdmin,
} from "./api-keys.ts";
import { createPostgresAuditLogReader } from "./audit-events.ts";

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let workspaceId: string;
let admin: string;
let member: string;
let other: string;

async function person(role: "admin" | "member") {
  const id = crypto.randomUUID();
  await db.insert(users).values({
    id,
    email: `${id}@example.invalid`,
    displayName: role,
  });
  await db.insert(memberships).values({ workspaceId, userId: id, role });
  return id;
}

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  workspaceId = crypto.randomUUID();
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: "acme", name: "Acme" });
  admin = await person("admin");
  member = await person("member");
  other = await person("member");
});

afterEach(async () => {
  await client.close();
});

async function key(
  owner: string,
  extra: Partial<typeof apiKeys.$inferInsert> = {},
) {
  const id = crypto.randomUUID();
  await db.insert(apiKeys).values({
    id,
    keyHash: crypto.getRandomValues(new Uint8Array(32)),
    ownerId: workspaceId,
    workspaceId,
    scopes: ["sessions:read"],
    kind: "personal",
    name: "laptop",
    createdByUserId: owner,
    ...extra,
  });
  return id;
}

function revoke(
  keyId: string,
  options: { as?: string; byAdmin?: { ownerUserId: string; reason: string } },
) {
  const actorUserId = options.as ?? admin;
  const decision = memberManageAllow({ workspaceId, actorUserId });
  const ref = decision.request.subject.principal;
  if (!ref) throw new Error("the allow names no principal");
  const principal: Principal = {
    ownerId: workspaceId,
    requestId: decision.request.request_id,
    actor: {
      principal: ref,
      userId: actorUserId,
      workspaceId,
      apiKeyId: null,
    },
  };
  return createPostgresWorkspaceKeyStore(db).revoke({
    decision,
    principal,
    workspaceId,
    keyId,
    receiptId: crypto.randomUUID(),
    ...(options.byAdmin && { byAdmin: options.byAdmin }),
  });
}

async function ownList(userId: string) {
  const { items } = await createPostgresWorkspaceKeyStore(db).list(
    workspaceId,
    { personalOf: userId },
    { limit: 20 },
  );
  return new Map(items.map((item) => [item.id, item]));
}

test("an admin reads only a member's personal keys that still work", async () => {
  const agentId = crypto.randomUUID();
  await fixtureAgent(db, {
    id: agentId,
    workspaceId,
    managingTeamId: await fixtureTeam(db, workspaceId),
    slug: "bot",
    name: "bot",
  });
  const live = await key(member);
  const dated = await key(member, {
    expiresAt: new Date(Date.now() + 86_400_000),
  });
  await key(member, { expiresAt: new Date(Date.now() - 1000) });
  await key(member, { revokedAt: new Date() });
  await key(member, { kind: "agent", agentId });
  await key(other);

  const store = createPostgresWorkspaceKeyStore(db);
  const page = await store.listOfMember(workspaceId, member, { limit: 20 });
  expect(page?.items.map((item) => item.id).sort()).toEqual(
    [live, dated].sort(),
  );
  expect(page?.displayName).toBe("member");
  const first = await store.listOfMember(workspaceId, member, { limit: 1 });
  const rest = await store.listOfMember(workspaceId, member, {
    limit: 1,
    cursor: first?.nextCursor ?? undefined,
  });
  expect(
    [first, rest].flatMap((p) => p?.items.map((item) => item.id)).sort(),
  ).toEqual([live, dated].sort());
  expect(rest?.nextCursor).toBeNull();
  expect(
    await store.listOfMember(workspaceId, crypto.randomUUID(), { limit: 20 }),
  ).toBeNull();
  expect(
    await store.listOfMember(crypto.randomUUID(), member, { limit: 20 }),
  ).toBeNull();
});

test("an admin's revoke ends that one key, records the reason once and shows it to its owner", async () => {
  const revoked = await key(member);
  const kept = await key(member);
  const self = await key(member);
  const byAdmin = { ownerUserId: member, reason: "left on a train" };

  expect((await revoke(revoked, { byAdmin })).outcome).toBe("revoked");
  expect((await revoke(revoked, { byAdmin })).outcome).toBe("already_revoked");
  // A revoke that is not an admin's carries no reason.
  expect((await revoke(self, {})).outcome).toBe("revoked");

  const listed = await ownList(member);
  expect(listed.get(revoked)?.adminRevocation).toEqual({
    reason: "left on a train",
  });
  expect(listed.get(kept)?.revokedAt).toBeNull();
  expect(listed.get(self)?.revokedAt).not.toBeNull();
  expect(listed.get(self)?.adminRevocation).toBeUndefined();

  const written = await db
    .select({ actor: receipts.actor, result: receipts.result })
    .from(receipts)
    .where(eq(receipts.operation, "revoke_api_key"));
  expect(written).toHaveLength(2);
  // Owner, revoker and reason are each their own field of the one record.
  expect(written.map((row) => row.result)).toContainEqual(
    expect.objectContaining({
      by_admin: true,
      owner_user_id: member,
      reason: "left on a train",
    }),
  );
  expect(written.map((row) => row.actor)).toContainEqual(
    expect.objectContaining({ actor_user_id: admin }),
  );
  const { items } = await createPostgresAuditLogReader(db).page(
    workspaceId,
    { action: "revoke_api_key", kind: "receipt" },
    undefined,
    50,
  );
  const rows = new Map(items.map((row) => [row.target.id, row]));
  expect(rows.get(revoked)?.actor.user_id).toBe(admin);
  expect(rows.get(revoked)?.key_revocation).toEqual({
    name: "laptop",
    reason: "left on a train",
  });
  expect(rows.get(self)?.key_revocation).toBeUndefined();
});

test("only the owner is told of the keys another admin revoked, newest first", async () => {
  const past = new Date(Date.now() - 60_000);
  const told = async (userId: string, since = past, workspace = workspaceId) =>
    (await keysRevokedByAdmin(db, workspace, userId, since)).map(
      (row) => row.name,
    );
  for (const name of ["first", null, "second"]) {
    await revoke(await key(member, { name }), {
      byAdmin: { ownerUserId: member, reason: "left on a train" },
    });
  }
  await revoke(await key(member, { name: "own" }), {});
  // An admin who used the member screen on their own key knows of it.
  await revoke(await key(admin, { name: "theirs" }), {
    byAdmin: { ownerUserId: admin, reason: "rotated" },
  });

  expect(await told(member)).toEqual(["second", null, "first"]);
  expect(await told(other)).toEqual([]);
  expect(await told(admin)).toEqual([]);
  expect(await told(member, new Date(Date.now() + 60_000))).toEqual([]);
  expect(await told(member, past, crypto.randomUUID())).toEqual([]);
});

test("another admin revokes the primary owner's key too", async () => {
  const primary = await person("admin");
  await db
    .update(workspaces)
    .set({ primaryOwnerUserId: primary })
    .where(eq(workspaces.id, workspaceId));
  const theirs = await key(primary);

  const result = await revoke(theirs, {
    byAdmin: { ownerUserId: primary, reason: "leaked" },
  });

  expect(result.outcome).toBe("revoked");
});

/** A live key the member holds in a second workspace of theirs. */
async function keyElsewhere() {
  const elsewhere = crypto.randomUUID();
  await db
    .insert(workspaces)
    .values({ id: elsewhere, slug: "other", name: "Other" });
  await db
    .insert(memberships)
    .values({ workspaceId: elsewhere, userId: member, role: "member" });
  return key(member, { ownerId: elsewhere, workspaceId: elsewhere });
}

test("a member's key of another workspace is not listed", async () => {
  const here = await key(member);
  await keyElsewhere();
  const page = await createPostgresWorkspaceKeyStore(db).listOfMember(
    workspaceId,
    member,
    { limit: 20 },
  );
  expect(page?.items.map((item) => item.id)).toEqual([here]);
});

test("a member's key of another workspace is not found to revoke", async () => {
  const there = await keyElsewhere();
  const byAdmin = { ownerUserId: member, reason: "no" };
  expect((await revoke(there, { byAdmin })).outcome).toBe("not_found");
});

test("an admin's revoke reaches no other key, and takes an admin", async () => {
  const theirs = await key(other);
  const own = await key(member);
  const agentId = crypto.randomUUID();
  await fixtureAgent(db, {
    id: agentId,
    workspaceId,
    managingTeamId: await fixtureTeam(db, workspaceId),
    slug: "bot",
    name: "bot",
  });
  const agentKey = await key(member, { kind: "agent", agentId });
  const byAdmin = { ownerUserId: member, reason: "no" };

  expect((await revoke(theirs, { byAdmin })).outcome).toBe("not_found");
  expect((await revoke(agentKey, { byAdmin })).outcome).toBe("not_found");
  expect((await revoke(own, { as: other, byAdmin })).outcome).toBe("outranked");
  expect((await ownList(member)).get(own)?.revokedAt).toBeNull();
  expect((await ownList(other)).get(theirs)?.revokedAt).toBeNull();
});
