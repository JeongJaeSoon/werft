// Whose account here a company account is once an address, or an account's
// place in the list, goes to another one: by the list, by a sign-in at any
// provider, and after an owner said that it is the same person.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type Caller,
  type DirectoryAccount,
  SecretKey,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, isNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { signInWithExternalIdentity } from "./access-control/identity.ts";
import { transferPrimaryOwner } from "./access-control/primary-owner.ts";
import {
  createPostgresInviteStore,
  createPostgresLoginMethodStore,
  createPostgresLoginProviderAdminStore,
  createPostgresMemberStore,
} from "./index.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import {
  linkedAccounts,
  loginDirectoryPeople,
  loginMethods,
  loginProviders,
  memberships,
  receipts,
  slackApps,
  slackMemberNotices,
  users,
  webSessions,
} from "./schema.ts";
import { createPostgresMemberNoticeStore } from "./surface/member-notices.ts";
import {
  registerSlackInstallation,
  verifySlackInstallation,
} from "./surface/slack-installations.ts";
import {
  type DepartingMember,
  departingMember,
  slackLink,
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
import { acting, idOf, person } from "./testing/people.ts";

const HOUR = 3_600_000;
const MOVED = "moved@example.invalid";
const OFF = "disabled:login_provider";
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

type Followed = Awaited<ReturnType<typeof directory>>;
type Provider = Followed["provider"];

const press = async (
  disabled: boolean,
  who: Caller = w.member,
  over: { newCompanyAccount?: boolean; scope?: "membership" | "account" } = {},
) =>
  (
    await createPostgresMemberStore(db).setAccess({
      decision: allowFor(acting(admin)),
      actor: acting(admin),
      userId: idOf(who),
      scope: "membership",
      disabled,
      reason: null,
      receiptId: randomUUID(),
      ...over,
    })
  ).outcome;
const signsInAs = (who: Caller, issuer: string, subject: string) =>
  db.insert(loginMethods).values({
    id: randomUUID(),
    userId: idOf(who),
    kind: "oidc",
    issuer,
    subject,
  });
/** `in` as the member, `in as another`, or how it was refused. */
async function signIn(
  provider: Provider,
  subject: string,
  said: {
    email?: string | null;
    ownsEmail?: boolean;
    accountId?: string | null;
  } = {},
) {
  const signedIn = await signInWithExternalIdentity(db, {
    provider: { id: provider.id, configRevision: provider.configRevision },
    kind: "oidc",
    issuer: provider.issuer,
    subject,
    email: address,
    displayName: "Kim",
    jitRole: "member",
    ownsEmail: true,
    ...said,
    newUserId: randomUUID(),
    newLoginMethodId: randomUUID(),
    receiptId: randomUUID(),
    requestId: randomUUID(),
    session: {
      id: randomUUID(),
      tokenHash: randomBytes(32),
      ttlMs: HOUR,
      userAgent: null,
      maxLive: 5,
    },
  });
  if (signedIn.outcome !== "signed_in") return signedIn.outcome;
  return signedIn.userId === w.userId ? "in" : "in as another";
}
const invited = async (email = address) =>
  (
    await createPostgresInviteStore(db).createInvite({
      decision: allowFor(acting(admin)),
      actor: acting(admin),
      id: randomUUID(),
      email,
      role: "member",
      tokenHash: randomBytes(32),
      ttlMs: HOUR,
      receiptId: randomUUID(),
    })
  ).outcome;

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
const APART = [
  "held",
  "unlinked",
  "unlinked_off",
  "primary_owner",
  "renamed",
  "sign_in_changed",
] as const;
type Facts = Record<(typeof APART)[number] | "held_off", string[]> & {
  provider_id: string;
};
const waiting = async () =>
  (
    await db
      .select({ facts: slackMemberNotices.facts })
      .from(slackMemberNotices)
      .where(
        and(
          eq(slackMemberNotices.status, "pending"),
          eq(slackMemberNotices.userId, idOf(admin)),
        ),
      )
  ).map(({ facts }) => facts as Facts);
/** Every address told of, whatever was said of it. */
const heldTold = async () =>
  (await waiting()).flatMap((facts) => APART.flatMap((as) => facts[as]));
const toldAs = async (as: keyof Omit<Facts, "provider_id">) =>
  (await waiting()).flatMap((facts) => facts[as]);

const unfollowed = () =>
  seedLoginProvider(db, { issuer: `https://${randomUUID()}.example.invalid` });
const place = (d: Followed, id: string, said: Partial<DirectoryAccount>) =>
  d.store.changePerson(d.providerId, id, () =>
    account({ userName: address, ...said }),
  );

/** Runs `run` while nobody's access can be changed. */
async function refusingOff(run: () => Promise<void>) {
  await db.execute(sql`
    CREATE FUNCTION refuse_off() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'cut off midway'; END $$`);
  await db.execute(sql`
    CREATE TRIGGER refuse_off BEFORE UPDATE ON memberships
    FOR EACH ROW EXECUTE FUNCTION refuse_off()`);
  await run();
  await db.execute(sql`DROP TRIGGER refuse_off ON memberships`);
}

/** Each way the member's account is no longer the one with their address. */
type Scene = {
  kind: "scim" | "google";
  /** What the company says of the member's account; how it goes on to the new. */
  old: (d: Followed) => Promise<{ list: () => Promise<unknown> }>;
  access: string;
  subjects: [string, string];
};
const scim = (
  old: (d: Followed) => Promise<Partial<DirectoryAccount>>,
  access: string,
): Scene => ({
  kind: "scim",
  old: async (d) => {
    const next = await old(d);
    return {
      list: () =>
        d.add(account({ externalId: "e-2", userName: address, ...next })),
    };
  },
  access,
  subjects: ["s-1", "s-2"],
});
const inPlace = (
  before: string | null,
  steps: Partial<DirectoryAccount>[],
  access: string,
): Scene => ({
  kind: "scim",
  old: async (d) => {
    const id = await d.add(account({ externalId: before, userName: address }));
    return {
      list: async () => {
        for (const step of steps) await place(d, id, step);
      },
    };
  },
  access,
  subjects: ["s-1", "s-2"],
});
const atGoogle = (
  end: Parameters<typeof google> | null,
  access: string,
): Scene => ({
  kind: "google",
  old: async (d) => {
    const first = google("1", [address], true);
    await d.hears(first);
    const old = end ? google(...end) : first;
    await d.hears(old);
    return { list: () => d.hears(old, google("2", [address], true)) };
  },
  access,
  subjects: ["1", "2"],
});

const deleted = scim(async (d) => {
  await d.store.removePerson(
    d.providerId,
    await d.add(account({ externalId: "e-1", userName: address })),
  );
  return {};
}, OFF);
const deletedWithNoId = scim(async (d) => {
  await d.store.removePerson(
    d.providerId,
    await d.add(account({ userName: address })),
  );
  return { externalId: null };
}, OFF);
const moved = scim(async (d) => {
  const id = await d.add(account({ externalId: "e-1", userName: address }));
  await place(d, id, {
    externalId: "e-1",
    userName: MOVED,
    addresses: [MOVED],
  });
  return {};
}, "in");
const stillHas = scim(async (d) => {
  await d.add(account({ externalId: "e-1", userName: address }));
  return { userName: "second", addresses: [address] };
}, "in");
const sharesItsId = scim(async (d) => {
  await d.add(account({ externalId: "e-2", userName: address }));
  return { userName: "second", addresses: [address] };
}, "in");
const goneAtGoogle = atGoogle(["1", ["kim@example.invalid"], false, true], OFF);

const PLACES: [string, Scene][] = [
  [
    "off, its place in the list given to one with another id",
    inPlace(
      "e-1",
      [{ externalId: "e-1", active: false }, { externalId: "e-2" }],
      OFF,
    ),
  ],
  [
    "off, its place given another id first and turned on later",
    inPlace(
      "e-1",
      [
        { externalId: "e-1", active: false },
        { externalId: "e-2", active: false },
        { externalId: "e-2" },
      ],
      OFF,
    ),
  ],
  [
    "off, its place left without an id and then given another",
    inPlace(
      "e-1",
      [
        { externalId: "e-1", active: false },
        { externalId: null, active: false },
        { externalId: "e-2" },
      ],
      OFF,
    ),
  ],
  [
    "off with no id, its place given one",
    inPlace(null, [{ active: false }, { externalId: "e-2" }], OFF),
  ],
  [
    "off with no id, its place given one first and turned on later",
    inPlace(
      null,
      [
        { active: false },
        { externalId: "e-2", active: false },
        { externalId: "e-2" },
      ],
      OFF,
    ),
  ],
];
const ON_PLACE: [string, Scene] = [
  "on, its place given to one with another id",
  inPlace("e-1", [{ externalId: "e-2" }], "in"),
];

describe("a new account with a member's address", () => {
  const listedFirst: [string, Scene][] = [
    ["SCIM: deleted", deleted],
    ["SCIM: deleted, with no id", deletedWithNoId],
    ["SCIM: on, with another address now", moved],
    ["SCIM: on, with the address too", stillHas],
    ["SCIM: on, with the address and the id too", sharesItsId],
    ...PLACES.map(([name, scene]): [string, Scene] => [`SCIM: ${name}`, scene]),
    [`SCIM: ${ON_PLACE[0]}`, ON_PLACE[1]],
    [
      "SCIM: on, its place left without an id and then given another",
      inPlace("e-1", [{}, { externalId: "e-2" }], "in"),
    ],
    ["Google: deleted", goneAtGoogle],
    [
      "Google: on, with another address now",
      atGoogle(["1", [MOVED], true], "in"),
    ],
    ["Google: on, with the address too", atGoogle(null, "in")],
  ];
  test.each(listedFirst)(
    "is not theirs, listed ahead of a sign-in, at its own provider or another, and the owners are told once. Theirs is %s",
    async (_name, { kind, old, access, subjects }) => {
      await noticesOn();
      const d = await directory(db, key, admin, kind);
      const other = await unfollowed();
      await (await old(d)).list();
      expect(await accessOf(db, w.member)).toBe(access);
      for (const provider of [d.provider, other]) {
        expect(await signIn(provider, subjects[1])).toBe("address_held");
        await d.store.addressHeld({ issuer: provider.issuer, address });
      }
      expect(await accessOf(db, w.member)).toBe(access);
      expect(await heldTold()).toEqual([address]);
      expect((await waiting()).map((facts) => facts.provider_id)).toEqual([
        d.providerId,
      ]);
      if (access === "in") await press(true);
      expect(await invited()).toBe("address_stays");
    },
  );

  test.each([
    ["SCIM: deleted", deleted],
    ["SCIM: deleted, with no id", deletedWithNoId],
    ["SCIM: on, with another address now", moved],
    ["Google: deleted", goneAtGoogle],
    [
      "Google: on, with another address now",
      atGoogle(["1", [MOVED], true], "in"),
    ],
  ] satisfies [string, Scene][])(
    "is not theirs, signing in ahead of the list, at its own provider or another, and the owners are told once. Theirs is %s",
    async (_name, { kind, old, access, subjects }) => {
      await noticesOn();
      const d = await directory(db, key, admin, kind);
      const other = await unfollowed();
      const { list } = await old(d);
      const tries = async () => {
        for (const provider of [other, d.provider]) {
          expect(await signIn(provider, subjects[1])).toBe("address_held");
          await d.store.addressHeld({ issuer: provider.issuer, address });
        }
      };
      await tries();
      expect(await heldTold()).toEqual([address]);
      // Of the provider that says so, wherever they tried.
      expect((await waiting()).map((facts) => facts.provider_id)).toEqual([
        d.providerId,
      ]);
      await list();
      await tries();
      expect(await accessOf(db, w.member)).toBe(access);
      expect(await heldTold()).toEqual([address]);
    },
  );

  test("nothing is told of one that is off while the member is not in either", async () => {
    await noticesOn();
    const d = await directory(db, key, admin, "scim");
    const id = await d.add(account({ userName: address }));
    await place(d, id, { active: false });
    await place(d, id, { externalId: "e-2", active: false });
    expect((await waiting()).flatMap(({ held_off }) => held_off)).toEqual([]);
  });

  test("one that is off keeps nobody from signing in whose own is on", async () => {
    const d = await directory(db, key, admin, "scim");
    await d.add(account({ externalId: "e-1", userName: address }));
    await d.add(
      account({
        externalId: "e-2",
        userName: "second",
        addresses: [address],
        active: false,
      }),
    );
    expect(await signIn(d.provider, "s-1")).toBe("in");
  });

  test("one that is off counts where theirs is on at another provider only", async () => {
    const [d, other] = [
      await directory(db, key, admin, "google"),
      await directory(db, key, admin, "scim"),
    ];
    await signsInAs(w.member, d.provider.issuer, "1");
    await d.hears(google("2", [address], false));
    await other.add(account({ externalId: "e-1", userName: address }));
    expect(await signIn(other.provider, "s-1")).toBe("address_held");
  });

  test("one that is off too lets nobody turn the member on", async () => {
    const d = await directory(db, key, admin, "scim");
    const at = await d.add(account({ externalId: "e-1", userName: address }));
    await place(d, at, { externalId: "e-1", active: false });
    await place(d, at, { externalId: "e-2", active: false });
    expect(await press(false)).toBe("company_account_off");
  });

  test("whoever is joined to another provider already signs in there as before", async () => {
    const d = await directory(db, key, admin, "scim");
    const other = await unfollowed();
    await signsInAs(w.member, other.issuer, "o-1");
    await (await moved.old(d)).list();
    expect(await signIn(other, "o-1")).toBe("in");
    // A test of the provider says so ahead of the sign-in.
    expect(
      await createPostgresLoginProviderAdminStore(db, key).previewEntry({
        issuer: other.issuer,
        subject: "o-2",
        email: address,
      }),
    ).toBe("refused");
    expect(await signIn(other, "o-2")).toBe("address_held");
  });

  test("where no provider is followed, an address joins as before", async () => {
    const d = await directory(db, key, admin, "scim");
    const other = await unfollowed();
    await (await moved.old(d)).list();
    await d.admin.disconnect({ providerId: d.providerId, audit: d.audit() });
    expect(await signIn(d.provider, "s-2")).toBe("in");
    expect(await signIn(other, "o-2")).toBe("in");
  });
});

describe("the same account", () => {
  test.each([
    ["under one id", "e-1"],
    ["with no id", null],
  ])("off and on again %s, they are back by themselves", async (_as, id) => {
    const d = await directory(db, key, admin, "scim");
    const at = await d.add(account({ externalId: id, userName: address }));
    await place(d, at, { externalId: id, active: false });
    expect(await accessOf(db, w.member)).toBe(OFF);
    await place(d, at, { externalId: id });
    expect(await accessOf(db, w.member)).toBe("in");
    expect(await signIn(d.provider, "s-1")).toBe("in");
  });

  test.each([
    ["while it is on", async () => {}],
    [
      "while its state is unknown and they are in",
      async (d: Followed) => {
        await d.admin.disconnect({
          providerId: d.providerId,
          audit: d.audit(),
        });
        await d.admin.setScimToken({
          providerId: d.providerId,
          tokenHash: randomBytes(32),
          audit: d.audit(),
        });
      },
    ],
  ])("given its first id %s stays theirs", async (_when, before) => {
    await noticesOn();
    const d = await directory(db, key, admin, "scim");
    const at = await d.add(account({ userName: address }));
    await before(d);
    await place(d, at, { externalId: "e-1" });
    expect(await signIn(d.provider, "s-1")).toBe("in");
    expect(await heldTold()).toEqual([]);
    await place(d, at, { externalId: "e-1", active: false });
    expect(await accessOf(db, w.member)).toBe(OFF);
  });

  test("given its first id while its state is unknown and they are off, it is for an owner to say", async () => {
    const d = await directory(db, key, admin, "scim");
    const at = await d.add(account({ userName: address }));
    await place(d, at, { active: false });
    await d.admin.disconnect({ providerId: d.providerId, audit: d.audit() });
    await d.admin.setScimToken({
      providerId: d.providerId,
      tokenHash: randomBytes(32),
      audit: d.audit(),
    });
    await place(d, at, { externalId: "e-1" });
    expect(await accessOf(db, w.member)).toBe(OFF);
  });

  test("its id left out and said again, or its place given back to it, is theirs", async () => {
    const d = await directory(db, key, admin, "scim");
    const at = await d.add(account({ externalId: "e-1", userName: address }));
    await place(d, at, { active: false });
    expect(await accessOf(db, w.member)).toBe(OFF);
    await place(d, at, {});
    expect(await accessOf(db, w.member)).toBe("in");
    await place(d, at, { externalId: "e-1", active: false });
    expect(await accessOf(db, w.member)).toBe(OFF);
    await place(d, at, { externalId: "e-2" });
    expect(await accessOf(db, w.member)).toBe(OFF);
    await place(d, at, { externalId: "e-1" });
    expect(await accessOf(db, w.member)).toBe("in");
    await place(d, at, { externalId: "e-1", active: false });
    expect(await accessOf(db, w.member)).toBe(OFF);
  });
});

describe("once an owner turned the member on", () => {
  const settled: [string, Scene][] = [
    ["SCIM: deleted", deleted],
    ["SCIM: deleted, with no id", deletedWithNoId],
    ...PLACES.map(([name, scene]): [string, Scene] => [`SCIM: ${name}`, scene]),
    [`SCIM: ${ON_PLACE[0]}`, ON_PLACE[1]],
    ["Google: deleted", goneAtGoogle],
  ];
  /** The member signed in as the account before, and an owner took the new one. */
  async function takeNew({ kind, old, subjects, access }: Scene) {
    const d = await directory(db, key, admin, kind);
    const handed = await old(d);
    await signsInAs(w.member, d.provider.issuer, subjects[0]);
    if (access === "in") {
      expect(await signIn(d.provider, subjects[0])).toBe("in");
    }
    await handed.list();
    if (access === "in") await press(true);
    expect(await press(false)).toBe("changed");
    return d;
  }
  const liveSessions = () =>
    db.$count(
      webSessions,
      and(eq(webSessions.userId, w.userId), isNull(webSessions.revokedAt)),
    );

  test.each(settled)(
    "the new account signs in and the one before does not; no session of before is back. Theirs was %s",
    async (_name, scene) => {
      const { provider } = await takeNew(scene);
      expect(await liveSessions()).toBe(0);
      expect(await signIn(provider, scene.subjects[1])).toBe("in");
      expect(await signIn(provider, scene.subjects[0])).toBe("address_held");
      expect(await signIn(provider, scene.subjects[1])).toBe("in");
    },
  );

  test.each(settled)(
    "the new account signs in with no address where the list has its id, and the one before no more. Theirs was %s",
    async (_name, scene) => {
      const { provider } = await takeNew(scene);
      const nameless = { email: null };
      const [before, after] =
        scene.kind === "google" ? ["1", "2"] : [scene.subjects[0], "e-2"];
      const known = scene !== deletedWithNoId;
      expect(await signIn(provider, "3", nameless)).toBe("rejected");
      expect(await signIn(provider, after, nameless)).toBe(
        known ? "in" : "rejected",
      );
      expect(await signIn(provider, before, nameless)).toBe(
        known ? "rejected" : "in",
      );
    },
  );

  test("the one before signs in where it comes first, and nobody else then does by the address", async () => {
    const { provider } = await takeNew(deleted);
    expect(await signIn(provider, "s-1", { email: null })).toBe("in");
    expect(await signIn(provider, "s-2", { ownsEmail: false })).toBe(
      "rejected",
    );
    expect(await signIn(provider, "s-2")).toBe("address_held");
    expect(await signIn(provider, "s-1")).toBe("in");
  });

  test("nobody signs in by the address once the provider gave it to one more, or to nobody", async () => {
    const d = await takeNew(deleted);
    const [theirs] = await db
      .select({ id: loginDirectoryPeople.id })
      .from(loginDirectoryPeople)
      .where(eq(loginDirectoryPeople.userId, w.userId));
    if (!theirs) throw new Error("not taken");
    const third = await d.add(
      account({ externalId: "e-3", userName: "third", addresses: [address] }),
    );
    expect(await signIn(d.provider, "s-2")).toBe("address_held");
    await d.store.removePerson(d.providerId, third);
    await place(d, theirs.id, {
      externalId: "e-2",
      userName: MOVED,
      addresses: [MOVED],
    });
    expect(await signIn(d.provider, "s-2")).toBe("address_held");
    expect(await signIn(d.provider, "e-2", { email: null })).toBe("rejected");
    // It is theirs whatever its address is.
    await d.says(theirs.id, false);
    expect(await accessOf(db, w.member)).toBe(OFF);
  });

  test("whoever signed in by the new account's own id still does, by no address", async () => {
    const d = await directory(db, key, admin, "scim");
    const before = await d.add(
      account({ externalId: "e-1", userName: address }),
    );
    await d.says(before, false);
    await signsInAs(w.member, d.provider.issuer, "e-2");
    await d.add(
      account({ externalId: "e-2", userName: "second", addresses: [address] }),
    );
    expect(await press(false)).toBe("changed");
    expect(await signIn(d.provider, "s-9")).toBe("address_held");
    expect(await signIn(d.provider, "e-2", { ownsEmail: false })).toBe("in");
  });

  test("with two new accounts to choose from, neither is theirs", async () => {
    const d = await directory(db, key, admin, "scim");
    await (await deleted.old(d)).list();
    await d.add(
      account({ externalId: "e-3", userName: "third", addresses: [address] }),
    );
    expect(await press(false)).toBe("company_account_off");
  });

  test("with two to choose from while theirs was on, they are in and neither signs in by the address", async () => {
    const d = await directory(db, key, admin, "scim");
    await (await ON_PLACE[1].old(d)).list();
    await d.add(
      account({ externalId: "e-3", userName: "third", addresses: [address] }),
    );
    await press(true);
    expect(await press(false)).toBe("changed");
    expect(await signIn(d.provider, "s-2")).toBe("address_held");
  });
});

describe("an account found by the id they sign in with", () => {
  test("is not theirs while they have another that is on", async () => {
    const d = await directory(db, key, admin, "google");
    const theirs = google("1", [address], true);
    await d.hears(theirs);
    await signsInAs(w.member, d.provider.issuer, "2");
    await d.hears(theirs, google("2", ["x@example.invalid"], false));
    expect(await accessOf(db, w.member)).toBe("in");
  });
});

describe("a member's account that was given another id", () => {
  const ELSEWHERE = { userName: MOVED, addresses: [MOVED] };
  const listed = async () => {
    await noticesOn();
    const d = await directory(db, key, admin, "scim");
    return {
      d,
      at: await d.add(account({ externalId: "e-1", userName: address })),
    };
  };

  test.each([
    ["with its address", {}],
    ["with another address at once", ELSEWHERE],
    ["with another address and off, at once", { ...ELSEWHERE, active: false }],
  ])("%s: the owners are told while they are in", async (_how, said) => {
    const { d, at } = await listed();
    await place(d, at, { externalId: "e-2", ...said });
    expect(await accessOf(db, w.member)).toBe("in");
    expect(await toldAs("unlinked")).toEqual([address]);
    expect(await heldTold()).toEqual([address]);
  });

  test("the owners are told also where its address was another one before", async () => {
    const { d, at } = await listed();
    await place(d, at, { externalId: "e-1", ...ELSEWHERE });
    await place(d, at, { externalId: "e-2", ...ELSEWHERE });
    expect(await toldAs("unlinked")).toEqual([address]);
  });

  test("the owners are told also of one found by the id they sign in with", async () => {
    await noticesOn();
    const d = await directory(db, key, admin, "scim");
    await signsInAs(w.member, d.provider.issuer, "e-1");
    const at = await d.add(account({ externalId: "e-1", ...ELSEWHERE }));
    await place(d, at, { externalId: "e-2", ...ELSEWHERE });
    expect(await toldAs("unlinked")).toEqual([address]);
  });

  test("while they are off, the owners are told, and may turn them on once it is on with their address", async () => {
    const { d, at } = await listed();
    await place(d, at, { externalId: "e-1", active: false });
    await place(d, at, { externalId: "e-2", ...ELSEWHERE });
    expect(await toldAs("unlinked_off")).toEqual([address]);
    expect(await press(false)).toBe("company_account_off");
    await place(d, at, { externalId: "e-2" });
    expect(await press(false)).toBe("changed");
    expect(await heldTold()).toEqual([address]);
  });

  test("the owners are told also after they were of another account with the address", async () => {
    const { d, at } = await listed();
    await d.add(
      account({ externalId: "e-9", userName: "second", addresses: [address] }),
    );
    expect(await toldAs("held")).toEqual([address]);
    await place(d, at, { externalId: "e-2" });
    expect(await toldAs("unlinked")).toEqual([address]);
  });

  test("the owners are told again each time it happens to an account that was theirs again", async () => {
    const { d, at } = await listed();
    for (const externalId of ["e-2", "e-1", "e-2"]) {
      await place(d, at, { externalId });
    }
    expect(await toldAs("unlinked")).toEqual([address, address]);
  });

  test("the owners are told of another account with the address once theirs was theirs again", async () => {
    const { d, at } = await listed();
    for (const externalId of ["e-2", "e-1"]) await place(d, at, { externalId });
    await d.add(
      account({ externalId: "e-9", userName: "second", addresses: [address] }),
    );
    expect(await toldAs("held")).toEqual([address]);
  });

  test("that it went off, cut off before it was acted on, still counts", async () => {
    const { d, at } = await listed();
    await refusingOff(async () => {
      await expect(
        place(d, at, { externalId: "e-1", active: false }),
      ).rejects.toThrow();
      await place(d, at, { externalId: "e-2", active: false });
    });
    expect(await accessOf(db, w.member)).toBe("in");
    await d.store.actOnNews();
    expect(await accessOf(db, w.member)).toBe(OFF);
  });
});

/**
 * How a service that vouches for no address signs an account in: by the id its
 * list has, or by one of its own with that id beside it.
 */
type Service = {
  issuer: string;
  /** What a sign-in with the account says, as `signIn` takes it. */
  as: (id: string) => [string, { ownsEmail: false; accountId?: string }];
};
const byId = (): Service => ({
  issuer: `https://${randomUUID()}.example.invalid`,
  as: (id) => [id, { ownsEmail: false }],
});
const byItsOwn = (): Service => ({
  issuer: `https://login.microsoftonline.com/${randomUUID()}/v2.0`,
  as: (id) => [`sub-${id}`, { ownsEmail: false, accountId: id }],
});
const SERVICES: [string, () => Service][] = [
  ["by the id its list has", byId],
  ["by another, with that id beside it", byItsOwn],
];

const ways = async () =>
  (
    await db
      .select({ subject: loginMethods.subject })
      .from(loginMethods)
      .where(
        and(
          eq(loginMethods.userId, w.userId),
          eq(loginMethods.kind, "oidc"),
          isNull(loginMethods.deletedAt),
        ),
      )
  ).map(({ subject }) => subject);
const receiptsOf = async (operation: string) =>
  (
    await db
      .select({ result: receipts.result })
      .from(receipts)
      .where(eq(receipts.operation, operation))
  ).map(({ result }) => result as Record<string, unknown>);

/**
 * The member signed in as the account `ids[0]`, which was turned off and
 * deleted, and `ids[1]` has their address now.
 */
async function givenAnew(service: Service, deletes = true) {
  const d = await directory(db, key, admin, "scim", service.issuer);
  const ids = [randomUUID(), randomUUID()] as const;
  const at = await d.add(account({ externalId: ids[0], userName: address }));
  await signsInAs(w.member, service.issuer, service.as(ids[0])[0]);
  await place(d, at, { externalId: ids[0], active: false });
  if (deletes) await d.store.removePerson(d.providerId, at);
  const second = { externalId: ids[1], userName: "second" };
  const now = await d.add(account({ ...second, addresses: [address] }));
  const enters = (id: string) => signIn(d.provider, ...service.as(id));
  const says = (said: Partial<DirectoryAccount>) =>
    place(d, now, { ...second, addresses: [address], ...said });
  return { d, ids, enters, says };
}

describe("the new account of a member, at a service that vouches for no address", () => {
  test.each(SERVICES)(
    "signs in %s once an owner turned the member on, in place of the one before",
    async (_how, service) => {
      const { ids, enters } = await givenAnew(service());
      const [before, anew] = ids;
      expect(await enters(anew)).toBe("rejected");
      expect(await press(false)).toBe("changed");
      expect(await enters(randomUUID())).toBe("rejected");
      expect(await enters(before)).toBe("in");
      expect(await enters(anew)).toBe("in");
      expect(await ways()).toEqual([service().as(anew)[0]]);
      expect(await enters(before)).toBe("rejected");
      // Of its sessions, only the new one's is left.
      const live = await db
        .select({ id: webSessions.id })
        .from(webSessions)
        .where(
          and(eq(webSessions.userId, w.userId), isNull(webSessions.revokedAt)),
        );
      expect(live).toHaveLength(1);
      expect(await receiptsOf("link_login_method")).toMatchObject([
        {
          via: "company_account",
          replaced_login_method_ids: [expect.any(String)],
        },
      ]);
    },
  );

  test("a test of the provider says ahead of the sign-in that it would", async () => {
    const service = byItsOwn();
    const { ids } = await givenAnew(service);
    const [subject, { accountId = null }] = service.as(ids[1]);
    const previewed = () =>
      createPostgresLoginProviderAdminStore(db, key).previewEntry({
        issuer: service.issuer,
        subject,
        accountId,
        email: null,
      });
    expect(await previewed()).toBe("none");
    await press(false);
    expect(await previewed()).toBe("theirs");
  });

  test("is let in so once: another sign-in with its id is not", async () => {
    const service = byItsOwn();
    const { d, ids, enters } = await givenAnew(service);
    await press(false);
    expect(await enters(ids[1])).toBe("in");
    const again = { ownsEmail: false, accountId: ids[1] };
    expect(await signIn(d.provider, "sub-other", again)).toBe("rejected");
    expect(await enters(ids[1])).toBe("in");
  });

  test.each(SERVICES)(
    "the one before, still listed beside it, signs in %s no more from then on",
    async (_how, service) => {
      const { ids, enters } = await givenAnew(service(), false);
      expect(await press(false)).toBe("changed");
      expect(await ways()).toEqual([]);
      expect(await enters(ids[0])).toBe("rejected");
      expect(await enters(ids[1])).toBe("in");
    },
  );

  test("nor does one that is listed as nobody's, by the id they signed in with", async () => {
    const d = await directory(db, key, admin, "scim");
    const at = await d.add(account({ externalId: "e-1", userName: address }));
    await d.add(account({ externalId: "s-1", userName: MOVED }));
    expect(await signIn(d.provider, "s-1")).toBe("in");
    await d.store.removePerson(d.providerId, at);
    await d.add(account({ externalId: "e-2", userName: address }));
    expect(await press(false)).toBe("changed");
    expect(await ways()).toEqual([]);
  });

  test("its id at another provider is nobody's", async () => {
    const { ids } = await givenAnew(byId());
    await press(false);
    const other = await directory(db, key, admin, "scim");
    const nameless = { email: null };
    expect(await signIn(other.provider, ids[1], nameless)).toBe("rejected");
  });

  test("an id that is one member's, beside one that is another's, is nobody's", async () => {
    const { d, ids } = await givenAnew(byItsOwn());
    await press(false);
    const second = await person(db, w.workspaceId, "member");
    const theirs = { userName: addressOf(second) };
    const before = await d.add(account({ externalId: "x-1", ...theirs }));
    await d.store.removePerson(d.providerId, before);
    await d.add(account({ externalId: "x-2", ...theirs }));
    expect(await press(false, second)).toBe("changed");
    const both = { email: null, accountId: ids[1] };
    expect(await signIn(d.provider, "x-2", both)).toBe("rejected");
    expect(await signIn(d.provider, "s-2", both)).toBe("in");
  });

  test("let in by the address it is not let in by its id once more", async () => {
    const { d, ids } = await givenAnew(byId());
    await press(false);
    expect(await signIn(d.provider, "s-2")).toBe("in");
    expect(await signIn(d.provider, ids[1], { email: null })).toBe("rejected");
  });

  test("while that it went off is yet to be acted on, it does not sign in", async () => {
    const { ids, enters, says } = await givenAnew(byId());
    await press(false);
    await refusingOff(async () => {
      await expect(says({ active: false })).rejects.toThrow();
    });
    expect(await accessOf(db, w.member)).toBe("in");
    expect(await enters(ids[1])).toBe("rejected");
  });

  test("while an owner is yet to agree to what the provider says, it does not sign in", async () => {
    const d = await directory(db, key, admin, "google");
    const { list } = await goneAtGoogle.old(d);
    await list();
    expect(await press(false)).toBe("changed");
    await d.admin.disconnect({ providerId: d.providerId, audit: d.audit() });
    await d.connect("C-1");
    const second = await person(db, w.workspaceId, "member");
    await d.hears(
      google("1", [address], false, true),
      google("2", [address], true),
      google("3", [addressOf(second)], false),
    );
    expect(await accessOf(db, second)).toBe("in");
    expect(await signIn(d.provider, "2", { email: null })).toBe("rejected");
  });

  test("by its id it is nobody's that the list itself found to be theirs", async () => {
    const service = byId();
    const d = await directory(db, key, admin, "scim", service.issuer);
    const id = randomUUID();
    await d.add(account({ externalId: id, userName: address }));
    expect(await signIn(d.provider, ...service.as(id))).toBe("rejected");
  });

  test("while it is off, has another address or its provider is not followed, it does not sign in", async () => {
    const { d, ids, enters, says } = await givenAnew(byId());
    await press(false);
    await says({ addresses: [MOVED] });
    expect(await enters(ids[1])).toBe("rejected");
    await says({});
    await says({ active: false });
    expect(await enters(ids[1])).toBe("rejected");
    await says({});
    expect(await accessOf(db, w.member)).toBe("in");
    await d.admin.disconnect({ providerId: d.providerId, audit: d.audit() });
    expect(await enters(ids[1])).toBe("rejected");
  });

  test("it does not sign in as a member who is disabled, blocked or suspended", async () => {
    const { ids, enters } = await givenAnew(byId());
    await press(false);
    await press(true);
    expect(await enters(ids[1])).toBe("rejected");
    await press(false);
    await press(true, w.member, { scope: "account" });
    expect(await enters(ids[1])).toBe("rejected");
    await press(false, w.member, { scope: "account" });
    await db
      .update(memberships)
      .set({ blockedAt: sql`now()`, blockedVia: "slack" })
      .where(eq(memberships.userId, w.userId));
    expect(await enters(ids[1])).toBe("rejected");
  });

  test("whether it may not be able to sign in is known ahead, where its id cannot be compared", async () => {
    const seen = async () => {
      const { items } = await createPostgresInviteStore(db).listMembers(
        w.workspaceId,
        { limit: 50 },
      );
      const row = items.find(({ userId }) => userId === w.userId);
      return [row?.newCompanyAccount, row?.unsureAtProvider];
    };
    const { d, says } = await givenAnew(byItsOwn());
    const vouches = (requireVerifiedEmail: boolean) =>
      db
        .update(loginProviders)
        .set({ requireVerifiedEmail })
        .where(eq(loginProviders.id, d.providerId));
    await vouches(false);
    expect(await seen()).toEqual([true, null]);
    await says({ externalId: "kim" });
    expect(await seen()).toEqual([true, "Hanbit SSO"]);
    await says({ externalId: null });
    expect(await seen()).toEqual([true, "Hanbit SSO"]);
    await vouches(true);
    expect(await seen()).toEqual([true, null]);
    await press(false);
    expect(await seen()).toEqual([false, null]);
  });

  test("once the one before signed in, one whose id cannot be compared takes its place no more", async () => {
    const { d, enters, ids, says } = await givenAnew(byItsOwn());
    await says({ externalId: "kim" });
    await press(false);
    expect(await enters(ids[0])).toBe("in");
    const asKim = { ownsEmail: false, accountId: "kim" };
    expect(await signIn(d.provider, "kim", asKim)).toBe("rejected");
  });
});

describe("the role a member comes back to", () => {
  const roleOf = async () => (await membershipOf(db, w.member)).role;
  const setRole = (role: string) =>
    db
      .update(memberships)
      .set({ role })
      .where(eq(memberships.userId, w.userId));
  /** Everything of the membership but when it was changed. */
  const standing = async () => {
    const { disabledAt, role, ...row } = await membershipOf(db, w.member);
    return [disabledAt, role, row.blockedAt, row.endedByProviderId];
  };

  test.each(["owner", "member"])(
    "an %s with a new company account is a member, as whom the company turns on again",
    async (role) => {
      await setRole(role);
      await givenAnew(byId());
      expect(await press(false)).toBe("changed");
      expect(await receiptsOf("enable_member")).toMatchObject([
        { role: "member", previous_role: role },
      ]);
      const byAnOwner = await standing();
      expect(byAnOwner).toEqual([null, "member", null, null]);

      const other = await directory(db, key, admin, "scim");
      await setRole(role);
      const at = await other.add(account({ userName: address }));
      await place(other, at, { active: false });
      await place(other, at, {});
      expect(await standing()).toEqual(byAnOwner);
    },
  );

  test("with no new company account it is the one they had", async () => {
    await press(true);
    expect(await press(false)).toBe("changed");
    expect(await roleOf()).toBe("owner");
    const [receipt] = await receiptsOf("enable_member");
    expect(receipt).not.toHaveProperty("role");
  });

  test("a suspension lifted with a new company account does the same", async () => {
    const d = await directory(db, key, admin, "scim");
    const at = await d.add(account({ externalId: "e-1", userName: address }));
    await press(true, w.member, { scope: "account" });
    await place(d, at, { externalId: "e-2" });
    const lift = { scope: "account" } as const;
    expect(await press(false, w.member, lift)).toBe("changed");
    expect(await roleOf()).toBe("member");
  });

  test("nobody is turned on where a new account came or went since the owner was told", async () => {
    const { says } = await givenAnew(byId());
    const told = (newCompanyAccount: boolean) =>
      press(false, w.member, { newCompanyAccount });
    expect(await told(false)).toBe("company_account_changed");
    expect(await accessOf(db, w.member)).toBe(OFF);
    expect(await receiptsOf("enable_member")).toEqual([]);
    expect(await told(true)).toBe("changed");
    await press(true);
    await says({});
    expect(await told(true)).toBe("company_account_changed");
    expect(await told(false)).toBe("changed");
  });

  test("a role given after that stays as their new account signs in", async () => {
    const { ids, enters } = await givenAnew(byId());
    await press(false);
    await setRole("owner");
    expect(await enters(ids[1])).toBe("in");
    expect(await roleOf()).toBe("owner");
  });
});

describe("the primary owner and a new company account", () => {
  const handOver = async () => {
    const [from] = await db
      .select({ passwordHash: users.passwordHash })
      .from(users)
      .where(eq(users.id, idOf(admin)));
    if (!from?.passwordHash) throw new Error("no password");
    return (
      await transferPrimaryOwner(db, {
        workspaceId: w.workspaceId,
        fromUserId: idOf(admin),
        toUserId: w.userId,
        proof: { kind: "password", passwordHash: from.passwordHash },
        requestId: randomUUID(),
      })
    ).outcome;
  };
  const backAsOwner = async (service = byId()) => {
    const given = await givenAnew(service);
    expect(await press(false)).toBe("changed");
    await ownerAgain();
    return given;
  };
  const ownerAgain = async () => {
    await db
      .update(memberships)
      .set({ role: "owner" })
      .where(eq(memberships.userId, w.userId));
  };

  test("whoever came back so is given the role only once their new account signed in", async () => {
    const { ids, enters } = await backAsOwner();
    expect(await handOver()).toBe("new_account_unused");
    expect(await enters(ids[0])).toBe("in");
    expect(await handOver()).toBe("new_account_unused");
    expect(await enters(ids[1])).toBe("in");
    expect(await handOver()).toBe("transferred");
  });

  test("or once who signs in as before shows to have the new account's id", async () => {
    const service = byItsOwn();
    const { d, ids } = await backAsOwner(service);
    const [before] = service.as(ids[0]);
    const same = { ownsEmail: false, accountId: ids[1] };
    expect(await signIn(d.provider, before, same)).toBe("in");
    expect(await handOver()).toBe("transferred");
  });

  test("or to have the id that was given to it later", async () => {
    const d = await directory(db, key, admin, "scim");
    await signsInAs(w.member, d.provider.issuer, "s-1");
    const before = await d.add(account({ userName: address }));
    await d.store.removePerson(d.providerId, before);
    const now = await d.add(account({ userName: address }));
    expect(await press(false)).toBe("changed");
    await ownerAgain();
    await place(d, now, { externalId: "s-1" });
    expect(await handOver()).toBe("new_account_unused");
    expect(await signIn(d.provider, "s-1", { email: null })).toBe("in");
    expect(await handOver()).toBe("transferred");
  });

  test("or once they connected it themselves", async () => {
    const { d, ids } = await backAsOwner();
    await db.delete(loginMethods).where(eq(loginMethods.kind, "oidc"));
    const sessionId = randomUUID();
    await db.insert(webSessions).values({
      id: sessionId,
      userId: w.userId,
      tokenHash: randomBytes(32),
      expiresAt: new Date(Date.now() + HOUR),
    });
    const linked = await createPostgresLoginMethodStore(db).link({
      provider: { id: d.providerId, configRevision: d.provider.configRevision },
      issuer: d.provider.issuer,
      subject: ids[1],
      vouchedEmail: null,
      userId: w.userId,
      sessionId,
      proof: { kind: "password_entered" },
      workspaceId: w.workspaceId,
      newLoginMethodId: randomUUID(),
      requestId: randomUUID(),
    });
    expect(linked.outcome).toBe("linked");
    expect(await handOver()).toBe("transferred");
  });

  test("named by the server's operator before that, they are not signed in as by it, by its id or their address", async () => {
    const { d, ids, enters } = await backAsOwner();
    await makePrimary(db, w.member);
    expect(await enters(ids[1])).toBe("rejected");
    expect(await signIn(d.provider, ids[1])).toBe("address_held");
    expect(await enters(ids[0])).toBe("in");
  });

  test("nobody who is off is the primary owner: not turned off by a person or the company, nor given the role", async () => {
    await press(true);
    expect(await handOver()).toBe("not_live_admin");
    await press(false);
    const d = await directory(db, key, admin, "scim");
    const at = await d.add(account({ userName: address }));
    await makePrimary(db, w.member);
    await d.says(at, false);
    expect(await accessOf(db, w.member)).toBe("blocked:login_provider");
    for (const scope of ["membership", "account"] as const) {
      expect(await press(true, w.member, { scope })).toBe("primary_owner");
    }
  });
});

describe("an account that is on again", () => {
  const renamed = { externalId: "e-1", userName: MOVED, addresses: [MOVED] };
  const wentOff = async () => {
    await noticesOn();
    const d = await directory(db, key, admin, "scim");
    const at = await d.add(account({ externalId: "e-1", userName: address }));
    expect(await signIn(d.provider, "s-1")).toBe("in");
    await place(d, at, { externalId: "e-1", active: false });
    expect(await accessOf(db, w.member)).toBe(OFF);
    return { d, at };
  };

  test.each([
    ["renamed while off", true],
    ["renamed as it is on", false],
  ])(
    "%s: the member stays off and the owners are told once",
    async (_how, apart) => {
      const { d, at } = await wentOff();
      if (apart) await place(d, at, { ...renamed, active: false });
      for (const active of [true, true, false, true]) {
        await place(d, at, { ...renamed, active });
        expect(await accessOf(db, w.member)).toBe(OFF);
      }
      expect(await signIn(d.provider, "s-1", { email: MOVED })).toBe(
        "rejected",
      );
      expect(await toldAs("renamed")).toEqual([address]);
      expect(await heldTold()).toEqual([address]);
    },
  );

  test.each([
    ["it went off", true],
    ["none was said to be off", false],
  ])(
    "deleted after %s and made anew under its id, with another address, it is renamed too",
    async (_how, off) => {
      await noticesOn();
      const d = await directory(db, key, admin, "scim");
      await signsInAs(w.member, d.provider.issuer, "e-1");
      const at = await d.add(account({ externalId: "e-1", userName: address }));
      if (off) await place(d, at, { externalId: "e-1", active: false });
      await d.store.removePerson(d.providerId, at);
      await d.add(account(renamed));
      expect(await accessOf(db, w.member)).toBe(OFF);
      expect(await toldAs("renamed")).toEqual([address]);
    },
  );

  test("the owners are told also after they were of another account with the address", async () => {
    await noticesOn();
    const d = await directory(db, key, admin, "scim");
    const at = await d.add(account({ externalId: "e-1", userName: address }));
    await d.add(
      account({ externalId: "e-9", userName: "second", addresses: [address] }),
    );
    expect(await toldAs("held")).toEqual([address]);
    await place(d, at, { externalId: "e-1", active: false });
    await place(d, at, renamed);
    expect(await toldAs("renamed")).toEqual([address]);
  });

  test("an owner who says it is them turns them on as they were, and later its word counts as before", async () => {
    const { d, at } = await wentOff();
    await place(d, at, renamed);
    expect(await press(false)).toBe("changed");
    expect((await membershipOf(db, w.member)).role).toBe("owner");
    expect(await signIn(d.provider, "s-1", { email: MOVED })).toBe("in");
    await place(d, at, { ...renamed, active: false });
    expect(await accessOf(db, w.member)).toBe(OFF);
    await place(d, at, renamed);
    expect(await accessOf(db, w.member)).toBe("in");
  });

  test("with the address it went off with, in whatever order and case, they are back", async () => {
    const d = await directory(db, key, admin, "scim");
    const two = [address, "kim@example.invalid"];
    const at = await d.add(account({ userName: address, addresses: two }));
    await place(d, at, { addresses: two, active: false });
    await place(d, at, { addresses: [...two].reverse() });
    expect(await accessOf(db, w.member)).toBe("in");
  });

  const TWO = ["b@example.invalid", "c@example.invalid"] as const;
  test.each([
    ["one more", [], [TWO[0]]],
    ["one less", [TWO[0]], []],
    ["another beside it", [TWO[0]], [TWO[1]]],
  ])(
    "with %s than it went off with, the member stays off",
    async (_how, before, after) => {
      const at = [
        [address, ...before],
        [address, ...after],
      ] as const;
      const listing = await directory(db, key, admin, "scim");
      const id = await listing.add(
        account({ userName: address, addresses: [...at[0]] }),
      );
      await place(listing, id, { addresses: [...at[0]], active: false });
      await place(listing, id, { addresses: [...at[1]] });
      expect(await accessOf(db, w.member)).toBe(OFF);
      await press(false);
      const d = await directory(db, key, admin, "google");
      for (const [i, on] of [
        [0, true],
        [0, false],
        [1, true],
      ] as const) {
        await d.hears(google("1", [...at[i]], on));
      }
      expect(await accessOf(db, w.member)).toBe(OFF);
    },
  );

  test("at Google too, the member stays off", async () => {
    await noticesOn();
    const d = await directory(db, key, admin, "google");
    await d.hears(google("1", [address], true));
    await d.hears(google("1", [address], false));
    await d.hears(google("1", [MOVED], true));
    expect(await accessOf(db, w.member)).toBe(OFF);
    expect(await toldAs("renamed")).toEqual([address]);
    await d.hears(google("1", [address], true));
    expect(await accessOf(db, w.member)).toBe(OFF);
  });

  test("while another provider has theirs off, that one is what they wait for", async () => {
    const { d, at } = await wentOff();
    const other = await directory(db, key, admin, "scim");
    const there = await other.add(account({ userName: address }));
    await other.says(there, false);
    await place(d, at, renamed);
    expect(await toldAs("renamed")).toEqual([]);
    await other.says(there, true);
    expect(await accessOf(db, w.member)).toBe(OFF);
    expect(await toldAs("renamed")).toEqual([address]);
  });

  test("whoever is only blocked stays so, and is let in as the owner they are", async () => {
    await makePrimary(db, w.member);
    await noticesOn();
    const d = await directory(db, key, w.member, "scim");
    const at = await d.add(account({ externalId: "e-1", userName: address }));
    await place(d, at, { externalId: "e-1", active: false });
    await place(d, at, renamed);
    expect(await accessOf(db, w.member)).toBe("blocked:login_provider");
    expect(await toldAs("renamed")).toEqual([address]);
    const freed = await createPostgresMemberStore(db).unblock({
      decision: allowFor(acting(admin)),
      actor: acting(admin),
      userId: w.userId,
      receiptId: randomUUID(),
    });
    expect(freed.outcome).toBe("changed");
    expect(await accessOf(db, w.member)).toBe("in");
    expect((await membershipOf(db, w.member)).role).toBe("owner");
  });
});

describe("what the owners are told to do", () => {
  test("the same account signing in by another id is told as that, and as a new account once it is one", async () => {
    await noticesOn();
    const d = await directory(db, key, admin, "scim");
    await d.add(account({ externalId: "e-1", userName: address }));
    expect(await signIn(d.provider, "s-1")).toBe("in");
    const tries = async () => {
      expect(await signIn(d.provider, "s-2")).toBe("address_held");
      await d.store.addressHeld({ issuer: d.provider.issuer, address });
    };
    await tries();
    await tries();
    expect(await toldAs("sign_in_changed")).toEqual([address]);
    expect(await toldAs("held")).toEqual([]);
    await d.add(
      account({ externalId: "e-2", userName: "second", addresses: [address] }),
    );
    await tries();
    expect(await toldAs("sign_in_changed")).toEqual([address]);
    expect(await toldAs("held")).toEqual([address]);
  });

  test("the primary owner, whom nobody can turn off and on, is told of as such", async () => {
    await noticesOn();
    const d = await directory(db, key, admin, "scim");
    const theirs = addressOf(admin);
    const at = await d.add(account({ externalId: "a-1", userName: theirs }));
    await signsInAs(admin, d.provider.issuer, "s-1");
    const said = (active: boolean) =>
      d.store.changePerson(d.providerId, at, () =>
        account({ externalId: "a-2", userName: theirs, active }),
      );
    await said(true);
    expect(await toldAs("primary_owner")).toEqual([theirs]);
    await said(false);
    expect(await accessOf(db, admin)).toBe("in");
    expect(new Set(await heldTold())).toEqual(new Set([theirs]));
    for (const as of ["unlinked", "held_off"] as const) {
      expect(await toldAs(as)).toEqual([]);
    }
  });

  test("a notice no owner could be reached with does not count as told", async () => {
    await noticesOn();
    const links = await db.delete(linkedAccounts).returning();
    const d = await directory(db, key, admin, "scim");
    await d.add(account({ externalId: "e-1", userName: address }));
    expect(await signIn(d.provider, "s-1")).toBe("in");
    const tries = () =>
      d.store.addressHeld({ issuer: d.provider.issuer, address });
    await tries();
    expect(await db.$count(slackMemberNotices)).toBe(0);
    await db.insert(linkedAccounts).values(links);
    await tries();
    await tries();
    expect(await heldTold()).toEqual([address]);
  });
});

describe("the owners are told of a held address", () => {
  /** Sends everything that waits, as the server does; the addresses told. */
  async function send(status: "sent" | "failed") {
    const store = createPostgresMemberNoticeStore(db);
    await db
      .update(slackMemberNotices)
      .set({ nextAttemptAt: sql`now() - interval '1 second'` })
      .where(eq(slackMemberNotices.status, "pending"));
    const told: string[] = [];
    for (;;) {
      const claim = await store.claim();
      if (claim === null) return told;
      told.push(...(claim as unknown as { facts: Facts }).facts.held);
      await store.settle(
        claim,
        status === "sent"
          ? { status, slackTs: "1.1" }
          : { status, errorCode: "channel_not_found" },
      );
    }
  }

  test.each(["sent", "failed"] as const)(
    "once, also after the message was %s, by any server",
    async (status) => {
      await noticesOn();
      const d = await directory(db, key, admin, "scim");
      await (await deleted.old(d)).list();
      expect(await send(status)).toEqual([address]);
      // Another server, or this one started again, keeps nothing of its own.
      const { store } = d;
      for (let tries = 0; tries < 3; tries += 1) {
        await store.addressHeld({ issuer: d.provider.issuer, address });
        expect(await send(status)).toEqual([]);
      }
    },
  );

  test("once in a message that was waiting before they were turned off, whichever way the new account is tried", async () => {
    await noticesOn();
    const d = await directory(db, key, admin, "scim");
    const other = await person(db, w.workspaceId, "member");
    const first = await d.add(account({ userName: addressOf(other) }));
    await d.store.removePerson(d.providerId, first);
    await deleted.old(d);
    const elsewhere = await unfollowed();
    for (const { issuer } of [d.provider, elsewhere, d.provider]) {
      await d.store.addressHeld({ issuer, address });
    }
    expect(await waiting()).toHaveLength(1);
    expect(await heldTold()).toEqual([address]);
  });

  test("anew once the member was back by the company's word, or there was no Slack app to tell them by", async () => {
    const d = await directory(db, key, admin, "scim");
    const tries = () =>
      d.store.addressHeld({ issuer: d.provider.issuer, address });
    const at = await d.add(account({ externalId: "e-1", userName: address }));
    await d.says(at, false);
    await tries();
    await noticesOn();
    await tries();
    expect(await heldTold()).toEqual([address]);
    await d.says(at, true);
    await d.says(at, false);
    await tries();
    await tries();
    expect(await heldTold()).toEqual([address, address]);
  });
});

describe("connected to another company's Google", () => {
  test.each([
    ["at once", false],
    ["after it was not followed for a while", true],
  ])(
    "%s, whom that one has off is asked about, and whoever has a password only signs in",
    async (_how, unfollow) => {
      const d = await directory(db, key, admin, "google");
      const [other, gone] = [
        await person(db, w.workspaceId, "member"),
        await person(db, w.workspaceId, "member"),
      ];
      const theirs = (id: string, who: Caller, active = true) =>
        google(id, [addressOf(who)], active);
      await d.hears(
        theirs("1", w.member),
        theirs("2", other),
        theirs("3", gone),
      );
      await d.hears(theirs("3", gone, false));
      if (unfollow) {
        await d.admin.disconnect({
          providerId: d.providerId,
          audit: d.audit(),
        });
      }
      await d.connect("C-2");
      const kept = await db.select().from(loginDirectoryPeople);
      expect(kept.map(({ externalId }) => externalId)).toEqual(["3"]);
      await d.hears(
        theirs("11", w.member),
        theirs("12", other, false),
        theirs("13", gone),
      );
      const found = await d.admin.find(d.providerId);
      expect(found?.directory?.toConfirm).toMatchObject([
        { userId: idOf(other) },
      ]);
      expect(await accessOf(db, other)).toBe("in");
      expect(await accessOf(db, gone)).toBe(OFF);
      expect(await signIn(d.provider, "11")).toBe("in");
    },
  );

  test("connected again to the same company, the accounts are whose they were", async () => {
    const d = await directory(db, key, admin, "google");
    await d.hears(google("1", [address], true));
    await d.admin.disconnect({ providerId: d.providerId, audit: d.audit() });
    await d.connect("C-1");
    await d.hears(google("1", [MOVED], true));
    await d.hears(google("1", [MOVED], false));
    expect(await accessOf(db, w.member)).toBe(OFF);
  });

  test("an account that both companies had is the later one's from then on", async () => {
    const d = await directory(db, key, admin, "google");
    await d.hears(google("1", [address], true));
    await d.hears(google("1", [address], false));
    await d.connect("C-2");
    await d.hears(google("1", [address], true));
    expect(await accessOf(db, w.member)).toBe("in");
    await d.admin.disconnect({ providerId: d.providerId, audit: d.audit() });
    await d.connect("C-2");
    await d.hears(google("1", [MOVED], true));
    await d.hears(google("1", [MOVED], false));
    expect(await accessOf(db, w.member)).toBe(OFF);
  });

  test("a check of the company before that fails late says nothing of this one", async () => {
    const d = await directory(db, key, admin, "google");
    await d.connect("C-2");
    await d.store.checkFailed(d.providerId, "C-1", "refused");
    expect((await d.admin.find(d.providerId))?.directory?.broken).toBeNull();
  });

  test("an account that is off and not looked at keeps the first check from counting unasked", async () => {
    const d = await directory(db, key, admin, "google");
    await db.execute(sql`
      CREATE FUNCTION refuse_link() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.user_id IS NOT NULL THEN RAISE EXCEPTION 'cut off midway'; END IF;
        RETURN NEW;
      END $$`);
    await db.execute(sql`
      CREATE TRIGGER refuse_link BEFORE UPDATE ON login_directory_people
      FOR EACH ROW EXECUTE FUNCTION refuse_link()`);
    await expect(d.hears(google("1", [address], false))).rejects.toThrow();
    await expect(d.store.actOnNews()).rejects.toThrow();
    await db.execute(sql`DROP TRIGGER refuse_link ON login_directory_people`);
    await d.store.actOnNews();
    expect(await accessOf(db, w.member)).toBe("in");
    expect(
      (await d.admin.find(d.providerId))?.directory?.toConfirm,
    ).toHaveLength(1);
  });
});

describe("a company that changes the ids of all its accounts", () => {
  /** Two members with an account: one signed in before, one never did. */
  async function company() {
    await noticesOn();
    const d = await directory(db, key, admin, "scim");
    const second = await person(db, w.workspaceId, "member");
    await signsInAs(second, d.provider.issuer, "s-second");
    const ids = [
      await d.add(account({ externalId: "a-1", userName: address })),
      await d.add(account({ externalId: "a-2", userName: addressOf(second) })),
    ] as const;
    return { d, second, ids };
  }

  test("keeps everybody in and signing in who did before; the rest are for an owner, told in one message", async () => {
    const { d, second, ids } = await company();
    await place(d, ids[0], { externalId: "b-1" });
    await place(d, ids[1], {
      externalId: "b-2",
      userName: addressOf(second),
      addresses: [addressOf(second)],
    });
    expect(await accessOf(db, w.member)).toBe("in");
    expect(await accessOf(db, second)).toBe("in");
    expect(await signIn(d.provider, "s-second")).toBe("in as another");
    expect(await signIn(d.provider, "s-first")).toBe("address_held");
    expect(await waiting()).toHaveLength(1);
    expect(await heldTold()).toEqual([address, addressOf(second)]);
    // None of them is a member's until then.
    await d.says(ids[1], false);
    expect(await accessOf(db, second)).toBe("in");
  });

  test("with the provider deleted and registered anew in between, nobody is told or kept out, and its word counts", async () => {
    const { d, second } = await company();
    const providers = createPostgresLoginProviderAdminStore(db, key);
    // Another way in is left while it is off.
    await unfollowed();
    expect(
      (await providers.disable({ id: d.providerId, audit: d.audit() })).outcome,
    ).toBe("disabled");
    expect(
      (await providers.delete({ id: d.providerId, audit: d.audit() })).outcome,
    ).toBe("deleted");
    const anew = await directory(db, key, admin, "scim", d.provider.issuer);
    const ids = [
      await anew.add(account({ externalId: "b-1", userName: address })),
      await anew.add(
        account({ externalId: "b-2", userName: addressOf(second) }),
      ),
    ] as const;
    expect(await waiting()).toEqual([]);
    expect(await signIn(anew.provider, "s-first")).toBe("in");
    expect(await signIn(anew.provider, "s-second")).toBe("in as another");
    for (const id of ids) await anew.says(id, false);
    expect(await accessOf(db, w.member)).toBe(OFF);
    expect(await accessOf(db, second)).toBe(OFF);
  });
});
