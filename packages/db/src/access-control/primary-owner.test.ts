import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import type { IdentityReader } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { MIGRATIONS_FOLDER } from "../migration-journal.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { receipts, setupLinks, workspaces } from "../schema.ts";
import { allowFor } from "../testing/member-manage-allow.ts";
import { acting, idOf, person } from "../testing/people.ts";
import { bootstrapAdmin } from "./identity.ts";
import { createDatabaseIdentityReader } from "./identity-reader.ts";
import { createPostgresInviteStore } from "./invites.ts";
import { createPostgresMemberStore } from "./members.ts";

type Person = {
  role?: "admin" | "member";
  membershipOff?: boolean;
  accountOff?: boolean;
  joinedDaysAgo?: number;
};

async function newPerson(
  client: PGlite,
  workspaceId: string,
  person: Person = {},
): Promise<string> {
  const id = randomUUID();
  await client.query(
    "INSERT INTO users (id, email, display_name, disabled_at) VALUES ($1, $2, 'p', $3)",
    [id, `${id}@example.invalid`, person.accountOff ? new Date() : null],
  );
  await client.query(
    "INSERT INTO memberships (workspace_id, user_id, role, disabled_at, created_at) VALUES ($1, $2, $3, $4, now() - make_interval(days => $5))",
    [
      workspaceId,
      id,
      person.role ?? "admin",
      person.membershipOff ? new Date() : null,
      person.joinedDaysAgo ?? 0,
    ],
  );
  return id;
}

async function newWorkspace(client: PGlite): Promise<string> {
  const id = randomUUID();
  await client.query(
    "INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, 'ws')",
    [id, `ws-${id}`],
  );
  return id;
}

const name = (client: PGlite, workspaceId: string, userId: string) =>
  client.query(
    "UPDATE workspaces SET primary_owner_user_id = $2 WHERE id = $1",
    [workspaceId, userId],
  );

describe("the primary owner column", () => {
  let client: PGlite;
  let workspaceId: string;
  let owner: string;

  beforeEach(async () => {
    client = await migratedPGlite();
    workspaceId = await newWorkspace(client);
    owner = await newPerson(client, workspaceId);
    await newPerson(client, workspaceId);
    await name(client, workspaceId, owner);
  });

  afterEach(async () => {
    await client.close();
  });

  test("primary owner stays a live admin of its workspace", async () => {
    const writes = [
      "UPDATE memberships SET role = 'member' WHERE user_id = $1",
      "UPDATE memberships SET disabled_at = now() WHERE user_id = $1",
      "DELETE FROM memberships WHERE user_id = $1",
      "UPDATE users SET disabled_at = now() WHERE id = $1",
    ];
    for (const write of writes) {
      await expect(client.query(write, [owner])).rejects.toThrow(
        /primary owner would no longer be a live admin/,
      );
    }
    for (const person of [
      { role: "member" as const },
      { membershipOff: true },
      { accountOff: true },
    ]) {
      const other = await newPerson(client, workspaceId, person);
      await expect(name(client, workspaceId, other)).rejects.toThrow(
        /primary owner would no longer be a live admin/,
      );
    }
    // Checked at commit: the name moves and the old owner steps down at once.
    const next = await newPerson(client, workspaceId);
    await client.transaction(async (tx) => {
      await tx.query(
        "UPDATE memberships SET role = 'member' WHERE user_id = $1",
        [owner],
      );
      await tx.query(
        "UPDATE workspaces SET primary_owner_user_id = $2 WHERE id = $1",
        [workspaceId, next],
      );
    });
  });
});

describe("the upgrade that adds the primary owner", () => {
  let client: PGlite;
  let upgrade: string;

  beforeEach(async () => {
    const files = (await readdir(MIGRATIONS_FOLDER))
      .filter((file) => file.endsWith(".sql"))
      .sort();
    // Found by name, so a renumbered migration still runs.
    const found = files.find((file) =>
      file.endsWith("_workspace_primary_owner.sql"),
    );
    if (!found) throw new Error("workspace_primary_owner migration missing");
    upgrade = found;
    client = new PGlite();
    for (const file of files.filter((file) => file < upgrade)) {
      await apply(file);
    }
  });

  // As migrate() runs them on PGlite: in a transaction, a concurrent index
  // build made a plain one.
  const apply = async (file: string) => {
    const text = await Bun.file(join(MIGRATIONS_FOLDER, file)).text();
    await client.exec("BEGIN");
    for (const statement of text.split("--> statement-breakpoint")) {
      if (statement.trim().length === 0) continue;
      await client.exec(
        statement.replaceAll(/\bINDEX CONCURRENTLY\b/g, "INDEX"),
      );
    }
    await client.exec("COMMIT");
  };

  afterEach(async () => {
    await client.close();
  });

  const receipt = (
    workspaceId: string,
    operation: string,
    userId: string,
    daysAgo: number,
  ) =>
    client.query(
      "INSERT INTO receipts (id, owner_id, operation, target_ref, status, result, created_at) VALUES ($1, $2, $3, '{}', 'succeeded', jsonb_build_object('user_id', $4::text), now() - make_interval(days => $5))",
      [randomUUID(), workspaceId, operation, userId, daysAgo],
    );

  test("start value picks the bootstrap admin, else the oldest live admin, else none", async () => {
    // The last recovery's account, over the older bootstrap and join dates.
    const recovered = await newWorkspace(client);
    const first = await newPerson(client, recovered, { joinedDaysAgo: 9 });
    const last = await newPerson(client, recovered);
    await receipt(recovered, "bootstrap_owner", first, 9);
    await receipt(recovered, "recover_admin", last, 1);
    // That account is off: the oldest live admin.
    const gone = await newWorkspace(client);
    const booted = await newPerson(client, gone, {
      accountOff: true,
      joinedDaysAgo: 9,
    });
    await newPerson(client, gone, { membershipOff: true, joinedDaysAgo: 8 });
    await newPerson(client, gone, { role: "member", joinedDaysAgo: 7 });
    const oldest = await newPerson(client, gone, { joinedDaysAgo: 5 });
    await newPerson(client, gone);
    await receipt(gone, "bootstrap_admin", booted, 9);
    // No live admin at all.
    const nobody = await newWorkspace(client);
    await newPerson(client, nobody, { role: "member" });

    await apply(upgrade);

    const rows = await client.query<{
      id: string;
      primary_owner_user_id: string | null;
    }>("SELECT id, primary_owner_user_id FROM workspaces");
    expect(
      Object.fromEntries(
        rows.rows.map((row) => [row.id, row.primary_owner_user_id]),
      ),
    ).toEqual({ [recovered]: last, [gone]: oldest, [nobody]: null });
    const kept = await client.query<{ owner_id: string; result: unknown }>(
      "SELECT owner_id, result FROM receipts WHERE operation = 'set_primary_owner'",
    );
    expect(
      Object.fromEntries(kept.rows.map((row) => [row.owner_id, row.result])),
    ).toEqual({
      [recovered]: { user_id: last, via: "upgrade" },
      [gone]: { user_id: oldest, via: "upgrade" },
    });
  });
});

describe("member writes on the primary owner", () => {
  test("the store refuses to disable, demote or suspend the primary owner", async () => {
    const client = await migratedPGlite();
    const db = drizzle(client, { schema }) as unknown as Database;
    const workspaceId = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: "ws", name: "ws" });
    const owner = await person(db, workspaceId, "admin");
    const admin = await person(db, workspaceId, "admin");
    await name(client, workspaceId, idOf(owner));
    const actor = acting(admin);
    const members = createPostgresMemberStore(db, async () => {});
    const write = () => ({
      decision: allowFor(actor),
      actor,
      userId: idOf(owner),
      receiptId: randomUUID(),
    });
    for (const scope of ["membership", "account"] as const) {
      expect(
        await members.setAccess({
          ...write(),
          scope,
          disabled: true,
          reason: null,
        }),
      ).toEqual({ outcome: "primary_owner" });
    }
    expect(
      await createPostgresInviteStore(db).changeMemberRole({
        ...write(),
        role: "member",
      }),
    ).toEqual({ outcome: "primary_owner" });

    // Another workspace's primary owner can still be turned off here.
    const elsewhere = await newWorkspace(client);
    const shared = await newPerson(client, elsewhere);
    await name(client, elsewhere, shared);
    await client.query(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')",
      [workspaceId, shared],
    );
    expect(
      await members.setAccess({
        ...write(),
        userId: shared,
        scope: "membership",
        disabled: true,
        reason: null,
      }),
    ).toMatchObject({ outcome: "changed" });
    await client.close();
  });

  test("the identity reread and the member list mark the primary owner alone", async () => {
    const client = await migratedPGlite();
    const db = drizzle(client, { schema }) as unknown as Database;
    const workspaceId = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: "ws", name: "ws" });
    const owner = await person(db, workspaceId, "admin");
    const admin = await person(db, workspaceId, "admin");
    await name(client, workspaceId, idOf(owner));

    const reader = createDatabaseIdentityReader(db);
    const reread = (caller: typeof owner) =>
      reader.reread(caller.subject as Parameters<IdentityReader["reread"]>[0]);
    expect(await reread(owner)).toMatchObject({ primaryOwner: true });
    expect(await reread(admin)).not.toHaveProperty("primaryOwner");
    const { items } = await createPostgresInviteStore(db).listMembers(
      workspaceId,
      { limit: 10 },
    );
    expect(
      Object.fromEntries(items.map((row) => [row.userId, row.primaryOwner])),
    ).toEqual({ [idOf(owner)]: true, [idOf(admin)]: false });
    await client.close();
  });
});

describe("bootstrap", () => {
  test("bootstrap and recovery set the primary owner", async () => {
    const client = await migratedPGlite();
    const db = drizzle(client, { schema }) as unknown as Database;
    const admin = async (email: string) => {
      const tokenHash = randomBytes(32);
      await db.insert(setupLinks).values({
        id: randomUUID(),
        tokenHash,
        expiresAt: new Date(Date.now() + 60_000),
        epoch: 1,
      });
      await client.query(
        "UPDATE setup_links SET epoch = (SELECT last_value FROM setup_link_epoch)",
      );
      return bootstrapAdmin(db, {
        requestId: null,
        setupTokenHash: tokenHash,
        userId: randomUUID(),
        email,
        displayName: "a",
        passwordHash: "x",
        loginMethodId: randomUUID(),
        workspaceId: randomUUID(),
        workspaceSlug: "ws",
        workspaceName: "ws",
        receiptId: randomUUID(),
      });
    };
    const named = async () =>
      (
        await db
          .select({ userId: workspaces.primaryOwnerUserId })
          .from(workspaces)
      )[0]?.userId;
    const recorded = async (operation: string) =>
      (
        await db
          .select({ result: receipts.result })
          .from(receipts)
          .where(eq(receipts.operation, operation))
      )[0]?.result;

    const first = await admin("first@example.invalid");
    expect(await named()).toBe(first.user.id);
    expect(first.workspace.primaryOwnerUserId).toBe(first.user.id);
    expect(await recorded("bootstrap_admin")).toMatchObject({
      user_id: first.user.id,
    });

    // Recovery runs only with no live admin, which the database now keeps from
    // happening: the triggers are off while the workspace is broken.
    await client.exec("SET session_replication_role = replica");
    await client.exec("UPDATE memberships SET disabled_at = now()");
    await client.exec("UPDATE workspaces SET primary_owner_user_id = NULL");
    await client.exec("SET session_replication_role = origin");
    const next = await admin("next@example.invalid");
    expect(await named()).toBe(next.user.id);
    expect(await recorded("recover_admin")).toMatchObject({
      user_id: next.user.id,
    });
    await client.close();
  });
});
