import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import {
  callerFor,
  type IdentityReader,
  type ReauthProof,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresMemberStore } from "../index.ts";
import { MIGRATIONS_FOLDER } from "../migration-journal.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { receipts, setupLinks, workspaces } from "../schema.ts";
import { deletedBy } from "../soft-delete.ts";
import { seedLoginProvider } from "../testing/login-provider.ts";
import { allowFor } from "../testing/member-manage-allow.ts";
import { acting, idOf, person } from "../testing/people.ts";
import { createPostgresAuditRetention } from "./authz-decisions.ts";
import {
  bootstrapAdmin,
  consumePasswordReset,
  issuePasswordReset,
} from "./identity.ts";
import { createDatabaseIdentityReader } from "./identity-reader.ts";
import { createPostgresInviteStore } from "./invites.ts";
import { createPostgresTeamStore } from "./member-teams.ts";
import { resetVerdictOn } from "./password-reset-verdict.ts";
import { isPrimaryOwner } from "./people-locks.ts";
import {
  primaryOwnerNamedAt,
  setPrimaryOwnerAsOperator,
  transferPrimaryOwner,
} from "./primary-owner.ts";
import { reauthMethod } from "./reauth.ts";

type Person = {
  role?: "owner" | "admin" | "member";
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
      person.role ?? "owner",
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
        /primary owner would no longer be a live owner/,
      );
    }
    for (const person of [
      { role: "member" as const },
      { membershipOff: true },
      { accountOff: true },
    ]) {
      const other = await newPerson(client, workspaceId, person);
      await expect(name(client, workspaceId, other)).rejects.toThrow(
        /primary owner would no longer be a live owner/,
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
    const first = await newPerson(client, recovered, {
      role: "admin",
      joinedDaysAgo: 9,
    });
    const last = await newPerson(client, recovered, { role: "admin" });
    await receipt(recovered, "bootstrap_owner", first, 9);
    await receipt(recovered, "recover_admin", last, 1);
    // That account is off: the oldest live admin.
    const gone = await newWorkspace(client);
    const booted = await newPerson(client, gone, {
      role: "admin",
      accountOff: true,
      joinedDaysAgo: 9,
    });
    await newPerson(client, gone, {
      role: "admin",
      membershipOff: true,
      joinedDaysAgo: 8,
    });
    await newPerson(client, gone, { role: "member", joinedDaysAgo: 7 });
    const oldest = await newPerson(client, gone, {
      role: "admin",
      joinedDaysAgo: 5,
    });
    await newPerson(client, gone, { role: "admin" });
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
    const owner = await person(db, workspaceId, "owner");
    const admin = await person(db, workspaceId, "owner");
    await name(client, workspaceId, idOf(owner));
    const actor = acting(admin);
    const members = createPostgresMemberStore(db);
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

  test("an admin's reset link for the primary owner is refused, and one issued before is withdrawn", async () => {
    const client = await migratedPGlite();
    const db = drizzle(client, { schema }) as unknown as Database;
    const workspaceId = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: "ws", name: "ws" });
    const admin = idOf(await person(db, workspaceId, "owner"));
    const owner = idOf(await person(db, workspaceId, "owner"));
    const issuerPasswordHash = randomUUID();
    await client.query(
      "UPDATE users SET password_hash = $1 WHERE id IN ($2, $3)",
      [issuerPasswordHash, admin, owner],
    );
    const tokenHash = randomBytes(32);
    const issue = (hash: Uint8Array) =>
      issuePasswordReset(db, {
        id: randomUUID(),
        workspaceId,
        userId: owner,
        issuedBy: admin,
        issuerPasswordHash,
        tokenHash: hash,
        ttlMs: 60_000,
        receiptId: randomUUID(),
        requestId: randomUUID(),
      });
    expect(await issue(tokenHash)).toMatchObject({ outcome: "issued" });

    await name(client, workspaceId, owner);
    expect(
      await consumePasswordReset(db, {
        tokenHash,
        passwordHash: randomUUID(),
        receiptId: randomUUID(),
        requestId: randomUUID(),
      }),
    ).toEqual({ outcome: "withdrawn" });
    expect(await issue(randomBytes(32))).toEqual({ outcome: "primary_owner" });
    const kept = await db
      .select({
        status: receipts.status,
        result: receipts.result,
        actor: receipts.actor,
      })
      .from(receipts)
      .where(eq(receipts.operation, "issue_password_reset"));
    expect(kept).toContainEqual({
      status: "failed",
      result: { reason_code: "primary_owner" },
      actor: expect.objectContaining({ actor_user_id: admin }),
    });
    await client.close();
  });

  test("the identity reread and the member list mark the primary owner alone", async () => {
    const client = await migratedPGlite();
    const db = drizzle(client, { schema }) as unknown as Database;
    const workspaceId = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: "ws", name: "ws" });
    const owner = await person(db, workspaceId, "owner");
    const admin = await person(db, workspaceId, "owner");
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

describe("set-primary-owner", () => {
  let client: PGlite;
  let db: Database;
  let workspaceId: string;
  let owner: string;

  beforeEach(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    workspaceId = await newWorkspace(client);
    owner = await newPerson(client, workspaceId, { joinedDaysAgo: 9 });
    await name(client, workspaceId, owner);
  });

  afterEach(async () => {
    await client.close();
  });

  const set = (userId: string) =>
    setPrimaryOwnerAsOperator(db, {
      email: `${userId}@example.invalid`,
      receiptId: randomUUID(),
      link: {
        id: randomUUID(),
        tokenHash: randomBytes(32),
        ttlMs: 60_000,
        receiptId: randomUUID(),
      },
    });
  const records = async () =>
    db
      .select({ ownerId: receipts.ownerId, result: receipts.result })
      .from(receipts)
      .where(eq(receipts.operation, "set_primary_owner"));
  const named = async () =>
    (
      await db
        .select({ userId: workspaces.primaryOwnerUserId })
        .from(workspaces)
    )[0]?.userId;

  test("set-primary-owner names a live admin", async () => {
    const next = await newPerson(client, workspaceId);
    expect(await set(next)).toEqual({
      outcome: "set",
      userId: next,
      workspaceId,
      previousUserId: owner,
      passwordLinkExpiresAt: null,
    });
    expect(await named()).toBe(next);
    expect(await records()).toEqual([
      {
        ownerId: workspaceId,
        result: {
          user_id: next,
          previous_user_id: owner,
          via: "operator_cli",
        },
      },
    ]);
    expect((await set(next)).outcome).toBe("unchanged");
    expect(await records()).toHaveLength(1);
  });

  test.each([
    ["a member", { role: "member" as const }],
    ["a disabled membership", { membershipOff: true }],
    ["a suspended account", { accountOff: true }],
    ["nobody", null],
  ])("set-primary-owner refuses %s", async (_, person) => {
    const other =
      person === null
        ? randomUUID()
        : await newPerson(client, workspaceId, person);
    expect(await set(other)).toEqual({ outcome: "not_found" });
    expect(await named()).toBe(owner);
    expect(await records()).toEqual([]);
  });
});

describe("transfer", () => {
  let client: PGlite;
  let db: Database;
  let workspaceId: string;
  let owner: string;
  let next: string;
  const hash = randomUUID();

  beforeEach(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    workspaceId = await newWorkspace(client);
    owner = await newPerson(client, workspaceId);
    next = await newPerson(client, workspaceId);
    await client.query("UPDATE users SET password_hash = $2 WHERE id = $1", [
      owner,
      hash,
    ]);
    await name(client, workspaceId, owner);
  });

  afterEach(async () => {
    await client.close();
  });

  const transferWith = (toUserId: string, proof: ReauthProof) =>
    transferPrimaryOwner(db, {
      workspaceId,
      fromUserId: owner,
      toUserId,
      proof,
      requestId: "req_transfer",
    });
  const transfer = (toUserId: string, passwordHash: string = hash) =>
    transferWith(toUserId, { kind: "password", passwordHash });
  const since = () => new Date(Date.now() - 60_000);

  test("transfer moves the primary owner and leaves the previous one an admin", async () => {
    expect(await transfer(next)).toEqual({ outcome: "transferred" });
    expect(await isPrimaryOwner(db, next, workspaceId)).toBe(true);
    const roles = await client.query<{ role: string }>(
      "SELECT role FROM memberships WHERE user_id = $1 AND disabled_at IS NULL",
      [owner],
    );
    expect(roles.rows).toEqual([{ role: "owner" }]);
    const [receipt] = await db
      .select({ ownerId: receipts.ownerId, result: receipts.result })
      .from(receipts)
      .where(eq(receipts.operation, "transfer_primary_owner"));
    expect(receipt).toEqual({
      ownerId: workspaceId,
      result: { user_id: next, previous_user_id: owner },
    });
    expect(
      await primaryOwnerNamedAt(db, workspaceId, next, since()),
    ).toBeInstanceOf(Date);
    // The one who handed it on, and a naming older than asked for, get none.
    expect(
      await primaryOwnerNamedAt(db, workspaceId, owner, since()),
    ).toBeNull();
    expect(
      await primaryOwnerNamedAt(
        db,
        workspaceId,
        next,
        new Date(Date.now() + 60_000),
      ),
    ).toBeNull();
  });

  test("a second transfer from the same owner finds the name moved", async () => {
    const third = await newPerson(client, workspaceId);
    const outcomes = await Promise.all([transfer(next), transfer(third)]);
    expect(outcomes.map((result) => result.outcome).sort()).toEqual([
      "not_primary_owner",
      "transferred",
    ]);
  });

  test("a changed password or a recipient who is no live admin moves nothing", async () => {
    expect(await transfer(next, randomUUID())).toEqual({
      outcome: "sender_changed",
    });
    const member = await newPerson(client, workspaceId, { role: "member" });
    const off = await newPerson(client, workspaceId, { accountOff: true });
    const elsewhere = await newPerson(client, await newWorkspace(client));
    for (const to of [member, off, elsewhere]) {
      expect(await transfer(to)).toEqual({ outcome: "not_live_admin" });
    }
    expect(await isPrimaryOwner(db, owner, workspaceId)).toBe(true);
    expect(
      await primaryOwnerNamedAt(db, workspaceId, owner, since()),
    ).toBeNull();
  });
});

describe("proving yourself with a provider", () => {
  let client: PGlite;
  let db: Database;
  let workspaceId: string;
  let owner: string;
  let next: string;
  const issuer = "https://idp.example.com";
  const elsewhere = "https://other.example.com";

  beforeEach(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    workspaceId = await newWorkspace(client);
    owner = await newPerson(client, workspaceId);
    next = await newPerson(client, workspaceId);
    await name(client, workspaceId, owner);
  });

  afterEach(async () => {
    await client.close();
  });

  const linkedTo = async (at: string, subject: string) => {
    const id = randomUUID();
    await db
      .insert(schema.loginMethods)
      .values({ id, userId: owner, kind: "oidc", issuer: at, subject });
    return id;
  };
  const sessionOf = async (
    loginMethodId: string | null,
    values: Partial<typeof schema.webSessions.$inferInsert> = {},
  ) => {
    const id = randomUUID();
    await db.insert(schema.webSessions).values({
      id,
      userId: owner,
      tokenHash: randomBytes(32),
      expiresAt: new Date(Date.now() + 60_000),
      loginMethodId,
      ...values,
    });
    return id;
  };
  const unconfirm = () =>
    db.update(schema.loginMethods).set({ confirmed: false });
  const transfer = async (proof: {
    sessionId: string;
    issuer: string;
    subject: string;
    confirmationId?: string;
  }) =>
    (
      await transferPrimaryOwner(db, {
        workspaceId,
        fromUserId: owner,
        toUserId: next,
        proof: { kind: "provider", confirmationId: randomUUID(), ...proof },
        requestId: "req_transfer",
      })
    ).outcome;

  test("one confirmation counts for one transfer, and a refused one is not used up", async () => {
    const sessionId = await sessionOf(await linkedTo(issuer, "one"));
    const once = {
      sessionId,
      issuer,
      subject: "one",
      confirmationId: randomUUID(),
    };
    expect(await transfer({ ...once, subject: "two" })).toBe("other_account");
    expect(await transfer(once)).toBe("transferred");
    const [receipt] = await db
      .select({ id: receipts.id })
      .from(receipts)
      .where(eq(receipts.operation, "transfer_primary_owner"));
    expect(receipt?.id).toBe(once.confirmationId);
    await name(client, workspaceId, owner);
    expect(await transfer(once)).toBe("already_used");
    expect(await isPrimaryOwner(db, owner, workspaceId)).toBe(true);
    // Signing in once more is another confirmation.
    expect(await transfer({ ...once, confirmationId: randomUUID() })).toBe(
      "transferred",
    );
  });

  test("only the account the live session was signed in with moves the role", async () => {
    const first = await linkedTo(issuer, "one");
    await linkedTo(elsewhere, "two");
    const sessionId = await sessionOf(first);
    for (const [at, subject] of [
      [issuer, "someone-else"],
      // The same person's other way in, and its subject under this issuer.
      [elsewhere, "two"],
      [issuer, "two"],
      [elsewhere, "one"],
    ] as const) {
      expect(await transfer({ sessionId, issuer: at, subject })).toBe(
        "other_account",
      );
    }
    const proof = { issuer, subject: "one" };
    for (const dead of [
      randomUUID(),
      await sessionOf(first, { revokedAt: new Date() }),
      await sessionOf(first, { expiresAt: new Date(Date.now() - 1000) }),
      await sessionOf(first, { userId: next }),
      // Made before sessions recorded how they began.
      await sessionOf(null),
    ]) {
      expect(await transfer({ sessionId: dead, ...proof })).toBe(
        "sender_changed",
      );
    }
    expect(await isPrimaryOwner(db, owner, workspaceId)).toBe(true);
    expect(await transfer({ sessionId, ...proof })).toBe("transferred");
    expect(await isPrimaryOwner(db, next, workspaceId)).toBe(true);
  });

  test("a way to sign in that was removed proves nothing", async () => {
    const id = await linkedTo(issuer, "one");
    const sessionId = await sessionOf(id);
    await db
      .update(schema.loginMethods)
      .set(deletedBy(owner))
      .where(eq(schema.loginMethods.id, id));
    expect(await transfer({ sessionId, issuer, subject: "one" })).toBe(
      "sender_changed",
    );
  });

  test("a way to sign in that was connected unconfirmed moves nothing, and uses nothing up", async () => {
    const sessionId = await sessionOf(await linkedTo(issuer, "one"));
    const once = {
      sessionId,
      issuer,
      subject: "one",
      confirmationId: randomUUID(),
    };
    await unconfirm();
    expect(await transfer(once)).toBe("method_unconfirmed");
    expect(await isPrimaryOwner(db, owner, workspaceId)).toBe(true);
    // Whose account it is comes first.
    expect(await transfer({ ...once, subject: "two" })).toBe("other_account");
    await db.update(schema.loginMethods).set({ confirmed: true });
    expect(await transfer(once)).toBe("transferred");
  });

  test("a password is asked of whoever has one, and else the session's own provider", async () => {
    const sessionId = await sessionOf(await linkedTo(issuer, "one"));
    const ask = () => reauthMethod(db, { sessionId, userId: owner });
    // No provider of this installation has the issuer.
    expect(await ask()).toBeNull();
    const { id } = await seedLoginProvider(db, { issuer });
    const provider = { kind: "provider" as const, providerId: id };
    expect(await ask()).toEqual({ ...provider, confirmed: true });
    await unconfirm();
    expect(await ask()).toEqual({ ...provider, confirmed: false });
    await client.query("UPDATE users SET password_hash = $2 WHERE id = $1", [
      owner,
      randomUUID(),
    ]);
    expect(await ask()).toEqual({ kind: "password" });
  });
});

describe("audit retention", () => {
  test("only the primary owner of the admins changes it", async () => {
    const client = await migratedPGlite();
    const db = drizzle(client, { schema }) as unknown as Database;
    const workspaceId = await newWorkspace(client);
    const owner = await newPerson(client, workspaceId);
    const admin = await newPerson(client, workspaceId);
    await name(client, workspaceId, owner);
    const set = (userId: string) =>
      createPostgresAuditRetention(db).setAuditRetentionDays({
        workspaceId,
        adminUserId: userId,
        principal: callerFor(
          {
            kind: "user",
            id: userId,
            workspace_id: workspaceId,
            role: "owner",
            scopes: [],
          },
          { kind: "web" },
          "req_retention",
        ),
        days: 45,
      });
    expect(await set(admin)).toBe(false);
    expect(await set(owner)).toBe(true);
    await client.close();
  });
});

describe("reset link verdict", () => {
  test("the issuer's role is read in the link's workspace, the target's management in any other", () => {
    const workspaceId = "here";
    const row = (userId: string, role: string, at = workspaceId) => ({
      userId,
      role,
      workspaceId: at,
    });
    const verdict = (roles: ReturnType<typeof row>[]) =>
      resetVerdictOn(roles, "issuer", { userId: "target", workspaceId }, false);
    expect(
      verdict([row("issuer", "owner"), row("target", "owner")]),
    ).toBeNull();
    // Another person's role, or the issuer's elsewhere, lends nothing.
    expect(
      verdict([
        row("target", "owner"),
        row("issuer", "owner", "there"),
        row("other", "owner"),
      ]),
    ).toBe("issuer");
    expect(
      verdict([row("issuer", "owner"), row("target", "owner", "there")]),
    ).toBe("target");
    expect(
      verdict([row("issuer", "owner"), row("other", "owner", "there")]),
    ).toBeNull();
  });
});

describe("workspace admin names", () => {
  test("a workspace's admin names are its live admins alone", async () => {
    const client = await migratedPGlite();
    const db = drizzle(client, { schema }) as unknown as Database;
    const workspaceId = await newWorkspace(client);
    const owner = await newPerson(client, workspaceId);
    await name(client, workspaceId, owner);
    await newPerson(client, workspaceId, { role: "member" });
    await newPerson(client, workspaceId, { membershipOff: true });
    await newPerson(client, workspaceId, { accountOff: true });
    await newPerson(client, await newWorkspace(client));
    await client.query("UPDATE users SET display_name = 'Ada' WHERE id = $1", [
      owner,
    ]);

    expect(
      await createPostgresTeamStore(db).workspaceAdmins(workspaceId),
    ).toEqual([{ displayName: "Ada", primaryOwner: true }]);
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
