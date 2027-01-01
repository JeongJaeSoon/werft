// Whose account here a company account is once an address, or an account's
// place in the list, goes to another one: by the list, by a sign-in at any
// provider, and after an owner said that it is the same person.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { WayBackIn } from "@werft-ai/contracts";
import {
  type Caller,
  type DirectoryAccount,
  SecretKey,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, isNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  consumePasswordReset,
  createWebSession,
  issueOperatorPasswordReset,
  signInWithExternalIdentity,
} from "./access-control/identity.ts";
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
  heldAddressNotices,
  linkedAccounts,
  loginDirectoryPeople,
  loginMethods,
  loginProviders,
  loginSettings,
  memberships,
  receipts,
  slackApps,
  slackMemberNotices,
  systemNotices,
  users,
  webSessions,
  workspaces,
} from "./schema.ts";
import { deletedBy } from "./soft-delete.ts";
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
  over: { scope?: "membership" | "account" } = {},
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
const signsInAs = (
  who: Caller,
  issuer: string,
  subject: string,
  accountId: string | null = null,
) =>
  db.insert(loginMethods).values({
    id: randomUUID(),
    userId: idOf(who),
    kind: "oidc",
    issuer,
    subject,
    accountId,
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
  "unnumbered",
  "sign_in_changed",
] as const;
type Facts = Record<(typeof APART)[number] | "held_off" | "stuck", string[]> & {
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
/** Whose each of them is, in the console's list. */
const heldListed = async () =>
  (
    await db
      .select({ facts: systemNotices.facts })
      .from(systemNotices)
      .where(
        and(
          eq(systemNotices.userId, idOf(admin)),
          eq(systemNotices.kind, "company_accounts_off"),
        ),
      )
  ).flatMap(({ facts }) => APART.flatMap((as) => facts[as]));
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
      expect(await invited()).toBe("created");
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
    await d.add(account({ externalId: "e-1", userName: address }));
    await unfollows(d);
    expect(await signIn(d.provider, "s-2")).toBe("in");
    expect(await signIn(other, "o-2")).toBe("in");
  });

  test("the address of a member whose account has another one stays theirs once the provider is followed no more", async () => {
    const d = await directory(db, key, admin, "scim");
    const other = await unfollowed();
    await (await moved.old(d)).list();
    await unfollows(d);
    expect(await signIn(d.provider, "s-2")).toBe("address_held");
    expect(await signIn(other, "o-2")).toBe("address_held");
  });
});

describe("the same account", () => {
  const GUID = randomUUID();
  test.each([
    ["any service", undefined, "e-1"],
    ["Entra ID", "entra", GUID],
  ])(
    "off and on again under one id at %s, they are back by themselves",
    async (_at, entra, id) => {
      const { issuer } = entra ? byItsOwn() : byId();
      const d = await directory(db, key, admin, "scim", issuer);
      const at = await d.add(account({ externalId: id, userName: address }));
      expect(await signIn(d.provider, "s-1")).toBe("in");
      await place(d, at, { externalId: id, active: false });
      expect(await accessOf(db, w.member)).toBe(OFF);
      await place(d, at, { externalId: id });
      expect(await accessOf(db, w.member)).toBe("in");
      expect(await signIn(d.provider, "s-1")).toBe("in");
    },
  );

  // As it is listed, as it goes off, and what follows.
  const LEFT_OFF: [
    string,
    (string | null)[],
    Partial<DirectoryAccount>[],
    boolean?,
  ][] = [
    ["with no id", [null, null], [{}]],
    [
      "with an id only as it is on again",
      ["e-1", null],
      [{ externalId: "e-1" }],
    ],
    ["with an id only as it went off", ["e-1", "e-1"], [{}]],
    [
      "with an id only as it went off, and said later",
      ["e-1", "e-1"],
      [{}, { externalId: "e-1" }],
    ],
    [
      "given its first id while it was off",
      [null, null],
      [{ externalId: "e-1" }],
    ],
    [
      "at Entra ID with a name for an id",
      ["kim", "kim"],
      [{ externalId: "kim" }],
      true,
    ],
    [
      "at Entra ID with an id only as it went off",
      [GUID, GUID],
      [{ externalId: "kim" }],
      true,
    ],
  ];
  test.each(LEFT_OFF)(
    "off and on again %s, they stay off until an owner turns them on, and the owners are told why once",
    async (_how, [listed = null, off = null], then, entra = false) => {
      await noticesOn();
      const { issuer } = entra ? byItsOwn() : byId();
      const d = await directory(db, key, admin, "scim", issuer);
      const at = await d.add(
        account({ externalId: listed, userName: address }),
      );
      await place(d, at, { externalId: off, active: false });
      for (const said of then) await place(d, at, said);
      const last = then.at(-1) ?? {};
      // Said again, off and on once more: nothing of it is news.
      await place(d, at, last);
      await place(d, at, { ...last, active: false });
      await place(d, at, last);
      expect(await accessOf(db, w.member)).toBe(OFF);
      expect(await toldAs("unnumbered")).toEqual([address]);
      expect(await heldTold()).toEqual([address]);
      expect(await press(false)).toBe("changed");
      await place(d, at, { ...last, active: false });
      // An id it had none before is not known to be the same account's.
      const givenOne = listed === null && last.externalId !== undefined;
      expect(await accessOf(db, w.member)).toBe(givenOne ? "in" : OFF);
    },
  );

  test("an owner who is only blocked stays so too, where it is on again with no id", async () => {
    await makePrimary(db, w.member);
    await noticesOn();
    const d = await directory(db, key, w.member, "scim");
    const at = await d.add(account({ userName: address }));
    await place(d, at, { active: false });
    await place(d, at, {});
    expect(await accessOf(db, w.member)).toBe("blocked:login_provider");
    expect(await toldAs("unnumbered")).toEqual([address]);
  });

  test("at Entra ID a name that changes is not another account's id", async () => {
    await noticesOn();
    const d = await directory(db, key, admin, "scim", byItsOwn().issuer);
    const at = await d.add(account({ externalId: "kim", userName: address }));
    await place(d, at, { externalId: "kim.lee" });
    expect(await heldTold()).toEqual([]);
    // Nor is the id that takes the name's place, while they are in.
    const id = randomUUID();
    await place(d, at, { externalId: id });
    expect(await heldTold()).toEqual([]);
    await place(d, at, { externalId: id, active: false });
    expect(await accessOf(db, w.member)).toBe(OFF);
  });

  test("deleted and made anew with no id, they stay off and the owners are told that it has none", async () => {
    await noticesOn();
    const d = await directory(db, key, admin, "scim");
    const at = await d.add(account({ userName: address }));
    await d.store.removePerson(d.providerId, at);
    await d.add(account({ userName: address }));
    expect(await accessOf(db, w.member)).toBe(OFF);
    expect(await toldAs("unnumbered")).toEqual([address]);
  });

  test("the same while that it was deleted is yet to be acted on: they are in, and the owners are told of another account", async () => {
    await noticesOn();
    const d = await directory(db, key, admin, "scim");
    const at = await d.add(account({ userName: address }));
    await refusingOff(async () => {
      const removed = d.store.removePerson(d.providerId, at);
      await expect(removed).rejects.toThrow();
      await d.add(account({ userName: address }));
    });
    expect(await toldAs("held")).toEqual([address]);
    expect(await toldAs("unnumbered")).toEqual([]);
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

  test("its id left out while it is on and said again, or its place given back to it, is theirs", async () => {
    const d = await directory(db, key, admin, "scim");
    const at = await d.add(account({ externalId: "e-1", userName: address }));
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
  /** The member signed in as the account before; there is a new one by now. */
  async function turnedOn({ kind, old, subjects, access }: Scene) {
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
    "the one before signs in, and the new account by neither its id nor their address; no session of before is back. Theirs was %s",
    async (_name, scene) => {
      const { provider } = await turnedOn(scene);
      expect(await liveSessions()).toBe(0);
      const listedAs = scene.kind === "google" ? "2" : "e-2";
      for (const subject of [scene.subjects[1], listedAs]) {
        expect(await signIn(provider, subject)).toBe("address_held");
        expect(await signIn(provider, subject, { email: null })).toBe(
          "rejected",
        );
      }
      expect(await signIn(provider, scene.subjects[0], { email: null })).toBe(
        "in",
      );
    },
  );

  test.each(settled)(
    "with no way in left at the provider, the new account is not let in by their address either, there or anywhere. Theirs was %s",
    async (_name, scene) => {
      const d = await turnedOn(scene);
      await db.delete(loginMethods).where(eq(loginMethods.kind, "oidc"));
      const other = await unfollowed();
      for (const provider of [d.provider, other]) {
        expect(await signIn(provider, scene.subjects[1])).toBe("address_held");
      }
      // Its word is of nobody here.
      if (scene.kind === "google") {
        await d.hears(google("2", [address], false));
      } else {
        const [now] = await db
          .select({ id: loginDirectoryPeople.id })
          .from(loginDirectoryPeople)
          .where(isNull(loginDirectoryPeople.deletedAt));
        await d.says(now?.id ?? "", false);
      }
      expect(await accessOf(db, w.member)).toBe("in");
    },
  );

  test("the account they had is theirs again once it is made anew under its id", async () => {
    const d = await turnedOn(deleted);
    const anew = { externalId: "e-1", userName: "third" };
    const at = await d.add(account({ ...anew, addresses: [address] }));
    expect(await signIn(d.provider, "s-2")).toBe("address_held");
    await d.store.changePerson(d.providerId, at, () =>
      account({ ...anew, addresses: [address], active: false }),
    );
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

  test("whoever signed in by another id, with the new account's beside it, still does", async () => {
    const by = byItsOwn();
    const d = await directory(db, key, admin, "scim", by.issuer);
    const [first, second] = [randomUUID(), randomUUID()];
    const at = await d.add(account({ externalId: first, userName: address }));
    const [subject, said] = by.as(second);
    const vouched = { ...said, ownsEmail: true };
    expect(await signIn(d.provider, subject, vouched)).toBe("in");
    await place(d, at, { externalId: first, active: false });
    const now = { externalId: second, userName: "second" };
    await d.add(account({ ...now, addresses: [address] }));
    expect(await press(false)).toBe("changed");
    expect(await ways()).toEqual([subject]);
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

/** The member signs in with the password they have. */
async function byPassword() {
  const [user] = await db
    .select({ passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.id, w.userId));
  const id = randomUUID();
  const made = await createWebSession(db, {
    id,
    userId: w.userId,
    verifiedPasswordHash: user?.passwordHash ?? "",
    tokenHash: randomBytes(32),
    ttlMs: HOUR,
    userAgent: null,
    maxLive: 5,
  });
  if (made === null) throw new Error("the password let nobody in");
  return id;
}
/** Connects an account from that session, as **My account** does. */
const connects = async (
  provider: Provider,
  sessionId: string,
  subject: string,
  accountId: string | null = null,
  vouchedEmail: string | null = null,
) =>
  (
    await createPostgresLoginMethodStore(db).link({
      provider: { id: provider.id, configRevision: provider.configRevision },
      issuer: provider.issuer,
      subject,
      accountId,
      vouchedEmail,
      userId: w.userId,
      sessionId,
      proof: { kind: "password_entered" },
      workspaceId: w.workspaceId,
      newLoginMethodId: randomUUID(),
      requestId: randomUUID(),
    })
  ).outcome;
const disconnects = async (sessionId: string, subject: string) => {
  const [method] = await db
    .select({ id: loginMethods.id })
    .from(loginMethods)
    .where(eq(loginMethods.subject, subject));
  return disconnectsId(sessionId, method?.id ?? "");
};
const disconnectsId = async (sessionId: string, loginMethodId: string) =>
  (
    await createPostgresLoginMethodStore(db).unlink({
      userId: w.userId,
      sessionId,
      maxAgeMs: HOUR,
      loginMethodId,
      workspaceId: w.workspaceId,
      receiptId: randomUUID(),
      requestId: randomUUID(),
    })
  ).outcome;
const rowOf = async (who: Caller = w.member) => {
  const { items } = await createPostgresInviteStore(db).listMembers(
    w.workspaceId,
    { limit: 50 },
  );
  return items.find(({ userId }) => userId === idOf(who));
};

const unfollows = (d: Followed) =>
  d.admin.disconnect({ providerId: d.providerId, audit: d.audit() });
const follows = (d: Followed) =>
  d.admin.setScimToken({
    providerId: d.providerId,
    tokenHash: randomBytes(32),
    audit: d.audit(),
  });

describe("the new account of a member, at a service that vouches for no address", () => {
  test.each(
    SERVICES.flatMap(([how, service]) =>
      [true, false].map((deletes) => [how, deletes, service] as const),
    ),
  )(
    "does not sign in %s once an owner turned the member on, and the one before does (deleted there: %s)",
    async (_how, deletes, service) => {
      const at = service();
      const { ids, enters } = await givenAnew(at, deletes);
      const [before, anew] = ids;
      expect(await enters(anew)).toBe("rejected");
      expect(await press(false)).toBe("changed");
      expect(await enters(anew)).toBe("rejected");
      expect(await enters(before)).toBe("in");
      expect(await enters(anew)).toBe("rejected");
      expect(await ways()).toEqual([at.as(before)[0]]);
      expect(await receiptsOf("link_login_method")).toEqual([]);
    },
  );

  test.each(
    SERVICES.flatMap(([how, service]) =>
      [true, false].flatMap((deletes) =>
        [true, false].map((prior) => [how, deletes, prior, service] as const),
      ),
    ),
  )(
    "the member turned on signs in with their password and connects it themselves: it signs in %s, and is theirs from then on (the one before deleted: %s; signed in with: %s)",
    async (_how, deletes, prior, service) => {
      const at = service();
      const { d, ids, enters, says } = await givenAnew(at, deletes);
      if (!prior) {
        await db.delete(loginMethods).where(eq(loginMethods.kind, "oidc"));
      }
      expect(await press(false)).toBe("changed");
      expect((await rowOf())?.unlinkedFromProvider).toBe("Hanbit SSO");
      const session = await byPassword();
      const [subject, { accountId = null }] = at.as(ids[1]);
      if (prior) {
        expect(await connects(d.provider, session, subject, accountId)).toBe(
          "issuer_linked",
        );
        expect(await disconnects(session, at.as(ids[0])[0])).toBe("unlinked");
      }
      expect(await connects(d.provider, session, subject, accountId)).toBe(
        "linked",
      );
      expect(await enters(ids[1])).toBe("in");
      await d.store.actOnNews();
      expect((await rowOf())?.unlinkedFromProvider).toBeNull();
      await says({ active: false });
      expect(await accessOf(db, w.member)).toBe(OFF);
      await says({});
      expect(await accessOf(db, w.member)).toBe("in");
    },
  );

  const alone = async () => {};
  test.each<
    [string, () => string | null, boolean, (d: Followed) => Promise<unknown>]
  >([
    ["the address it is listed with", () => address, true, alone],
    ["another address", () => MOVED, false, alone],
    ["none", () => null, false, alone],
    [
      "one that two of its accounts have",
      () => address,
      false,
      (d) =>
        d.add(
          account({ externalId: "e-3", userName: "3", addresses: [address] }),
        ),
    ],
    [
      "that of an account another member signed in with",
      () => address,
      false,
      async (d) => {
        const second = await person(db, w.workspaceId, "member");
        await signsInAs(second, d.provider.issuer, "e-1");
        await db
          .update(loginMethods)
          .set(deletedBy(idOf(second)))
          .where(eq(loginMethods.userId, idOf(second)));
      },
    ],
  ])(
    "one the list has under another id than it signs in by, connected by them, is theirs only where the provider vouches for its address, which nobody else's is known to be: %s",
    async (_which, vouched, theirs, beside) => {
      const d = await directory(db, key, admin, "scim");
      await press(true);
      const at = await d.add(account({ externalId: "e-1", userName: address }));
      expect(await press(false)).toBe("changed");
      const says = (active: boolean) =>
        place(d, at, { externalId: "e-1", active });
      await says(false);
      expect(await accessOf(db, w.member)).toBe("in");
      await says(true);
      await beside(d);
      const session = await byPassword();
      expect(await connects(d.provider, session, "s-1", null, vouched())).toBe(
        "linked",
      );
      await d.store.actOnNews();
      expect((await rowOf())?.unlinkedFromProvider).toBe(
        theirs ? null : "Hanbit SSO",
      );
      await says(false);
      expect(await accessOf(db, w.member)).toBe(theirs ? OFF : "in");
    },
  );

  test("connected at one provider, it is theirs at that one only, and nobody else's is", async () => {
    const d = await directory(db, key, admin, "scim");
    const second = await person(db, w.workspaceId, "member");
    for (const who of [w.member, second]) {
      await press(true, who);
      const listed = { externalId: randomUUID(), userName: addressOf(who) };
      await d.add(account(listed));
      expect(await press(false, who)).toBe("changed");
    }
    const session = await byPassword();
    expect(await connects(await unfollowed(), session, "o-1")).toBe("linked");
    expect(await signIn(d.provider, "s-2")).toBe("address_held");
    expect(await connects(d.provider, session, "s-2")).toBe("linked");
    const asSecond = { email: addressOf(second) };
    expect(await signIn(d.provider, "x-2", asSecond)).toBe("address_held");
  });

  test("the one before, said to be off once more, is no account of theirs that is on", async () => {
    const { d, ids } = await givenAnew(byId(), false);
    expect(await press(false)).toBe("changed");
    const [old] = await db
      .select({ id: loginDirectoryPeople.id })
      .from(loginDirectoryPeople)
      .where(eq(loginDirectoryPeople.externalId, ids[0]));
    await unfollows(d);
    await follows(d);
    await place(d, old?.id ?? "", { externalId: ids[0], active: false });
    expect((await rowOf())?.unlinkedFromProvider).toBe("Hanbit SSO");
  });

  test("a test of the provider says ahead of the sign-in that they would be refused", async () => {
    const service = byItsOwn();
    const { ids } = await givenAnew(service);
    await db.delete(loginMethods).where(eq(loginMethods.kind, "oidc"));
    const [subject, { accountId = null }] = service.as(ids[1]);
    expect(await press(false)).toBe("changed");
    expect(
      await createPostgresLoginProviderAdminStore(db, key).previewEntry({
        issuer: service.issuer,
        subject,
        accountId,
        email: address,
      }),
    ).toBe("refused");
  });

  test("the one before, on again after they were turned on, is what the list has of them", async () => {
    const { d, ids } = await givenAnew(byId(), false);
    expect(await press(false)).toBe("changed");
    const [old] = await db
      .select({ id: loginDirectoryPeople.id })
      .from(loginDirectoryPeople)
      .where(eq(loginDirectoryPeople.externalId, ids[0]));
    const said = (active: boolean) =>
      place(d, old?.id ?? "", { externalId: ids[0], active });
    await said(true);
    expect((await rowOf())?.unlinkedFromProvider).toBeNull();
    await said(false);
    expect(await accessOf(db, w.member)).toBe(OFF);
  });

  test("by its id it is nobody's that the list itself found to be theirs", async () => {
    const service = byId();
    const d = await directory(db, key, admin, "scim", service.issuer);
    const id = randomUUID();
    await d.add(account({ externalId: id, userName: address }));
    expect(await signIn(d.provider, ...service.as(id))).toBe("rejected");
  });

  test("the member list says ahead that there is one that will not be linked, and of whoever is on that none is", async () => {
    const seen = async () => {
      const row = await rowOf();
      return [row?.newCompanyAccount, row?.unlinkedFromProvider];
    };
    const { says } = await givenAnew(byId());
    expect(await seen()).toEqual([true, null]);
    await says({ active: false });
    expect(await seen()).toEqual([false, null]);
    await says({});
    await press(false);
    expect(await seen()).toEqual([false, "Hanbit SSO"]);
  });

  type Says = (said: Partial<DirectoryAccount>) => Promise<unknown>;
  test.each<[string, (d: Followed, says: Says) => Promise<unknown>]>([
    ["followed no more", (d) => unfollows(d)],
    [
      "followed again",
      async (d, says) => {
        await unfollows(d);
        await follows(d);
        await says({});
      },
    ],
    [
      "turned off and on",
      async (d) => {
        await unfollowed();
        const providers = createPostgresLoginProviderAdminStore(db, key);
        await providers.disable({ id: d.providerId, audit: d.audit() });
        await db.update(loginProviders).set({ enabled: true });
      },
    ],
    [
      "the one that had it for a while under another address",
      async (_d, says) => {
        await says({ addresses: [MOVED] });
        await says({});
      },
    ],
  ])(
    "is let in by their address no more than before while its provider is %s",
    async (_what, then) => {
      const { d, ids, says } = await givenAnew(byId());
      await db.delete(loginMethods).where(eq(loginMethods.kind, "oidc"));
      expect(await press(false)).toBe("changed");
      await then(d, says);
      const [now] = await db
        .select({ configRevision: loginProviders.configRevision })
        .from(loginProviders)
        .where(eq(loginProviders.id, d.providerId));
      const provider = { ...d.provider, ...now };
      for (const subject of [ids[1], "s-2"]) {
        expect(await signIn(provider, subject)).toBe("address_held");
      }
      expect(await signIn(await unfollowed(), "o-1")).toBe("address_held");
      expect(await accessOf(db, w.member)).toBe("in");
    },
  );

  test("turned on while it was not followed, it is no more theirs than while it was", async () => {
    const { d, ids, says } = await givenAnew(byId());
    await db.delete(loginMethods).where(eq(loginMethods.kind, "oidc"));
    await unfollows(d);
    expect((await rowOf())?.newCompanyAccount).toBe(true);
    expect(await press(false)).toBe("changed");
    expect(await signIn(d.provider, ids[1])).toBe("address_held");
    await follows(d);
    expect((await rowOf())?.unlinkedFromProvider).toBe("Hanbit SSO");
    await says({ active: false });
    expect(await accessOf(db, w.member)).toBe("in");
  });
});

/** A session of the member's, signed in with the account `subject`. */
async function byProvider(subject: string) {
  const [method] = await db
    .select({ id: loginMethods.id })
    .from(loginMethods)
    .where(eq(loginMethods.subject, subject));
  const id = randomUUID();
  await db.insert(webSessions).values({
    id,
    userId: w.userId,
    loginMethodId: method?.id ?? "",
    tokenHash: randomBytes(32),
    expiresAt: new Date(Date.now() + HOUR),
  });
  return id;
}
const noPassword = () =>
  db.update(users).set({ passwordHash: null }).where(eq(users.id, w.userId));
/** Closed, with `who` the one who still signs in with a password. */
const closePasswords = (who: Caller = admin) =>
  db.update(loginSettings).set({
    passwordLogin: "emergency_only",
    emergencyLoginUserId: idOf(who),
  });
/** The member signs in with an account at one more provider too. */
async function elsewhere(over: { confirmed?: boolean } = {}) {
  const provider = await unfollowed();
  await signsInAs(w.member, provider.issuer, "o-1");
  await db
    .update(loginMethods)
    .set(over.confirmed === undefined ? { subject: "o-1" } : over)
    .where(eq(loginMethods.subject, "o-1"));
  return provider;
}
const turnsOff = (id: string) =>
  db
    .update(loginProviders)
    .set({ enabled: false })
    .where(eq(loginProviders.id, id));

describe("what a member with a new company account can do once they are on", () => {
  const wayIn = async (who: Caller = w.member) => (await rowOf(who))?.wayBackIn;
  const noLink = () =>
    db.delete(loginMethods).where(eq(loginMethods.kind, "oidc"));
  const AHEAD: [string, () => Promise<unknown>, WayBackIn][] = [
    ["a password", async () => {}, "connect"],
    ["no password", noPassword, "none"],
    ["a password while passwords are closed", closePasswords, "none"],
    [
      "another provider, with no password",
      async () => {
        await noPassword();
        await elsewhere();
      },
      "connect",
    ],
    [
      "another provider, while passwords are closed",
      async () => {
        await closePasswords();
        await elsewhere();
      },
      "connect",
    ],
    [
      "another provider that is off",
      async () => {
        await noPassword();
        await turnsOff((await elsewhere()).id);
      },
      "none",
    ],
    [
      "another provider that does not confirm them, beside the account before",
      async () => {
        await noPassword();
        await elsewhere({ confirmed: false });
      },
      "earlier",
    ],
    [
      "another provider that does not confirm them, alone",
      async () => {
        await noPassword();
        await noLink();
        await elsewhere({ confirmed: false });
      },
      "connect",
    ],
    [
      "nothing at all",
      async () => {
        await noPassword();
        await noLink();
      },
      "none",
    ],
  ];
  test.each(
    SERVICES.flatMap(([how, service]) =>
      AHEAD.map(([has, set, way]) => [has, how, way, set, service] as const),
    ),
  )(
    "the owner is told ahead by the member list, and a sign-in is refused alike whatever they have. They have %s, and sign in %s: %s",
    async (_has, _how, way, set, service) => {
      const at = service();
      const { d, ids, enters } = await givenAnew(at);
      const [before, { accountId = null }] = at.as(ids[0]);
      await db
        .update(loginMethods)
        .set({ accountId })
        .where(eq(loginMethods.subject, before));
      await set();
      expect(await wayIn()).toBe(way);
      expect(await press(false)).toBe("changed");
      expect(await enters(ids[1])).toBe("rejected");
      expect(await signIn(d.provider, ids[1])).toBe("address_held");
      expect(await signIn(await unfollowed(), "n-1")).toBe("address_held");
      // So nothing lets them in but a password.
      if (way === "none") await expect(byPassword()).rejects.toThrow();
    },
  );

  test("where the list has another id than a sign-in says, the account before may still let them in, and that is said", async () => {
    const service = { ...byId(), as: (id: string) => byId().as(`own-${id}`) };
    await givenAnew(service);
    expect(await wayIn()).toBe("connect");
    await noPassword();
    expect(await wayIn()).toBe("earlier");
  });

  test("an account at another provider that is lost there too is no way to connect it", async () => {
    await noPassword();
    const other = await directory(db, key, admin, "scim");
    const at = await other.add(
      account({ externalId: "x-1", userName: address }),
    );
    await signsInAs(w.member, other.provider.issuer, "o-1");
    await givenAnew(byId());
    expect(await wayIn()).toBe("connect");
    await other.store.removePerson(other.providerId, at);
    expect(await wayIn()).toBe("earlier");
  });

  test("a new account at a provider that is off since keeps their address from them at the others", async () => {
    const { d } = await givenAnew(byId());
    await noPassword();
    await noLink();
    const other = await unfollowed();
    await turnsOff(d.providerId);
    expect(await wayIn()).toBe("none");
    expect(await press(false)).toBe("changed");
    expect(await signIn(other, "n-1")).toBe("address_held");
  });

  test("whoever was turned on with no account left there may connect the next one", async () => {
    const d = await directory(db, key, admin, "scim");
    await press(true);
    const at = await d.add(account({ externalId: "e-1", userName: address }));
    await signsInAs(w.member, d.provider.issuer, "e-1");
    await d.store.removePerson(d.providerId, at);
    await unfollows(d);
    await press(false);
    await follows(d);
    expect((await rowOf())?.unlinkedFromProvider).toBe("Hanbit SSO");
    expect(await wayIn()).toBe("connect");
    await noPassword();
    expect(await wayIn()).toBe("earlier");
  });

  test("whoever is in and came apart has it said too, and nobody else does", async () => {
    const { d } = await givenAnew(byId());
    await press(false);
    expect(await wayIn()).toBe("connect");
    await noPassword();
    expect(await wayIn()).toBe("earlier");
    await noLink();
    expect(await wayIn()).toBe("none");
    expect(await wayIn(admin)).toBeNull();
    const { id } = await unfollowed();
    expect(await wayIn()).toBe("none");
    await turnsOff(d.providerId);
    await turnsOff(id);
    expect(await wayIn()).toBeNull();
  });

  test("whoever is off with no such account has it said only where nothing lets them in", async () => {
    await press(true);
    expect(await wayIn()).toBeNull();
    await noPassword();
    expect(await wayIn()).toBe("none");
    // Their address lets them in nowhere once they are back.
    const { id, issuer } = await unfollowed();
    expect(await wayIn()).toBe("none");
    await signsInAs(w.member, issuer, "o-1");
    expect(await wayIn()).toBeNull();
    await turnsOff(id);
    expect(await wayIn()).toBe("none");
  });

  test("an account deleted there, with none since, is no way in; one that was not is", async () => {
    const d = await directory(db, key, admin, "scim");
    const at = await d.add(account({ externalId: "e-1", userName: address }));
    await signsInAs(w.member, d.provider.issuer, "e-1");
    await noPassword();
    await press(true);
    expect(await wayIn()).toBeNull();
    await d.store.removePerson(d.providerId, at);
    expect(await wayIn()).toBe("none");
    // Their address is held there too.
    await unfollowed();
    expect(await wayIn()).toBe("none");
  });

  test.each([
    ["with a password", async () => {}, []],
    ["with none", noPassword, ["the address"]],
    ["with one that is closed", closePasswords, ["the address"]],
  ] as const)(
    "the owners are told to have it connected only where they can: %s",
    async (_has, set, stuck) => {
      await noticesOn();
      await set();
      await givenAnew(byId());
      expect(await toldAs("held")).toEqual([address]);
      expect(await toldAs("stuck")).toEqual(stuck.map(() => address));
    },
  );

  test("of one who signs in by another id than before too, and of one renamed only where nothing lets them in", async () => {
    await noticesOn();
    await unfollowed();
    const d = await directory(db, key, admin, "scim");
    const at = await d.add(account({ externalId: "e-1", userName: address }));
    await signsInAs(w.member, d.provider.issuer, "e-1");
    const again = () =>
      Promise.all([
        db.delete(slackMemberNotices),
        db.delete(systemNotices),
        db.delete(heldAddressNotices),
      ]);
    const tries = () =>
      d.store.addressHeld({ issuer: d.provider.issuer, address });
    await tries();
    expect(await toldAs("sign_in_changed")).toEqual([address]);
    expect(await toldAs("stuck")).toEqual([]);
    await again();
    await noPassword();
    await tries();
    expect(await toldAs("stuck")).toEqual([address]);
    const renamed = async () => {
      await again();
      await place(d, at, { externalId: "e-1", active: false });
      await place(d, at, {
        externalId: "e-1",
        userName: MOVED,
        addresses: [MOVED],
      });
      expect(await toldAs("renamed")).toEqual([address]);
    };
    await renamed();
    expect(await toldAs("stuck")).toEqual([]);
    await noLink();
    await renamed();
    expect(await toldAs("stuck")).toEqual([address]);
  });
});

describe("a member who disconnects a way to sign in", () => {
  /** The provider's list, with the member in and signing in by `e-1` too. */
  const listed = async (externalId = "e-1") => {
    const d = await directory(db, key, admin, "scim");
    const at = await d.add(account({ externalId, userName: address }));
    await signsInAs(w.member, d.provider.issuer, "e-1");
    return { d, at };
  };
  const password = async () => {
    const session = await byPassword();
    return async () => {
      const [method] = await db
        .select({ id: loginMethods.id })
        .from(loginMethods)
        .where(
          and(
            eq(loginMethods.userId, w.userId),
            eq(loginMethods.kind, "password"),
            isNull(loginMethods.deletedAt),
          ),
        );
      return disconnectsId(session, method?.id ?? "");
    };
  };

  test("keeps the password while the account that would be left is deleted there, though an owner turned them on, until the new one is connected", async () => {
    const { d, ids } = await givenAnew(byId());
    await press(false);
    const drops = await password();
    expect(await drops()).toBe("last_method");
    const session = await byPassword();
    expect(await disconnects(session, ids[0])).toBe("unlinked");
    expect(await drops()).toBe("last_method");
    expect(await connects(d.provider, session, ids[1])).toBe("linked");
    expect(await drops()).toBe("unlinked");
    expect(await signIn(d.provider, ids[1])).toBe("in");
  });

  test.each([
    ["is theirs by the id they sign in with", "e-1"],
    ["is theirs by another id", "x-1"],
  ])("lets the password go where the account left %s", async (_, id) => {
    await listed(id);
    expect(await (await password())()).toBe("unlinked");
  });

  test.each([
    ["the id they sign in with", "e-1"],
    ["another id", "x-1"],
  ])(
    "keeps the password while the account left was given another id than %s, until they sign in by it",
    async (_, id) => {
      const { d, at } = await listed(id);
      await place(d, at, { externalId: "e-2" });
      expect(await accessOf(db, w.member)).toBe("in");
      const drops = await password();
      expect(await drops()).toBe("last_method");
      expect(await signIn(d.provider, "e-1")).toBe("in");
      expect(await drops()).toBe("unlinked");
    },
  );

  test("keeps a provider's account where only a closed password would be left, unless the password is open to them", async () => {
    await password();
    await elsewhere();
    const session = await byProvider("o-1");
    await closePasswords();
    expect(await disconnects(session, "o-1")).toBe("last_method");
    await closePasswords(w.member);
    expect(await disconnects(session, "o-1")).toBe("unlinked");
  });

  test("keeps a provider's account where only one that is deleted at another would be left, and is told that one is of no use", async () => {
    const { ids } = await givenAnew(byId());
    await noPassword();
    await elsewhere();
    const usable = async (session: string) =>
      (await createPostgresLoginMethodStore(db).list(w.userId, session)).methods
        .filter((method) => method.usable)
        .map((method) => method.issuer);
    expect(await usable(randomUUID())).toHaveLength(1);
    await press(false);
    const session = await byProvider("o-1");
    expect(await disconnects(session, "o-1")).toBe("last_method");
    expect(await disconnects(session, ids[0])).toBe("unlinked");
  });

  test("the id of the account left says nothing where another provider's list has it", async () => {
    const d = await directory(db, key, admin, "scim");
    await elsewhere();
    const at = await d.add(account({ externalId: "o-1", userName: "else" }));
    await d.store.removePerson(d.providerId, at);
    expect(await (await password())()).toBe("unlinked");
  });

  test("where no provider is followed, by the ways they have alone", async () => {
    await elsewhere();
    expect(await (await password())()).toBe("unlinked");
    expect(await disconnects(await byProvider("o-1"), "o-1")).toBe(
      "last_method",
    );
  });
});

describe("somebody whom nothing they have lets in", () => {
  const ANOTHER = "another@example.invalid";
  const session = () => ({
    id: randomUUID(),
    tokenHash: randomBytes(32),
    ttlMs: HOUR,
    userAgent: null,
    maxLive: 5,
  });
  const invites = async (email: string) => {
    const id = randomUUID();
    const tokenHash = randomBytes(32);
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
    return { id, tokenHash, outcome: made.outcome };
  };
  const takesByProvider = async (
    { provider }: Followed,
    inviteId: string,
    subject: string,
  ) =>
    (
      await createPostgresLoginMethodStore(db).signUpWithInvite({
        provider: { id: provider.id, configRevision: provider.configRevision },
        inviteId,
        issuer: provider.issuer,
        subject,
        accountId: null,
        vouchedEmail: null,
        name: "Kim",
        newUserId: randomUUID(),
        newLoginMethodId: randomUUID(),
        receiptId: randomUUID(),
        requestId: randomUUID(),
        session: session(),
      })
    ).outcome;

  test.each([
    ["is off", false],
    ["was turned on", true],
  ])(
    "comes in as a new member with an invite to another address, by the new company account, while passwords are closed; the member they were %s and stays so",
    async (_, on) => {
      const { d, ids, says } = await givenAnew(byId());
      await noPassword();
      await closePasswords();
      if (on) await press(false);
      const before = await accessOf(db, w.member);
      const { id, outcome } = await invites(ANOTHER);
      expect(outcome).toBe("created");
      expect(await takesByProvider(d, id, ids[1])).toBe("signed_in");
      expect(await signIn(d.provider, ids[1])).toBe("in as another");
      expect(await accessOf(db, w.member)).toBe(before);
      // The company's word is of the new member from then on.
      await says({ active: false });
      const [anew] = await db
        .select({ via: memberships.disabledVia })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(eq(users.email, ANOTHER));
      expect(anew?.via).toBe("login_provider");
      expect(await accessOf(db, w.member)).toBe(before);
    },
  );

  test("comes in so with a password too while passwords are open", async () => {
    await givenAnew(byId());
    await noPassword();
    const { tokenHash } = await invites(ANOTHER);
    const accepted = await createPostgresInviteStore(db).acceptInvite({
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
      requestId: randomUUID(),
    });
    expect(accepted.outcome).toBe("accepted");
  });

  test("with an account that was found by their address while they were off, before an owner turned them on too", async () => {
    const d = await directory(db, key, admin, "scim");
    await noPassword();
    await press(true);
    await d.add(account({ externalId: "e-1", userName: address }));
    const { id } = await invites(ANOTHER);
    expect(await takesByProvider(d, id, "e-1")).toBe("signed_in");
    expect(await signIn(d.provider, "e-1")).toBe("in as another");
    expect(await accessOf(db, w.member)).toBe("disabled:manager");
  });

  test("an owner turned on makes a password by the server operator's link while passwords are open, and connects the new account", async () => {
    await db
      .update(memberships)
      .set({ role: "owner" })
      .where(eq(memberships.userId, w.userId));
    const { d, ids } = await givenAnew(byId());
    await noPassword();
    await press(false);
    const tokenHash = randomBytes(32);
    const link = { id: randomUUID(), tokenHash, ttlMs: HOUR };
    const issued = await issueOperatorPasswordReset(db, {
      ...link,
      receiptId: randomUUID(),
      email: address,
    });
    expect(issued.outcome).toBe("issued");
    await consumePasswordReset(db, {
      tokenHash,
      passwordHash: randomBytes(16).toString("hex"),
      receiptId: randomUUID(),
      requestId: randomUUID(),
    });
    const theirs = await byPassword();
    expect(await disconnects(theirs, ids[0])).toBe("unlinked");
    expect(await connects(d.provider, theirs, ids[1])).toBe("linked");
  });

  test("signs in with the password they have once passwords are open again, and connects the new account", async () => {
    const { d, ids } = await givenAnew(byId());
    await closePasswords();
    await press(false);
    await expect(byPassword()).rejects.toThrow();
    await db.update(loginSettings).set({ passwordLogin: "on" });
    const theirs = await byPassword();
    expect(await disconnects(theirs, ids[0])).toBe("unlinked");
    expect(await connects(d.provider, theirs, ids[1])).toBe("linked");
    await closePasswords();
    expect(await signIn(d.provider, ids[1])).toBe("in");
  });
});

describe("an account found by a member's address while they were off", () => {
  const listedWhileOff = async () => {
    await noticesOn();
    const d = await directory(db, key, admin, "scim");
    await press(true);
    const at = await d.add(account({ externalId: "e-1", userName: address }));
    const says = (active: boolean) =>
      place(d, at, { externalId: "e-1", active });
    return { d, at, says };
  };

  test("is not theirs once an owner turns them on: nobody is let in by it, and it turns nobody off", async () => {
    const { d, says } = await listedWhileOff();
    expect((await rowOf())?.newCompanyAccount).toBe(true);
    expect(await press(false)).toBe("changed");
    expect(await rowOf()).toMatchObject({
      newCompanyAccount: false,
      unlinkedFromProvider: "Hanbit SSO",
    });
    for (const provider of [d.provider, await unfollowed()]) {
      expect(await signIn(provider, "e-1")).toBe("address_held");
    }
    await says(false);
    expect(await accessOf(db, w.member)).toBe("in");
    expect(await toldAs("held_off")).toEqual([address]);
  });

  test("keeps them off while it is off", async () => {
    const { says } = await listedWhileOff();
    await says(false);
    expect(await press(false)).toBe("company_account_off");
  });

  test("deleted and made anew under its id it is no better known", async () => {
    const { d, at } = await listedWhileOff();
    await d.store.removePerson(d.providerId, at);
    await d.add(account({ externalId: "e-1", userName: address }));
    expect(await press(false)).toBe("changed");
    expect(await signIn(d.provider, "e-1")).toBe("address_held");
  });

  test("deleted while it was nobody's, it keeps their address from nobody", async () => {
    const d = await directory(db, key, admin, "scim");
    const second = await person(db, w.workspaceId, "member");
    const both = [address, addressOf(second)];
    const said = { externalId: "e-1", userName: "shared", addresses: both };
    const at = await d.add(account(said));
    await d.store.removePerson(d.providerId, at);
    expect(await signIn(d.provider, "e-2")).toBe("in");
  });

  test("is theirs by the id they signed in with before", async () => {
    const d = await directory(db, key, admin, "scim");
    await signsInAs(w.member, d.provider.issuer, "e-1");
    await press(true);
    const at = await d.add(account({ externalId: "e-1", userName: address }));
    expect((await rowOf())?.newCompanyAccount).toBe(false);
    expect(await press(false)).toBe("changed");
    expect((await rowOf())?.unlinkedFromProvider).toBeNull();
    await place(d, at, { externalId: "e-1", active: false });
    expect(await accessOf(db, w.member)).toBe(OFF);
  });

  test("is not theirs either once another provider's word turns them on", async () => {
    const first = await directory(db, key, admin, "scim");
    const own = { externalId: "e-1", userName: address };
    const at = await first.add(account(own));
    await place(first, at, { ...own, active: false });
    const d = await directory(db, key, admin, "scim");
    const found = await d.add(account({ ...own, externalId: "x-1" }));
    await place(first, at, own);
    expect(await accessOf(db, w.member)).toBe("in");
    expect((await rowOf())?.unlinkedFromProvider).toBe("Hanbit SSO");
    expect(await signIn(d.provider, "x-1")).toBe("address_held");
    await place(d, found, { externalId: "x-1", active: false });
    expect(await accessOf(db, w.member)).toBe("in");
  });

  test("is not theirs either once they are in some other way", async () => {
    const { d, says } = await listedWhileOff();
    await db
      .update(memberships)
      .set({ disabledAt: null, disabledVia: null })
      .where(eq(memberships.userId, w.userId));
    expect(await signIn(d.provider, "e-1")).toBe("address_held");
    await says(false);
    expect(await accessOf(db, w.member)).toBe("in");
    expect((await rowOf())?.unlinkedFromProvider).toBe("Hanbit SSO");
  });
});

describe("a company account that is another member's", () => {
  const removes = (who: Caller) =>
    db
      .update(loginMethods)
      .set(deletedBy(idOf(who)))
      .where(eq(loginMethods.userId, idOf(who)));
  const another = () => person(db, w.workspaceId, "owner");

  test.each(
    SERVICES.flatMap(([how, service]) =>
      [false, true].flatMap((both) =>
        [false, true].map((gone) => [how, both, gone, service] as const),
      ),
    ),
  )(
    "who signs in %s (their own address beside: %s; they removed it since: %s) is not taken for the member's",
    async (_how, both, gone, service) => {
      const at = service();
      const { ids, enters, says } = await givenAnew(at);
      const other = await another();
      const addresses = both ? [addressOf(other), address] : [address];
      await says({ addresses });
      await signsInAs(other, at.issuer, at.as(ids[1])[0]);
      expect(await enters(ids[1])).toBe("in as another");
      if (gone) await removes(other);
      expect(await press(false)).toBe("company_account_off");
      expect(await enters(ids[1])).toBe(gone ? "rejected" : "in as another");
      await says({ addresses, active: false });
      expect(await accessOf(db, other)).toBe(gone ? "in" : OFF);
      expect(await accessOf(db, w.member)).toBe(OFF);
    },
  );

  test.each([
    ["ahead of the list", true],
    ["once it was listed", false],
  ])(
    "at Google, who first signed in %s is not taken for the member, whose address theirs has too",
    async (_when, ahead) => {
      const d = await directory(db, key, admin, "google");
      await (await goneAtGoogle.old(d)).list();
      const other = await another();
      const own = { email: addressOf(other) };
      const said = (active: boolean) =>
        d.hears(google("2", [own.email, address], active));
      if (!ahead) await said(true);
      expect(await signIn(d.provider, "2", own)).toBe("in as another");
      await said(true);
      expect(await press(false)).toBe("company_account_off");
      await said(false);
      expect(await accessOf(db, other)).toBe(OFF);
      await said(true);
      await press(false, other);
      await removes(other);
      expect(await press(false)).toBe("company_account_off");
      expect(await signIn(d.provider, "2")).toBe("address_held");
    },
  );

  test("one that nobody signed in with is not taken either while it has another member's address", async () => {
    const { says } = await givenAnew(byId());
    const other = await another();
    await says({ addresses: [address, addressOf(other)] });
    expect(await press(false)).toBe("company_account_off");
    await says({});
    expect(await press(false)).toBe("changed");
  });

  test("somebody who signs in by its id at another provider is not who it belongs to", async () => {
    const { ids, enters } = await givenAnew(byId());
    await signsInAs(await another(), (await unfollowed()).issuer, ids[1]);
    expect(await press(false)).toBe("changed");
    expect(await enters(ids[1])).toBe("rejected");
  });

  test("whoever signed in with it before its id was known of, and removed it, keeps it from being the member's", async () => {
    const at = byItsOwn();
    const { ids, enters } = await givenAnew(at);
    const other = await another();
    await signsInAs(other, at.issuer, at.as(ids[1])[0]);
    await removes(other);
    expect(await press(false)).toBe("changed");
    expect(await enters(ids[1])).toBe("rejected");
  });

  test.each([false, true])(
    "one that shows to be another's after the member was turned on turns that one off, not the member (they removed it since: %s)",
    async (gone) => {
      const at = byItsOwn();
      const { ids, enters, says } = await givenAnew(at);
      const other = await another();
      // Nothing says yet which account in the list this is.
      await signsInAs(other, at.issuer, at.as(ids[1])[0]);
      expect(await press(false)).toBe("changed");
      expect(await enters(ids[1])).toBe("in as another");
      if (gone) await removes(other);
      expect(await enters(ids[1])).toBe(gone ? "rejected" : "in as another");
      await says({ active: false });
      expect(await accessOf(db, other)).toBe(gone ? "in" : OFF);
      expect(await accessOf(db, w.member)).toBe("in");
    },
  );

  test.each(SERVICES)(
    "listed with the address of a member who has none, it is not theirs by it, in the list or signing in %s",
    async (_how, service) => {
      await noticesOn();
      const by = service();
      const d = await directory(db, key, admin, "scim", by.issuer);
      const other = await another();
      const externalId = randomUUID();
      const [subject, said] = by.as(externalId);
      await signsInAs(other, by.issuer, subject, said.accountId);
      await removes(other);
      const at = await d.add(account({ externalId, userName: address }));
      expect(await toldAs("held")).toEqual([address]);
      const vouched = { ...said, ownsEmail: true };
      expect(await signIn(d.provider, subject, vouched)).toBe("address_held");
      await place(d, at, { externalId, active: false });
      expect(await accessOf(db, w.member)).toBe("in");
    },
  );

  test("an id somebody else had at another provider says nothing of the one here", async () => {
    const d = await directory(db, key, admin, "scim");
    const other = await another();
    await signsInAs(other, (await unfollowed()).issuer, "e-1");
    await removes(other);
    const at = await d.add(account({ externalId: "e-1", userName: address }));
    expect(await signIn(d.provider, "e-1")).toBe("in");
    await place(d, at, { externalId: "e-1", active: false });
    expect(await accessOf(db, w.member)).toBe(OFF);
  });
});

describe("whoever signs in first with an account that the list has as a member's", () => {
  const LISTS: [string, "scim" | "google", () => Service][] = [
    ["by the id its list has", "scim", byId],
    ["by another, with that id beside it", "scim", byItsOwn],
    ["at Google", "google", byId],
  ];
  const STATES: [string, string][] = [
    ["is in", "in"],
    ["was turned off by an owner", "disabled:manager"],
    ["was turned off by the company, and is on there again", OFF],
  ];
  /** The member's account, `theirs`, has the address `MOVED` now. */
  const known = async (
    kind: "scim" | "google",
    service: Service,
    access: string,
  ) => {
    const d = await directory(
      db,
      key,
      admin,
      kind,
      kind === "scim" ? service.issuer : undefined,
    );
    const theirs = randomUUID();
    const at =
      kind === "scim" &&
      (await d.add(account({ externalId: theirs, userName: address })));
    const says = (now: string, active: boolean) =>
      at === false
        ? d.hears(google(theirs, [now], active))
        : place(d, at, {
            externalId: theirs,
            userName: now,
            addresses: [now],
            active,
          });
    await says(address, true);
    if (access === OFF) await says(address, false);
    if (access === "disabled:manager") await press(true);
    await says(MOVED, true);
    expect(await accessOf(db, w.member)).toBe(access);
    const enters = (email: string, id = theirs) => {
      const [subject, said] = service.as(id);
      return signIn(d.provider, subject, { ...said, email, ownsEmail: true });
    };
    return { d, theirs, says, enters };
  };
  const joinsBy = async (
    d: Followed,
    [subject, said]: ReturnType<Service["as"]>,
  ) => {
    const inviteId = randomUUID();
    const made = await createPostgresInviteStore(db).createInvite({
      decision: allowFor(acting(admin)),
      actor: acting(admin),
      id: inviteId,
      email: MOVED,
      role: "member",
      tokenHash: randomBytes(32),
      ttlMs: HOUR,
      receiptId: randomUUID(),
    });
    expect(made.outcome).toBe("created");
    const { id, configRevision, issuer } = d.provider;
    const joined = await createPostgresLoginMethodStore(db).signUpWithInvite({
      provider: { id, configRevision },
      inviteId,
      issuer,
      subject,
      accountId: said.accountId ?? null,
      vouchedEmail: MOVED,
      name: "Kim",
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
    return joined.outcome;
  };

  test.each(
    LISTS.flatMap(([how, kind, service]) =>
      STATES.map(
        ([state, access]) => [how, state, kind, service, access] as const,
      ),
    ),
  )(
    "%s, while the member %s, joins as them no more than before, and as somebody new only once they are off and it is invited",
    async (_how, _state, kind, service, access) => {
      const by = service();
      const { d, theirs, enters } = await known(kind, by, access);
      const people = await db.$count(users);
      expect(await enters(MOVED)).toBe("listed_as_member");
      if (access !== "in") {
        expect(await joinsBy(d, by.as(theirs))).toBe("signed_in");
        expect(await enters(MOVED)).toBe("in as another");
        expect(await db.$count(users)).toBe(people + 1);
        expect(await accessOf(db, w.member)).toBe(access);
        return;
      }
      expect(await joinsBy(d, by.as(theirs))).toBe("listed_as_member");
      expect(await enters(MOVED)).toBe("listed_as_member");
      expect(await db.$count(users)).toBe(people);
      expect(await accessOf(db, w.member)).toBe(access);
      // The invite is still for whoever it was sent to.
      expect(await enters(MOVED, randomUUID())).toBe("in as another");
    },
  );

  test("connects it while signed in another way, and signs in by it from then on", async () => {
    const { d, theirs, enters } = await known("scim", byId(), "in");
    await signsInAs(w.member, d.provider.issuer, theirs);
    expect(await enters(MOVED)).toBe("in");
  });

  const asked = (
    d: Followed,
    [subject, said]: ReturnType<Service["as"]>,
    email = MOVED,
  ) =>
    createPostgresLoginProviderAdminStore(db, key).previewEntry({
      issuer: d.provider.issuer,
      subject,
      accountId: said.accountId ?? null,
      email,
    });

  test.each(SERVICES)(
    "%s is not let in as somebody else who has its address here",
    async (_how, service) => {
      const by = service();
      const { d, theirs, says, enters } = await known("scim", by, "in");
      const other = await person(db, w.workspaceId, "member");
      const email = addressOf(other);
      await says(email, true);
      expect(await asked(d, by.as(theirs), email)).toBe("refused");
      expect(await enters(email)).toBe("address_held");
      // By another account it is them, as ever.
      expect(await signIn(d.provider, "s-other", { email })).toBe(
        "in as another",
      );
    },
  );

  test("a new account of a member who was turned on is nobody's yet: whoever has its address here is let in by it", async () => {
    const { d, ids, says } = await givenAnew(byId());
    expect(await press(false)).toBe("changed");
    const other = await person(db, w.workspaceId, "member");
    const email = addressOf(other);
    await says({ addresses: [email] });
    expect(await signIn(d.provider, ids[1], { email })).toBe("in as another");
  });

  test("joins as anybody else where the list has it as nobody's, or is not followed", async () => {
    const { d, theirs, enters } = await known("scim", byId(), "in");
    const nobodys = randomUUID();
    await d.add(
      account({ externalId: nobodys, userName: "new@example.invalid" }),
    );
    expect(await enters("new@example.invalid", nobodys)).toBe("in as another");
    const elsewhere = { email: "elsewhere@example.invalid" };
    expect(await signIn(await unfollowed(), theirs, elsewhere)).toBe(
      "in as another",
    );
    await d.admin.disconnect({ providerId: d.providerId, audit: d.audit() });
    expect(await enters(MOVED, theirs)).toBe("in as another");
  });

  test("a test of the provider says ahead of it that they would be refused", async () => {
    const by = byItsOwn();
    const { d, theirs } = await known("scim", by, "in");
    expect(await asked(d, by.as(theirs))).toBe("refused");
    expect(await asked(d, by.as(randomUUID()))).toBe("none");
  });
});

describe("somebody whose sign-in says the id of their account beside its own", () => {
  const session = () => ({
    id: randomUUID(),
    tokenHash: randomBytes(32),
    ttlMs: HOUR,
    userAgent: null,
    maxLive: 5,
  });
  const NEW = "new@example.invalid";
  const WAYS: [
    string,
    (p: Provider, subject: string, accountId: string) => Promise<unknown>,
  ][] = [
    [
      "joined with no invite",
      (p, subject, accountId) => signIn(p, subject, { accountId, email: NEW }),
    ],
    [
      "was a member with the address",
      (p, subject, accountId) => signIn(p, subject, { accountId }),
    ],
    [
      "joined by an invite",
      async (p, subject, accountId) => {
        const inviteId = randomUUID();
        await createPostgresInviteStore(db).createInvite({
          decision: allowFor(acting(admin)),
          actor: acting(admin),
          id: inviteId,
          email: NEW,
          role: "member",
          tokenHash: randomBytes(32),
          ttlMs: HOUR,
          receiptId: randomUUID(),
        });
        await createPostgresLoginMethodStore(db).signUpWithInvite({
          provider: { id: p.id, configRevision: p.configRevision },
          inviteId,
          issuer: p.issuer,
          subject,
          accountId,
          vouchedEmail: null,
          name: "Lee",
          newUserId: randomUUID(),
          newLoginMethodId: randomUUID(),
          receiptId: randomUUID(),
          requestId: randomUUID(),
          session: session(),
        });
      },
    ],
    [
      "connected it themselves",
      async (p, subject, accountId) => {
        const made = session();
        await db.insert(webSessions).values({
          id: made.id,
          userId: w.userId,
          tokenHash: made.tokenHash,
          expiresAt: new Date(Date.now() + HOUR),
        });
        await createPostgresLoginMethodStore(db).link({
          provider: { id: p.id, configRevision: p.configRevision },
          issuer: p.issuer,
          subject,
          accountId,
          vouchedEmail: null,
          userId: w.userId,
          sessionId: made.id,
          proof: { kind: "password_entered" },
          workspaceId: w.workspaceId,
          newLoginMethodId: randomUUID(),
          requestId: randomUUID(),
        });
      },
    ],
  ];

  test.each(WAYS)(
    "and who %s, is who that account in the list turns off",
    async (_how, comes) => {
      const by = byItsOwn();
      const d = await directory(db, key, admin, "scim", by.issuer);
      const id = randomUUID();
      const [subject] = by.as(id);
      await comes(d.provider, subject, id);
      const [who] = await db
        .select({ userId: loginMethods.userId })
        .from(loginMethods)
        .where(eq(loginMethods.subject, subject));
      if (!who) throw new Error("did not come in");
      const unlike = { externalId: id, userName: "unlike@example.invalid" };
      const at = await d.add(account(unlike));
      await d.store.changePerson(d.providerId, at, () =>
        account({ ...unlike, active: false }),
      );
      const [now] = await db
        .select({ disabledAt: memberships.disabledAt })
        .from(memberships)
        .where(eq(memberships.userId, who.userId));
      expect(now?.disabledAt).not.toBeNull();
    },
  );
});

describe("a member whose company account came apart", () => {
  const markOf = async (who: Caller = w.member) => {
    const { items } = await createPostgresInviteStore(db).listMembers(
      w.workspaceId,
      { limit: 50 },
    );
    return items.find(({ userId }) => userId === idOf(who))
      ?.unlinkedFromProvider;
  };
  const kept = () => receiptsOf("unlink_company_account");
  const listed = async () => {
    const d = await directory(db, key, admin, "scim");
    const at = await d.add(account({ externalId: "e-1", userName: address }));
    return { d, at };
  };

  test("is on the member list as that until one is theirs again, each time in one receipt, with nobody to tell", async () => {
    const { d, at } = await listed();
    expect(await markOf()).toBeNull();
    expect(await markOf(admin)).toBeNull();
    for (const active of [true, false, true]) {
      await place(d, at, { externalId: "e-2", active });
      expect(await markOf()).toBe("Hanbit SSO");
    }
    const receipt = {
      via: "login_provider",
      provider_id: d.providerId,
      provider_name: "Hanbit SSO",
    };
    expect(await kept()).toEqual([receipt]);
    expect(await markOf(admin)).toBeNull();
    await place(d, at, { externalId: "e-1" });
    expect(await markOf()).toBeNull();
    await place(d, at, { externalId: "e-2" });
    expect(await kept()).toEqual([receipt, receipt]);
    await press(true);
    expect(await press(false)).toBe("changed");
    expect(await markOf()).toBe("Hanbit SSO");
    expect(await kept()).toHaveLength(2);
  });

  test("in one receipt however often an owner turns them off and on meanwhile", async () => {
    const { d, at } = await listed();
    await place(d, at, { externalId: "e-2", userName: MOVED });
    for (const _ of [1, 2]) {
      await press(true);
      expect(await press(false)).toBe("changed");
      expect(await markOf()).toBe("Hanbit SSO");
    }
    expect(await kept()).toHaveLength(1);
  });

  test("while they are off too, and not where it only has another address or went off", async () => {
    const { d, at } = await listed();
    await place(d, at, { externalId: "e-1", userName: MOVED });
    await place(d, at, { externalId: "e-1", active: false });
    expect(await markOf()).toBeNull();
    await place(d, at, { externalId: "e-2", active: false });
    expect(await markOf()).toBe("Hanbit SSO");
    expect(await accessOf(db, w.member)).toBe(OFF);
  });

  test("whom an owner turned on with no account left there, once it is followed again", async () => {
    const { d, at } = await listed();
    await d.store.removePerson(d.providerId, at);
    await d.admin.disconnect({ providerId: d.providerId, audit: d.audit() });
    expect(await markOf()).toBeNull();
    expect(await press(false)).toBe("changed");
    expect(await kept()).toHaveLength(1);
    // Not followed, it turns nobody off: there is nothing to say of them.
    expect(await markOf()).toBeNull();
    await d.admin.setScimToken({
      providerId: d.providerId,
      tokenHash: randomBytes(32),
      audit: d.audit(),
    });
    expect(await markOf()).toBe("Hanbit SSO");
    await d.add(account({ externalId: "e-2", userName: address }));
    expect(await markOf()).toBe("Hanbit SSO");
  });

  test("whom an owner turned on with their account still there is not one", async () => {
    await listed();
    await press(true);
    expect(await press(false)).toBe("changed");
    expect(await markOf()).toBeNull();
    expect(await kept()).toEqual([]);
  });

  test("at Google connected to another company, until its list has theirs; the connecting says how many", async () => {
    const d = await directory(db, key, admin, "google");
    await d.hears(google("1", [address], true));
    await d.connect("C-2");
    expect(await markOf()).toBe("Hanbit SSO");
    const connects = await receiptsOf("connect_login_directory");
    expect(connects.at(-1)).toMatchObject({ members_unlinked: 1 });
    expect(await kept()).toEqual([]);
    await d.hears(google("7", [address], true));
    expect(await markOf()).toBeNull();
  });

  test("is on the member list as that no more once the provider is deleted, and has their address held on", async () => {
    const { d, at } = await listed();
    await place(d, at, { externalId: "e-2" });
    await unfollowed();
    const providers = createPostgresLoginProviderAdminStore(db, key);
    await providers.disable({ id: d.providerId, audit: d.audit() });
    expect(await markOf()).toBeNull();
    await providers.delete({ id: d.providerId, audit: d.audit() });
    expect(await markOf()).toBeNull();
    expect((await rowOf())?.toConnect).toBe(true);
    expect(await signIn(await unfollowed(), "o-1")).toBe("address_held");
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
    "an %s turned on by an owner is what they were, with a new company account too, and by the company's word a member",
    async (role) => {
      await setRole(role);
      await givenAnew(byId());
      expect(await press(false)).toBe("changed");
      expect(await standing()).toEqual([null, role, null, null]);
      const [receipt] = await receiptsOf("enable_member");
      expect(receipt).not.toHaveProperty("role");

      const other = await directory(db, key, admin, "scim");
      const said = { externalId: "e-1", userName: address };
      await signsInAs(w.member, other.provider.issuer, "e-1");
      const at = await other.add(account(said));
      await place(other, at, { ...said, active: false });
      await place(other, at, said);
      expect(await standing()).toEqual([null, "member", null, null]);
    },
  );

  test("a suspension lifted while there is a new company account does the same, and links it no more", async () => {
    const d = await directory(db, key, admin, "scim");
    const at = await d.add(account({ externalId: "e-1", userName: address }));
    await press(true, w.member, { scope: "account" });
    await place(d, at, { externalId: "e-2" });
    const lift = { scope: "account" } as const;
    expect(await press(false, w.member, lift)).toBe("changed");
    expect(await roleOf()).toBe("owner");
    expect(await signIn(d.provider, "e-2")).toBe("address_held");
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

  type Step = (
    d: Followed,
    says: (said: Partial<DirectoryAccount>) => Promise<unknown>,
  ) => Promise<unknown>;
  const nothing: Step = async () => {};
  const unfollow: Step = (d) =>
    d.admin.disconnect({ providerId: d.providerId, audit: d.audit() });
  const follow: Step = async (d) => {
    const [workspace] = await db
      .select({ userId: workspaces.primaryOwnerUserId })
      .from(workspaces);
    const audit = { ...d.audit(), userId: workspace?.userId ?? "" };
    const tokenHash = randomBytes(32);
    await d.admin.setScimToken({ providerId: d.providerId, tokenHash, audit });
  };
  const turned = (on: boolean) => async (d: Followed) => {
    await unfollowed();
    const providers = createPostgresLoginProviderAdminStore(db, key);
    if (!on) await providers.disable({ id: d.providerId, audit: d.audit() });
    await db
      .update(loginProviders)
      .set({ enabled: on })
      .where(eq(loginProviders.id, d.providerId));
  };
  const WHATEVER: [string, Step, Step][] = [
    ["it is followed all along", nothing, nothing],
    ["it is followed no more", unfollow, nothing],
    ["it is followed again and said nothing yet", unfollow, follow],
    [
      "it is followed again and said that the account is on",
      unfollow,
      async (d, says) => {
        await follow(d, says);
        await says({});
      },
    ],
    ["it was turned off and on", turned(false), turned(true)],
    [
      "the account had another address for a while",
      (_d, says) => says({ addresses: [MOVED] }),
      (_d, says) => says({}),
    ],
  ];
  describe.each(WHATEVER)(
    "whatever became of its provider: %s",
    (_name, before, after) => {
      test.each([
        ["signed in there before", true],
        ["never signed in there", false],
      ])(
        "whoever %s is given the role as whom they were, and their new account lets nobody in as them",
        async (_who, prior) => {
          const { d, ids, says } = await givenAnew(byId());
          if (!prior) {
            await db.delete(loginMethods).where(eq(loginMethods.kind, "oidc"));
          }
          expect(await press(false)).toBe("changed");
          await before(d, says);
          expect(await handOver()).toBe("transferred");
          await after(d, says);
          const [now] = await db
            .select({ configRevision: loginProviders.configRevision })
            .from(loginProviders)
            .where(eq(loginProviders.id, d.providerId));
          const provider = { ...d.provider, ...now };
          const byItsId = { ownsEmail: false };
          expect(await signIn(provider, ids[1], byItsId)).toBe("rejected");
          for (const subject of [ids[1], "s-2"]) {
            const got = await signIn(provider, subject);
            expect(["address_held", "provider_off"]).toContain(got);
          }
        },
      );
    },
  );

  test("Google connected to another company, the new account of before lets nobody in as them", async () => {
    const d = await directory(db, key, admin, "google");
    await (await goneAtGoogle.old(d)).list();
    expect(await press(false)).toBe("changed");
    await d.connect("C-2");
    expect(await handOver()).toBe("transferred");
    expect(await signIn(d.provider, "2")).toBe("address_held");
    expect(await signIn(d.provider, "2", { email: null })).toBe("rejected");
  });

  test("nobody who is off is the primary owner: not turned off by a person or the company, nor given the role", async () => {
    const d = await directory(db, key, admin, "scim");
    const at = await d.add(account({ userName: address }));
    await press(true);
    expect(await handOver()).toBe("not_live_admin");
    await press(false);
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
    const said = { externalId: "e-1", userName: address, addresses: two };
    const at = await d.add(account(said));
    await place(d, at, { ...said, active: false });
    await place(d, at, { ...said, addresses: [...two].reverse() });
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
      const said = { externalId: "e-1", userName: address };
      const id = await listing.add(account({ ...said, addresses: [...at[0]] }));
      await place(listing, id, {
        ...said,
        addresses: [...at[0]],
        active: false,
      });
      await place(listing, id, { ...said, addresses: [...at[1]] });
      expect(await accessOf(db, w.member)).toBe(OFF);
      const second = await person(db, w.workspaceId, "member");
      const d = await directory(db, key, admin, "google");
      for (const [beside, on] of [
        [before, true],
        [before, false],
        [after, true],
      ] as const) {
        await d.hears(google("1", [addressOf(second), ...beside], on));
      }
      expect(await accessOf(db, second)).toBe(OFF);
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
    const there = await other.add(
      account({ externalId: "e-1", userName: address }),
    );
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

  test("owners with no Slack account are told once, in the console", async () => {
    await noticesOn();
    const links = await db.delete(linkedAccounts).returning();
    const d = await directory(db, key, admin, "scim");
    await d.add(account({ externalId: "e-1", userName: address }));
    expect(await signIn(d.provider, "s-1")).toBe("in");
    const tries = () =>
      d.store.addressHeld({ issuer: d.provider.issuer, address });
    await tries();
    expect(await heldListed()).toEqual([{ holder: idOf(w.member) }]);
    await db.insert(linkedAccounts).values(links);
    await tries();
    expect(await heldListed()).toEqual([{ holder: idOf(w.member) }]);
    expect(await heldTold()).toEqual([]);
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

  test("anew once the member was back by the company's word, in Slack too once there is an app", async () => {
    const d = await directory(db, key, admin, "scim");
    const tries = () =>
      d.store.addressHeld({ issuer: d.provider.issuer, address });
    const at = await d.add(account({ externalId: "e-1", userName: address }));
    await d.says(at, false);
    await tries();
    await noticesOn();
    await tries();
    expect(await heldTold()).toEqual([]);
    expect(await heldListed()).toEqual([{ holder: idOf(w.member) }]);
    // Past the time in which news of one provider is gathered.
    await db
      .update(systemNotices)
      .set({ createdAt: sql`now() - interval '1 hour'` });
    await d.says(at, true);
    await d.says(at, false);
    await tries();
    await tries();
    expect(await heldTold()).toEqual([address]);
    const theirs = { holder: idOf(w.member) };
    expect(await heldListed()).toEqual([theirs, theirs]);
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
