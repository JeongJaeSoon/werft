// While password sign-in is closed one person still signs in with a password:
// the primary owner. The cases an owner, an upgrade or the operator can meet.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { ReauthProof } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  invites,
  loginMethods,
  loginSettings,
  memberships,
  receipts,
  users,
  webSessions,
  workspaces,
} from "../schema.ts";
import { seedLoginProvider } from "../testing/login-provider.ts";
import { idOf, person } from "../testing/people.ts";
import {
  consumePasswordReset,
  createWebSession,
  issueOperatorPasswordReset,
  issuePasswordReset,
} from "./identity.ts";
import { createPostgresInviteStore } from "./invites.ts";
import { createPostgresLoginMethodStore } from "./login-methods.ts";
import { createPostgresLoginSettingsStore } from "./login-settings.ts";
import {
  setPrimaryOwnerAsOperator,
  transferPrimaryOwner,
} from "./primary-owner.ts";

const ISSUER = "https://idp.example.invalid";
const HOUR = 3_600_000;

let client: PGlite;
let db: Database;
let workspaceId: string;
let owner: string;
let other: string;
let hash: string;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  workspaceId = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: "ws", name: "ws" });
  owner = idOf(await person(db, workspaceId, "owner"));
  other = idOf(await person(db, workspaceId, "owner"));
  hash = randomUUID();
  await db.update(users).set({ passwordHash: hash });
  await namePrimaryOwner(owner);
  await seedLoginProvider(db, { issuer: ISSUER });
}, 60_000);

afterEach(async () => {
  await client.close();
});

const namePrimaryOwner = (userId: string) =>
  db
    .update(workspaces)
    .set({ primaryOwnerUserId: userId })
    .where(eq(workspaces.id, workspaceId));
const dropPassword = (userId: string) =>
  db.update(users).set({ passwordHash: null }).where(eq(users.id, userId));
/** As an upgrade found it: closed, with this person the one named. */
const closedFor = (userId: string) =>
  db
    .update(loginSettings)
    .set({ passwordLogin: "emergency_only", emergencyLoginUserId: userId });
const audit = (userId: string) => ({
  userId,
  workspaceId,
  receiptId: randomUUID(),
  requestId: randomUUID(),
});
const settings = () => createPostgresLoginSettingsStore(db);
const close = () =>
  settings().setPasswordLogin({ value: "emergency_only", audit: audit(owner) });
const stands = async () => {
  const { passwordLogin, emergencyLogin } = await settings().read();
  return {
    passwordLogin,
    userId: emergencyLogin.userId,
    ready: emergencyLogin.ready,
  };
};
const signsIn = async (userId: string) => {
  const [user] = await db
    .select({ passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.id, userId));
  return (
    (await createWebSession(db, {
      id: randomUUID(),
      userId,
      verifiedPasswordHash: user?.passwordHash ?? "none",
      tokenHash: randomBytes(32),
      ttlMs: HOUR,
      userAgent: null,
      maxLive: 5,
    })) !== null
  );
};
const session = async (userId: string, loginMethodId: string | null = null) => {
  const id = randomUUID();
  await db.insert(webSessions).values({
    id,
    userId,
    tokenHash: randomBytes(32),
    expiresAt: new Date(Date.now() + HOUR),
    loginMethodId,
  });
  return id;
};
const live = async (sessionId: string) =>
  (await db.$count(
    webSessions,
    and(eq(webSessions.id, sessionId), isNull(webSessions.revokedAt)),
  )) === 1;
/** An account of the provider, and that it was just signed in with again. */
const provider = async (userId: string) => {
  const id = randomUUID();
  await db.insert(loginMethods).values({
    id,
    userId,
    kind: "oidc",
    issuer: ISSUER,
    subject: userId,
    confirmed: true,
  });
  const sessionId = await session(userId, id);
  const proof = (): ReauthProof => ({
    kind: "provider",
    sessionId,
    issuer: ISSUER,
    subject: userId,
    confirmationId: randomUUID(),
  });
  return { sessionId, proof };
};
const createPassword = async (userId: string, proof: ReauthProof) =>
  (
    await createPostgresLoginMethodStore(db).createPassword({
      userId,
      workspaceId,
      passwordHash: randomUUID(),
      newLoginMethodId: randomUUID(),
      proof,
      requestId: randomUUID(),
    })
  ).outcome;
const transfer = async (
  toUserId: string,
  proof: ReauthProof = { kind: "password", passwordHash: hash },
) =>
  (
    await transferPrimaryOwner(db, {
      workspaceId,
      fromUserId: owner,
      toUserId,
      proof,
      requestId: randomUUID(),
    })
  ).outcome;
const link = () => ({
  id: randomUUID(),
  tokenHash: randomBytes(32),
  ttlMs: HOUR,
  receiptId: randomUUID(),
});
const setPrimaryOwner = async (userId: string) => {
  const made = link();
  const result = await setPrimaryOwnerAsOperator(db, {
    email: `${userId}@example.invalid`,
    receiptId: randomUUID(),
    link: made,
  });
  if (result.outcome === "not_found") throw new Error("no such owner");
  return { ...result, tokenHash: made.tokenHash };
};
const useLink = (tokenHash: Uint8Array) =>
  consumePasswordReset(db, {
    tokenHash,
    passwordHash: randomUUID(),
    receiptId: randomUUID(),
    requestId: randomUUID(),
  });
const resultOf = async (operation: string) =>
  (
    await db
      .select({ result: receipts.result })
      .from(receipts)
      .where(eq(receipts.operation, operation))
  ).map((row) => row.result);

describe("closing password sign-in", () => {
  test("leaves it open to the primary owner alone, whose sessions go on", async () => {
    const [mine, theirs] = [await session(owner), await session(other)];
    expect(await close()).toMatchObject({
      outcome: "changed",
      sessionsRevoked: 1,
    });
    expect(await stands()).toEqual({
      passwordLogin: "emergency_only",
      userId: owner,
      ready: true,
    });
    expect([await live(mine), await live(theirs)]).toEqual([true, false]);
    expect([await signsIn(owner), await signsIn(other)]).toEqual([true, false]);
  });

  test("a primary owner without a password closes nothing, and does once they made one", async () => {
    await dropPassword(owner);
    const { proof } = await provider(owner);
    expect((await stands()).ready).toBe(false);
    expect(await close()).toEqual({ outcome: "no_password" });
    expect((await stands()).passwordLogin).toBe("on");

    expect(await createPassword(owner, proof())).toBe("created");
    expect((await stands()).ready).toBe(true);
    expect((await close()).outcome).toBe("changed");
    expect(await signsIn(owner)).toBe(true);
  });
});

describe("making the first password", () => {
  test("counts one confirmation once, and is recorded without the password", async () => {
    await dropPassword(other);
    const { proof } = await provider(other);
    const once = proof();
    expect(await createPassword(other, once)).toBe("created");
    expect(await createPassword(other, once)).not.toBe("created");
    expect(await createPassword(other, proof())).toBe("has_password");
    expect(await resultOf("link_login_method")).toEqual([
      {
        login_method_id: expect.any(String),
        kind: "password",
        confirmed_with: "provider",
      },
    ]);
    expect(await signsIn(other)).toBe(true);
  });

  test("[보안] is an owner's: a member makes none, nor does an owner who became one", async () => {
    const member = idOf(await person(db, workspaceId, "member"));
    for (const userId of [member, other]) {
      await dropPassword(userId);
      const { proof } = await provider(userId);
      await db
        .update(memberships)
        .set({ role: "member" })
        .where(eq(memberships.userId, userId));
      expect(await createPassword(userId, proof())).toBe("not_owner");
      expect(await signsIn(userId)).toBe(false);
    }
    expect(await resultOf("link_login_method")).toEqual([]);
  });

  test("a member's invite and the link to replace a password work as they did", async () => {
    const email = "new@example.invalid";
    const tokenHash = randomBytes(32);
    await db.insert(invites).values({
      id: randomUUID(),
      workspaceId,
      email,
      role: "member",
      tokenHash,
      invitedBy: owner,
      expiresAt: new Date(Date.now() + HOUR),
    });
    const joined = randomUUID();
    const accepted = await createPostgresInviteStore(db).acceptInvite({
      tokenHash,
      account: {
        kind: "new",
        userId: joined,
        passwordHash: randomUUID(),
        displayName: "New",
        loginMethodId: randomUUID(),
      },
      session: {
        id: randomUUID(),
        tokenHash: randomBytes(32),
        ttlMs: HOUR,
        userAgent: null,
        maxLive: 5,
      },
      receiptId: randomUUID(),
      requestId: randomUUID(),
    });
    expect(accepted).toMatchObject({ outcome: "accepted", role: "member" });
    expect(await signsIn(joined)).toBe(true);

    const made = link();
    const reset = await issuePasswordReset(db, {
      id: made.id,
      tokenHash: made.tokenHash,
      ttlMs: made.ttlMs,
      receiptId: made.receiptId,
      userId: joined,
      workspaceId,
      issuedBy: owner,
      issuerPasswordHash: hash,
      requestId: randomUUID(),
    });
    expect(reset.outcome).toBe("issued");
    expect(await useLink(made.tokenHash)).toMatchObject({ outcome: "reset" });
  });

  test("another account's sign-in makes none", async () => {
    await dropPassword(owner);
    await provider(owner);
    const { proof } = await provider(other);
    expect(await createPassword(owner, proof())).not.toBe("created");
    expect((await stands()).ready).toBe(false);
  });
});

describe("while password sign-in is closed", () => {
  test("the role goes only to someone with a password, and the sign-in with it", async () => {
    await close();
    const { sessionId } = await provider(owner);
    const password = await session(owner);
    const passwordless = idOf(await person(db, workspaceId, "owner"));
    await dropPassword(passwordless);

    expect(await transfer(passwordless)).toBe("no_password");
    expect((await stands()).userId).toBe(owner);
    expect(await live(password)).toBe(true);

    expect(await transfer(other)).toBe("transferred");
    expect(await stands()).toEqual({
      passwordLogin: "emergency_only",
      userId: other,
      ready: true,
    });
    expect([await signsIn(owner), await signsIn(other)]).toEqual([false, true]);
    expect([await live(password), await live(sessionId)]).toEqual([
      false,
      true,
    ]);
    expect(await resultOf("transfer_primary_owner")).toEqual([
      { user_id: other, previous_user_id: owner, sessions_revoked: 1 },
    ]);
  });

  test("the role goes to nobody whose sign-in lands in another workspace, though they own that one", async () => {
    await close();
    const elsewhere = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: elsewhere, slug: "elsewhere", name: "elsewhere" });
    await db.insert(memberships).values({
      workspaceId: elsewhere,
      userId: other,
      role: "owner",
      createdAt: new Date("2000-01-01T00:00:00Z"),
    });
    expect(await transfer(other)).toBe("no_password");
    expect((await stands()).userId).toBe(owner);
  });

  test("open, the role goes to someone without a password too", async () => {
    await dropPassword(other);
    expect(await transfer(other)).toBe("transferred");
    expect(await stands()).toEqual({
      passwordLogin: "on",
      userId: other,
      ready: false,
    });
  });

  test("the primary owner does not remove their password, and does once it is open", async () => {
    await provider(owner);
    const passwordMethod = randomUUID();
    await db
      .insert(loginMethods)
      .values({ id: passwordMethod, userId: owner, kind: "password" });
    const sessionId = await session(owner, passwordMethod);
    await close();
    const remove = async () =>
      (
        await createPostgresLoginMethodStore(db).unlink({
          userId: owner,
          sessionId,
          maxAgeMs: HOUR,
          loginMethodId: passwordMethod,
          workspaceId,
          receiptId: randomUUID(),
          requestId: randomUUID(),
        })
      ).outcome;
    expect(await remove()).toBe("emergency_login");
    expect(await signsIn(owner)).toBe(true);
    await settings().setPasswordLogin({ value: "on", audit: audit(owner) });
    expect(await remove()).toBe("unlinked");
  });
});

describe("an installation upgraded while closed, whose primary owner had no password", () => {
  beforeEach(async () => {
    await dropPassword(owner);
    await closedFor(other);
  });

  test("keeps the one it had named, until the primary owner makes a password", async () => {
    const { proof } = await provider(owner);
    const theirs = await session(other);
    expect(await stands()).toEqual({
      passwordLogin: "emergency_only",
      userId: other,
      ready: false,
    });
    expect([await signsIn(owner), await signsIn(other)]).toEqual([false, true]);

    expect(await createPassword(owner, proof())).toBe("created");
    expect(await stands()).toEqual({
      passwordLogin: "emergency_only",
      userId: owner,
      ready: true,
    });
    expect([await signsIn(owner), await signsIn(other)]).toEqual([true, false]);
    expect(await live(theirs)).toBe(false);
  });

  test("anyone else's new password moves nothing", async () => {
    const third = idOf(await person(db, workspaceId, "owner"));
    await dropPassword(third);
    const { proof } = await provider(third);
    expect(await createPassword(third, proof())).toBe("created");
    expect((await stands()).userId).toBe(other);
    expect(await signsIn(third)).toBe(false);
  });
});

describe("the operator's commands, when nobody gets in", () => {
  const issue = async (userId: string) => {
    const made = link();
    const { outcome } = await issueOperatorPasswordReset(db, {
      ...made,
      email: `${userId}@example.invalid`,
    });
    return { outcome, tokenHash: made.tokenHash };
  };

  test("[보안] closed, a link gives another owner a password they confirm themselves with and do not sign in with", async () => {
    await dropPassword(other);
    await close();
    const { outcome, tokenHash } = await issue(other);
    expect(outcome).toBe("issued");
    expect(await useLink(tokenHash)).toMatchObject({ outcome: "reset" });
    expect([await signsIn(owner), await signsIn(other)]).toEqual([true, false]);
    expect(await stands()).toMatchObject({ userId: owner, ready: true });
    // Signed in through the provider, they are asked for the password now.
    const { sessionId } = await provider(other);
    expect(
      await createPostgresLoginMethodStore(db).reauthMethod({
        sessionId,
        userId: other,
      }),
    ).toEqual({ kind: "password" });
  });

  test("closed, a link for a primary owner without a password gives them a way in", async () => {
    await dropPassword(owner);
    await closedFor(other);
    const { outcome, tokenHash } = await issue(owner);
    expect(outcome).toBe("issued");
    // An unused link moves nothing.
    expect((await stands()).userId).toBe(other);
    expect(await useLink(tokenHash)).toMatchObject({ outcome: "reset" });
    expect(await stands()).toMatchObject({ userId: owner, ready: true });
    expect([await signsIn(owner), await signsIn(other)]).toEqual([true, false]);
    expect(await resultOf("reset_password")).toEqual([
      expect.objectContaining({ emergency_login_before: other }),
    ]);
  });

  test("open, a primary owner who made their password with a link closes password sign-in themselves", async () => {
    await dropPassword(owner);
    expect(await close()).toEqual({ outcome: "no_password" });
    const { outcome, tokenHash } = await issue(owner);
    expect(outcome).toBe("issued");
    expect(await close()).toEqual({ outcome: "no_password" });
    expect(await useLink(tokenHash)).toMatchObject({ outcome: "reset" });
    expect(await stands()).toMatchObject({ passwordLogin: "on", ready: true });
    expect(await close()).toMatchObject({ outcome: "changed" });
    expect(await stands()).toMatchObject({
      passwordLogin: "emergency_only",
      userId: owner,
      ready: true,
    });
    expect([await signsIn(owner), await signsIn(other)]).toEqual([true, false]);
  });

  test("a link used by someone who is the primary owner no more does not bring the sign-in back to them", async () => {
    await close();
    const { tokenHash } = await issue(owner);
    expect(await transfer(other)).toBe("transferred");
    expect(await useLink(tokenHash)).toMatchObject({ outcome: "reset" });
    expect(await stands()).toMatchObject({ userId: other, ready: true });
    expect(await signsIn(owner)).toBe(false);
  });

  test("closed, a new primary owner with a password signs in with it at once", async () => {
    await close();
    const theirs = await session(owner);
    const set = await setPrimaryOwner(other);
    expect(set).toMatchObject({ outcome: "set", passwordLinkExpiresAt: null });
    expect((await stands()).userId).toBe(other);
    expect([await signsIn(owner), await signsIn(other)]).toEqual([false, true]);
    expect(await live(theirs)).toBe(false);
    expect(await useLink(set.tokenHash)).toBeNull();
  });

  test("closed, a new primary owner without one is given a link, and the one before signs in until it is used", async () => {
    await dropPassword(other);
    await close();
    const set = await setPrimaryOwner(other);
    expect(set.outcome).toBe("set");
    expect(set.passwordLinkExpiresAt).toBeInstanceOf(Date);
    expect(await stands()).toEqual({
      passwordLogin: "emergency_only",
      userId: owner,
      ready: false,
    });
    expect(await signsIn(owner)).toBe(true);
    // Said again, for a link that was lost: a new one, and the old is void.
    const again = await setPrimaryOwner(other);
    expect(again.outcome).toBe("unchanged");
    expect(await useLink(set.tokenHash)).toBeNull();
    expect(await useLink(again.tokenHash)).toMatchObject({ outcome: "reset" });
    expect(await stands()).toMatchObject({ userId: other, ready: true });
    expect([await signsIn(owner), await signsIn(other)]).toEqual([false, true]);
  });

  test("open, no link is made for a new primary owner", async () => {
    await dropPassword(other);
    const set = await setPrimaryOwner(other);
    expect(set).toMatchObject({ outcome: "set", passwordLinkExpiresAt: null });
    expect(await useLink(set.tokenHash)).toBeNull();
  });
});
