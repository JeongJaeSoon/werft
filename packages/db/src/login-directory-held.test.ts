// Whoever came back apart from their company account: no account is theirs, and
// nobody signs in as them, by their address. Only the account they connect
// themselves is theirs, whatever happens to the providers and in what order.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { type Caller, SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import { and, eq, isNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { addressGivenAway } from "./access-control/company-accounts.ts";
import {
  bootstrapAdmin,
  consumePasswordReset,
  createWebSession,
  issueOperatorPasswordReset,
  signInWithExternalIdentity,
} from "./access-control/identity.ts";
import { disableLoginProvidersAsOperator } from "./access-control/login-providers.ts";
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
  unlinkedMembers,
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
import { acting, idOf, person as member } from "./testing/people.ts";
import { liveSetupLinkHash } from "./testing/setup-link.ts";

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
type Service = {
  kind: "scim" | "google";
  issuer: () => string;
  as: (id: string) => Said;
};
const BY_ID: Service = {
  kind: "scim",
  issuer: () => `https://${randomUUID()}.example.invalid`,
  as: (id) => ({ subject: id, accountId: null }),
};
const BY_ITS_OWN: Service = {
  kind: "scim",
  issuer: () => `https://login.microsoftonline.com/${randomUUID()}/v2.0`,
  as: (id) => ({ subject: `sub-${id}`, accountId: id }),
};
const GOOGLE: Service = { ...BY_ID, kind: "google" };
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

/** No owner is left in, as the server's operator may then recover one. */
const nobodyIsIn = () =>
  db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    await tx.update(memberships).set({ disabledAt: new Date() });
  });
async function byRecovery() {
  await nobodyIsIn();
  await bootstrapAdmin(db, {
    requestId: randomUUID(),
    setupTokenHash: await liveSetupLinkHash(db),
    userId: randomUUID(),
    email: address,
    displayName: "Kim",
    passwordHash: `argon2id$${randomUUID()}`,
    loginMethodId: randomUUID(),
    workspaceId: randomUUID(),
    workspaceSlug: "acme",
    workspaceName: "Acme",
    receiptId: randomUUID(),
  });
  await db
    .update(memberships)
    .set({ disabledAt: null })
    .where(eq(memberships.userId, idOf(admin)));
  keeper = w.member;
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
  const isGoogle = service.kind === "google";
  const follow = () => directory(db, key, keeper, service.kind, issuer);
  let d: Followed | null = await follow();
  let company = 1;
  const audit = () => ({
    userId: idOf(keeper),
    workspaceId: w.workspaceId,
    receiptId: randomUUID(),
    requestId: randomUUID(),
  });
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
  const hears = (
    id: string,
    over: { active?: boolean; address?: string; deleted?: boolean } = {},
  ) =>
    live((now) =>
      now.hears(
        google(
          numberOf(id),
          [over.address ?? address],
          over.active ?? true,
          over.deleted,
        ),
      ),
    );
  const follows = () =>
    live((now) =>
      isGoogle
        ? now.connect(`C-${company}`)
        : now.admin.setScimToken({
            providerId: now.providerId,
            tokenHash: randomBytes(32),
            audit: audit(),
          }),
    );
  const unfollows = () =>
    live((now) =>
      now.admin.disconnect({ providerId: now.providerId, audit: audit() }),
    );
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
      if (isGoogle) return void (await hears(id, over));
      const at = listed.get(id);
      if (at !== undefined) return void (await place(at, said(id, over)));
      const added = await live((now) =>
        now.store.addPerson(now.providerId, said(id, over)),
      );
      if (added && typeof added === "object") listed.set(id, added.id);
    },
    async renumbers(id: string, to: string) {
      if (isGoogle) {
        await hears(id, { active: false, deleted: true });
        return void (await hears(to));
      }
      const at = listed.get(id);
      if (at === undefined || listed.has(to)) return;
      await place(at, said(to));
      listed.delete(id);
      listed.set(to, at);
    },
    async removes(id: string) {
      if (isGoogle) {
        return void (await hears(id, { active: false, deleted: true }));
      }
      const at = listed.get(id);
      if (at === undefined) return;
      await live((now) => now.store.removePerson(now.providerId, at));
      listed.delete(id);
    },
    unfollows,
    follows,
    /** Another Google company is connected; elsewhere, it is followed anew. */
    async movesCompany() {
      company += 1;
      if (!isGoogle) await unfollows();
      await follows();
    },
    turnsOff: () =>
      live((now) => store().disable({ id: now.providerId, audit: audit() })),
    operatorTurnsOff: () =>
      live((now) =>
        disableLoginProvidersAsOperator(db, { id: now.providerId }),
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
        const of = () => ({ id: now.providerId, audit: audit() });
        await store().disable(of());
        const gone = await store().delete(of());
        if (gone.outcome !== "deleted") throw new Error(gone.outcome);
      });
      d = null;
      listed.clear();
    },
    async registersAnew(followed = true) {
      if (d !== null) return;
      if (followed) d = await follow();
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
  "the server's operator recovers them as an owner": byRecovery,
};

/** Every way what a provider said is forgotten. */
const FORGOTTEN: [string, Service, (at: At) => Promise<unknown>][] = [
  ["followed no more", BY_ID, (at) => at.unfollows()],
  ["followed no more, Google", GOOGLE, (at) => at.unfollows()],
  ["turned off", BY_ID, (at) => at.turnsOff()],
  ["turned off, Google", GOOGLE, (at) => at.turnsOff()],
  ["turned off by the operator", BY_ID, (at) => at.operatorTurnsOff()],
  ["deleted", BY_ID, (at) => at.deletes()],
  ["connected to another company", GOOGLE, (at) => at.movesCompany()],
];
/** Whose the member's address is there too, or instead, while they are in. */
const SHARED: Record<string, (at: At) => Promise<unknown>> = {
  "another account has their address, and theirs another": async (at) => {
    await at.says("e-0", { address: MOVED });
    await at.says("e-1");
  },
  "another account has their address beside theirs": (at) => at.says("e-1"),
};
/** Each of the two, and from then on in whatever order. */
const STARTS: Record<string, (at: At) => Promise<unknown>> = {
  ...APART,
  ...Object.fromEntries(
    Object.entries(SHARED).flatMap(([shared, makes]) =>
      FORGOTTEN.map(([how, , forget]) => [
        `${shared}; ${how}`,
        async (at: At) => {
          await makes(at);
          await forget(at);
        },
      ]),
    ),
  ),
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
        | "operatorTurnsOff"
        | "turnsOn"
        | "deletes"
        | "movesCompany"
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
        "operatorTurnsOff" as const,
        "turnsOn" as const,
        "deletes" as const,
        "movesCompany" as const,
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
  const RUNS = 160;
  const PARTS = 4;
  test.each(Array.from({ length: PARTS }, (_, i) => i + 1))(
    "has no account but the one they connected, in whatever order things happen (part %i)",
    async (nth) => {
      const reached = { connected: 0, refused: 0 };
      await assertProperty(
        fc.asyncProperty(
          fc.record({
            primary: fc.boolean(),
            service: fc.constantFrom(BY_ID, BY_ITS_OWN, GOOGLE),
            apart: fc.constantFrom(...Object.keys(STARTS)),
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
              await STARTS[start.apart]?.(first);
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
        // One case takes about a quarter of a second, and an order that goes
        // wrong may come up once in a hundred: the daily job's 8 s runs 30.
        { runs: RUNS, share: { nth, of: PARTS }, dailyTimeLimitMs: 60_000 },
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
    ["the operator recovers them as an owner", nobodyIsIn, byRecovery],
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

  test("the primary owner, let in by the operator's link while the company has them off: their address lets nobody in elsewhere", async () => {
    await primaryIs(w.member);
    const [first, other] = [await serviceOf(BY_ID), await serviceOf(BY_ID)];
    await first.says("e-0");
    await first.says("e-0", { active: false });
    expect(await accessOf(db, w.member)).toBe("blocked:login_provider");
    await byOperatorLink();
    expect(await accessOf(db, w.member)).toBe("in");
    expect(await enters(other.issuer, other.as("e-1"))).toBe("address_held");
  });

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

describe("whoever is in as what their provider said is forgotten", () => {
  beforeEach(() => begins(), 60_000);
  afterEach(() => client.close());
  /** Open again to sign in at, followed or not. */
  const opens = async (at: At) => {
    await at.registersAnew(false);
    await at.turnsOn();
  };

  const shapes: Record<string, (at: At) => Promise<unknown>> = {
    ...SHARED,
    "their account has another address": (at) =>
      at.says("e-0", { address: MOVED }),
    "an account of another member has their address beside theirs": async (
      at,
    ) => {
      const second = await member(db, w.workspaceId, "member");
      await at.says("e-1", { address: addressOf(second) });
      await at.says("e-1");
    },
    "one of another member's had it as it was deleted there": async (at) => {
      const second = await member(db, w.workspaceId, "member");
      await at.says("e-1", { address: addressOf(second) });
      await at.says("e-1");
      await at.removes("e-1");
    },
  };
  test.each(
    FORGOTTEN.flatMap(([how, service, forget]) =>
      Object.entries(shapes).flatMap(([shape, makes]) =>
        ["a member", "the primary owner"].map(
          (who) => [shape, how, who, service, makes, forget] as const,
        ),
      ),
    ),
  )(
    "%s, %s: their address lets nobody in anywhere, and the account they connect does (%s)",
    async (_shape, _how, who, service, makes, forget) => {
      if (who === "the primary owner") await primaryIs(w.member);
      const [first, other] = [await serviceOf(service), await serviceOf(BY_ID)];
      await first.says("e-0");
      await makes(first);
      expect(await enters(first.issuer, first.as("e-1"))).toBe("address_held");
      await forget(first);
      expect(await accessOf(db, w.member)).toBe("in");
      expect((await rowOf())?.toConnect).toBe(true);
      await opens(first);
      const { issuer } = await seedLoginProvider(db, {
        issuer: BY_ID.issuer(),
      });
      for (const at of [first.issuer, other.issuer, issuer]) {
        expect(await enters(at, first.as("e-1"))).toBe("address_held");
      }
      expect(await connects(other.issuer, other.as("e-2"))).toBe("linked");
      expect(await enters(other.issuer, other.as("e-2"))).toBe("in");
    },
  );

  test.each(
    FORGOTTEN.flatMap(([how, service, forget]) =>
      [
        "none has it",
        "one that is off has it",
        "one had it and is deleted",
      ].map((beside) => [how, beside, service, forget] as const),
    ),
  )(
    "%s: whose address their own account alone has is taken by it as before (of the others, %s)",
    async (_how, beside, service, forget) => {
      const [first, other] = [await serviceOf(service), await serviceOf(BY_ID)];
      const another = beside !== "none has it";
      if (another) await first.says("e-1", { address: MOVED, active: false });
      await first.says("e-0");
      if (another) await first.says("e-1", { active: false });
      if (beside === "one had it and is deleted") await first.removes("e-1");
      await forget(first);
      expect((await rowOf())?.toConnect).toBe(false);
      await first.deletes();
      expect(await enters(other.issuer, other.as("e-2"))).toBe("in");
    },
  );

  test("one that had it and is deleted does not count either before their own is said again", async () => {
    const [first, other] = [await serviceOf(BY_ID), await serviceOf(BY_ID)];
    await first.says("e-0");
    await first.unfollows();
    await first.follows();
    await first.says("e-1");
    await first.removes("e-1");
    await first.unfollows();
    expect((await rowOf())?.toConnect).toBe(false);
    expect(await enters(other.issuer, other.as("e-2"))).toBe("in");
  });

  test("their address is known to be held whichever read of it the list is forgotten between", async () => {
    let reads = 0;
    for (let nth = 1; nth === 1 || reads >= nth; nth++) {
      const first = await serviceOf(BY_ID);
      await db.delete(unlinkedMembers);
      await first.says("e-0");
      await first.says("e-0", { address: MOVED });
      reads = 0;
      const between = new Proxy(db, {
        get: (target, name) =>
          name === "select" || name === "$count"
            ? (...args: unknown[]) => {
                reads += 1;
                const read = Reflect.apply(target[name], target, args);
                return reads === nth ? after(read, first.unfollows) : read;
              }
            : Reflect.get(target, name),
      });
      const who = { address, userId: w.userId };
      expect(await addressGivenAway(between, who)).toBe(first.d.providerId);
      await first.deletes();
    }
    expect(reads).toBeGreaterThan(1);
  });
  /** The query, asked once `first` is done. */
  function after(query: object, first: () => Promise<unknown>): object {
    return new Proxy(query, {
      get(target, name) {
        const value = Reflect.get(target, name);
        if (typeof value !== "function") return value;
        if (name === "then") {
          return (...on: unknown[]) =>
            first().then(() => Reflect.apply(value, target, on));
        }
        return (...args: unknown[]) =>
          after(Reflect.apply(value, target, args), first);
      },
    });
  }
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
