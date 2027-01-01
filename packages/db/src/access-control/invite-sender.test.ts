import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { scopesForRole } from "@werft-ai/contracts";
import { type Caller, callerFor } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresMemberStore } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  invites,
  loginMethods,
  memberships,
  receipts,
  sessionShares,
  sessions,
  users,
  workspaces,
} from "../schema.ts";
import { seedLoginProvider } from "../testing/login-provider.ts";
import { allowFor } from "../testing/member-manage-allow.ts";
import { acting, idOf, person } from "../testing/people.ts";
import { liveSetupLinkHash } from "../testing/setup-link.ts";
import { bootstrapAdmin, signInWithExternalIdentity } from "./identity.ts";
import { createPostgresInviteStore } from "./invites.ts";
import { createPostgresLoginMethodStore } from "./login-methods.ts";

const HOUR = 3_600_000;
const PASSWORD_HASH = "argon2id$placeholder";

let client: PGlite;
let db: Database;
let provider: Awaited<ReturnType<typeof seedLoginProvider>>;
let firstOwner: Caller;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  const { user, workspace } = await bootstrapAdmin(db, {
    requestId: null,
    setupTokenHash: await liveSetupLinkHash(db),
    userId: randomUUID(),
    email: "first@example.invalid",
    displayName: "First",
    passwordHash: PASSWORD_HASH,
    loginMethodId: randomUUID(),
    workspaceId: randomUUID(),
    workspaceSlug: "first",
    workspaceName: "First",
    receiptId: randomUUID(),
  });
  firstOwner = callerFor(
    {
      kind: "user",
      id: user.id,
      workspace_id: workspace.id,
      role: "owner",
      scopes: [...scopesForRole("owner")],
    },
    { kind: "web" },
    randomUUID(),
  );
  provider = await seedLoginProvider(db, {
    issuer: "https://idp.example.invalid",
  });
});
afterAll(() => client.close());

async function workspace() {
  const id = randomUUID();
  await db.insert(workspaces).values({ id, slug: `ws-${id}`, name: "ws" });
  return { id, owner: await person(db, id, "owner") };
}

const session = () => ({
  id: randomUUID(),
  tokenHash: randomBytes(32),
  ttlMs: HOUR,
  userAgent: null,
  maxLive: 5,
});

type Sent = { id: string; email: string; tokenHash: Uint8Array };

async function invite(
  by: Caller,
  email = `${randomUUID()}@example.invalid`,
  ttlMs = HOUR,
): Promise<Sent> {
  const actor = acting(by);
  const sent = { id: randomUUID(), email, tokenHash: randomBytes(32) };
  const made = await createPostgresInviteStore(db).createInvite({
    ...sent,
    decision: allowFor(actor),
    actor,
    role: "owner",
    ttlMs,
    receiptId: randomUUID(),
  });
  expect(made.outcome).toBe("created");
  return sent;
}

const setAccess = (
  by: Caller,
  who: Caller,
  disabled: boolean,
  scope: "membership" | "account" = "membership",
  receiptId: string = randomUUID(),
) =>
  createPostgresMemberStore(db).setAccess({
    decision: allowFor(acting(by)),
    actor: acting(by),
    userId: idOf(who),
    scope,
    disabled,
    reason: null,
    receiptId,
  });

const accept = (
  { tokenHash }: Sent,
  existing?: Caller,
  receiptId: string = randomUUID(),
) =>
  createPostgresInviteStore(db).acceptInvite({
    tokenHash,
    account: existing
      ? {
          kind: "existing",
          userId: idOf(existing),
          verifiedPasswordHash: PASSWORD_HASH,
        }
      : {
          kind: "new",
          userId: randomUUID(),
          passwordHash: PASSWORD_HASH,
          displayName: "New",
          loginMethodId: randomUUID(),
        },
    session: session(),
    receiptId,
    requestId: null,
  });

const atProvider = () => ({
  provider: { id: provider.id, configRevision: provider.configRevision },
  issuer: provider.issuer,
  subject: randomUUID(),
  newUserId: randomUUID(),
  newLoginMethodId: randomUUID(),
  receiptId: randomUUID(),
  requestId: randomUUID(),
  session: session(),
});

/** Each way in an invite opens, and what it answers of one that expired. */
const WAYS = [
  { way: "a password", take: (sent: Sent) => accept(sent), refused: "expired" },
  {
    way: "a provider, by the link",
    take: (sent: Sent) =>
      createPostgresLoginMethodStore(db).signUpWithInvite({
        ...atProvider(),
        inviteId: sent.id,
        name: null,
        vouchedEmail: null,
      }),
    refused: "invite_gone",
  },
  {
    way: "a provider, by the address",
    take: (sent: Sent) =>
      signInWithExternalIdentity(db, {
        ...atProvider(),
        kind: "oidc",
        email: sent.email,
        displayName: "New",
        jitRole: null,
        ownsEmail: true,
      }),
    refused: "rejected",
  },
] as const;

const peeks = async ({ tokenHash }: Sent) => [
  await createPostgresInviteStore(db).peekInvite(tokenHash),
  await createPostgresLoginMethodStore(db).inviteForSignUp(tokenHash),
];

const inviteRow = async ({ id }: Sent) =>
  (await db.select().from(invites).where(eq(invites.id, id)))[0];

const resultOf = async (receiptId: string) =>
  (await db.select().from(receipts).where(eq(receipts.id, receiptId)))[0]
    ?.result;

describe("[보안] an invite is worth what its sender may do when it is taken", () => {
  /** The sender after each change, and the invite they had sent before it. */
  const SENDERS = {
    "whose membership is off": (owner: Caller, sender: Caller) =>
      setAccess(owner, sender, true),
    "whose account is off": (owner: Caller, sender: Caller) =>
      setAccess(owner, sender, true, "account"),
    "who is an owner no more": (owner: Caller, sender: Caller) =>
      createPostgresInviteStore(db).changeMemberRole({
        decision: allowFor(acting(owner)),
        actor: acting(owner),
        userId: idOf(sender),
        role: "member",
        receiptId: randomUUID(),
      }),
  };

  for (const { way, take, refused } of WAYS) {
    for (const [who, change] of Object.entries(SENDERS)) {
      test(`one from somebody ${who} answers like an expired one by ${way}`, async () => {
        const { id: workspaceId, owner } = await workspace();
        const sender = await person(db, workspaceId, "owner");
        const sent = await invite(sender);
        expect((await change(owner, sender)).outcome).toBe("changed");
        // As one the change did not reach.
        await db
          .update(invites)
          .set({ revokedAt: null })
          .where(eq(invites.id, sent.id));
        const expired = await invite(owner, undefined, 1);
        await Bun.sleep(5);

        const answer = await take(sent);
        expect(answer.outcome).toBe(refused);
        expect(answer).toEqual(await take(expired));
        expect(await db.$count(users, eq(users.email, sent.email))).toBe(0);
        expect((await inviteRow(sent))?.acceptedAt).toBeNull();
        expect(await peeks(sent)).toEqual(await peeks(expired));
      });
    }

    test(`one from somebody who still is an owner is taken by ${way}`, async () => {
      const { id: workspaceId, owner } = await workspace();
      const sent = await invite(owner);
      expect(await take(sent)).toMatchObject({ workspaceId, role: "owner" });
      expect((await inviteRow(sent))?.acceptedAt).not.toBeNull();
    });
  }
});

describe("[보안] disabling a person", () => {
  for (const scope of ["membership", "account"] as const) {
    test(`revokes the invites they sent that nobody took, and says which (${scope})`, async () => {
      const { id: workspaceId, owner } = await workspace();
      const sender = await person(db, workspaceId, "owner");
      const replaced = await invite(sender);
      const pending = await invite(sender, replaced.email);
      const taken = await invite(sender);
      expect((await accept(taken)).outcome).toBe("accepted");
      const expired = await invite(sender, undefined, 1);
      const others = await invite(owner);
      await Bun.sleep(5);

      const receiptId = randomUUID();
      const off = await setAccess(owner, sender, true, scope, receiptId);
      expect(off).toMatchObject({ outcome: "changed" });
      expect(await resultOf(receiptId)).toMatchObject({
        revoked_invite_ids: [pending.id],
      });
      expect((await inviteRow(pending))?.revokedAt).not.toBeNull();
      for (const kept of [taken, expired, others]) {
        expect((await inviteRow(kept))?.revokedAt).toBeNull();
      }
      // Coming back does not bring them back.
      await setAccess(owner, sender, false, scope);
      expect(await accept(pending)).toEqual({ outcome: "expired" });
    });
  }

  test("reaches the invites they sent in another workspace with their account alone", async () => {
    const here = await workspace();
    const there = await workspace();
    const sender = await person(db, here.id, "owner");
    await db.insert(memberships).values(
      [here.owner, sender].map((who) => ({
        workspaceId: there.id,
        userId: idOf(who),
        role: "owner",
      })),
    );
    const sent = await invite({ ...sender, ownerId: there.id });
    await setAccess(here.owner, sender, true);
    expect((await inviteRow(sent))?.revokedAt).toBeNull();
    await setAccess(here.owner, sender, false);
    await setAccess(here.owner, sender, true, "account");
    expect((await inviteRow(sent))?.revokedAt).not.toBeNull();
  });
});

test("a disabled member who takes an invite with the sign-in they had is as one enabled again: their private sessions open", async () => {
  const { id: workspaceId, owner } = await workspace();
  const back = async (
    way: (member: Caller, receiptId: string) => Promise<{ outcome: string }>,
  ) => {
    const member = await person(db, workspaceId, "member");
    const sessionId = randomUUID();
    await db.insert(sessions).values({
      id: sessionId,
      ownerId: workspaceId,
      workspaceId,
      repoUrl: "https://example.invalid/repo.git",
      branch: "main",
      createdByUserId: idOf(member),
    });
    await db.insert(sessionShares).values({
      sessionId,
      ownerId: workspaceId,
      workspaceId,
      scope: "private",
    });
    const frozenAt = async () =>
      (
        await db
          .select({ at: sessions.takeoverRequiredAt })
          .from(sessions)
          .where(eq(sessions.id, sessionId))
      )[0]?.at;
    await setAccess(owner, member, true);
    expect(await frozenAt()).not.toBeNull();
    const receiptId = randomUUID();
    const { outcome } = await way(member, receiptId);
    const [membership] = await db
      .select({ disabledAt: memberships.disabledAt })
      .from(memberships)
      .where(
        and(
          eq(memberships.workspaceId, workspaceId),
          eq(memberships.userId, idOf(member)),
        ),
      );
    return {
      outcome,
      disabledAt: membership?.disabledAt,
      frozenAt: await frozenAt(),
      result: await resultOf(receiptId),
    };
  };

  const open = {
    disabledAt: null,
    frozenAt: null,
    result: expect.objectContaining({ sessions_released: 1 }),
  };
  expect(
    await back((member, receiptId) =>
      setAccess(owner, member, false, "membership", receiptId),
    ),
  ).toEqual({ outcome: "changed", ...open });
  expect(
    await back(async (member, receiptId) => {
      const email = `${idOf(member)}@example.invalid`;
      const at = atProvider();
      await db.insert(loginMethods).values({
        id: randomUUID(),
        userId: idOf(member),
        kind: "oidc",
        issuer: at.issuer,
        subject: at.subject,
      });
      await invite(owner, email);
      return signInWithExternalIdentity(db, {
        ...at,
        receiptId,
        kind: "oidc",
        email,
        displayName: "New",
        jitRole: null,
        ownsEmail: true,
      });
    }),
  ).toEqual({ outcome: "signed_in", ...open });
});

test("the first owner of a new installation comes in by the setup link, and their invites are taken", async () => {
  expect((await accept(await invite(firstOwner))).outcome).toBe("accepted");
});
