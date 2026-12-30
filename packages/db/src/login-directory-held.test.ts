// Whoever came back apart from their company account: no account is theirs, and
// nobody signs in as them, by their address. Only the account they connect
// themselves is theirs, whatever happens to the providers and in what order.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { type Caller, SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import { and, eq, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  consumePasswordReset,
  createWebSession,
  issueOperatorPasswordReset,
  signInWithExternalIdentity,
} from "./access-control/identity.ts";
import { toConnectOnceDeleted } from "./access-control/sign-in-ways.ts";
import {
  createPostgresInviteStore,
  createPostgresLoginMethodStore,
  createPostgresLoginProviderAdminStore,
  createPostgresMemberStore,
} from "./index.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import {
  loginDirectoryPeople,
  loginMethods,
  loginProviders,
  memberships,
  users,
} from "./schema.ts";
import { deletedBy } from "./soft-delete.ts";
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

const HOUR = 3_600_000;
const MOVED = "moved@example.invalid";
const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");

let client: PGlite;
let db: Database;
let w: DepartingMember;
let admin: Caller;
/** The primary owner, whose the providers are to change. */
let keeper: Caller;
let address: string;

const primaryIs = async (who: Caller) => {
  keeper = who;
  await makePrimary(db, who);
};

async function begins(primary = false) {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  w = await departingMember(db, key);
  admin = w.admin;
  address = addressOf(w.member);
  await primaryIs(primary ? w.member : admin);
}

type Followed = Awaited<ReturnType<typeof directory>>;

const store = () => createPostgresLoginProviderAdminStore(db, key);
const press = async (disabled: boolean) =>
  (
    await createPostgresMemberStore(db).setAccess({
      decision: allowFor(acting(admin)),
      actor: acting(admin),
      userId: w.userId,
      scope: "membership",
      disabled,
      reason: null,
      receiptId: randomUUID(),
    })
  ).outcome;
/** An owner's [Enable], or [Unblock] of who is only kept from signing in. */
async function turnsOn() {
  await press(false);
  await createPostgresMemberStore(db).unblock({
    decision: allowFor(acting(admin)),
    actor: acting(admin),
    userId: w.userId,
    receiptId: randomUUID(),
  });
}
const session = () => ({
  id: randomUUID(),
  tokenHash: randomBytes(32),
  ttlMs: HOUR,
  userAgent: null,
  maxLive: 5,
});
const person = async () => {
  const [user] = await db.select().from(users).where(eq(users.id, w.userId));
  if (!user) throw new Error("no user");
  return user;
};
const providerNow = async (issuer: string) => {
  const [row] = await db
    .select()
    .from(loginProviders)
    .where(
      and(eq(loginProviders.issuer, issuer), isNull(loginProviders.deletedAt)),
    );
  return row;
};

type Said = { subject: string; accountId: string | null };
/** How a service signs an account in that its list has under `id`. */
type Service = { issuer: () => string; as: (id: string) => Said };
const BY_ID: Service = {
  issuer: () => `https://${randomUUID()}.example.invalid`,
  as: (id) => ({ subject: id, accountId: null }),
};
const BY_ITS_OWN: Service = {
  issuer: () => `https://login.microsoftonline.com/${randomUUID()}/v2.0`,
  as: (id) => ({ subject: `sub-${id}`, accountId: id }),
};
/** `in` as the member, or what else came of it. */
async function enters(issuer: string, said: Said, email = address) {
  const provider = await providerNow(issuer);
  if (!provider?.enabled) return "closed";
  const signedIn = await signInWithExternalIdentity(db, {
    provider: { id: provider.id, configRevision: provider.configRevision },
    kind: "oidc",
    issuer,
    ...said,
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
  if (signedIn.outcome !== "signed_in") return signedIn.outcome;
  return signedIn.userId === w.userId ? "in" : "in as another";
}

/** Connects it from a session of the member's password, as **My account** does. */
async function connects(
  issuer: string,
  said: Said,
  vouchedEmail: string | null = null,
) {
  const provider = await providerNow(issuer);
  if (!provider?.enabled) return "closed";
  const signedIn = session();
  const made = await createWebSession(db, {
    ...signedIn,
    userId: w.userId,
    verifiedPasswordHash: (await person()).passwordHash ?? "",
  });
  if (made === null) return "not in";
  return (
    await createPostgresLoginMethodStore(db).link({
      provider: { id: provider.id, configRevision: provider.configRevision },
      issuer,
      ...said,
      vouchedEmail,
      userId: w.userId,
      sessionId: signedIn.id,
      proof: { kind: "password_entered" },
      workspaceId: w.workspaceId,
      newLoginMethodId: randomUUID(),
      requestId: randomUUID(),
    })
  ).outcome;
}

const byInvite = async () => (await invited())();
/** Makes an invite for them; how they take it. */
async function invited() {
  const tokenHash = randomBytes(32);
  const invites = createPostgresInviteStore(db);
  await invites.createInvite({
    decision: allowFor(acting(admin)),
    actor: acting(admin),
    id: randomUUID(),
    email: address,
    role: "member",
    tokenHash,
    ttlMs: HOUR,
    receiptId: randomUUID(),
  });
  return async () =>
    invites.acceptInvite({
      tokenHash,
      account: {
        kind: "existing",
        userId: w.userId,
        verifiedPasswordHash: (await person()).passwordHash ?? "",
      },
      session: session(),
      receiptId: randomUUID(),
      requestId: randomUUID(),
    });
}

async function byOperatorLink() {
  const tokenHash = randomBytes(32);
  await issueOperatorPasswordReset(db, {
    id: randomUUID(),
    tokenHash,
    ttlMs: HOUR,
    receiptId: randomUUID(),
    email: address,
  });
  await consumePasswordReset(db, {
    tokenHash,
    passwordHash: `argon2id$${randomUUID()}`,
    receiptId: randomUUID(),
    requestId: randomUUID(),
  });
}

const rowOf = async (who: Caller = w.member) => {
  const { items } = await createPostgresInviteStore(db).listMembers(
    w.workspaceId,
    { limit: 50 },
  );
  return items.find(({ userId }) => userId === idOf(who));
};

/** One service of the company's, through being deleted and registered anew. */
async function serviceOf(service: Service) {
  const issuer = service.issuer();
  let d: Followed | null = await directory(db, key, keeper, "scim", issuer);
  const listed = new Map<string, string>();
  // Entra's ids are UUIDs, and one that is not says nothing.
  const ids = new Map<string, string>();
  const numberOf = (id: string) => {
    const number = ids.get(id) ?? randomUUID();
    ids.set(id, number);
    return number;
  };
  const live = async <T>(run: (d: Followed) => Promise<T>) =>
    d === null ? null : run(d);
  const said = (
    id: string,
    over: { active?: boolean; address?: string } = {},
  ) =>
    account({
      externalId: numberOf(id),
      userName: `name-${id}`,
      addresses: [over.address ?? address],
      active: over.active ?? true,
    });
  const place = (at: string, over: ReturnType<typeof said>) =>
    live((now) => now.store.changePerson(now.providerId, at, () => over));
  return {
    issuer,
    as: (id: string) => service.as(numberOf(id)),
    name: (id: string) => `${issuer} ${numberOf(id)}`,
    get d() {
      if (d === null) throw new Error("the provider is deleted");
      return d;
    },
    /** The list has the account, on or off, with the member's address. */
    async says(id: string, over: { active?: boolean; address?: string } = {}) {
      const at = listed.get(id);
      if (at !== undefined) return void (await place(at, said(id, over)));
      const added = await live((now) =>
        now.store.addPerson(now.providerId, said(id, over)),
      );
      if (added && typeof added === "object") listed.set(id, added.id);
    },
    async renumbers(id: string, to: string) {
      const at = listed.get(id);
      if (at === undefined || listed.has(to)) return;
      await place(at, said(to));
      listed.delete(id);
      listed.set(to, at);
    },
    async removes(id: string) {
      const at = listed.get(id);
      if (at === undefined) return;
      await live((now) => now.store.removePerson(now.providerId, at));
      listed.delete(id);
    },
    unfollows: () =>
      live((now) =>
        now.admin.disconnect({
          providerId: now.providerId,
          audit: now.audit(),
        }),
      ),
    follows: () =>
      live((now) =>
        now.admin.setScimToken({
          providerId: now.providerId,
          tokenHash: randomBytes(32),
          audit: now.audit(),
        }),
      ),
    turnsOff: () =>
      live((now) =>
        store().disable({ id: now.providerId, audit: now.audit() }),
      ),
    turnsOn: () =>
      live((now) =>
        db
          .update(loginProviders)
          .set({ enabled: true })
          .where(eq(loginProviders.id, now.providerId)),
      ),
    async deletes() {
      await live(async (now) => {
        const of = () => ({ id: now.providerId, audit: now.audit() });
        await store().disable(of());
        const gone = await store().delete(of());
        if (gone.outcome !== "deleted") throw new Error(gone.outcome);
      });
      d = null;
      listed.clear();
    },
    async registersAnew(followed = true) {
      if (d !== null) return;
      if (followed) d = await directory(db, key, keeper, "scim", issuer);
      else await seedLoginProvider(db, { issuer });
    },
    acts: () => live((now) => now.store.actOnNews()),
  };
}
type At = Awaited<ReturnType<typeof serviceOf>>;

/** How the member and their account `e-0` there come apart. */
const APART: Record<string, (at: At) => Promise<unknown>> = {
  "deleted there": (at) => at.removes("e-0"),
  "off, then deleted there": async (at) => {
    await at.says("e-0", { active: false });
    await at.removes("e-0");
  },
  "deleted there, followed no more": async (at) => {
    await at.removes("e-0");
    await at.unfollows();
  },
  "off, the provider turned off": async (at) => {
    await at.says("e-0", { active: false });
    await at.turnsOff();
  },
  "off, the provider deleted": async (at) => {
    await at.says("e-0", { active: false });
    await at.deletes();
  },
  "off, given another address, followed no more": async (at) => {
    await at.says("e-0", { active: false });
    await at.says("e-0", { active: false, address: MOVED });
    await at.unfollows();
  },
  "given another address, followed no more": async (at) => {
    await at.says("e-0", { address: MOVED });
    await at.unfollows();
  },
  "given another id": (at) => at.renumbers("e-0", "e-9"),
  "turned off by an owner, then deleted there": async (at) => {
    await press(true);
    await at.removes("e-0");
    await at.unfollows();
  },
};
const BACK: Record<string, () => Promise<unknown>> = {
  "an owner turns them on": turnsOn,
  "they take an invite": byInvite,
  "they use the server operator's link": byOperatorLink,
};

/** What may happen from then on, to accounts `e-1` to `e-3` at either. */
type Step =
  | { do: "says" | "removes" | "connects" | "enters"; at: 0 | 1; id: string }
  | { do: "off"; at: 0 | 1; id: string }
  | { do: "renumbers"; at: 0 | 1; id: string; to: string }
  | {
      do:
        | "unfollows"
        | "follows"
        | "turnsOff"
        | "turnsOn"
        | "deletes"
        | "registersAnew";
      at: 0 | 1;
    }
  | { do: "disables" }
  | { do: "disconnects" }
  | { do: "back"; how: string };

const at = fc.constantFrom(0 as const, 1 as const);
const id = fc.constantFrom("e-1", "e-2", "e-3");
const step: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 6,
    arbitrary: fc.record({
      do: fc.constantFrom("says" as const, "enters" as const, "off" as const),
      at,
      id,
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      do: fc.constantFrom("connects" as const, "removes" as const),
      at,
      id,
    }),
  },
  fc.record({ do: fc.constant("renumbers" as const), at, id, to: id }),
  {
    weight: 4,
    arbitrary: fc.record({
      do: fc.constantFrom(
        "unfollows" as const,
        "follows" as const,
        "turnsOff" as const,
        "turnsOn" as const,
        "deletes" as const,
        "registersAnew" as const,
      ),
      at,
    }),
  },
  fc.record({
    do: fc.constantFrom("disables" as const, "disconnects" as const),
  }),
  {
    weight: 2,
    arbitrary: fc.record({
      do: fc.constant("back" as const),
      how: fc.constantFrom(...Object.keys(BACK)),
    }),
  },
);

describe("whoever came back apart from their company account", () => {
  const RUNS = 120;
  const PARTS = 4;
  test.each(Array.from({ length: PARTS }, (_, i) => i + 1))(
    "has no account but the one they connected, in whatever order things happen (part %i)",
    async (nth) => {
      const reached = { connected: 0, refused: 0 };
      await assertProperty(
        fc.asyncProperty(
          fc.record({
            primary: fc.boolean(),
            service: fc.constantFrom(BY_ID, BY_ITS_OWN),
            apart: fc.constantFrom(...Object.keys(APART)),
            back: fc.constantFrom(...Object.keys(BACK)),
            signedIn: fc.boolean(),
          }),
          fc.array(step, { minLength: 4, maxLength: 12 }),
          async (start, steps) => {
            await begins(start.primary);
            try {
              const both = [
                await serviceOf(start.service),
                await serviceOf(BY_ID),
              ] as const;
              const [first] = both;
              await first.says("e-0");
              if (start.signedIn) {
                const said = first.as("e-0");
                expect(await enters(first.issuer, said)).toBe("in");
              }
              /** By issuer and id: theirs all along, or connected by them. */
              const own = new Set([first.name("e-0")]);
              const onlyTheirs = async () => {
                for (const one of both) await one.acts();
                if ((await accessOf(db, w.member)) !== "in") return;
                const has = await db
                  .select({
                    issuer: loginProviders.issuer,
                    id: loginDirectoryPeople.externalId,
                  })
                  .from(loginDirectoryPeople)
                  .innerJoin(
                    loginProviders,
                    eq(loginProviders.id, loginDirectoryPeople.providerId),
                  )
                  .where(
                    and(
                      eq(loginDirectoryPeople.userId, w.userId),
                      isNull(loginDirectoryPeople.deletedAt),
                    ),
                  );
                expect(
                  has
                    .map((one) => `${one.issuer} ${one.id}`)
                    .filter((name) => !own.has(name)),
                ).toEqual([]);
              };
              await APART[start.apart]?.(first);
              await BACK[start.back]?.();
              await onlyTheirs();
              for (const one of steps) {
                if (one.do === "back") await BACK[one.how]?.();
                else if (one.do === "disables") await press(true);
                else if (one.do === "disconnects") {
                  await db
                    .update(loginMethods)
                    .set(deletedBy(w.userId))
                    .where(
                      and(
                        eq(loginMethods.userId, w.userId),
                        eq(loginMethods.kind, "oidc"),
                      ),
                    );
                } else {
                  const service = both[one.at];
                  const { name } = service;
                  if (one.do === "off") {
                    await service.says(one.id, { active: false });
                  } else if (one.do === "connects") {
                    const said = service.as(one.id);
                    const came = await connects(service.issuer, said);
                    if (came === "linked") {
                      own.add(name(one.id));
                      reached.connected += 1;
                    }
                  } else if (one.do === "enters") {
                    const said = service.as(one.id);
                    const came = await enters(service.issuer, said);
                    if (!own.has(name(one.id))) expect(came).not.toBe("in");
                    if (came === "address_held") reached.refused += 1;
                  } else if (one.do === "renumbers") {
                    await service.renumbers(one.id, one.to);
                  } else if ("id" in one) await service[one.do](one.id);
                  else await service[one.do]();
                }
                await onlyTheirs();
              }
              // Whatever it came to, each account there is tried once more.
              for (const service of both) {
                for (const other of ["e-1", "e-2", "e-3"]) {
                  if (own.has(service.name(other))) continue;
                  const said = service.as(other);
                  expect(await enters(service.issuer, said)).not.toBe("in");
                  await service.says(other);
                  await service.says(other, { active: false });
                }
              }
              await onlyTheirs();
            } finally {
              await client.close();
            }
          },
        ),
        { runs: RUNS, share: { nth, of: PARTS } },
      );
      expect(reached.connected).toBeGreaterThan(0);
      expect(reached.refused).toBeGreaterThan(0);
    },
    120_000,
  );
});

describe("whoever comes back apart from their company account", () => {
  beforeEach(() => begins(), 60_000);
  afterEach(() => client.close());

  const cases = Object.keys(APART).flatMap((apart) =>
    Object.keys(BACK).flatMap((back) =>
      ["an owner", "the primary owner"].map(
        (who) => [apart, back, who] as const,
      ),
    ),
  );
  test.each(cases)(
    "%s, and %s: their address lets nobody in at any provider, and the account they connect does (%s)",
    async (apart, back, who) => {
      if (who === "the primary owner") await primaryIs(w.member);
      const first = await serviceOf(BY_ID);
      await first.says("e-0");
      const other = await serviceOf(BY_ID);
      await APART[apart]?.(first);
      await BACK[back]?.();
      // One the followed provider says is off stays off until it says more.
      if ((await accessOf(db, w.member)) !== "in") {
        await first.unfollows();
        await turnsOn();
      }
      expect(await accessOf(db, w.member)).toBe("in");
      const elsewhere = await seedLoginProvider(db, {
        issuer: BY_ID.issuer(),
      });
      for (const issuer of [first.issuer, other.issuer, elsewhere.issuer]) {
        const said = { subject: "e-1", accountId: null };
        expect(["address_held", "closed"]).toContain(
          await enters(issuer, said),
        );
      }
      await other.says("e-1");
      expect((await rowOf())?.toConnect).toBe(true);
      const said = other.as("e-2");
      expect(await connects(other.issuer, said)).toBe("linked");
      expect(await enters(other.issuer, said)).toBe("in");
      expect((await rowOf())?.toConnect).toBe(false);
      const another = { subject: "e-3", accountId: null };
      expect(await enters(elsewhere.issuer, another)).toBe("address_held");
      await other.says("e-1", { active: false });
      expect(await accessOf(db, w.member)).toBe("in");
    },
  );

  test("an account they connect at one provider leaves what another has with their address apart", async () => {
    const [first, other] = [await serviceOf(BY_ID), await serviceOf(BY_ID)];
    await first.says("e-0");
    await first.renumbers("e-0", "e-9");
    await other.says("e-1");
    expect(await connects(first.issuer, first.as("e-9"))).toBe("linked");
    await first.acts();
    expect((await rowOf())?.unlinkedFromProvider).toBeNull();
    await other.says("e-1", { active: false });
    expect(await accessOf(db, w.member)).toBe("in");
    expect(await enters(other.issuer, other.as("e-1"))).toBe("address_held");
    await first.says("e-9", { active: false });
    expect(await accessOf(db, w.member)).toBe("disabled:login_provider");
  });

  test("whoever has an account there that is on and has their address is taken by it as before", async () => {
    const [first, other] = [await serviceOf(BY_ID), await serviceOf(BY_ID)];
    await first.says("e-0");
    await press(true);
    expect(await press(false)).toBe("changed");
    expect((await rowOf())?.toConnect).toBe(false);
    expect(await enters(other.issuer, other.as("e-1"))).toBe("in");
  });

  test.each([
    ["an owner turns them on", () => press(true), turnsOn],
    ["they take an invite", () => press(true), byInvite],
    [
      "they use the server operator's link",
      () =>
        db
          .update(memberships)
          .set({ blockedAt: new Date(), blockedVia: "slack" })
          .where(eq(memberships.userId, w.userId)),
      byOperatorLink,
    ],
  ])(
    "had an account at a provider deleted since: once off, %s and their address is held",
    async (_how, ends, back) => {
      const first = await serviceOf(BY_ID);
      await first.says("e-0");
      await first.deletes();
      const elsewhere = await seedLoginProvider(db, { issuer: BY_ID.issuer() });
      await ends();
      expect(await accessOf(db, w.member)).not.toBe("in");
      await back();
      expect(await accessOf(db, w.member)).toBe("in");
      const said = { subject: "e-1", accountId: null };
      expect(await enters(elsewhere.issuer, said)).toBe("address_held");
    },
  );

  test("an account on the list signs in by its id once it is followed no more", async () => {
    const first = await serviceOf(BY_ID);
    await first.says("e-0", { active: false });
    await first.unfollows();
    expect(await press(false)).toBe("changed");
    expect(await enters(first.issuer, first.as("e-1"))).toBe("address_held");
    expect(await enters(first.issuer, first.as("e-0"))).toBe("in");
  });

  test("at Google too, whose account was deleted there", async () => {
    const d = await directory(db, key, admin, "google");
    await d.hears(google("1", [address], true));
    await d.hears(google("1", [address], false, true));
    await d.admin.disconnect({ providerId: d.providerId, audit: d.audit() });
    expect(await press(false)).toBe("changed");
    const said = { subject: "2", accountId: null };
    expect(await enters(d.provider.issuer, said)).toBe("address_held");
  });

  test("an account found by their address while they were off is let go within a round of the news", async () => {
    const first = await serviceOf(BY_ID);
    await press(true);
    const takes = await invited();
    await first.says("e-1");
    await takes();
    expect(await accessOf(db, w.member)).toBe("in");
    await first.acts();
    await first.says("e-1", { active: false });
    expect(await accessOf(db, w.member)).toBe("in");
    expect((await rowOf())?.unlinkedFromProvider).toBe("Hanbit SSO");
  });
});

describe("who has to connect an account themselves once a provider is deleted", () => {
  beforeEach(() => begins(), 60_000);
  afterEach(() => client.close());
  const named = async (first: At) =>
    (await toConnectOnceDeleted(db, first.d.providerId)).map(
      ({ email, stuck }) => ({ email, stuck }),
    );

  test("is nobody while everybody's account there is theirs", async () => {
    const first = await serviceOf(BY_ID);
    await first.says("e-0");
    expect(await named(first)).toEqual([]);
  });

  test("is whoever's address is held by it, and whether nothing else lets them in", async () => {
    const first = await serviceOf(BY_ID);
    await first.says("e-0");
    await first.renumbers("e-0", "e-9");
    expect(await named(first)).toEqual([{ email: address, stuck: false }]);
    await db
      .update(users)
      .set({ passwordHash: null })
      .where(eq(users.id, w.userId));
    expect(await named(first)).toEqual([{ email: address, stuck: true }]);
    await press(true);
    expect(await named(first)).toEqual([]);
  });

  test("is nobody who signs in at another provider that is on, and whoever only does at this one", async () => {
    const [first, other] = [await serviceOf(BY_ID), await serviceOf(BY_ID)];
    await first.says("e-0");
    await first.renumbers("e-0", "e-9");
    expect(await connects(other.issuer, other.as("e-1"))).toBe("linked");
    expect(await named(first)).toEqual([]);
    expect(await named(other)).toEqual([{ email: address, stuck: false }]);
  });
});
