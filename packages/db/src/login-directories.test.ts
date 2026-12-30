// What a followed sign-in provider's word does to people here: whom it turns
// off and on again, whom it leaves alone, and what it keeps shut meanwhile.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { type Caller, SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { signInWithExternalIdentity } from "./access-control/identity.ts";
import {
  createPostgresAccessEnds,
  createPostgresInviteStore,
  createPostgresLoginProviderAdminStore,
  createPostgresMemberStore,
} from "./index.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import {
  loginDirectories,
  loginDirectoryPeople,
  loginMethods,
  receipts,
  slackApps,
  slackMemberNotices,
  users,
} from "./schema.ts";
import {
  registerSlackInstallation,
  verifySlackInstallation,
} from "./surface/slack-installations.ts";
import {
  type DepartingMember,
  departingMember,
  slackLink,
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
  settleBlocked,
} from "./testing/login-directory.ts";
import { allowFor } from "./testing/member-manage-allow.ts";
import { acting, idOf, person } from "./testing/people.ts";

const HOUR = 3_600_000;
const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");

let client: PGlite;
let db: Database;
let w: DepartingMember;
/** The primary owner, whom nothing here is about. */
let admin: Caller;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  w = await departingMember(db, key);
  admin = w.admin;
  await makePrimary(db, admin);
}, 60_000);
afterEach(() => client.close());

const named = (who: Caller, displayName: string) =>
  db
    .update(users)
    .set({ displayName })
    .where(eq(users.id, idOf(who)));
const press = (who: Caller, disabled: boolean) =>
  createPostgresMemberStore(db).setAccess({
    decision: allowFor(acting(admin)),
    actor: acting(admin),
    userId: idOf(who),
    scope: "membership",
    disabled,
    reason: null,
    receiptId: randomUUID(),
  });
const slackSays = (deactivated: boolean) =>
  createPostgresAccessEnds(db).slackAccountsSeen({
    workspaceId: w.workspaceId,
    teamId: FOLLOW_UP_TEAM,
    at: new Date(),
    accounts: [{ slackUserId: w.slackUserId, deactivated }],
  });
const receiptsOf = async (operation: string) =>
  (
    await db
      .select({ result: receipts.result })
      .from(receipts)
      .where(
        and(
          eq(receipts.ownerId, w.workspaceId),
          eq(receipts.operation, operation),
        ),
      )
  ).map(({ result }) => result);

/** The workspace's Slack app, so that the owners are told. */
async function noticesOn() {
  const app = { appId: "A0OWN", teamId: FOLLOW_UP_TEAM };
  await db.insert(slackApps).values({
    id: randomUUID(),
    workspaceId: w.workspaceId,
    kind: "link",
    state: "created",
    appId: app.appId,
    clientId: "1.own",
    redirectUrl: "https://console.example.invalid/callback",
  });
  await registerSlackInstallation(db, { ...app, workspaceId: w.workspaceId });
  await verifySlackInstallation(db, { ...app, botUserId: "B0OWN" });
  await slackLink(db, admin);
}
const told = () =>
  db
    .select({
      kind: slackMemberNotices.kind,
      facts: slackMemberNotices.facts,
      due: sql<boolean>`${slackMemberNotices.nextAttemptAt} <= now()`,
    })
    .from(slackMemberNotices)
    .where(
      and(
        eq(slackMemberNotices.userId, idOf(admin)),
        eq(slackMemberNotices.status, "pending"),
      ),
    );

describe("a SCIM provider", () => {
  test("its word ends what a manager's button and Slack's word end, and says whose it was", async () => {
    const standing = async (off: () => Promise<unknown>) => {
      await off();
      return standingOf(db, w);
    };
    const { store, providerId, add } = await directory(db, key, admin, "scim");
    const byProvider = await standing(async () => {
      const id = await add(account({ userName: addressOf(w.member) }));
      await store.removePerson(providerId, id);
    });
    expect(await membershipOf(db, w.member)).toMatchObject({
      disabledVia: "login_provider",
      endedByProviderId: providerId,
    });
    expect(await receiptsOf("disable_member")).toMatchObject([
      {
        via: "login_provider",
        provider_id: providerId,
        provider_name: "Hanbit SSO",
      },
    ]);

    // The same person of two more installations, by the other two ways.
    for (const off of [() => press(w.member, true), () => slackSays(true)]) {
      await client.close();
      client = await migratedPGlite();
      db = drizzle(client, { schema }) as unknown as Database;
      w = await departingMember(db, key);
      admin = w.admin;
      expect(await standing(off)).toEqual(byProvider);
    }
  }, 60_000);

  test("on again, whoever it turned off is back: a member, with no key of before", async () => {
    const { says, add } = await directory(db, key, admin, "scim");
    const id = await add(account({ userName: addressOf(w.member) }));
    expect(await accessOf(db, w.member)).toBe("in");
    await says(id, false);
    expect(await accessOf(db, w.member)).toBe("disabled:login_provider");
    await says(id, true);
    expect(await membershipOf(db, w.member)).toMatchObject({
      disabledAt: null,
      disabledVia: null,
      endedByProviderId: null,
      role: "member",
    });
    expect(await standingOf(db, w)).toMatchObject({
      personal_keys: 0,
      linked_accounts: 0,
      frozen_sessions: 0,
    });
    expect(await receiptsOf("enable_member")).toMatchObject([
      { via: "login_provider", previous_role: "owner", role: "member" },
    ]);
  });

  test.each([
    ["a manager", () => press(w.member, true), "disabled:manager"],
    ["Slack", () => slackSays(true), "disabled:slack"],
  ] as const)(
    "whom %s turned off stays off as it turns them off and on",
    async (_by, off, standing) => {
      const { says, add } = await directory(db, key, admin, "scim");
      const id = await add(account({ userName: addressOf(w.member) }));
      await off();
      await says(id, false);
      await says(id, true);
      expect(await accessOf(db, w.member)).toBe(standing);
    },
  );

  test("an owner Slack keeps out, and then the company too, is let in only once the company says so", async () => {
    await makePrimary(db, w.member);
    const { says, add } = await directory(db, key, w.member, "scim");
    const id = await add(account({ userName: addressOf(w.member) }));
    await slackSays(true);
    await says(id, false);
    expect(await accessOf(db, w.member)).toBe("blocked:slack");
    await slackSays(false);
    expect(await accessOf(db, w.member)).toBe("blocked:login_provider");
    await says(id, true);
    expect(await accessOf(db, w.member)).toBe("in");
  });

  test("nobody turns them on here while it says they are off, and anybody may once it is not followed", async () => {
    const {
      says,
      add,
      admin: follow,
      providerId,
      audit,
    } = await directory(db, key, admin, "scim");
    const id = await add(account({ userName: addressOf(w.member) }));
    // Turned off by hand first: the company's word holds them just the same.
    await press(w.member, true);
    await says(id, false);
    expect((await press(w.member, false)).outcome).toBe("company_account_off");

    await follow.disconnect({ providerId, audit: audit() });
    expect(await accessOf(db, w.member)).toBe("disabled:manager");
    expect((await press(w.member, false)).outcome).toBe("changed");
  });

  test("not followed any more, turned off, given another token or deleted, it leaves everybody as they are", async () => {
    const {
      says,
      add,
      admin: follow,
      providerId,
      audit,
    } = await directory(db, key, admin, "scim");
    const other = await person(db, w.workspaceId, "member");
    await add(account({ userName: addressOf(other) }));
    const id = await add(account({ userName: addressOf(w.member) }));
    await says(id, false);
    const providers = createPostgresLoginProviderAdminStore(db, key);
    const standing = async () => {
      await createPostgresAccessEnds(db).disableBlocked();
      return [await accessOf(db, w.member), await accessOf(db, other)];
    };
    const same = ["disabled:login_provider", "in"];

    await follow.setScimToken({
      providerId,
      tokenHash: randomBytes(32),
      audit: audit(),
    });
    expect(await standing()).toEqual(same);
    await follow.disconnect({ providerId, audit: audit() });
    expect(await standing()).toEqual(same);
    await providers.disable({ id: providerId, audit: audit() });
    expect(await standing()).toEqual(same);
    expect(
      (await providers.delete({ id: providerId, audit: audit() })).outcome,
    ).toBe("deleted");
    expect(await standing()).toEqual(same);
    expect(await db.select().from(loginDirectoryPeople)).toEqual([]);
    expect(await db.select().from(loginDirectories)).toEqual([]);
  });

  test("followed again, it takes up what it says from then on, under the ids it was given", async () => {
    const {
      says,
      add,
      admin: follow,
      providerId,
      audit,
    } = await directory(db, key, admin, "scim");
    const id = await add(account({ userName: addressOf(w.member) }));
    await says(id, false);
    await follow.disconnect({ providerId, audit: audit() });
    expect(await says(id, true)).toBe("not_found");
    await follow.setScimToken({
      providerId,
      tokenHash: randomBytes(32),
      audit: audit(),
    });
    expect(await accessOf(db, w.member)).toBe("disabled:login_provider");
    await says(id, true);
    expect(await accessOf(db, w.member)).toBe("in");
  });

  test("only the token it was last given is its own, and none while it is off", async () => {
    const {
      store,
      admin: follow,
      providerId,
      audit,
    } = await directory(db, key, admin, "scim");
    const other = await directory(db, key, admin, "scim");
    const [first, second] = [randomBytes(32), randomBytes(32)];
    const give = (tokenHash: Uint8Array) =>
      follow.setScimToken({ providerId, tokenHash, audit: audit() });
    await give(first);
    expect(await store.scimCaller(providerId, first)).toBe(true);
    expect(await store.scimCaller(other.providerId, first)).toBe(false);
    await give(second);
    expect(await store.scimCaller(providerId, first)).toBe(false);
    expect(await store.scimCaller(providerId, second)).toBe(true);
    await createPostgresLoginProviderAdminStore(db, key).disable({
      id: providerId,
      audit: audit(),
    });
    expect(await store.scimCaller(providerId, second)).toBe(false);
  });

  test("an account of another provider's list is not there for it", async () => {
    const mine = await directory(db, key, admin, "scim");
    const theirs = await directory(db, key, admin, "scim");
    const id = await theirs.add(account({ userName: addressOf(w.member) }));
    expect(await mine.store.findPerson(mine.providerId, id)).toBeNull();
    expect(await mine.says(id, false)).toBe("not_found");
    expect(await mine.store.removePerson(mine.providerId, id)).toBe(false);
    expect(await accessOf(db, w.member)).toBe("in");
  });

  test("one that failed midway is taken up again", async () => {
    const { store, providerId, add } = await directory(db, key, admin, "scim");
    const id = await add(account({ userName: addressOf(w.member) }));
    await db.execute(sql`
      CREATE FUNCTION refuse_invite_change() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'cut off midway'; END $$`);
    await db.execute(sql`
      CREATE TRIGGER refuse_invite_change BEFORE UPDATE ON invites
      FOR EACH ROW EXECUTE FUNCTION refuse_invite_change()`);
    await expect(store.removePerson(providerId, id)).rejects.toThrow();
    expect(await accessOf(db, w.member)).toBe("in");
    await db.execute(sql`DROP TRIGGER refuse_invite_change ON invites`);
    expect(await store.actOnNews()).toBe(1);
    expect(await accessOf(db, w.member)).toBe("disabled:login_provider");
    expect(await store.actOnNews()).toBe(0);
  });
});

describe("whose account it is", () => {
  const signsInAs = (who: Caller, issuer: string, subject: string) =>
    db.insert(loginMethods).values({
      id: randomUUID(),
      userId: idOf(who),
      kind: "oidc",
      issuer,
      subject,
    });

  test("the one it was found to be stays, whatever its address becomes", async () => {
    const { store, providerId, add } = await directory(db, key, admin, "scim");
    const other = await person(db, w.workspaceId, "member");
    const id = await add(account({ userName: addressOf(w.member) }));
    await store.changePerson(providerId, id, () =>
      account({ userName: addressOf(other), active: false }),
    );
    expect(await accessOf(db, w.member)).toBe("disabled:login_provider");
    expect(await accessOf(db, other)).toBe("in");
  });

  test("whoever signs in by its id comes before whoever has its address", async () => {
    const { provider, add } = await directory(db, key, admin, "scim");
    const other = await person(db, w.workspaceId, "member");
    await signsInAs(other, provider.issuer, "s-1");
    await add(
      account({
        externalId: "s-1",
        userName: addressOf(w.member),
        active: false,
      }),
    );
    expect(await accessOf(db, other)).toBe("disabled:login_provider");
    expect(await accessOf(db, w.member)).toBe("in");
  });

  test("the same id at another service is somebody else's", async () => {
    const { add } = await directory(db, key, admin, "scim");
    await signsInAs(w.member, "https://elsewhere.example.invalid", "s-1");
    await add(account({ externalId: "s-1", userName: "kim", active: false }));
    expect(await accessOf(db, w.member)).toBe("in");
  });

  test("an account with two members' addresses turns nobody off, and the owners are told", async () => {
    await noticesOn();
    const { add, providerId } = await directory(db, key, admin, "scim");
    const other = await person(db, w.workspaceId, "member");
    await add(
      account({
        userName: "kim@example.invalid",
        addresses: [addressOf(w.member), addressOf(other)],
        active: false,
      }),
    );
    expect(await accessOf(db, w.member)).toBe("in");
    expect(await accessOf(db, other)).toBe("in");
    expect(await told()).toMatchObject([
      {
        kind: "company_accounts_off",
        facts: { provider_id: providerId, unmatched: [addressOf(w.member)] },
      },
    ]);
  });

  test("an account no member has changes nobody", async () => {
    const { add } = await directory(db, key, admin, "scim");
    await add(account({ userName: "nobody@example.invalid", active: false }));
    expect(await accessOf(db, w.member)).toBe("in");
    expect(await receiptsOf("disable_member")).toEqual([]);
  });

  test("deleted and made anew, it is theirs again", async () => {
    const { store, providerId, add } = await directory(db, key, admin, "scim");
    const said = account({ userName: addressOf(w.member) });
    await store.removePerson(providerId, await add(said));
    expect(await accessOf(db, w.member)).toBe("disabled:login_provider");
    const again = await add(said);
    expect(await accessOf(db, w.member)).toBe("in");
    await store.removePerson(providerId, again);
    expect(await accessOf(db, w.member)).toBe("disabled:login_provider");
  });
});

describe("the primary owner and the only one", () => {
  test("are only kept from signing in, no other owner lifts it, and the company's word does", async () => {
    await makePrimary(db, w.member);
    const { says, add } = await directory(db, key, w.member, "scim");
    const id = await add(account({ userName: addressOf(w.member) }));
    await says(id, false);
    expect(await accessOf(db, w.member)).toBe("blocked:login_provider");
    expect(await standingOf(db, w)).toMatchObject({
      role: "owner",
      web_sessions: 0,
      personal_keys: 0,
    });
    const unblocked = await createPostgresMemberStore(db).unblock({
      decision: allowFor(acting(admin)),
      actor: acting(admin),
      userId: w.userId,
      receiptId: randomUUID(),
    });
    expect(unblocked.outcome).toBe("company_account_off");

    await says(id, true);
    expect(await accessOf(db, w.member)).toBe("in");
    expect(await standingOf(db, w)).toMatchObject({
      role: "owner",
      personal_keys: 0,
    });
    expect(await receiptsOf("unblock_member")).toMatchObject([
      { via: "login_provider", provider_name: "Hanbit SSO" },
    ]);
  });

  test("are disabled by it once the role is somebody else's", async () => {
    await makePrimary(db, w.member);
    const { says, add, providerId } = await directory(
      db,
      key,
      w.member,
      "scim",
    );
    const id = await add(account({ userName: addressOf(w.member) }));
    await says(id, false);
    expect(await settleBlocked(db)).toBe(0);
    await makePrimary(db, admin);
    expect(await settleBlocked(db)).toBe(1);
    expect(await membershipOf(db, w.member)).toMatchObject({
      disabledVia: "login_provider",
      endedByProviderId: providerId,
      blockedAt: null,
    });
    await says(id, true);
    expect(await accessOf(db, w.member)).toBe("in");
  });
});

describe("somebody whose account is off", () => {
  const session = () => ({
    id: randomUUID(),
    tokenHash: randomBytes(32),
    ttlMs: HOUR,
    userAgent: null,
    maxLive: 5,
  });
  const invite = async (email: string) => {
    const tokenHash = randomBytes(32);
    const { outcome } = await createPostgresInviteStore(db).createInvite({
      decision: allowFor(acting(admin)),
      actor: acting(admin),
      id: randomUUID(),
      email,
      role: "member",
      tokenHash,
      ttlMs: HOUR,
      receiptId: randomUUID(),
    });
    return { outcome, tokenHash };
  };
  const accept = async (tokenHash: Uint8Array) =>
    (
      await createPostgresInviteStore(db).acceptInvite({
        tokenHash,
        account: {
          kind: "new",
          userId: randomUUID(),
          passwordHash: "argon2id$placeholder",
          displayName: "Kim",
          loginMethodId: randomUUID(),
        },
        session: session(),
        receiptId: randomUUID(),
        requestId: null,
      })
    ).outcome;
  const signsInThrough = async (
    provider: Awaited<ReturnType<typeof directory>>["provider"],
    email: string,
  ) =>
    (
      await signInWithExternalIdentity(db, {
        provider: { id: provider.id, configRevision: provider.configRevision },
        kind: "oidc",
        issuer: provider.issuer,
        subject: "new",
        email,
        displayName: "Kim",
        jitRole: "member",
        ownsEmail: true,
        newUserId: randomUUID(),
        newLoginMethodId: randomUUID(),
        receiptId: randomUUID(),
        requestId: randomUUID(),
        session: session(),
      })
    ).outcome;

  test("is neither invited nor let in by an invite of before, and is once it is on", async () => {
    const { says, add } = await directory(db, key, admin, "scim");
    const email = "kim@example.invalid";
    const { tokenHash } = await invite(email);
    const id = await add(account({ userName: email, active: false }));
    const peeked = await createPostgresInviteStore(db).peekInvite(tokenHash);
    expect(peeked.outcome).toBe("expired");
    expect(await accept(tokenHash)).toBe("expired");
    expect((await invite(email)).outcome).toBe("company_account_off");
    await says(id, true);
    expect(await accept(tokenHash)).toBe("accepted");
  });

  test("does not join through another provider either", async () => {
    const { says, add } = await directory(db, key, admin, "scim");
    const elsewhere = await directory(db, key, admin, "scim");
    const email = "kim@example.invalid";
    const id = await add(account({ userName: email, active: false }));
    expect(await signsInThrough(elsewhere.provider, email)).toBe("rejected");
    await says(id, true);
    expect(await signsInThrough(elsewhere.provider, email)).toBe("signed_in");
  });

  test("is on the member list by who says so", async () => {
    const { says, add } = await directory(db, key, admin, "scim");
    const id = await add(account({ userName: addressOf(w.member) }));
    const row = async () => {
      const { items } = await createPostgresInviteStore(db).listMembers(
        w.workspaceId,
        { limit: 50, user_ids: [w.userId] },
      );
      return items[0];
    };
    await says(id, false);
    expect(await row()).toMatchObject({
      endedByProvider: "Hanbit SSO",
      offAtProvider: "Hanbit SSO",
    });
    await says(id, true);
    expect(await row()).toMatchObject({
      endedByProvider: null,
      offAtProvider: null,
    });
  });
});

describe("Google", () => {
  test("a first check that finds people off changes nobody until the owner agrees to each of them", async () => {
    await named(w.member, "Kim");
    const {
      hears,
      admin: follow,
      providerId,
      audit,
      store,
    } = await directory(db, key, admin, "google");
    const other = await person(db, w.workspaceId, "member");
    await hears(google("1", [addressOf(w.member)], false));
    expect(await accessOf(db, w.member)).toBe("in");
    expect((await follow.find(providerId))?.directory?.toConfirm).toEqual([
      { userId: w.userId, displayName: "Kim" },
    ]);
    // One more goes off between the look and the agreement.
    await hears(
      google("1", [addressOf(w.member)], false),
      google("2", [addressOf(other)], false),
    );
    const agree = (...who: Caller[]) =>
      follow.confirm({ providerId, userIds: who.map(idOf), audit: audit() });
    expect((await agree(w.member)).outcome).toBe("changed");
    await store.actOnNews();
    expect(await accessOf(db, w.member)).toBe("in");

    expect((await agree(w.member, other)).outcome).toBe("confirmed");
    await store.actOnNews();
    expect(await accessOf(db, w.member)).toBe("disabled:login_provider");
    expect(await accessOf(db, other)).toBe("disabled:login_provider");
    expect((await follow.find(providerId))?.directory?.toConfirm).toBeNull();
  });

  test("a first check that finds nobody off counts from then on; suspended, archived or deleted is off, and not listed is not", async () => {
    const { hears } = await directory(db, key, admin, "google");
    const other = await person(db, w.workspaceId, "member");
    const both = (active: boolean, deleted = false) => [
      google("1", [addressOf(w.member)], active, deleted),
      google("2", [addressOf(other)], true),
    ];
    await hears(...both(true));
    await hears();
    expect(await accessOf(db, w.member)).toBe("in");
    await hears(...both(false));
    expect(await accessOf(db, w.member)).toBe("disabled:login_provider");
    expect(await accessOf(db, other)).toBe("in");
    await hears(...both(true));
    expect(await accessOf(db, w.member)).toBe("in");
    await hears(...both(false, true));
    expect(await accessOf(db, w.member)).toBe("disabled:login_provider");
    // Restored at Google within its twenty days.
    await hears(...both(true));
    expect(await accessOf(db, w.member)).toBe("in");
  });

  test("the accounts of people who are no members are not written down", async () => {
    const { hears } = await directory(db, key, admin, "google");
    await hears(
      google("1", [addressOf(w.member)], true),
      google("2", ["stranger@example.invalid"], false),
    );
    const kept = await db.select().from(loginDirectoryPeople);
    expect(kept.map((row) => row.externalId)).toEqual(["1"]);
  });

  test("is asked every hour, by one process at a time, and soon again when it did not answer", async () => {
    const { store, providerId, hears } = await directory(
      db,
      key,
      admin,
      "google",
    );
    const dueIn = async () => {
      const [row] = await db
        .select({
          minutes: sql<number>`round(extract(epoch FROM next_check_at - now()) / 60)::int`,
        })
        .from(loginDirectories);
      return row?.minutes;
    };
    const claimed = await store.claimCheck();
    expect(claimed?.provider.id).toBe(providerId);
    expect(claimed?.refreshToken).toBeTruthy();
    expect(await store.claimCheck()).toBeNull();
    await hears();
    expect(await dueIn()).toBe(60);
    await store.checkFailed(providerId, "unreachable");
    expect(await dueIn()).toBe(10);
  });

  test("refused, or not reached for hours, it is broken: the owners hear of it once, and nobody changes", async () => {
    await noticesOn();
    const {
      store,
      providerId,
      hears,
      admin: follow,
    } = await directory(db, key, admin, "google");
    const broken = async () =>
      (await follow.find(providerId))?.directory?.broken?.reason;
    await hears(google("1", [addressOf(w.member)], true));
    await store.checkFailed(providerId, "unreachable");
    expect(await broken()).toBeUndefined();
    await db
      .update(loginDirectories)
      .set({ heardAt: sql`now() - interval '4 hours'` });
    await store.checkFailed(providerId, "unreachable");
    expect(await broken()).toBe("unreachable");
    await store.checkFailed(providerId, "refused");
    expect(await broken()).toBe("refused");
    expect(await told()).toMatchObject([
      { kind: "company_accounts_unread", facts: { provider_id: providerId } },
    ]);
    expect(await accessOf(db, w.member)).toBe("in");
    await hears(google("1", [addressOf(w.member)], true));
    expect(await broken()).toBeUndefined();
  });
});

test("the owners are told in one message of everybody it turned off within minutes", async () => {
  await noticesOn();
  const { hears } = await directory(db, key, admin, "google");
  const other = await person(db, w.workspaceId, "member");
  await named(w.member, "Kim");
  await named(other, "Lee");
  const both = (active: boolean) =>
    hears(
      google("1", [addressOf(w.member)], active),
      google("2", [addressOf(other)], active),
    );
  await both(true);
  await both(false);
  const notices = await told();
  expect(notices).toHaveLength(1);
  expect(notices[0]).toMatchObject({
    kind: "company_accounts_off",
    due: false,
    facts: {
      provider_name: "Hanbit SSO",
      blocked: [],
      unmatched: [],
      invites: 1,
    },
  });
  expect((notices[0]?.facts as { disabled: string[] }).disabled.sort()).toEqual(
    ["Kim", "Lee"],
  );
});
