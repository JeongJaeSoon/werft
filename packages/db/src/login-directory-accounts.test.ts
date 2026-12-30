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
import {
  createPostgresInviteStore,
  createPostgresLoginProviderAdminStore,
  createPostgresMemberStore,
} from "./index.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import {
  loginDirectoryPeople,
  loginMethods,
  slackApps,
  slackMemberNotices,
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

const press = async (disabled: boolean, who: Caller = w.member) =>
  (
    await createPostgresMemberStore(db).setAccess({
      decision: allowFor(acting(admin)),
      actor: acting(admin),
      userId: idOf(who),
      scope: "membership",
      disabled,
      reason: null,
      receiptId: randomUUID(),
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
  said: { email?: string | null; ownsEmail?: boolean } = {},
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
type Facts = Partial<Record<"held" | "held_off", string[]>> & {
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
const heldTold = async () =>
  (await waiting()).flatMap(({ held }) => held ?? []);

const unfollowed = () =>
  seedLoginProvider(db, { issuer: `https://${randomUUID()}.example.invalid` });
const place = (d: Followed, id: string, said: Partial<DirectoryAccount>) =>
  d.store.changePerson(d.providerId, id, () =>
    account({ userName: address, ...said }),
  );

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

  test("the one before signs in where it comes first with the address, and nobody else then does", async () => {
    const { provider } = await takeNew(deleted);
    for (const said of [
      { email: null },
      { ownsEmail: false },
      { email: MOVED, ownsEmail: false },
    ]) {
      expect(await signIn(provider, "s-1", said)).toBe("rejected");
    }
    expect(await signIn(provider, "s-1")).toBe("in");
    expect(await signIn(provider, "s-2")).toBe("address_held");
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
    expect(await signIn(d.provider, "s-1")).toBe("address_held");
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
      told.push(...((claim as unknown as { facts: Facts }).facts.held ?? []));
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
