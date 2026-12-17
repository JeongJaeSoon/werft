import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  CREDENTIAL_LIFETIME_DEFAULT_DAYS,
  type UpdateCredentialLifetimesRequest,
} from "@werft-ai/contracts";
import type { Caller } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { apiKeys, receipts, webSessions, workspaces } from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { allowOf } from "../testing/member-manage-allow.ts";
import { idOf, person } from "../testing/people.ts";
import {
  createApiKey,
  createApiKeyWithinLifetime,
  findApiKey,
} from "./api-key-records.ts";
import { createPostgresWorkspaceKeyStore } from "./api-keys.ts";
import { createWebSession } from "./identity.ts";
import {
  listLoginSessions,
  renewWebSession,
  resolveWebSession,
} from "./login-sessions.ts";
import { createPostgresLoginSettingsStore } from "./login-settings.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const SESSION_TTL_MS = 14 * DAY_MS;
const RENEW_AFTER_MS = 60 * 60 * 1000;

let client: PGlite;
let db: Database;
let workspaceId: string;
let admin: Caller;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  workspaceId = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: "acme", name: "Acme" });
  admin = await person(db, workspaceId, "admin");
});

afterEach(async () => {
  await client.close();
});

const settings = () => createPostgresLoginSettingsStore(db);

const save = (change: UpdateCredentialLifetimesRequest) =>
  settings().setCredentialLifetimes({
    change,
    audit: {
      userId: idOf(admin),
      workspaceId,
      receiptId: randomUUID(),
      requestId: randomUUID(),
    },
  });

const daysFromNow = (days: number) => new Date(Date.now() + days * DAY_MS);

/** Within a minute of `days` from now: the stores count from the database clock. */
function expectDaysOut(at: Date | null | undefined, days: number) {
  expect(at).toBeInstanceOf(Date);
  expect(
    Math.abs((at as Date).getTime() - daysFromNow(days).getTime()),
  ).toBeLessThan(60_000);
}

describe("the installation's credential lifetimes", () => {
  test("an installation starts at 90 days for a sign-in and the organization admin key, 365 for the other keys", async () => {
    expect(await settings().readCredentialLifetimes()).toEqual(
      CREDENTIAL_LIFETIME_DEFAULT_DAYS,
    );
  });

  test("a change names its kinds, leaves the rest, and writes one receipt with every kind before and after", async () => {
    const after = await save({
      web_session_max_days: 30,
      agent_key_max_days: null,
    });
    const expected = {
      ...CREDENTIAL_LIFETIME_DEFAULT_DAYS,
      web_session_max_days: 30,
      agent_key_max_days: null,
    };
    expect(after).toEqual(expected);
    expect(await settings().readCredentialLifetimes()).toEqual(expected);
    const written = await db
      .select({
        ownerId: receipts.ownerId,
        status: receipts.status,
        result: receipts.result,
        actor: receipts.actor,
      })
      .from(receipts)
      .where(eq(receipts.operation, "set_credential_lifetimes"));
    expect(written).toEqual([
      {
        ownerId: workspaceId,
        status: "succeeded",
        result: { before: CREDENTIAL_LIFETIME_DEFAULT_DAYS, after: expected },
        actor: {
          principal: { kind: "user", id: idOf(admin) },
          actor_user_id: idOf(admin),
          agent_id: null,
        },
      },
    ]);

    // Saving what is already stored is a receipt too.
    await save({ web_session_max_days: 30 });
    expect(
      await db.$count(
        receipts,
        eq(receipts.operation, "set_credential_lifetimes"),
      ),
    ).toBe(2);
  });

  test("the organization admin key lifetime cannot be set to no maximum", async () => {
    const stored = (value: string) =>
      client.query(`UPDATE login_settings SET ${value}`);
    await expect(stored("org_admin_key_max_days = NULL")).rejects.toThrow(
      /org_admin_key_max_days/,
    );
    await stored("web_session_max_days = NULL, personal_key_max_days = NULL");
    await stored("agent_key_max_days = NULL, operator_key_max_days = NULL");
    for (const days of [0, 366]) {
      for (const column of [
        "web_session_max_days",
        "personal_key_max_days",
        "agent_key_max_days",
        "operator_key_max_days",
        "org_admin_key_max_days",
      ]) {
        await expect(
          stored(`${column} = ${days}`),
          `${column} = ${days}`,
        ).rejects.toThrow(/login_settings_lifetime_days_check/);
      }
    }
  });
});

describe("keys that exist are not changed until an admin applies the lifetime to them", () => {
  async function personalKey(input: {
    expiresAt: Date | null;
    createdAt?: Date;
  }) {
    const id = randomUUID();
    const keyHash = new Uint8Array(randomBytes(32));
    await db.insert(apiKeys).values({
      id,
      keyHash,
      ownerId: workspaceId,
      workspaceId,
      scopes: ["sessions:read"],
      kind: "personal",
      createdByUserId: idOf(admin),
      expiresAt: input.expiresAt,
      ...(input.createdAt ? { createdAt: input.createdAt } : {}),
    });
    return { id, keyHash };
  }

  const expiries = async () =>
    (
      await db
        .select({ id: apiKeys.id, expiresAt: apiKeys.expiresAt })
        .from(apiKeys)
        .orderBy(apiKeys.id)
    ).map((row) => [row.id, row.expiresAt?.toISOString() ?? null]);

  test("changing a lifetime leaves every existing key's expiry as it was", async () => {
    await personalKey({ expiresAt: null });
    await personalKey({ expiresAt: daysFromNow(2000) });
    await personalKey({ expiresAt: daysFromNow(10) });
    const before = await expiries();
    expect(before.map(([, expiresAt]) => expiresAt === null)).toContain(true);

    await save({
      personal_key_max_days: 1,
      agent_key_max_days: 1,
      operator_key_max_days: 1,
      org_admin_key_max_days: 1,
      web_session_max_days: 1,
    });
    expect(await expiries()).toEqual(before);

    await save({ personal_key_max_days: null });
    expect(await expiries()).toEqual(before);
  });

  test("a key issued with no expiry still authenticates after its kind's lifetime is lowered", async () => {
    const old = await personalKey({
      expiresAt: null,
      createdAt: daysFromNow(-400),
    });
    const far = await personalKey({
      expiresAt: daysFromNow(2000),
      createdAt: daysFromNow(-400),
    });
    expect((await findApiKey(db, old.keyHash))?.id).toBe(old.id);

    await save({ personal_key_max_days: 1 });

    expect((await findApiKey(db, old.keyHash))?.id).toBe(old.id);
    expect((await findApiKey(db, far.keyHash))?.id).toBe(far.id);
  });
});

describe("an admin's apply gives the keys with no expiry one 30 days out", () => {
  let agentId: string;
  let otherWorkspaceId: string;

  beforeEach(async () => {
    agentId = await fixtureAgent(db, {
      id: randomUUID(),
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: "bot",
      name: "bot",
    });
    otherWorkspaceId = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: otherWorkspaceId, slug: "other", name: "Other" });
  });

  async function key(input: {
    kind: "personal" | "agent" | "operator";
    expiresAt?: Date | null;
    revokedAt?: Date;
    lastUsedAt?: Date;
    inWorkspace?: string;
  }) {
    const id = randomUUID();
    const keyHash = new Uint8Array(randomBytes(32));
    const keyWorkspace = input.inWorkspace ?? workspaceId;
    await db.insert(apiKeys).values({
      id,
      keyHash,
      scopes: ["sessions:read"],
      kind: input.kind,
      expiresAt: input.expiresAt ?? null,
      revokedAt: input.revokedAt ?? null,
      lastUsedAt: input.lastUsedAt ?? null,
      ...(input.kind === "operator"
        ? { ownerId: "owner-a" }
        : {
            ownerId: keyWorkspace,
            workspaceId: keyWorkspace,
            createdByUserId: idOf(admin),
            ...(input.kind === "agent" ? { agentId } : {}),
          }),
    });
    return { id, keyHash };
  }

  const apply = (receiptId = randomUUID()) =>
    settings().applyCredentialLifetimes({
      userId: idOf(admin),
      workspaceId,
      receiptId,
      requestId: randomUUID(),
    });

  const stored = async (id: string) => {
    const [row] = await db
      .select({
        expiresAt: apiKeys.expiresAt,
        lifetimeAppliedAt: apiKeys.lifetimeAppliedAt,
      })
      .from(apiKeys)
      .where(eq(apiKeys.id, id));
    return row;
  };

  const applyReceipts = () =>
    db
      .select({ ownerId: receipts.ownerId, result: receipts.result })
      .from(receipts)
      .where(eq(receipts.operation, "apply_credential_lifetimes"));

  test("apply moves the live personal and agent keys with no expiry, marks them, and leaves every other key as it was", async () => {
    const far = daysFromNow(2000);
    const moved = [
      await key({ kind: "personal" }),
      await key({ kind: "agent" }),
    ];
    const kept = [
      await key({ kind: "personal", expiresAt: far }),
      await key({ kind: "personal", revokedAt: daysFromNow(-1) }),
      await key({ kind: "operator" }),
      await key({ kind: "personal", inWorkspace: otherWorkspaceId }),
    ];
    const keptBefore = await Promise.all(kept.map(({ id }) => stored(id)));

    const receiptId = randomUUID();
    const applied = await apply(receiptId);

    expect(applied).toEqual({
      personal: 1,
      agent: 1,
      expires_at: expect.any(String),
      receipt_id: receiptId,
    });
    expectDaysOut(new Date(applied.expires_at), 30);
    for (const { id, keyHash } of moved) {
      const row = await stored(id);
      expect(row?.expiresAt?.toISOString()).toBe(applied.expires_at);
      expect(row?.lifetimeAppliedAt).toBeInstanceOf(Date);
      // Thirty days of grace: it still authenticates today.
      expect((await findApiKey(db, keyHash))?.id).toBe(id);
    }
    expect(await Promise.all(kept.map(({ id }) => stored(id)))).toEqual(
      keptBefore,
    );
    expect(keptBefore.map((row) => row?.lifetimeAppliedAt)).toEqual([
      null,
      null,
      null,
      null,
    ]);
    expect(await applyReceipts()).toEqual([
      {
        ownerId: workspaceId,
        result: { personal: 1, agent: 1, expires_at: applied.expires_at },
      },
    ]);

    // Its owner's key list carries the mark.
    const listed = await createPostgresWorkspaceKeyStore(db).find(
      workspaceId,
      moved[0]?.id ?? "",
    );
    expect(listed?.lifetimeAppliedAt).toBeInstanceOf(Date);
  });

  test("apply leaves a kind with no maximum alone, and one with nothing left to move writes nothing", async () => {
    const personal = await key({ kind: "personal" });
    const agent = await key({ kind: "agent" });
    await save({ personal_key_max_days: null });

    const applied = await apply();
    expect([applied.personal, applied.agent]).toEqual([0, 1]);
    expect(await stored(personal.id)).toEqual({
      expiresAt: null,
      lifetimeAppliedAt: null,
    });
    expect((await stored(agent.id))?.expiresAt).toBeInstanceOf(Date);

    const again = await apply();
    expect(again).toEqual({
      personal: 0,
      agent: 0,
      expires_at: expect.any(String),
      receipt_id: null,
    });
    expect(await applyReceipts()).toHaveLength(1);
  });

  test("apply counts the thirty days and marks the keys on the database clock, not the API's", async () => {
    const { id } = await key({ kind: "personal" });
    // Only the API's `new Date()` runs ten days ahead: PGlite's
    // clock_timestamp() reads Date.now() in this same process.
    const RealDate = Date;
    class AheadDate extends RealDate {
      constructor(...args: unknown[]) {
        super(
          ...((args.length === 0 ? [RealDate.now() + 10 * DAY_MS] : args) as [
            number,
          ]),
        );
      }
    }
    globalThis.Date = AheadDate as DateConstructor;
    let applied: Awaited<ReturnType<typeof apply>>;
    try {
      applied = await apply();
    } finally {
      globalThis.Date = RealDate;
    }
    const now = (await dbNow(db)).getTime();
    expect(
      Math.abs(new Date(applied.expires_at).getTime() - (now + 30 * DAY_MS)),
    ).toBeLessThan(60_000);
    const marked = (await stored(id))?.lifetimeAppliedAt?.getTime() ?? 0;
    expect(Math.abs(marked - now)).toBeLessThan(60_000);
  });

  test("the preview counts what apply would move with the latest use among them, and the key CLI's keys apart", async () => {
    const latest = daysFromNow(-1);
    await key({ kind: "personal", lastUsedAt: daysFromNow(-5) });
    await key({ kind: "personal", lastUsedAt: latest });
    await key({ kind: "personal", expiresAt: daysFromNow(10) });
    await key({ kind: "personal", revokedAt: daysFromNow(-1) });
    await key({ kind: "personal", inWorkspace: otherWorkspaceId });
    await key({ kind: "agent" });
    await key({ kind: "operator" });
    await key({ kind: "operator", expiresAt: daysFromNow(10) });

    const preview = () =>
      settings().previewCredentialLifetimeApply(workspaceId);
    expect(await preview()).toEqual({
      personal: { count: 2, last_used_at: latest.toISOString() },
      agent: { count: 1, last_used_at: null },
      operator_without_expiry: 1,
    });

    await save({ agent_key_max_days: null });
    expect((await preview()).agent).toBeNull();

    await apply();
    expect(await preview()).toEqual({
      personal: { count: 0, last_used_at: null },
      agent: null,
      operator_without_expiry: 1,
    });
  });
});

describe("a key's expiry is put on it when it is issued", () => {
  const issue = (expiresAt: Date | null, agentId: string | null = null) =>
    createPostgresWorkspaceKeyStore(db).issue({
      decision: allowOf({
        workspaceId,
        actorUserId: idOf(admin),
        action: "api_key.manage_own",
      }),
      principal: admin,
      id: randomUUID(),
      workspaceId,
      keyHash: new Uint8Array(randomBytes(32)),
      kind: agentId === null ? "personal" : "agent",
      name: null,
      agentId,
      createdByUserId: idOf(admin),
      scopes: ["sessions:read"],
      expiresAt,
      receiptId: randomUUID(),
      issuerRoles: ["admin", "member"],
    });

  const issuedExpiry = async (expiresAt: Date | null) => {
    const result = await issue(expiresAt);
    if (result.outcome !== "issued") throw new Error(result.outcome);
    const [stored] = await db
      .select({ expiresAt: apiKeys.expiresAt })
      .from(apiKeys)
      .where(eq(apiKeys.id, result.key.id));
    expect(stored?.expiresAt).toEqual(result.key.expiresAt);
    return result.key.expiresAt;
  };

  test("a blank expiry is filled with 90 days, or the kind's maximum when that is shorter", async () => {
    expectDaysOut(await issuedExpiry(null), 90);
    await save({ personal_key_max_days: 30 });
    expectDaysOut(await issuedExpiry(null), 30);
    // Another kind's maximum is not this kind's.
    await save({ personal_key_max_days: 365, agent_key_max_days: 5 });
    expectDaysOut(await issuedExpiry(null), 90);
  });

  test("an expiry beyond the kind's maximum is refused and issues no key", async () => {
    expect(await issue(daysFromNow(366))).toEqual({
      outcome: "expiry_beyond_lifetime",
      maxDays: 365,
    });
    await save({ personal_key_max_days: 30 });
    expect(await issue(daysFromNow(31))).toEqual({
      outcome: "expiry_beyond_lifetime",
      maxDays: 30,
    });
    expect(await db.$count(apiKeys)).toBe(0);
    expect(
      await db.$count(receipts, eq(receipts.operation, "create_api_key")),
    ).toBe(0);

    const inside = daysFromNow(29);
    expect((await issuedExpiry(inside))?.toISOString()).toBe(
      inside.toISOString(),
    );
  });

  test("an agent's key takes the agent kind's maximum, not the personal kind's", async () => {
    const agentId = await fixtureAgent(db, {
      id: randomUUID(),
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: "bot",
      name: "bot",
    });
    await save({ personal_key_max_days: 365, agent_key_max_days: 5 });

    const blank = await issue(null, agentId);
    if (blank.outcome !== "issued") throw new Error(blank.outcome);
    expect(blank.key.kind).toBe("agent");
    expectDaysOut(blank.key.expiresAt, 5);

    expect(await issue(daysFromNow(6), agentId)).toEqual({
      outcome: "expiry_beyond_lifetime",
      maxDays: 5,
    });
    expect(await db.$count(apiKeys)).toBe(1);
  });

  test("with no maximum set, a blank expiry stays blank and a far expiry stands", async () => {
    await save({ personal_key_max_days: null });
    expect(await issuedExpiry(null)).toBeNull();
    const far = daysFromNow(5000);
    expect((await issuedExpiry(far))?.toISOString()).toBe(far.toISOString());
  });

  test("the key CLI's key takes its own kind's maximum, and one asked past it is not made", async () => {
    const cliKey = (kind: "operator" | "personal", expiresInDays?: number) =>
      createApiKeyWithinLifetime(db, {
        id: randomUUID(),
        ownerId: kind === "operator" ? "owner-a" : workspaceId,
        keyHash: new Uint8Array(randomBytes(32)),
        scopes: ["sessions:read"],
        kind,
        ...(kind === "personal"
          ? { workspaceId, createdByUserId: idOf(admin) }
          : {}),
        ...(expiresInDays === undefined ? {} : { expiresInDays }),
      });
    const expiryOf = async (
      ...args: Parameters<typeof cliKey>
    ): Promise<Date | null> => {
      const made = await cliKey(...args);
      if (!("expiresAt" in made)) throw new Error("not made");
      return made.expiresAt;
    };

    expectDaysOut(await expiryOf("operator"), 90);
    expectDaysOut(await expiryOf("operator", 200), 200);
    expectDaysOut(await expiryOf("operator", 365), 365);
    expect(await cliKey("operator", 366)).toEqual({ beyondMaxDays: 365 });

    await save({ operator_key_max_days: 10, personal_key_max_days: null });
    expectDaysOut(await expiryOf("operator"), 10);
    expect(await cliKey("operator", 11)).toEqual({ beyondMaxDays: 10 });
    expect(await expiryOf("personal")).toBeNull();
    expectDaysOut(await expiryOf("personal", 2000), 2000);

    const stored = await db
      .select({ expiresAt: apiKeys.expiresAt })
      .from(apiKeys);
    // The two refused ones made no row.
    expect(stored).toHaveLength(6);
  });

  test("a key made without the lifetime, as tests and older code do, keeps what it was given", async () => {
    const id = randomUUID();
    await createApiKey(db, {
      id,
      ownerId: "owner-a",
      keyHash: new Uint8Array(randomBytes(32)),
      scopes: ["sessions:read"],
    });
    const [stored] = await db
      .select({ expiresAt: apiKeys.expiresAt })
      .from(apiKeys)
      .where(eq(apiKeys.id, id));
    expect(stored?.expiresAt).toBeNull();
  });
});

describe("a sign-in ends at its maximum, counted from when it was made", () => {
  async function session(input: {
    signedInDaysAgo: number;
    expiresInDays: number;
    lastSeenHoursAgo?: number;
  }) {
    const id = randomUUID();
    const tokenHash = new Uint8Array(randomBytes(32));
    await db.insert(webSessions).values({
      id,
      userId: idOf(admin),
      tokenHash,
      createdAt: daysFromNow(-input.signedInDaysAgo),
      expiresAt: daysFromNow(input.expiresInDays),
      lastSeenAt: new Date(
        Date.now() - (input.lastSeenHoursAgo ?? 0) * 60 * 60 * 1000,
      ),
    });
    return { id, tokenHash };
  }

  test("a sign-in older than the maximum resolves to nothing while its sliding expiry is still ahead", async () => {
    const old = await session({ signedInDaysAgo: 91, expiresInDays: 10 });
    const recent = await session({ signedInDaysAgo: 89, expiresInDays: 10 });

    expect(await resolveWebSession(db, old.tokenHash)).toBeNull();
    const resolved = await resolveWebSession(db, recent.tokenHash);
    expect(resolved?.sessionId).toBe(recent.id);
    // What it says of its end is the maximum's, a day off, not the ten days
    // the row slid to.
    expectDaysOut(resolved?.expiresAt, 1);

    const listed = await listLoginSessions(db, idOf(admin));
    expect(listed.map(({ id }): string => id)).toEqual([recent.id]);
    expectDaysOut(listed[0]?.expiresAt, 1);
  });

  test("renewal never slides past sign-in plus the maximum", async () => {
    const near = await session({
      signedInDaysAgo: 85,
      expiresInDays: 3,
      lastSeenHoursAgo: 2,
    });
    const fresh = await session({
      signedInDaysAgo: 1,
      expiresInDays: 3,
      lastSeenHoursAgo: 2,
    });

    expectDaysOut(
      await renewWebSession(db, near.id, SESSION_TTL_MS, RENEW_AFTER_MS),
      5,
    );
    expectDaysOut(
      await renewWebSession(db, fresh.id, SESSION_TTL_MS, RENEW_AFTER_MS),
      14,
    );
  });

  test("a new sign-in's first expiry is the maximum when that is shorter than the sliding 14 days", async () => {
    const signIn = async () => {
      const made = await createWebSession(db, {
        id: randomUUID(),
        userId: idOf(admin),
        verifiedPasswordHash: "argon2id$placeholder",
        tokenHash: new Uint8Array(randomBytes(32)),
        ttlMs: SESSION_TTL_MS,
        userAgent: null,
        maxLive: 10,
      });
      return made?.expiresAt;
    };
    expectDaysOut(await signIn(), 14);
    await save({ web_session_max_days: 7 });
    expectDaysOut(await signIn(), 7);
  });

  test("a lowered maximum holds at the next request of a sign-in that exists", async () => {
    const existing = await session({ signedInDaysAgo: 40, expiresInDays: 10 });
    expect((await resolveWebSession(db, existing.tokenHash))?.sessionId).toBe(
      existing.id,
    );

    await save({ web_session_max_days: 30 });
    expect(await resolveWebSession(db, existing.tokenHash)).toBeNull();

    await save({ web_session_max_days: 41 });
    expect((await resolveWebSession(db, existing.tokenHash))?.sessionId).toBe(
      existing.id,
    );
  });

  test("with no maximum set, an old sign-in resolves and renewal slides as before", async () => {
    await save({ web_session_max_days: null });
    const old = await session({
      signedInDaysAgo: 400,
      expiresInDays: 3,
      lastSeenHoursAgo: 2,
    });

    const resolved = await resolveWebSession(db, old.tokenHash);
    expect(resolved?.sessionId).toBe(old.id);
    expectDaysOut(resolved?.expiresAt, 3);
    expectDaysOut(
      await renewWebSession(db, old.id, SESSION_TTL_MS, RENEW_AFTER_MS),
      14,
    );
  });

  test("the sliding expiry still ends a sign-in the maximum would keep", async () => {
    const idle = await session({ signedInDaysAgo: 20, expiresInDays: -1 });
    expect(await resolveWebSession(db, idle.tokenHash)).toBeNull();
  });
});
