// An owner the workspace cannot do without, whose Slack account was
// deactivated: which ways in are shut, which stay, and what opens them again.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { Caller } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresAccessEnds } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  apiKeys,
  invites,
  loginMethods,
  loginSettings,
  memberships,
  receipts,
  users,
  workspaces,
} from "../schema.ts";
import { meanwhile, slackLink } from "../testing/departing-member.ts";
import { FOLLOW_UP_TEAM } from "../testing/follow-ups.ts";
import { seedLoginProvider } from "../testing/login-provider.ts";
import { allowFor } from "../testing/member-manage-allow.ts";
import { acting, idOf, person } from "../testing/people.ts";
import { createPostgresWorkspaceKeyStore } from "./api-keys.ts";
import {
  consumePasswordReset,
  createWebSession,
  issueOperatorPasswordReset,
  issuePasswordReset,
  signInWithExternalIdentity,
} from "./identity.ts";
import { createPostgresInviteStore } from "./invites.ts";
import { createPostgresLoginSettingsStore } from "./login-settings.ts";

const HOUR = 3_600_000;
const ISSUER = "https://idp.example.invalid";

let client: PGlite;
let db: Database;
let workspaceId: string;
let owner: Caller;
let slackUserId: string;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  workspaceId = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: "ws", name: "ws" });
  owner = await person(db, workspaceId, "owner");
  await db
    .update(workspaces)
    .set({ primaryOwnerUserId: idOf(owner) })
    .where(eq(workspaces.id, workspaceId));
  slackUserId = await slackLink(db, owner);
}, 60_000);

afterEach(async () => {
  await client.close();
});

/** What signing in through the provider as `subject`, with the owner's verified address, answers. */
const signInThrough = async (
  provider: Awaited<ReturnType<typeof seedLoginProvider>>,
  subject: string,
) =>
  (
    await signInWithExternalIdentity(db, {
      provider: { id: provider.id, configRevision: provider.configRevision },
      kind: "oidc",
      issuer: ISSUER,
      subject,
      email: `${idOf(owner)}@example.invalid`,
      displayName: "Owner",
      jitRole: "member",
      ownsEmail: true,
      newUserId: randomUUID(),
      newLoginMethodId: randomUUID(),
      receiptId: randomUUID(),
      requestId: randomUUID(),
      session: session(),
    })
  ).outcome;
const slackSays = (deactivated: boolean, on: Database = db) =>
  createPostgresAccessEnds(on).slackAccountsSeen({
    workspaceId,
    teamId: FOLLOW_UP_TEAM,
    at: new Date(),
    accounts: [{ slackUserId, deactivated }],
  });
/** Closed, with this person the one who still signs in with a password. */
const closePasswords = (emergencyLoginUserId: string) =>
  db
    .update(loginSettings)
    .set({ passwordLogin: "emergency_only", emergencyLoginUserId });
const session = () => ({
  id: randomUUID(),
  tokenHash: randomBytes(32),
  ttlMs: HOUR,
  userAgent: null,
  maxLive: 5,
});
const passwordOf = async (who: Caller) => {
  const [user] = await db
    .select({ passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.id, idOf(who)));
  return user?.passwordHash ?? "";
};
const signsIn = async (who: Caller) =>
  (await createWebSession(db, {
    ...session(),
    userId: idOf(who),
    verifiedPasswordHash: await passwordOf(who),
  })) !== null;
const blocked = async (who: Caller) => {
  const [row] = await db
    .select({ at: memberships.blockedAt })
    .from(memberships)
    .where(
      and(
        eq(memberships.workspaceId, workspaceId),
        eq(memberships.userId, idOf(who)),
      ),
    );
  return row?.at != null;
};
const makesKey = async (who: Caller) =>
  (
    await createPostgresWorkspaceKeyStore(db).issue({
      decision: allowFor(acting(who)),
      principal: who,
      id: randomUUID(),
      workspaceId,
      keyHash: randomBytes(32),
      kind: "personal",
      name: "laptop",
      agentId: null,
      createdByUserId: idOf(who),
      scopes: ["sessions:read"],
      expiresAt: null,
      receiptId: randomUUID(),
    })
  ).outcome;
const link = () => ({
  id: randomUUID(),
  tokenHash: randomBytes(32),
  ttlMs: HOUR,
  receiptId: randomUUID(),
});
const useLink = (tokenHash: Uint8Array) =>
  consumePasswordReset(db, {
    tokenHash,
    passwordHash: randomUUID(),
    receiptId: randomUUID(),
    requestId: randomUUID(),
  });
const unblocked = async () =>
  (
    await db
      .select({ result: receipts.result })
      .from(receipts)
      .where(eq(receipts.operation, "unblock_member"))
  ).map((row) => row.result);

describe("[보안] an owner blocked as Slack deactivated their account", () => {
  test("does not sign in with a password, a provider or an invite, and makes no key", async () => {
    const provider = await seedLoginProvider(db, { issuer: ISSUER });
    const subject = randomUUID();
    await db.insert(loginMethods).values({
      id: randomUUID(),
      userId: idOf(owner),
      kind: "oidc",
      issuer: ISSUER,
      subject,
      confirmed: true,
    });
    const throughProvider = () => signInThrough(provider, subject);
    // An invite to another workspace is one more way to a session.
    const elsewhere = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: elsewhere, slug: "elsewhere", name: "elsewhere" });
    const inviter = await person(db, elsewhere, "owner");
    const tokenHash = randomBytes(32);
    await db.insert(invites).values({
      id: randomUUID(),
      workspaceId: elsewhere,
      email: `${idOf(owner)}@example.invalid`,
      role: "member",
      tokenHash,
      invitedBy: idOf(inviter),
      expiresAt: new Date(Date.now() + HOUR),
    });
    const byInvite = async () =>
      (
        await createPostgresInviteStore(db).acceptInvite({
          tokenHash,
          account: {
            kind: "existing",
            userId: idOf(owner),
            verifiedPasswordHash: await passwordOf(owner),
          },
          session: session(),
          receiptId: randomUUID(),
          requestId: null,
        })
      ).outcome;
    expect(await throughProvider()).toBe("signed_in");
    expect(await makesKey(owner)).toBe("issued");

    await slackSays(true);
    expect(await signsIn(owner)).toBe(false);
    expect(await throughProvider()).toBe("rejected");
    expect(await byInvite()).toBe("account_changed");
    expect(await makesKey(owner)).toBe("actor_inactive");

    await slackSays(false);
    expect(await signsIn(owner)).toBe(true);
    expect(await throughProvider()).toBe("signed_in");
    expect(await byInvite()).toBe("accepted");
    expect(await makesKey(owner)).toBe("issued");
  });

  test("does not come in by their verified address, through a sign-in of a provider that is not theirs yet", async () => {
    const provider = await seedLoginProvider(db, { issuer: ISSUER });
    await slackSays(true);
    const subject = randomUUID();
    expect(await signInThrough(provider, subject)).toBe("rejected");
    expect(await db.select().from(loginMethods)).toEqual([]);
    await slackSays(false);
    expect(await signInThrough(provider, subject)).toBe("signed_in");
  });

  test("still signs in with the one password that closed passwords leave", async () => {
    await closePasswords(idOf(owner));
    await slackSays(true);
    expect(await blocked(owner)).toBe(true);
    expect(await signsIn(owner)).toBe(true);
    expect(await makesKey(owner)).toBe("actor_inactive");
  });

  test.each([
    ["open", "the primary owner", false],
    ["closed", "the primary owner", true],
    ["closed", "another owner", false],
    ["closed", "the primary owner, who has none", false],
  ] as const)(
    "the status says they are blocked, and whether they come in all the same: passwords %s, held by %s",
    async (passwords, holder, comesIn) => {
      if (holder === "the primary owner, who has none") {
        await db
          .update(users)
          .set({ passwordHash: null })
          .where(eq(users.id, idOf(owner)));
      }
      if (passwords === "closed") {
        await closePasswords(
          idOf(
            holder === "another owner"
              ? await person(db, workspaceId, "owner")
              : owner,
          ),
        );
      }
      const status = async () => {
        const { emergencyLogin } =
          await createPostgresLoginSettingsStore(db).read();
        const { ready, blocked } = emergencyLogin;
        expect(ready).toBe(await signsIn(owner));
        return { ready, blocked };
      };
      const before = await status();
      expect(before.blocked).toBe(false);
      await slackSays(true);
      expect(await status()).toEqual({ ready: comesIn, blocked: true });
      await slackSays(false);
      expect(await status()).toEqual(before);
    },
  );

  test("whoever holds that password is only blocked too, primary owner or not", async () => {
    await db
      .update(users)
      .set({ passwordHash: null })
      .where(eq(users.id, idOf(owner)));
    const holder = await person(db, workspaceId, "owner");
    slackUserId = await slackLink(db, holder);
    await closePasswords(idOf(holder));
    await slackSays(true);
    expect(await blocked(holder)).toBe(true);
    expect(await signsIn(holder)).toBe(true);
  });

  test("passwords closed, an owner who is not the primary owner gets no operator's link and uses none until they are unblocked", async () => {
    await db
      .update(users)
      .set({ passwordHash: null })
      .where(eq(users.id, idOf(owner)));
    const holder = await person(db, workspaceId, "owner");
    slackUserId = await slackLink(db, holder);
    await closePasswords(idOf(holder));
    const issue = async () => {
      const made = link();
      const { outcome } = await issueOperatorPasswordReset(db, {
        ...made,
        email: `${idOf(holder)}@example.invalid`,
      });
      return { outcome, tokenHash: made.tokenHash };
    };
    const early = await issue();
    expect(early.outcome).toBe("issued");

    await slackSays(true);
    expect(await useLink(early.tokenHash)).toBeNull();
    expect((await issue()).outcome).toBe("blocked");
    // While passwords are open a link lifts the block; closed since, not.
    await db.update(loginSettings).set({ passwordLogin: "on" });
    const late = await issue();
    expect(late.outcome).toBe("issued");
    await closePasswords(idOf(holder));
    expect(await useLink(late.tokenHash)).toBeNull();
    expect(await blocked(holder)).toBe(true);

    await slackSays(false);
    expect((await issue()).outcome).toBe("issued");
  });

  test("the primary owner is let back in, passwords closed too, once they set a password through the operator's link, for good, without their keys", async () => {
    await closePasswords(idOf(await person(db, workspaceId, "owner")));
    expect(await makesKey(owner)).toBe("issued");
    await slackSays(true);
    const made = link();
    expect(
      await issueOperatorPasswordReset(db, {
        ...made,
        email: `${idOf(owner)}@example.invalid`,
      }),
    ).toMatchObject({ outcome: "issued" });
    expect([await blocked(owner), await signsIn(owner)]).toEqual([true, false]);
    expect(await unblocked()).toEqual([]);

    expect(await useLink(made.tokenHash)).toMatchObject({ outcome: "reset" });
    expect(await unblocked()).toEqual([{ via: "password_reset" }]);
    for (let read = 0; read < 3; read += 1) await slackSays(true);
    expect([await blocked(owner), await signsIn(owner)]).toEqual([false, true]);
    expect(
      (await db.select().from(apiKeys)).map((key) => key.revokedAt !== null),
    ).toEqual([true]);
  });

  test.each([
    ["before Slack said so", false],
    ["as it was said", true],
  ])(
    "does not get in by an operator's link made %s, but by one made after",
    async (_when, asSaid) => {
      const email = `${idOf(owner)}@example.invalid`;
      const early = link();
      const make = () => issueOperatorPasswordReset(db, { ...early, email });
      if (!asSaid) await make();
      await slackSays(true, asSaid ? meanwhile(db, make) : db);
      expect(await blocked(owner)).toBe(true);
      expect(await useLink(early.tokenHash)).toBeNull();
      expect(await blocked(owner)).toBe(true);

      const late = link();
      await issueOperatorPasswordReset(db, { ...late, email });
      // Said again, the same deactivation takes no link away.
      await slackSays(true);
      expect(await useLink(late.tokenHash)).toMatchObject({ outcome: "reset" });
      expect(await blocked(owner)).toBe(false);
    },
  );

  test("stays out when the password was set through another owner's link", async () => {
    const other = await person(db, workspaceId, "owner");
    // Not the primary owner, whose link nobody but the operator makes.
    await db
      .update(workspaces)
      .set({ primaryOwnerUserId: idOf(other) })
      .where(eq(workspaces.id, workspaceId));
    await db
      .update(memberships)
      .set({ blockedAt: new Date(), blockedVia: "slack" })
      .where(eq(memberships.userId, idOf(owner)));
    const made = link();
    expect(
      await issuePasswordReset(db, {
        ...made,
        userId: idOf(owner),
        workspaceId,
        issuedBy: idOf(other),
        issuerPasswordHash: await passwordOf(other),
        requestId: randomUUID(),
      }),
    ).toMatchObject({ outcome: "issued" });
    expect(await useLink(made.tokenHash)).toMatchObject({ outcome: "reset" });
    expect([await blocked(owner), await signsIn(owner)]).toEqual([true, false]);
  });
});
