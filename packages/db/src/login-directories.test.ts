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
  createPostgresLoginMethodStore,
  createPostgresLoginProviderAdminStore,
  createPostgresMemberStore,
} from "./index.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import {
  loginDirectories,
  loginDirectoryPeople,
  loginMethods,
  loginProviders,
  receipts,
  secretValues,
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

/** The member's account, which the provider's list has an id for. */
const theirs = () =>
  account({ externalId: "e-1", userName: addressOf(w.member) });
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
    const id = await add(theirs());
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

  // The release before this one runs beside it for a while. Its writes leave
  // `ended_by_provider_id`, which it does not know, as it was.
  test.each([
    ["turned them off", "disabled_at = now(), disabled_via = 'manager'"],
    [
      "keeps them from signing in",
      `disabled_at = NULL, disabled_via = NULL,
        blocked_at = now(), blocked_via = 'slack'`,
    ],
  ])(
    "whom somebody else %s last is not back by its word, and is not shown as its own",
    async (_what, off) => {
      const { says, add } = await directory(db, key, admin, "scim");
      const id = await add(account({ userName: addressOf(w.member) }));
      await says(id, false);
      await db.execute(sql`UPDATE memberships SET ${sql.raw(off)}
        WHERE user_id = ${w.userId}::uuid`);
      const standing = await accessOf(db, w.member);
      expect(standing).not.toContain("login_provider");
      await says(id, true);
      expect(await accessOf(db, w.member)).toBe(standing);
      const { items } = await createPostgresInviteStore(db).listMembers(
        w.workspaceId,
        { limit: 50, user_ids: [w.userId] },
      );
      expect(items[0]?.endedByProvider).toBeNull();
      await settleBlocked(db);
      const ended = await receiptsOf("disable_member");
      expect(ended).toHaveLength(standing === "blocked:slack" ? 2 : 1);
      if (standing === "blocked:slack") {
        expect(ended.at(-1)).not.toHaveProperty("provider_id");
      }
    },
  );

  test("whom two providers say is off is back once both say they are on", async () => {
    const one = await directory(db, key, admin, "scim");
    const two = await directory(db, key, admin, "scim");
    const said = theirs();
    const [first, second] = [await one.add(said), await two.add(said)];
    await one.says(first, false);
    await two.says(second, false);
    await one.says(first, true);
    expect(await accessOf(db, w.member)).toBe("disabled:login_provider");
    await two.says(second, true);
    expect(await accessOf(db, w.member)).toBe("in");
  });

  test.each([
    [
      "not followed for a while",
      async ({ admin: follow, providerId, audit }: Followed) => {
        await follow.disconnect({ providerId, audit: audit() });
        await follow.setScimToken({
          providerId,
          tokenHash: randomBytes(32),
          audit: audit(),
        });
      },
    ],
    [
      "off for a while",
      async ({ providerId, audit }: Followed) => {
        await createPostgresLoginProviderAdminStore(db, key).disable({
          id: providerId,
          audit: audit(),
        });
        await db.update(loginProviders).set({ enabled: true });
      },
    ],
  ])(
    "%s, it is as if it had said nothing: what it does not say again is not known",
    async (_what, pause) => {
      const followed = await directory(db, key, admin, "scim");
      const { store, providerId, add, says } = followed;
      const id = await add(account({ userName: addressOf(w.member) }));
      await says(id, false);
      await pause(followed);
      expect((await store.findPerson(providerId, id))?.active).toBeNull();
      await store.changePerson(providerId, id, (now) =>
        account({ userName: now.userName, active: now.active }),
      );
      expect(await accessOf(db, w.member)).toBe("disabled:login_provider");
      expect((await press(w.member, false)).outcome).toBe("changed");
      await says(id, false);
      expect(await accessOf(db, w.member)).toBe("disabled:login_provider");
    },
  );

  test("an owner Slack keeps out, and then the company too, is let in only once the company says so", async () => {
    await makePrimary(db, w.member);
    const { says, add } = await directory(db, key, w.member, "scim");
    const id = await add(theirs());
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
    const id = await add(theirs());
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

type Followed = Awaited<ReturnType<typeof directory>>;
const signsInAs = (who: Caller, issuer: string, subject: string) =>
  db.insert(loginMethods).values({
    id: randomUUID(),
    userId: idOf(who),
    kind: "oidc",
    issuer,
    subject,
  });
const session = () => ({
  id: randomUUID(),
  tokenHash: randomBytes(32),
  ttlMs: HOUR,
  userAgent: null,
  maxLive: 5,
});
const inviteTo = async (email: string) => {
  const tokenHash = randomBytes(32);
  const made = await createPostgresInviteStore(db).createInvite({
    decision: allowFor(acting(admin)),
    actor: acting(admin),
    id: randomUUID(),
    email,
    role: "member",
    tokenHash,
    ttlMs: HOUR,
    receiptId: randomUUID(),
  });
  return { ...made, tokenHash };
};
const signInAs = (
  provider: Followed["provider"],
  subject: string,
  email: string,
) =>
  signInWithExternalIdentity(db, {
    provider: { id: provider.id, configRevision: provider.configRevision },
    kind: "oidc",
    issuer: provider.issuer,
    subject,
    email,
    displayName: "Kim",
    jitRole: "member",
    ownsEmail: true,
    newUserId: randomUUID(),
    newLoginMethodId: randomUUID(),
    receiptId: randomUUID(),
    requestId: randomUUID(),
    session: session(),
  });

describe("whose account it is", () => {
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

  test("an account no member has changes nobody, and nobody is told of it", async () => {
    await noticesOn();
    const { add } = await directory(db, key, admin, "scim");
    await add(account({ userName: "nobody@example.invalid", active: false }));
    await add(account({ userName: "somebody@example.invalid" }));
    expect(await told()).toEqual([]);
    expect(await accessOf(db, w.member)).toBe("in");
    expect(await receiptsOf("disable_member")).toEqual([]);
  });

  test("deleted and made anew under the same id, it is theirs again", async () => {
    const { store, providerId, add } = await directory(db, key, admin, "scim");
    const said = account({ externalId: "e-1", userName: addressOf(w.member) });
    await store.removePerson(providerId, await add(said));
    expect(await accessOf(db, w.member)).toBe("disabled:login_provider");
    const again = await add(said);
    expect(await accessOf(db, w.member)).toBe("in");
    await store.removePerson(providerId, again);
    expect(await accessOf(db, w.member)).toBe("disabled:login_provider");
  });

  test("a second account with the address of somebody who has one is not theirs", async () => {
    const { add } = await directory(db, key, admin, "scim");
    const address = addressOf(w.member);
    await add(account({ externalId: "e-1", userName: address }));
    await add(
      account({
        externalId: "e-2",
        userName: "second",
        addresses: [address],
        active: false,
      }),
    );
    expect(await accessOf(db, w.member)).toBe("in");
  });
});

describe("an address given to another account", () => {
  const signsIn = async (
    provider: Followed["provider"],
    subject: string,
    email = addressOf(w.member),
  ) => (await signInAs(provider, subject, email)).outcome;
  const heldOf = async (as: "held" | "held_off" | "unmatched" = "held") =>
    (await told()).flatMap(
      ({ facts }) => (facts as Partial<Record<typeof as, string[]>>)[as] ?? [],
    );

  test.each([
    ["another id", "e-1", "e-2"],
    ["no id", null, null],
  ])(
    "with %s, after the one before was deleted: nobody is let in by it, listed first or signing in first, and the owners are told once",
    async (_what, before, after) => {
      await noticesOn();
      const { store, provider, providerId, add } = await directory(
        db,
        key,
        admin,
        "scim",
      );
      const userName = addressOf(w.member);
      const old = await add(account({ externalId: before, userName }));
      await store.removePerson(providerId, old);
      expect(await signsIn(provider, "new")).toBe("address_held");
      await store.addressHeld({ issuer: provider.issuer, address: userName });
      await add(account({ externalId: after, userName }));
      expect(await signsIn(provider, "new")).toBe("address_held");
      expect(await accessOf(db, w.member)).toBe("disabled:login_provider");
      expect(await heldOf()).toEqual([userName]);
      await named(w.member, "Kim");
      expect(await inviteTo(userName)).toMatchObject({
        outcome: "address_stays",
        name: "Kim",
      });
    },
  );

  test("an invite sent before does not let it in as the person who had it, and a login test says the same", async () => {
    const { provider, hears } = await directory(db, key, admin, "google");
    const address = addressOf(w.member);
    await signsInAs(w.member, provider.issuer, "1");
    await press(w.member, true);
    const sent = await inviteTo(address);
    if (sent.outcome !== "created") throw new Error(sent.outcome);
    await hears(google("new", [address], true));
    const taken = await createPostgresLoginMethodStore(db).signUpWithInvite({
      provider: { id: provider.id, configRevision: provider.configRevision },
      issuer: provider.issuer,
      subject: "new",
      newUserId: randomUUID(),
      newLoginMethodId: randomUUID(),
      receiptId: randomUUID(),
      requestId: randomUUID(),
      session: session(),
      inviteId: sent.invite.id,
      name: null,
      vouchedEmail: address,
    });
    expect(taken.outcome).toBe("address_held");
    expect(
      await createPostgresLoginProviderAdminStore(db, key).previewEntry({
        issuer: provider.issuer,
        subject: "new",
        email: address,
      }),
    ).toBe("refused");
    expect(await accessOf(db, w.member)).toStartWith("disabled:");
  });

  test("an invite is refused where a sign-in would be: also before an owner agreed to the first check, and for an account whose state is unknown", async () => {
    const { store, provider, hears } = await directory(
      db,
      key,
      admin,
      "google",
    );
    const other = await person(db, w.workspaceId, "member");
    const address = addressOf(w.member);
    await signsInAs(w.member, provider.issuer, "1");
    await hears(
      google("2", [address], true),
      google("3", [addressOf(other)], false),
    );
    const [followed] = await db.select().from(loginDirectories);
    expect(followed?.actsSince).toBeNull();
    await press(w.member, true);
    expect(await signsIn(provider, "2")).toBe("address_held");
    expect((await inviteTo(address)).outcome).toBe("address_stays");
    await db
      .update(loginDirectoryPeople)
      .set({ active: null, acted: null })
      .where(eq(loginDirectoryPeople.externalId, "2"));
    await store.actOnNews();
    expect((await inviteTo(address)).outcome).toBe("address_stays");
    // Not followed while the provider is off.
    await db.update(loginProviders).set({ enabled: false });
    expect((await inviteTo(address)).outcome).toBe("created");
  });

  test("an address is free to invite whose one id there is the member's own, or whose other account is another member's", async () => {
    const { provider, hears } = await directory(db, key, admin, "google");
    const address = addressOf(w.member);
    await signsInAs(w.member, provider.issuer, "1");
    await hears(google("2", [address], true));
    await db
      .update(loginMethods)
      .set({ subject: "2" })
      .where(eq(loginMethods.subject, "1"));
    const third = await person(db, w.workspaceId, "member");
    const fourth = await person(db, w.workspaceId, "member");
    await signsInAs(fourth, provider.issuer, "4");
    await hears(
      google("2", [address], true),
      google("3", [addressOf(third)], true),
      google("4", [addressOf(fourth), addressOf(third)], true),
    );
    await press(w.member, true);
    await press(third, true);
    expect((await inviteTo(address)).outcome).toBe("created");
    expect((await inviteTo(addressOf(third))).outcome).toBe("created");
  });

  test("the owners are told whether the new account is on or off, and in other words when several members have its addresses", async () => {
    await noticesOn();
    const { add } = await directory(db, key, admin, "scim");
    const other = await person(db, w.workspaceId, "member");
    const [address, second] = [addressOf(w.member), addressOf(other)];
    await add(account({ externalId: "e-1", userName: address }));
    await add(
      account({ externalId: "e-2", userName: "on", addresses: [address] }),
    );
    expect(await heldOf()).toEqual([address]);
    await add(
      account({
        externalId: "e-3",
        userName: "off",
        addresses: [address],
        active: false,
      }),
    );
    expect(await heldOf("held_off")).toEqual([address]);
    await add(
      account({
        externalId: "e-4",
        userName: "both",
        addresses: [second, address],
      }),
    );
    expect(await heldOf("unmatched")).toEqual([second]);
    expect(await heldOf()).toEqual([address]);
    expect(await heldOf("held_off")).toEqual([address]);
    expect(await accessOf(db, w.member)).toBe("in");
  });

  test("the owners are not told of the same address again however long after, and are once whoever has it was turned off again", async () => {
    await noticesOn();
    const { store, provider, providerId, add } = await directory(
      db,
      key,
      admin,
      "scim",
    );
    const address = addressOf(w.member);
    const tries = () => store.addressHeld({ issuer: provider.issuer, address });
    await store.removePerson(
      providerId,
      await add(account({ externalId: "e-1", userName: address })),
    );
    await tries();
    // A month on.
    await db.execute(sql`UPDATE memberships
      SET disabled_at = disabled_at - interval '30 days'
      WHERE disabled_at IS NOT NULL`);
    await db.execute(sql`UPDATE slack_member_notices
      SET created_at = created_at - interval '30 days'`);
    await tries();
    expect(await heldOf()).toEqual([address]);

    const second = await add(account({ externalId: "e-2", userName: address }));
    expect((await press(w.member, false)).outcome).toBe("changed");
    await store.removePerson(providerId, second);
    await add(account({ externalId: "e-3", userName: address }));
    expect(await heldOf()).toEqual([address, address]);
  });

  test("an owner who turns the person on takes no new account for theirs: nobody signs in with it, and it turns nobody off", async () => {
    const { store, provider, providerId, add, says } = await directory(
      db,
      key,
      admin,
      "scim",
    );
    const userName = addressOf(w.member);
    await store.removePerson(
      providerId,
      await add(account({ externalId: "e-1", userName })),
    );
    expect((await press(w.member, false)).outcome).toBe("company_account_off");
    const id = await add(account({ externalId: "e-2", userName }));
    const { items } = await createPostgresInviteStore(db).listMembers(
      w.workspaceId,
      { limit: 50, user_ids: [w.userId] },
    );
    expect(items[0]?.offAtProvider).toBeNull();
    expect((await press(w.member, false)).outcome).toBe("changed");
    expect(await signsIn(provider, "new")).toBe("address_held");
    await says(id, false);
    expect(await accessOf(db, w.member)).toBe("in");
  });

  test("a new account that is off lets nobody turn the person on, and one an owner turned on while it was not followed is not matched with it by their address", async () => {
    const {
      admin: follow,
      store,
      providerId,
      add,
      says,
      audit,
    } = await directory(db, key, admin, "scim");
    const userName = addressOf(w.member);
    await store.removePerson(
      providerId,
      await add(account({ externalId: "e-1", userName })),
    );
    const next = await add(
      account({ externalId: "e-2", userName, active: false }),
    );
    expect((await press(w.member, false)).outcome).toBe("company_account_off");

    await follow.disconnect({ providerId, audit: audit() });
    expect((await press(w.member, false)).outcome).toBe("changed");
    await follow.setScimToken({
      providerId,
      tokenHash: randomBytes(32),
      audit: audit(),
    });
    await says(next, false);
    expect(await accessOf(db, w.member)).toBe("in");
  });

  test("Google's new id is not the one a member signs in with, listed or signing in, nor once an owner turned them on again", async () => {
    await noticesOn();
    const { provider, hears } = await directory(db, key, admin, "google");
    const address = addressOf(w.member);
    await signsInAs(w.member, provider.issuer, "1");
    await hears(google("2", [address], true));
    expect(await signsIn(provider, "2")).toBe("address_held");
    await hears(google("2", [address], false));
    expect(await accessOf(db, w.member)).toBe("in");
    expect(await heldOf()).toEqual([address]);

    await hears(google("2", [address], true));
    await press(w.member, true);
    await press(w.member, false);
    expect(await signsIn(provider, "2")).toBe("address_held");
    await hears(google("2", [address], false));
    expect(await accessOf(db, w.member)).toBe("in");
  });

  test("whoever has it now does not sign in as the member whose account moved to another one", async () => {
    const { store, provider, providerId, add } = await directory(
      db,
      key,
      admin,
      "scim",
    );
    const userName = addressOf(w.member);
    const id = await add(account({ externalId: "e-1", userName }));
    await store.changePerson(providerId, id, () =>
      account({ externalId: "e-1", userName: "moved@example.invalid" }),
    );
    await add(account({ externalId: "e-2", userName }));
    expect(await signsIn(provider, "new")).toBe("address_held");
    // Turned on while their own account is on, they keep it.
    await press(w.member, true);
    await press(w.member, false);
    await store.removePerson(providerId, id);
    expect(await accessOf(db, w.member)).toBe("disabled:login_provider");
  });

  test("a SCIM account's id may be another than the one its person signs in with", async () => {
    const { provider, add } = await directory(db, key, admin, "scim");
    await signsInAs(w.member, provider.issuer, "s-1");
    await add(
      account({
        externalId: "e-1",
        userName: addressOf(w.member),
        active: false,
      }),
    );
    expect(await accessOf(db, w.member)).toBe("disabled:login_provider");
  });

  test("a member signs in with Google by their address under the id listed for them, or when none is", async () => {
    const { provider, hears } = await directory(db, key, admin, "google");
    const other = await person(db, w.workspaceId, "member");
    await hears(google("1", [addressOf(w.member)], true));
    expect(await signsIn(provider, "2")).toBe("address_held");
    expect(await signsIn(provider, "1")).toBe("signed_in");
    expect(await signsIn(provider, "3", addressOf(other))).toBe("signed_in");
  });

  test("a member who has the address signs in by it, listed or not", async () => {
    const { provider, add } = await directory(db, key, admin, "scim");
    const other = await person(db, w.workspaceId, "member");
    await add(account({ externalId: "e-1", userName: addressOf(w.member) }));
    expect(await signsIn(provider, "s-1")).toBe("signed_in");
    expect(await signsIn(provider, "s-2", addressOf(other))).toBe("signed_in");
  });

  test("a provider that is not followed signs in as it did", async () => {
    const {
      admin: follow,
      store,
      provider,
      providerId,
      add,
      audit,
    } = await directory(db, key, admin, "scim");
    const userName = addressOf(w.member);
    const other = await person(db, w.workspaceId, "member");
    await signsInAs(other, provider.issuer, "s-1");
    await store.removePerson(
      providerId,
      await add(account({ externalId: "e-1", userName })),
    );
    await follow.disconnect({ providerId, audit: audit() });
    // Theirs was deleted while it was followed.
    await press(w.member, false);
    expect(await signsIn(provider, "new")).toBe("address_held");
    expect(await signsIn(provider, "s-2", addressOf(other))).toBe(
      "link_required",
    );
    const third = await person(db, w.workspaceId, "member");
    expect(await signsIn(provider, "s-3", addressOf(third))).toBe("signed_in");
  });
});

describe("the primary owner and the only one", () => {
  test("are only kept from signing in, no other owner lifts it, and the company's word does", async () => {
    await makePrimary(db, w.member);
    const { says, add } = await directory(db, key, w.member, "scim");
    const id = await add(theirs());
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

  test.each(["slack", "provider"] as const)(
    "the other owners are told who is only kept from signing in as the primary owner, by the word of %s",
    async (by) => {
      await noticesOn();
      await makePrimary(db, w.member);
      await named(w.member, "Kim");
      if (by === "slack") {
        await slackSays(true);
        expect(await told()).toMatchObject([
          {
            kind: "member_access_ended",
            facts: { how: "blocked", member_name: "Kim", primary_owner: true },
          },
        ]);
        return;
      }
      const { says, add } = await directory(db, key, w.member, "scim");
      await says(await add(theirs()), false);
      // Gathered with what is said of another since.
      const other = await person(db, w.workspaceId, "member");
      await named(other, "Lee");
      const userName = addressOf(other);
      await says(await add(account({ externalId: "e-2", userName })), false);
      expect(await told()).toMatchObject([
        {
          kind: "company_accounts_off",
          facts: {
            disabled: ["Lee"],
            blocked: ["Kim"],
            blocked_primary_owner: "Kim",
          },
        },
      ]);
    },
  );

  test("are disabled by it once the role is somebody else's", async () => {
    await makePrimary(db, w.member);
    const { says, add, providerId } = await directory(
      db,
      key,
      w.member,
      "scim",
    );
    const id = await add(theirs());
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
  type Accepting = Parameters<
    ReturnType<typeof createPostgresInviteStore>["acceptInvite"]
  >[0]["account"];
  const accept = async (
    tokenHash: Uint8Array,
    account: Accepting = {
      kind: "new",
      userId: randomUUID(),
      passwordHash: "argon2id$placeholder",
      displayName: "Kim",
      loginMethodId: randomUUID(),
    },
  ) =>
    (
      await createPostgresInviteStore(db).acceptInvite({
        tokenHash,
        account,
        session: session(),
        receiptId: randomUUID(),
        requestId: null,
      })
    ).outcome;
  const signsInThrough = async (
    provider: Followed["provider"],
    email: string,
  ) => (await signInAs(provider, "new", email)).outcome;

  test("is not let in by an invite to an address their account no longer has", async () => {
    const { store, providerId, says, add } = await directory(
      db,
      key,
      admin,
      "scim",
    );
    const id = await add(account({ userName: addressOf(w.member) }));
    await press(w.member, true);
    const { outcome, tokenHash } = await inviteTo(addressOf(w.member));
    expect(outcome).toBe("created");
    await says(id, false);
    await store.changePerson(providerId, id, () =>
      account({ userName: "renamed@example.invalid", active: false }),
    );
    const verifiedPasswordHash = "argon2id$placeholder";
    await db
      .update(users)
      .set({ passwordHash: verifiedPasswordHash })
      .where(eq(users.id, w.userId));
    expect(
      await accept(tokenHash, {
        kind: "existing",
        userId: w.userId,
        verifiedPasswordHash,
      }),
    ).toBe("expired");
    expect(await accessOf(db, w.member)).toStartWith("disabled:");
    expect((await inviteTo(addressOf(w.member))).outcome).toBe("address_stays");
  });

  test("keeps nobody else from an address another account has, and is on", async () => {
    const { add } = await directory(db, key, admin, "scim");
    const email = "kim@example.invalid";
    await add(
      account({
        externalId: "e-1",
        userName: "before",
        addresses: [email],
        active: false,
      }),
    );
    await add(account({ externalId: "e-2", userName: email }));
    expect((await inviteTo(email)).outcome).toBe("created");
  });

  test("is neither invited nor let in by an invite of before, and is once it is on", async () => {
    const { says, add } = await directory(db, key, admin, "scim");
    const email = "kim@example.invalid";
    const { tokenHash } = await inviteTo(email);
    const id = await add(account({ userName: email, active: false }));
    const peeked = await createPostgresInviteStore(db).peekInvite(tokenHash);
    expect(peeked.outcome).toBe("expired");
    expect(await accept(tokenHash)).toBe("expired");
    expect((await inviteTo(email)).outcome).toBe("company_account_off");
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
    const id = await add(theirs());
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

  test("only the primary owner agrees, and only to what a check found", async () => {
    const {
      admin: follow,
      providerId,
      audit,
      hears,
    } = await directory(db, key, admin, "google");
    const agree = (...who: Caller[]) =>
      follow.confirm({ providerId, userIds: who.map(idOf), audit: audit() });
    expect((await agree()).outcome).toBe("changed");
    await hears(google("1", [addressOf(w.member)], false));
    await makePrimary(db, w.member);
    await expect(agree(w.member)).rejects.toThrow();
    await makePrimary(db, admin);
    expect((await agree(w.member)).outcome).toBe("confirmed");
  });

  test("an account that is off and was not looked at for whose it is keeps an agreement open", async () => {
    const {
      admin: follow,
      providerId,
      audit,
      hears,
      store,
    } = await directory(db, key, admin, "google");
    const other = await person(db, w.workspaceId, "member");
    await db.execute(sql`
      CREATE FUNCTION refuse_link() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN IF NEW.user_id IS NOT NULL AND NEW.external_id = '2'
        THEN RAISE EXCEPTION 'cut off midway'; END IF; RETURN NEW; END $$`);
    await db.execute(sql`
      CREATE TRIGGER refuse_link BEFORE UPDATE ON login_directory_people
      FOR EACH ROW EXECUTE FUNCTION refuse_link()`);
    const both = [
      google("1", [addressOf(w.member)], false),
      google("2", [addressOf(other)], false),
    ];
    await expect(hears(...both)).rejects.toThrow();
    const agree = (...who: Caller[]) =>
      follow.confirm({ providerId, userIds: who.map(idOf), audit: audit() });
    expect((await agree(w.member)).outcome).toBe("changed");
    await db.execute(sql`DROP TRIGGER refuse_link ON login_directory_people`);
    await store.actOnNews();
    expect((await agree(w.member)).outcome).toBe("changed");
    expect(await accessOf(db, other)).toBe("in");
    expect((await agree(w.member, other)).outcome).toBe("confirmed");
  });

  test("with nobody left to ask about, it counts from then on by itself", async () => {
    const {
      admin: follow,
      providerId,
      hears,
      store,
    } = await directory(db, key, admin, "google");
    await hears(google("1", [addressOf(w.member)], false));
    await store.actOnNews();
    const asked = async () =>
      (await follow.find(providerId))?.directory?.toConfirm;
    expect(await asked()).toHaveLength(1);
    await press(w.member, true);
    await store.actOnNews();
    expect(await asked()).toBeNull();
  });

  test("off for a while before anybody agreed, it is asked about anew once it was checked again", async () => {
    const {
      admin: follow,
      providerId,
      audit,
      hears,
      store,
    } = await directory(db, key, admin, "google");
    await hears(google("1", [addressOf(w.member)], false));
    await createPostgresLoginProviderAdminStore(db, key).disable({
      id: providerId,
      audit: audit(),
    });
    await db.update(loginProviders).set({ enabled: true });
    await store.actOnNews();
    const agree = () =>
      follow.confirm({ providerId, userIds: [], audit: audit() });
    expect((await follow.find(providerId))?.directory).toMatchObject({
      heardAt: null,
      toConfirm: [],
    });
    expect((await agree()).outcome).toBe("changed");
    // It is due at once, and one check that fails does not make it broken.
    expect((await store.claimCheck())?.provider.id).toBe(providerId);
    await db
      .update(loginDirectories)
      .set({ connectedAt: sql`now() - interval '9 days'` });
    await store.checkFailed(providerId, "C-1", "unreachable");
    expect((await follow.find(providerId))?.directory?.broken).toBeNull();
    await hears(google("1", [addressOf(w.member)], false));
    expect((await agree()).outcome).toBe("changed");
    expect(await accessOf(db, w.member)).toBe("in");
  });

  test("connected to another company, it names who is off there and asks again; to the same one, it goes on", async () => {
    await noticesOn();
    const {
      admin: follow,
      providerId,
      audit,
      connect,
      hears,
      store,
    } = await directory(db, key, admin, "google");
    const other = await person(db, w.workspaceId, "member");
    const third = await person(db, w.workspaceId, "member");
    const off = (id: string, who: Caller) =>
      google(id, [addressOf(who)], false);
    await hears(
      google("1", [addressOf(w.member)], true),
      google("2", [addressOf(other)], true),
      google("3", [addressOf(third)], true),
    );
    await hears(off("1", w.member));
    await connect("C-1");
    await hears(off("3", third));
    expect(await accessOf(db, third)).toBe("disabled:login_provider");

    // A check of the company before that ends late is not taken.
    const late = { id: "2", addresses: [addressOf(other)] };
    await connect("C-2");
    await store.heardAccounts(providerId, "C-1", [
      { ...late, active: false, deleted: false },
    ]);
    expect((await follow.find(providerId))?.directory).toMatchObject({
      heardAt: null,
      toConfirm: [],
    });
    await hears(off("12", other), google("11", [addressOf(w.member)], true));
    await store.actOnNews();
    expect(await accessOf(db, other)).toBe("in");
    expect((await follow.find(providerId))?.directory?.toConfirm).toMatchObject(
      [{ userId: idOf(other) }],
    );
    await follow.confirm({
      providerId,
      userIds: [idOf(other)],
      audit: audit(),
    });
    await store.actOnNews();
    expect(await accessOf(db, other)).toBe("disabled:login_provider");
    // Whom the company before turned off, an owner turns on.
    expect(await accessOf(db, w.member)).toBe("disabled:login_provider");
    expect((await press(w.member, false)).outcome).toBe("changed");
    // The account it has with their address is not known to be theirs.
    await hears(off("11", w.member));
    expect(await accessOf(db, w.member)).toBe("in");
  });

  test("not followed any more, nothing of the consent stays", async () => {
    const {
      admin: follow,
      providerId,
      audit,
    } = await directory(db, key, admin, "google");
    const consents = () =>
      db.$count(
        secretValues,
        eq(secretValues.purpose, "login_directory_refresh_token"),
      );
    expect(await consents()).toBe(1);
    await follow.disconnect({ providerId, audit: audit() });
    expect(await consents()).toBe(0);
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
    await store.checkFailed(providerId, "C-1", "unreachable");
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
    await store.checkFailed(providerId, "C-1", "unreachable");
    expect(await broken()).toBeUndefined();
    await db
      .update(loginDirectories)
      .set({ heardAt: sql`now() - interval '4 hours'` });
    await store.checkFailed(providerId, "C-1", "unreachable");
    expect(await broken()).toBe("unreachable");
    await store.checkFailed(providerId, "C-1", "refused");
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
      held: [],
      held_off: [],
      invites: 1,
    },
  });
  expect((notices[0]?.facts as { disabled: string[] }).disabled.sort()).toEqual(
    ["Kim", "Lee"],
  );
});
