// Whose a sign-in and an address are once somebody else has the place of a
// member who was turned off, and what nobody is let in by.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { type Caller, SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  bootstrapAdmin,
  signInWithExternalIdentity,
  signUpWithInvite,
} from "./access-control/identity.ts";
import { signInBlocked } from "./access-control/member-blocks.ts";
import { startAccount } from "./access-control/successions.ts";
import {
  createPostgresInviteStore,
  createPostgresLoginMethodStore,
  createPostgresMemberStore,
} from "./index.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import { memberships, users } from "./schema.ts";
import {
  type DepartingMember,
  departingMember,
} from "./testing/departing-member.ts";
import {
  accessOf,
  account,
  addressOf,
  directory,
  google,
  makePrimary,
} from "./testing/login-directory.ts";
import { seedLoginProvider } from "./testing/login-provider.ts";
import { allowFor } from "./testing/member-manage-allow.ts";
import { acting, idOf } from "./testing/people.ts";
import { liveSetupLinkHash } from "./testing/setup-link.ts";
import { wholeRows } from "./testing/whole-database.ts";

const HOUR = 3_600_000;
const MOVED = "moved@example.invalid";
const OLD = "1001";
const NEW = "1002";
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
async function invite(email: string = address) {
  const tokenHash = randomBytes(32);
  const id = randomUUID();
  const made = await createPostgresInviteStore(db).createInvite({
    decision: allowFor(acting(admin)),
    actor: acting(admin),
    id,
    email,
    role: "member",
    tokenHash,
    ttlMs: HOUR,
    receiptId: randomUUID(),
  });
  return { id, outcome: made.outcome, tokenHash };
}
/** Takes the invite by a password; who is in then, or why nobody is. */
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
const anew = async () => byPassword((await invite()).tokenHash);
const memberRow = async (userId: string = w.userId) => {
  const { items } = await createPostgresInviteStore(db).listMembers(
    w.workspaceId,
    { limit: 50, user_ids: [userId] },
  );
  const [row] = items;
  if (!row) throw new Error("not listed");
  return row;
};
const userOf = async (id: string) => {
  const [row] = await db.select().from(users).where(eq(users.id, id));
  if (!row) throw new Error("no such user");
  return row;
};
/** The release before this one, which knows nothing of who came after whom. */
const turnedOnByAnOlderRelease = (userId: string = w.userId) =>
  db
    .update(memberships)
    .set({ disabledAt: null, disabledVia: null })
    .where(eq(memberships.userId, userId));
const rowsNow = async () => (await wholeRows(client, { times: true })).sort();

type Kind = "no list" | "SCIM" | "Google list";
const KINDS: Kind[] = ["no list", "SCIM", "Google list"];

async function service(kind: Kind) {
  const followed =
    kind === "no list"
      ? null
      : await directory(db, key, admin, kind === "SCIM" ? "scim" : "google");
  const provider =
    followed?.provider ??
    (await seedLoginProvider(db, {
      issuer: `https://${randomUUID()}.example.invalid`,
    }));
  const by = { id: provider.id, configRevision: provider.configRevision };
  const listed = new Map<string, string>();
  return {
    /** Who is in by it; where `answers` says how they got in, or why not. */
    async enters(
      id: string,
      email: string = address,
      accountId: string | null = null,
    ) {
      const entered = await this.signsIn(id, email, accountId);
      return entered.outcome === "signed_in" ? entered.userId : undefined;
    },
    async answers(id: string, email: string, jitRole?: null) {
      const entered = await this.signsIn(id, email, null, jitRole);
      return entered.outcome === "signed_in" ? entered.via : entered.outcome;
    },
    /** Anybody the service vouches for may join by themselves, or nobody. */
    signsIn(
      id: string,
      email: string,
      accountId: string | null,
      jitRole: "member" | null = "member",
    ) {
      return signInWithExternalIdentity(db, {
        provider: by,
        kind: "oidc",
        issuer: provider.issuer,
        subject: id,
        email,
        displayName: "Kim",
        jitRole,
        ownsEmail: true,
        accountId,
        newUserId: randomUUID(),
        newLoginMethodId: randomUUID(),
        receiptId: randomUUID(),
        requestId: randomUUID(),
        session: session(),
      });
    },
    async accepts(id: string, inviteId: string, vouchedEmail: string | null) {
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
      return taken.outcome === "signed_in" ? taken.userId : taken.outcome;
    },
    async connects(id: string, userId: string) {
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
    async has(id: string, email: string, active = true) {
      if (!followed) return;
      if (kind === "Google list")
        return followed.hears(google(id, [email], active));
      const said = account({
        externalId: id,
        userName: `user-${id}`,
        addresses: [email],
        active,
      });
      const known = listed.get(id);
      if (known)
        return followed.store.changePerson(
          followed.providerId,
          known,
          () => said,
        );
      listed.set(id, await followed.add(said));
    },
  };
}

/** The member signed in by their company account, and then was turned off. */
async function left(kind: Kind) {
  const company = await service(kind);
  await company.has(OLD, address);
  expect(await company.enters(OLD)).toBe(w.userId);
  expect(await press(true)).toBe("changed");
  return company;
}

describe.each(KINDS)("by %s, with no invite", (kind) => {
  test("a sign-in makes no account once whoever took its owner's place is off too", async () => {
    const company = await left(kind);
    const second = await anew();
    expect(await company.enters(OLD)).toBe(second);
    await press(true, second);
    expect(await company.enters(OLD)).toBe(undefined);
    expect(await company.enters(OLD, MOVED)).toBe(undefined);
  });

  test("a sign-in that stayed with its first owner makes none either", async () => {
    const company = await left(kind);
    const second = await anew();
    await press(true, second);
    expect(await company.enters(OLD, MOVED)).toBe(undefined);
    const third = await anew();
    await press(true, third);
    expect(await company.enters(OLD, MOVED)).toBe(undefined);
  });

  test("nor does one that several took in turn", async () => {
    const company = await left(kind);
    for (let turn = 0; turn < 2; turn++) {
      const next = await anew();
      expect(await company.enters(OLD)).toBe(next);
      await press(true, next);
    }
    expect(await company.enters(OLD, MOVED)).toBe(undefined);
  });
});

describe("a company account known by its id in the directory", () => {
  test("makes no account with no invite under another sign-in and address", async () => {
    const company = await service("no list");
    const [theirs, other] = [randomUUID(), randomUUID()];
    expect(await company.enters(OLD, address, theirs)).toBe(w.userId);
    await press(true);
    expect(await company.enters(NEW, MOVED, theirs)).toBe(undefined);
    // One of nobody who is off does.
    expect(await company.enters(NEW, MOVED, other)).toBeString();
  });

  test("takes no invite to another address while the company has it off", async () => {
    const company = await service("SCIM");
    await company.has(NEW, "left@example.invalid", false);
    const { id, outcome } = await invite(MOVED);
    expect(outcome).toBe("created");
    expect(await company.accepts(NEW, id, MOVED)).toBe("invite_gone");
    expect(await company.enters(NEW, MOVED)).toBe(undefined);
  });
});

describe.each(["SCIM", "Google list"] as const)(
  "by %s, where anybody of the company may join by themselves",
  (kind) => {
    const LEFT = "left@example.invalid";
    /** Its list has `NEW`, with the address of somebody who was never a member. */
    const withOne = async (active: boolean) => {
      const company = await service(kind);
      // Of Google's list only the accounts with an address known here are kept.
      await db
        .insert(users)
        .values({ id: randomUUID(), email: LEFT, displayName: "Lee" });
      await company.has(NEW, LEFT, active);
      expect(
        await db.$count(
          schema.loginDirectoryPeople,
          eq(schema.loginDirectoryPeople.externalId, NEW),
        ),
      ).toBe(1);
      return company;
    };

    test("an account the list has off does not join, under its address there or another", async () => {
      const company = await withOne(false);
      const people = await db.$count(users);
      // The answer is the one an account that may not join gets anywhere.
      expect(await company.answers(NEW, MOVED)).toBe("rejected");
      expect(await company.answers(NEW, LEFT)).toBe("rejected");
      expect(await company.answers("1003", MOVED, null)).toBe("rejected");
      expect(await db.$count(users)).toBe(people);
    });

    test("an account the list has on joins, under its address there or another", async () => {
      const company = await withOne(true);
      expect(await company.answers(NEW, MOVED)).toBe("jit");
      await company.has("1003", "there@example.invalid");
      expect(await company.answers("1003", "there@example.invalid")).toBe(
        "jit",
      );
    });

    test("an account the list does not have joins", async () => {
      const company = await withOne(false);
      expect(await company.answers("1003", MOVED)).toBe("jit");
    });
  },
);

describe("a sign-in or a connection that is refused", () => {
  /** The one who came after signs in there by another account. */
  const withAnother = async () => {
    const company = await left("no list");
    await invite();
    const second = await company.enters(NEW);
    if (!second) throw new Error("nobody is in");
    expect(second).not.toBe(w.userId);
    return { company, second };
  };
  const signIns = () =>
    db.select().from(schema.loginMethods).orderBy(schema.loginMethods.id);

  test("leaves the company account where it was", async () => {
    const { company, second } = await withAnother();
    const before = await signIns();
    expect(await company.connects(OLD, second)).toBe("issuer_linked");
    expect(await signIns()).toEqual(before);
    expect(await company.enters(OLD)).toBe(undefined);
    expect(await signIns()).toEqual(before);
  });

  test("lets nobody in by it once both are off", async () => {
    const { company, second } = await withAnother();
    await company.connects(OLD, second);
    await company.enters(OLD);
    await press(true, second);
    expect(await company.enters(OLD, MOVED)).toBe(undefined);
  });
});

describe("somebody who left twice", () => {
  const twice = async () => {
    const company = await left("no list");
    await press(true, await anew());
    return { company, third: await anew() };
  };

  test("signs in by the company account of the first time", async () => {
    const { company, third } = await twice();
    expect(await company.enters(OLD)).toBe(third);
  });

  test("connects it in their account", async () => {
    const { company, third } = await twice();
    expect(await company.connects(OLD, third)).toBe("linked");
    expect(await company.enters(OLD, MOVED)).toBe(third);
  });
});

describe("the address an account has once its own went to a new one", () => {
  const gone = async () => {
    const company = await left("no list");
    await anew();
    return { company, email: (await userOf(w.userId)).email };
  };

  test("takes no invite, and the refusal writes nothing", async () => {
    const { company, email } = await gone();
    expect(email).toEndWith("@former.invalid");
    const { id, tokenHash } = await invite(email);
    const before = await rowsNow();
    expect(await byPassword(tokenHash)).toBe("expired");
    expect(await company.accepts(OLD, id, email)).toBe("invite_gone");
    expect(await company.accepts(NEW, id, null)).toBe("invite_gone");
    expect(await rowsNow()).toEqual(before);
    expect((await userOf(w.userId)).formerEmail).toBe(address);
  });

  test("signs nobody in, and nobody joins with one", async () => {
    const { company, email } = await gone();
    expect(await company.enters(NEW, email)).toBe(undefined);
    expect(await company.enters(NEW, "anybody@former.invalid")).toBe(undefined);
  });

  test("the one it had before is kept however often it is given away", async () => {
    await gone();
    const next = { id: randomUUID(), email: MOVED, displayName: "Kim" };
    expect(await startAccount(db, w.userId, next)).toBe(true);
    expect((await userOf(w.userId)).formerEmail).toBe(address);
  });

  test("is not given away where another account has it already", async () => {
    await press(true);
    const before = await rowsNow();
    const next = {
      id: randomUUID(),
      email: addressOf(admin),
      displayName: "Kim",
    };
    expect(await startAccount(db, w.userId, next)).toBe(false);
    expect(await rowsNow()).toEqual(before);
  });
});

describe("an account that never was in a workspace", () => {
  const outsider = async () => {
    const id = randomUUID();
    const email = `${id}@example.invalid`;
    await db.insert(users).values({
      id,
      email,
      displayName: "Lee",
      passwordHash: randomBytes(16).toString("hex"),
    });
    return { id, email };
  };

  test("is asked for its password, and nobody new has its address", async () => {
    const { id, email } = await outsider();
    const { tokenHash } = await invite(email);
    const store = createPostgresInviteStore(db);
    const peeked = await store.peekInvite(tokenHash);
    expect(peeked).toMatchObject({
      outcome: "pending",
      existingUser: { id },
    });
    expect(await byPassword(tokenHash)).toBe("account_changed");
    expect((await userOf(id)).email).toBe(email);
  });

  test("keeps its address where a company account it has not connected takes the invite", async () => {
    const { id, email } = await outsider();
    const company = await service("no list");
    const made = await invite(email);
    expect(await company.accepts(NEW, made.id, null)).toBe("link_required");
    expect((await userOf(id)).email).toBe(email);
  });
});

describe("the members screen", () => {
  test.each(["membership", "account"] as const)(
    "names nobody for a %s turned off since without a name",
    async (scope) => {
      await press(true, w.userId, scope);
      expect((await memberRow()).departure?.byName).toBe("owner");
      // An older release turns them on and off and leaves the name as it is.
      const table = scope === "membership" ? memberships : users;
      const theirs =
        scope === "membership"
          ? eq(memberships.userId, w.userId)
          : eq(users.id, w.userId);
      for (const disabledAt of [null, sql`clock_timestamp()`])
        await db.update(table).set({ disabledAt }).where(theirs);
      const row = await memberRow();
      expect(row.departure).toMatchObject({ byName: null });
      expect(row.disabledAt).toBeInstanceOf(Date);
    },
  );

  test("says apart whether the email went to the new account or the company account alone", async () => {
    const company = await left("no list");
    await invite(MOVED);
    const second = await company.enters(OLD, MOVED);
    expect((await memberRow()).replaced).toBe("sign_in_replaced");
    expect((await memberRow()).email).toBe(address);
    expect(await press(false)).toBe("sign_in_replaced");
    // The email is still the earlier account's to give.
    await anew();
    expect((await memberRow()).replaced).toBe("replaced");
    expect(await press(false)).toBe("replaced");
    expect((await memberRow(second)).replaced).toBe(null);
  });
});

describe("while the earlier account and the new one are both on", () => {
  test.each(KINDS)(
    "by %s, the company account signs in to the new one",
    async (kind) => {
      const company = await left(kind);
      const second = await anew();
      await turnedOnByAnOlderRelease();
      expect(await accessOf(db, w.member)).toBe("in");
      expect(await company.enters(OLD)).toBe(second);
      expect(await company.enters(OLD)).toBe(second);
    },
  );

  test("the earlier one opens by no sign-in of its own, and the members screen shows which it is", async () => {
    const company = await left("no list");
    const second = await anew();
    await turnedOnByAnOlderRelease();
    expect(await company.enters(OLD, MOVED)).toBe(undefined);
    expect(await signInBlocked(db, w.userId)).toBe(true);
    expect(await signInBlocked(db, second)).toBe(false);
    const row = await memberRow();
    expect(row.disabledAt).toBe(null);
    expect(row.replaced).toBe("replaced");
    expect(await press(false)).toBe("replaced");
  });

  test("the earlier one connects no company account that is the new one's to have", async () => {
    const company = await left("no list");
    const second = await anew();
    await press(true, second);
    const third = await anew();
    await turnedOnByAnOlderRelease(second);
    expect(await company.connects(OLD, second)).toBe("already_linked");
    expect(await company.enters(OLD)).toBe(third);
  });

  test.each(["SCIM", "Google list"] as const)(
    "by %s, the earlier one stays off once an owner turned it off, whatever the list says",
    async (kind) => {
      const company = await left(kind);
      const second = await anew();
      await turnedOnByAnOlderRelease();
      expect(await press(true)).toBe("changed");
      for (const active of [true, false, true])
        await company.has(OLD, address, active);
      expect(await accessOf(db, w.member)).toStartWith("disabled:");
      await company.has(OLD, MOVED);
      expect(await accessOf(db, w.member)).toStartWith("disabled:");
      expect((await memberRow(second)).disabledAt).toBe(null);
    },
  );
});

test("the owner the server's operator recovers signs in again, whoever had their place", async () => {
  const company = await left("no list");
  await invite(MOVED);
  await company.enters(OLD, MOVED);
  expect(await signInBlocked(db, w.userId)).toBe(true);
  // Only a workspace the triggers no longer keep has no live owner.
  await client.exec("SET session_replication_role = replica");
  await client.exec("UPDATE memberships SET disabled_at = now()");
  await client.exec("SET session_replication_role = origin");
  const { user, recovered } = await bootstrapAdmin(db, {
    requestId: null,
    setupTokenHash: await liveSetupLinkHash(db),
    userId: randomUUID(),
    email: address,
    displayName: "Kim",
    passwordHash: randomBytes(16).toString("hex"),
    loginMethodId: randomUUID(),
    workspaceId: randomUUID(),
    workspaceSlug: "ws",
    workspaceName: "ws",
    receiptId: randomUUID(),
  });
  expect(recovered).toBe(true);
  expect(user.id).toBe(w.userId);
  expect(await signInBlocked(db, w.userId)).toBe(false);
  expect(idOf(w.member)).toBe(w.userId);
});
