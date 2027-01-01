// Who somebody is once they are invited to an address a member who is off had,
// by each way the company keeps its accounts, and what of the member before
// stays where it was.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { type Caller, SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, isNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  signInWithExternalIdentity,
  signUpWithInvite,
} from "./access-control/identity.ts";
import { memoryFolderReadBy } from "./access-control/memory-folder-readers.ts";
import { hasAgentRelation } from "./access-control/relations.ts";
import { sessionShownToPerson } from "./access-control/session-shown-to-person.ts";
import {
  createPostgresInviteStore,
  createPostgresLoginDirectoryAdminStore,
  createPostgresLoginMethodStore,
  createPostgresLoginProviderAdminStore,
  createPostgresMemberStore,
} from "./index.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import {
  loginMethods,
  loginSettings,
  memberships,
  memoryFolders,
  slackAccountStates,
  users,
} from "./schema.ts";
import { deletedBy } from "./soft-delete.ts";
import { rowsOf } from "./statement-rows.ts";
import {
  type DepartingMember,
  departingMember,
  standingOf,
} from "./testing/departing-member.ts";
import { FOLLOW_UP_TEAM } from "./testing/follow-ups.ts";
import {
  accessOf,
  account,
  addressOf,
  directory,
  google,
  makePrimary,
  membershipOf,
} from "./testing/login-directory.ts";
import { seedLoginProvider } from "./testing/login-provider.ts";
import { allowFor } from "./testing/member-manage-allow.ts";
import { acting, idOf } from "./testing/people.ts";
import { wholeRows } from "./testing/whole-database.ts";

const HOUR = 3_600_000;
const MOVED = "moved@example.invalid";
const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");

let client: PGlite;
let db: Database;
let w: DepartingMember;
let admin: Caller;
/** The address of the member all of this is about. */
let address: string;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  w = await departingMember(db, key);
  admin = w.admin;
  address = addressOf(w.member);
  await makePrimary(db, admin);
}, 60_000);
afterEach(() => client.close());

const session = () => ({
  id: randomUUID(),
  tokenHash: randomBytes(32),
  ttlMs: HOUR,
  userAgent: null,
  maxLive: 5,
});
const press = async (
  disabled: boolean,
  who: string = w.userId,
  scope: "membership" | "account" = "membership",
) =>
  (
    await createPostgresMemberStore(db).setAccess({
      decision: allowFor(acting(admin)),
      actor: acting(admin),
      userId: who,
      scope,
      disabled,
      reason: null,
      receiptId: randomUUID(),
    })
  ).outcome;
async function invite(
  email: string = address,
  role: "member" | "owner" = "member",
) {
  const tokenHash = randomBytes(32);
  const id = randomUUID();
  const made = await createPostgresInviteStore(db).createInvite({
    decision: allowFor(acting(admin)),
    actor: acting(admin),
    id,
    email,
    role,
    tokenHash,
    ttlMs: HOUR,
    receiptId: randomUUID(),
  });
  return { id, outcome: made.outcome, tokenHash };
}
const byPassword = async (tokenHash: Uint8Array) => {
  const taken = await createPostgresInviteStore(db).acceptInvite({
    tokenHash,
    account: {
      kind: "new",
      userId: randomUUID(),
      passwordHash: randomBytes(16).toString("hex"),
      displayName: "Kim",
      loginMethodId: randomUUID(),
    },
    session: session(),
    receiptId: randomUUID(),
    requestId: null,
  });
  return taken.outcome === "accepted" ? taken.userId : taken.outcome;
};
const memberRow = async (userId: string) => {
  const { items } = await createPostgresInviteStore(db).listMembers(
    w.workspaceId,
    { limit: 50, user_ids: [userId] },
  );
  const [row] = items;
  if (!row) throw new Error("not listed");
  return row;
};

/** A company's sign-in service, and the accounts it has. */
type Service = {
  id: string;
  enters: (
    id: string,
    email?: string,
    jitRole?: "member" | null,
  ) => Promise<{ outcome: string; userId?: string }>;
  /** What the company does to an account, where a list tells of it. */
  has: (id: string, email: string, active?: boolean) => Promise<unknown>;
  /** By the invite's link, with the address the service vouches for, if any. */
  accepts: (
    id: string,
    inviteId: string,
    vouchedEmail: string | null,
  ) => Promise<string | undefined>;
  deletes: (id: string, email: string) => Promise<unknown>;
  connects: (id: string, userId: string) => Promise<string>;
};
type Kind = "no list" | "SCIM" | "Google list";

async function service(kind: Kind): Promise<Service> {
  const followed =
    kind === "no list"
      ? null
      : await directory(db, key, admin, kind === "SCIM" ? "scim" : "google");
  const provider =
    followed?.provider ??
    (await seedLoginProvider(db, {
      issuer: `https://${randomUUID()}.example.invalid`,
    }));
  const at = new Map<string, string>();
  const by = { id: provider.id, configRevision: provider.configRevision };
  return {
    id: provider.id,
    async enters(id, email = address, jitRole = "member") {
      const entered = await signInWithExternalIdentity(db, {
        provider: by,
        kind: "oidc",
        issuer: provider.issuer,
        subject: id,
        email,
        displayName: "Kim",
        jitRole,
        ownsEmail: true,
        accountId: null,
        newUserId: randomUUID(),
        newLoginMethodId: randomUUID(),
        receiptId: randomUUID(),
        requestId: randomUUID(),
        session: session(),
      });
      return entered.outcome === "signed_in"
        ? { outcome: entered.via, userId: entered.userId }
        : { outcome: entered.outcome };
    },
    async accepts(id, inviteId, vouchedEmail) {
      const taken = await signUpWithInvite(db, {
        provider: by,
        issuer: provider.issuer,
        subject: id,
        accountId: null,
        inviteId,
        name: "Kim",
        vouchedEmail,
        newUserId: randomUUID(),
        newLoginMethodId: randomUUID(),
        receiptId: randomUUID(),
        requestId: randomUUID(),
        session: session(),
      });
      return taken.outcome === "signed_in" ? taken.userId : undefined;
    },
    async has(id, email, active = true) {
      if (!followed) return;
      if (kind === "Google list") {
        return followed.hears(google(id, [email], active));
      }
      const said = account({
        externalId: id,
        userName: `user-${id}`,
        addresses: [email],
        active,
      });
      const known = at.get(id);
      if (known) {
        return followed.store.changePerson(
          followed.providerId,
          known,
          () => said,
        );
      }
      at.set(id, await followed.add(said));
    },
    async deletes(id, email) {
      if (!followed) return;
      if (kind === "Google list") {
        return followed.hears(google(id, [email], false, true));
      }
      await followed.store.removePerson(followed.providerId, at.get(id) ?? "");
      at.delete(id);
    },
    async connects(id, userId) {
      const own = session();
      await db.insert(schema.webSessions).values({
        id: own.id,
        userId,
        tokenHash: own.tokenHash,
        expiresAt: new Date(Date.now() + HOUR),
      });
      const linked = await createPostgresLoginMethodStore(db).link({
        provider: by,
        userId,
        sessionId: own.id,
        proof: { kind: "password_entered" },
        workspaceId: w.workspaceId,
        newLoginMethodId: randomUUID(),
        issuer: provider.issuer,
        subject: id,
        accountId: null,
        vouchedEmail: address,
        requestId: randomUUID(),
      });
      return linked.outcome;
    },
  };
}

const KINDS: Kind[] = ["no list", "SCIM", "Google list"];
const OLD = "1001";
const NEW = "1002";

/** The member signed in by their company account, and then was turned off. */
async function left(kind: Kind) {
  const company = await service(kind);
  await company.has(OLD, address);
  expect((await company.enters(OLD)).userId).toBe(w.userId);
  await press(true);
  return company;
}
const emailOf = async (userId: string) =>
  (await db.select().from(users).where(eq(users.id, userId)))[0]?.email;
const roleOf = async (userId: string) =>
  (
    await db
      .select({ role: memberships.role })
      .from(memberships)
      .where(
        and(eq(memberships.userId, userId), isNull(memberships.disabledAt)),
      )
  )[0]?.role;

/** Somebody else than the member, who has the address now and is in. */
async function expectSomebodyNew(
  userId: string | undefined,
  email: string = address,
) {
  if (!userId) throw new Error("nobody is in");
  expect(userId).not.toBe(w.userId);
  expect(await emailOf(userId)).toBe(email);
  expect(await roleOf(userId)).toBe("member");
  expect(await accessOf(db, w.member)).toStartWith("disabled:");
  return userId;
}

describe.each(KINDS)("by %s, a member who was turned off", (kind) => {
  test("has their account back by the same account and address once invited, with the invite's role", async () => {
    const company = await left(kind);
    const [before] = await db
      .select()
      .from(users)
      .where(eq(users.id, w.userId));
    expect((await invite()).outcome).toBe("created");
    expect(await company.enters(OLD)).toEqual({
      outcome: "invite",
      userId: w.userId,
    });
    expect(await accessOf(db, w.member)).toBe("in");
    expect(await roleOf(w.userId)).toBe("member");
    const [after] = await db.select().from(users).where(eq(users.id, w.userId));
    expect(after).toEqual(before);
    // From then on they sign in as anybody.
    expect((await company.enters(OLD)).outcome).toBe("linked");
  });

  test("by the invite's link, has their account back only where the service vouches for the address", async () => {
    const company = await left(kind);
    const { id } = await invite();
    expect(await company.accepts(OLD, id, address)).toBe(w.userId);
    await press(true);
    const again = await invite();
    await expectSomebodyNew(await company.accepts(OLD, again.id, null));
  });

  test("does not come in with no invite, by the same account, one made anew or one of another name", async () => {
    const company = await left(kind);
    for (const jitRole of ["member", null] as const) {
      expect((await company.enters(OLD, address, jitRole)).userId).toBe(
        undefined,
      );
      expect((await company.enters(OLD, MOVED, jitRole)).userId).toBe(
        undefined,
      );
      expect((await company.enters(NEW, address, jitRole)).userId).toBe(
        undefined,
      );
    }
    expect(await accessOf(db, w.member)).toStartWith("disabled:");
  });

  test("does not come in with no invite by an account they had disconnected, under another address", async () => {
    const company = await service(kind);
    await company.enters(OLD);
    await db
      .update(loginMethods)
      .set(deletedBy(w.userId))
      .where(
        and(eq(loginMethods.userId, w.userId), eq(loginMethods.kind, "oidc")),
      );
    await press(true);
    expect((await company.enters(OLD, MOVED)).userId).toBe(undefined);
    expect(await accessOf(db, w.member)).toStartWith("disabled:");
  });

  test("is somebody new by a company account made anew with the address", async () => {
    const company = await left(kind);
    await company.deletes(OLD, address);
    await company.has(NEW, address);
    expect((await company.enters(NEW)).userId).toBe(undefined);
    expect((await invite()).outcome).toBe("created");
    const { userId } = await company.enters(NEW);
    await expectSomebodyNew(userId);
    expect((await company.enters(NEW)).userId).toBe(userId);
  });

  test("is somebody new by the same company account under another address", async () => {
    const company = await left(kind);
    await company.has(OLD, MOVED);
    expect((await invite(MOVED)).outcome).toBe("created");
    const { userId } = await company.enters(OLD, MOVED);
    await expectSomebodyNew(userId, MOVED);
    expect(await emailOf(w.userId)).toBe(address);
    expect((await company.enters(OLD, MOVED)).userId).toBe(userId);
  });

  test("whoever takes the invite by a password is somebody new, and the company account they had is theirs", async () => {
    const company = await left(kind);
    const { tokenHash } = await invite();
    const userId = await expectSomebodyNew(await byPassword(tokenHash));
    expect((await company.enters(OLD)).userId).toBe(userId);
    expect((await company.enters(OLD)).outcome).toBe("linked");
  });

  test("turned on again, comes in by the company account of before and by no other", async () => {
    const company = await left(kind);
    await company.has(NEW, address);
    expect(await press(false)).toBe("changed");
    expect((await company.enters(OLD)).userId).toBe(w.userId);
    expect((await company.enters(NEW)).outcome).toBe("address_held");
  });
});

describe("a member who never signed in by a company account", () => {
  test.each(KINDS)(
    "by %s, is joined to theirs by the address while they were never turned off",
    async (kind) => {
      const company = await service(kind);
      await company.has(OLD, address);
      expect(await company.enters(OLD)).toEqual({
        outcome: "verified_email",
        userId: w.userId,
      });
      await company.has(OLD, MOVED);
      expect((await company.enters(OLD, MOVED)).userId).toBe(w.userId);
    },
  );

  test.each(KINDS)(
    "by %s, connects it themselves once they were turned off and on",
    async (kind) => {
      const company = await service(kind);
      await press(true);
      await company.has(OLD, address);
      await press(false);
      expect((await company.enters(OLD)).outcome).toBe("address_held");
      expect((await memberRow(w.userId)).toConnect).toBe(true);
      expect(await company.connects(OLD, w.userId)).toBe("linked");
      expect((await company.enters(OLD)).userId).toBe(w.userId);
      expect((await memberRow(w.userId)).toConnect).toBe(false);
    },
  );

  test.each(KINDS)(
    "by %s, keeps the account they connected before they were turned off",
    async (kind) => {
      const company = await left(kind);
      expect(await press(false)).toBe("changed");
      expect(await company.enters(OLD)).toEqual({
        outcome: "linked",
        userId: w.userId,
      });
    },
  );

  test("was listed while they were in, and so is known by that account once invited", async () => {
    const company = await service("SCIM");
    await company.has(OLD, address);
    await press(true);
    await invite();
    expect((await company.enters(OLD)).userId).toBe(w.userId);
  });

  test("was listed only once they were off, and so is somebody new by that account", async () => {
    const company = await service("SCIM");
    await press(true);
    await company.has(OLD, address);
    await invite();
    await expectSomebodyNew((await company.enters(OLD)).userId);
  });
});

describe("somebody none of whose ways in is left", () => {
  const GONE: [string, () => Promise<unknown>][] = [
    [
      "their company account is gone and they have no password",
      async () => {
        await db
          .update(users)
          .set({ passwordHash: null })
          .where(eq(users.id, w.userId));
        await db
          .delete(loginMethods)
          .where(
            and(
              eq(loginMethods.userId, w.userId),
              eq(loginMethods.kind, "password"),
            ),
          );
      },
    ],
    [
      "passwords are closed",
      () =>
        db.update(loginSettings).set({
          passwordLogin: "emergency_only",
          emergencyLoginUserId: idOf(admin),
        }),
    ],
  ];
  const TIMES: [string, boolean][] = [
    ["is off", false],
    ["was turned on again", true],
  ];
  test.each(
    GONE.flatMap(([why, goes]) =>
      TIMES.map(([when, on]) => [why, when, goes, on] as const),
    ),
  )(
    "where %s and the member %s: the owners see it, and an invite starts a new account",
    async (_why, _when, goes, on) => {
      const company = await left("SCIM");
      await company.has(OLD, address, false);
      await company.deletes(OLD, address);
      await goes();
      await company.has(NEW, address);
      if (on) {
        expect(await press(false)).toBe("changed");
        expect((await invite()).outcome).toBe("already_member");
      }
      // Once on, the account before may have come back at the company.
      expect((await memberRow(w.userId)).wayBackIn).toBe(
        on ? "earlier" : "none",
      );
      expect((await company.enters(NEW)).userId).toBe(undefined);
      if (on) await press(true);
      expect((await invite()).outcome).toBe("created");
      await expectSomebodyNew((await company.enters(NEW)).userId);
    },
  );
});

/** The member is somebody new since; both of them, and how they sign in. */
async function startedAnew(byCompany = true) {
  const company = await left("SCIM");
  await company.deletes(OLD, address);
  await company.has(NEW, address);
  const { tokenHash } = await invite();
  const userId = await expectSomebodyNew(
    byCompany
      ? (await company.enters(NEW)).userId
      : await byPassword(tokenHash),
  );
  return { company, userId };
}

describe("the account of before, once its address has a new one", () => {
  const folder = async (userId: string) => {
    const id = randomUUID();
    await db.insert(memoryFolders).values({
      id,
      workspaceId: w.workspaceId,
      agentId: w.agentId,
      kind: "person",
      key: `person:${userId}`,
      userId,
    });
    return id;
  };

  test.each([
    ["the company account", true],
    ["a password", false],
  ])(
    "is left as it was but for its address and sign-in, by %s",
    async (_, byCompany) => {
      await folder(w.userId);
      const company = await left("SCIM");
      await company.has(NEW, address);
      const { tokenHash } = await invite();
      const before = await wholeRows(client, { times: true });
      await expectSomebodyNew(
        byCompany
          ? (await company.enters(NEW)).userId
          : await byPassword(tokenHash),
      );
      const after = new Set(await wholeRows(client, { times: true }));
      const changed = before.filter((row) => !after.has(row));
      const tables = new Set(changed.map((row) => row.split(" ")[0]));
      expect([...tables].sort()).toEqual([
        "invites",
        "login_directory_people",
        "login_methods",
        "users",
      ]);
      // No row is gone: each is there with the same id.
      const ids = (rows: Iterable<string>) =>
        new Set(
          [...rows].map((row) => {
            const [table] = row.split(" ", 1);
            const { id } = JSON.parse(row.slice((table ?? "").length + 1));
            return `${table} ${id}`;
          }),
        );
      const still = ids(after);
      expect([...ids(before)].filter((id) => !still.has(id)).length).toBe(0);
      const was = (table: string) =>
        changed
          .filter((row) => row.startsWith(`${table} `))
          .map((row) => JSON.parse(row.slice(table.length + 1)));
      const [person] = await db
        .select()
        .from(users)
        .where(eq(users.id, w.userId));
      const [row] = was("users");
      expect(was("users")).toHaveLength(1);
      expect(person).toMatchObject({
        id: row.id,
        displayName: row.display_name,
        passwordHash: row.password_hash,
        formerEmail: address,
      });
      // The id they signed in by is still kept as having been theirs.
      const methods = await db
        .select()
        .from(loginMethods)
        .where(eq(loginMethods.userId, w.userId));
      expect(methods.map(({ subject }) => subject)).toContain(OLD);
    },
  );

  test.each([
    ["the role", async (id: string) => (await roleOf(id)) === "owner"],
    [
      "the teams",
      async (id: string) => Number((await standingOf(db, of(id))).teams) > 0,
    ],
    [
      "the agents they managed",
      async (id: string) => {
        const [row] = rowsOf<{ manages: boolean }>(
          await db.execute(
            sql`SELECT ${hasAgentRelation(db, w.workspaceId, id, w.agentId, "manager")} AS manages`,
          ),
        );
        return row?.manages;
      },
    ],
    [
      "the connected accounts",
      async (id: string) => {
        const row = await standingOf(db, of(id));
        const own = await db.$count(
          schema.linkedAccounts,
          eq(schema.linkedAccounts.userId, id),
        );
        return own + Number(row.linked_accounts) > 0;
      },
    ],
    [
      "the personal API keys",
      async (id: string) =>
        (await db.$count(
          schema.apiKeys,
          eq(schema.apiKeys.createdByUserId, id),
        )) > 0,
    ],
    [
      "the personal memory",
      async (id: string) => {
        const [theirs] = await db
          .select({ id: memoryFolders.id })
          .from(memoryFolders)
          .where(eq(memoryFolders.userId, w.userId));
        const at = theirs?.id ?? (await folder(w.userId));
        const reader = {
          viewer: { userId: id, apiKeyId: null },
          manages: false,
        };
        const [row] = rowsOf<{ reads: boolean }>(
          await db.execute(
            sql`SELECT ${memoryFolderReadBy(db, reader, sql`${at}::uuid`)} AS reads`,
          ),
        );
        return row?.reads;
      },
    ],
    [
      "the private conversations",
      async (id: string) => {
        const shown = sessionShownToPerson(db, {
          sessionId: sql`sessions.id`,
          userId: sql`${id}::uuid`,
          presentIn: () => sql`false`,
        });
        const [row] = rowsOf<{ shown: boolean }>(
          await db.execute(
            sql`SELECT ${shown} AS shown FROM sessions WHERE id = ${w.hidden}::uuid`,
          ),
        );
        return row?.shown;
      },
    ],
  ])("%s the member had are not the new account's", async (_what, has) => {
    expect(await has(w.userId)).toBe(true);
    const { userId } = await startedAnew();
    expect(await has(userId)).toBe(false);
  });
  const of = (userId: string) => ({ workspaceId: w.workspaceId, userId });

  test("is on the members screen by its name and address, and found by them", async () => {
    const { userId } = await startedAnew();
    const { items } = await createPostgresInviteStore(db).listMembers(
      w.workspaceId,
      { limit: 50, q: address },
    );
    expect(items.map((row) => row.userId).sort()).toEqual(
      [w.userId, userId].sort(),
    );
    expect(items.map((row) => row.email)).toEqual([address, address]);
    const row = await memberRow(w.userId);
    expect(row.displayName).toBe("owner");
    expect(row.departure?.replaced).toBe(true);
    expect(row.wayBackIn).toBe(null);
    expect((await memberRow(userId)).departure).toBe(null);
  });

  test("is turned on again by nobody, neither an owner nor the company", async () => {
    const { company, userId } = await startedAnew();
    expect(await press(false)).toBe("replaced");
    await company.has(OLD, address);
    await company.has(OLD, address, false);
    await company.has(OLD, address);
    expect(await accessOf(db, w.member)).toStartWith("disabled:");
    expect(await roleOf(userId)).toBe("member");
  });

  test.each(["SCIM", "Google list"] as const)(
    "by %s, turned off there once it had another address, is not turned on as the company turns it on",
    async (kind) => {
      const company = await service(kind);
      await company.has(OLD, address);
      await company.enters(OLD);
      await company.has(OLD, MOVED);
      await company.has(OLD, MOVED, false);
      const { tokenHash } = await invite();
      await expectSomebodyNew(await byPassword(tokenHash));
      await company.has(OLD, MOVED);
      expect(await accessOf(db, w.member)).toBe("disabled:login_provider");
    },
  );

  test("the company's word is of the new one from then on", async () => {
    const { company, userId } = await startedAnew();
    const before = await membershipOf(db, w.member);
    await company.has(NEW, address, false);
    expect((await memberRow(userId)).departure?.via).toBe("login_provider");
    expect(await membershipOf(db, w.member)).toEqual(before);
  });

  test("started by a password, the new one connects the company account it had before", async () => {
    const company = await left("no list");
    const { tokenHash } = await invite();
    const userId = await expectSomebodyNew(await byPassword(tokenHash));
    expect(await company.connects(OLD, userId)).toBe("linked");
    expect((await company.enters(OLD)).userId).toBe(userId);
  });

  test("a third account takes the address in turn", async () => {
    const { company, userId } = await startedAnew();
    await press(true, userId);
    await company.deletes(NEW, address);
    await company.has("1003", address);
    await invite();
    const third = (await company.enters("1003")).userId;
    expect([w.userId, userId]).not.toContain(third ?? "");
    expect((await memberRow(userId)).departure?.replaced).toBe(true);
    expect((await memberRow(userId)).email).toBe(address);
    expect((await memberRow(w.userId)).email).toBe(address);
  });
});

// The order the SSO page gives: the next service comes on beside the one in
// use, everyone signs in there once, and only then does the old one go.
describe.each([
  ["no list", "no list"],
  ["no list", "SCIM"],
  ["Google list", "no list"],
  ["Google list", "SCIM"],
] as const)("moving from Google (%s) to OneLogin (%s)", (from, to) => {
  const audit = () => ({
    userId: idOf(admin),
    workspaceId: w.workspaceId,
    receiptId: randomUUID(),
    requestId: randomUUID(),
  });
  const providers = () => createPostgresLoginProviderAdminStore(db, key);
  const goes = async ({ id }: Service) => {
    const off = await providers().disable({ id, audit: audit() });
    const gone = await providers().delete({ id, audit: audit() });
    return [off.outcome, gone.outcome];
  };
  const toConnect = async ({ id }: Service) =>
    (
      await createPostgresLoginDirectoryAdminStore(
        db,
        key,
      ).toConnectOnceDeleted(id)
    ).map(({ userId, stuck }) => ({ userId, stuck }));
  const stands = async () => {
    const { web_sessions: _, ...rest } = await standingOf(db, w);
    return rest;
  };

  test("everyone keeps their account and what is theirs", async () => {
    const old = await service(from);
    await old.has(OLD, address);
    expect((await old.enters(OLD)).userId).toBe(w.userId);
    const before = await stands();
    const next = await service(to);
    await next.has(NEW, address);
    expect(await next.enters(NEW)).toEqual({
      outcome: "verified_email",
      userId: w.userId,
    });
    expect(await toConnect(old)).toHaveLength(0);
    expect(await goes(old)).toEqual(["disabled", "deleted"]);
    expect(await next.enters(NEW)).toEqual({
      outcome: "linked",
      userId: w.userId,
    });
    expect(await stands()).toEqual(before);
    expect(await accessOf(db, w.member)).toBe("in");
  });

  test("a member who was off stays off, whatever the next list says of them", async () => {
    const old = await service(from);
    await old.has(OLD, address);
    await old.enters(OLD);
    if (from === "Google list") await old.has(OLD, address, false);
    else await press(true);
    const off = await accessOf(db, w.member);
    expect(off).toStartWith("disabled:");
    const next = await service(to);
    await next.has(NEW, address);
    expect((await next.enters(NEW)).userId).toBe(undefined);
    await goes(old);
    await next.has(NEW, address, false);
    await next.has(NEW, address);
    expect((await next.enters(NEW)).userId).toBe(undefined);
    expect(await accessOf(db, w.member)).toBe(off);
  });

  test("a member turned on again is named until they connected the next one, and comes in by it once the old one is gone", async () => {
    const old = await service(from);
    await old.has(OLD, address);
    await old.enters(OLD);
    await press(true);
    await press(false);
    const next = await service(to);
    await next.has(NEW, address);
    expect((await next.enters(NEW)).outcome).toBe("address_held");
    expect((await old.enters(OLD)).userId).toBe(w.userId);
    expect(await toConnect(old)).toMatchObject([{ userId: w.userId }]);
    expect(await next.connects(NEW, w.userId)).toBe("linked");
    expect(await toConnect(old)).toHaveLength(0);
    expect(await goes(old)).toEqual(["disabled", "deleted"]);
    expect((await next.enters(NEW)).userId).toBe(w.userId);
  });
});

describe("why a member is off", () => {
  const departureOf = async () => (await memberRow(w.userId)).departure;

  test("says nothing of one who is in or only blocked", async () => {
    expect(await departureOf()).toBe(null);
    await press(true);
    await press(false);
    expect(await departureOf()).toBe(null);
  });

  test.each(["membership", "account"] as const)(
    "names the owner who turned off their %s",
    async (scope) => {
      await db
        .update(users)
        .set({ displayName: "Park" })
        .where(eq(users.id, idOf(admin)));
      await press(true, w.userId, scope);
      expect(await departureOf()).toMatchObject({
        via: "manager",
        byName: "Park",
      });
      await press(false, w.userId, scope);
      expect(await departureOf()).toBe(null);
    },
  );

  test("is the company's list, and nobody pressed", async () => {
    const company = await service("SCIM");
    await company.has(OLD, address);
    await company.has(OLD, address, false);
    expect(await departureOf()).toMatchObject({
      via: "login_provider",
      byName: null,
    });
  });

  test("is not known for one who was turned off before it was kept", async () => {
    await press(true);
    await db
      .update(memberships)
      .set({ disabledVia: null, disabledBy: null })
      .where(eq(memberships.userId, w.userId));
    expect(await departureOf()).toMatchObject({ via: null, byName: null });
  });

  test.each([true, false])(
    "says whether their Slack account is off: %s",
    async (deactivated) => {
      await db.insert(slackAccountStates).values({
        workspaceId: w.workspaceId,
        teamId: FOLLOW_UP_TEAM,
        slackUserId: w.slackUserId,
        deactivated,
        seenAt: new Date(),
      });
      await press(true);
      expect((await departureOf())?.slackOff).toBe(deactivated);
      expect(await press(false)).toBe("changed");
    },
  );
});
