import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  BootstrapDoneError,
  type MembershipRole,
  type NewAdminFacts,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  bootstrapAdmin,
  signInWithExternalIdentity,
  signUpWithInvite,
} from "../access-control/identity.ts";
import { createPostgresInviteStore } from "../access-control/invites.ts";
import { findPgError } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  invites,
  linkedAccounts,
  loginMethods,
  memberships,
  receipts,
  slackApps,
  slackMemberNotices,
  users,
  workspaces,
} from "../schema.ts";
import { seedLoginProvider } from "../testing/login-provider.ts";
import { allowFor } from "../testing/member-manage-allow.ts";
import { acting, idOf, person } from "../testing/people.ts";
import { liveSetupLinkHash } from "../testing/setup-link.ts";
import { createPostgresMemberNoticeStore } from "./member-notices.ts";
import {
  registerSlackInstallation,
  verifySlackInstallation,
} from "./slack-installations.ts";
import {
  collectNoticesOfReceipts,
  listSystemNotices,
} from "./system-notices.ts";

const TEAM = "T0TEAM";
const APP = { appId: "A0OWN", teamId: TEAM };

let client: PGlite;
let db: Database;
let workspaceId: string;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  workspaceId = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "Acme" });
});
afterEach(() => client.close());

/** The workspace's own app, installed in its Slack team. */
async function ownApp() {
  await db.insert(slackApps).values({
    id: randomUUID(),
    workspaceId,
    kind: "link",
    state: "created",
    appId: APP.appId,
    clientId: "1.own",
    redirectUrl: "https://console.example.invalid/callback",
  });
  await registerSlackInstallation(db, { ...APP, workspaceId });
  await verifySlackInstallation(db, { ...APP, botUserId: "B0OWN" });
}

async function link(userId: string) {
  await db.insert(linkedAccounts).values({
    id: randomUUID(),
    workspaceId,
    userId,
    provider: "slack",
    externalTenant: TEAM,
    externalUserId: `U${userId.slice(0, 8).toUpperCase()}`,
    verifiedVia: "slack_oidc",
    verifiedAt: new Date(),
  });
}

type Person = Awaited<ReturnType<typeof someone>>;
async function someone(name: string, role: MembershipRole, linked = true) {
  const caller = await person(db, workspaceId, role);
  const id = idOf(caller);
  await db.update(users).set({ displayName: name }).where(eq(users.id, id));
  if (linked) await link(id);
  return { caller, id, name };
}

const changeRole = async (by: Person, to: Person, role: MembershipRole) => {
  const actor = acting(by.caller);
  const changed = await createPostgresInviteStore(db).changeMemberRole({
    decision: allowFor(actor),
    actor,
    userId: to.id,
    role,
    receiptId: randomUUID(),
  });
  return changed.outcome;
};

async function invite(by: Person, email: string, role: MembershipRole) {
  const actor = acting(by.caller);
  const id = randomUUID();
  const tokenHash = randomBytes(32);
  const made = await createPostgresInviteStore(db).createInvite({
    decision: allowFor(actor),
    actor,
    id,
    email,
    role,
    tokenHash,
    ttlMs: 60_000,
    receiptId: randomUUID(),
  });
  expect(made.outcome).toBe("created");
  return { id, email, tokenHash };
}

const session = () => ({
  id: randomUUID(),
  tokenHash: randomBytes(32),
  ttlMs: 60_000,
  userAgent: null,
  maxLive: 5,
});

const accept = (
  tokenHash: Uint8Array,
  account: { existing: string } | { name: string },
) =>
  createPostgresInviteStore(db).acceptInvite({
    tokenHash,
    account:
      "existing" in account
        ? {
            kind: "existing",
            userId: account.existing,
            verifiedPasswordHash: "argon2id$placeholder",
          }
        : {
            kind: "new",
            userId: randomUUID(),
            passwordHash: "argon2id$placeholder",
            displayName: account.name,
            loginMethodId: randomUUID(),
          },
    session: session(),
    receiptId: randomUUID(),
    requestId: null,
  });

async function atProvider() {
  const provider = await seedLoginProvider(db, {
    issuer: "https://keycloak.example.invalid",
  });
  return {
    provider: { id: provider.id, configRevision: provider.configRevision },
    issuer: provider.issuer,
    subject: randomUUID(),
    newUserId: randomUUID(),
    newLoginMethodId: randomUUID(),
    receiptId: randomUUID(),
    requestId: randomUUID(),
    session: session(),
  };
}

const signIn = async (
  email: string,
  name: string,
  jitRole: MembershipRole | null,
) =>
  signInWithExternalIdentity(db, {
    ...(await atProvider()),
    kind: "oidc",
    email,
    displayName: name,
    jitRole,
    ownsEmail: true,
  });

/** Who gets a Slack message, and what it says: every one that is owed. */
async function inSlack() {
  const store = createPostgresMemberNoticeStore(db);
  await store.collect(50);
  const sent = [];
  for (;;) {
    const claim = await store.claim();
    if (claim === null) break;
    await store.settle(claim, { status: "sent", slackTs: "1.0" });
    const [to] = await db
      .select({ name: users.displayName })
      .from(slackMemberNotices)
      .innerJoin(users, eq(users.id, slackMemberNotices.userId))
      .where(eq(slackMemberNotices.id, claim.id));
    if (claim.kind !== "admin_added") throw new Error(claim.kind);
    sent.push([to?.name, claim.kind, await byName(claim.facts)]);
  }
  return sent.sort();
}

/** What their list in the console says, in the words of the Slack message. */
async function inConsole(to: { id: string }, workspace = workspaceId) {
  await collectNoticesOfReceipts(db, 50);
  const reader = { workspaceId: workspace, userId: to.id };
  const listed = await listSystemNotices(db, reader, async () => false);
  return listed.map(({ notice }): NewAdminFacts => {
    if (notice.kind !== "owner_added") throw new Error(notice.kind);
    const { person, by, via, you } = notice.facts;
    const way = by === null ? "operator" : via;
    return {
      owner_name: person.name ?? "",
      by_name: by?.name ?? null,
      via: you ? (by === null ? "you_by_operator" : "you_by_role_change") : way,
    };
  });
}

/** The facts without their ids, once those are of the people they name. */
async function byName({ owner_id, by_id, ...facts }: NewAdminFacts) {
  const nameOf = async (id: string | null = null) => {
    if (id === null) return null;
    const [row] = await db
      .select({ name: users.displayName })
      .from(users)
      .where(eq(users.id, id));
    return row?.name;
  };
  expect(await nameOf(owner_id)).toBe(facts.owner_name);
  expect(await nameOf(by_id)).toBe(facts.by_name);
  return facts;
}

const idByName = async (name: string) => {
  const [row] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.displayName, name));
  return { id: row?.id ?? "" };
};

/** Of Kim, whom Park invited: to the other owners, and to Park. */
const INVITE: NewAdminFacts = {
  owner_name: "Kim",
  by_name: "Park",
  via: "invite",
};
const OWN_INVITE: NewAdminFacts = { ...INVITE, via: "own_invite" };
const INVITED = [
  ["Lee", "admin_added", INVITE],
  ["Park", "admin_added", OWN_INVITE],
];

describe("each way to become an owner is told to the owners", () => {
  test("a role changed by an owner, but not to that owner or to a member", async () => {
    await ownApp();
    const park = await someone("Park", "owner");
    const lee = await someone("Lee", "owner");
    const kim = await someone("Kim", "member");
    const member = await someone("Choi", "member");
    expect(await changeRole(park, kim, "owner")).toBe("changed");
    const facts: NewAdminFacts = {
      owner_name: "Kim",
      by_name: "Park",
      via: "role_change",
    };
    const toKim: NewAdminFacts = { ...facts, via: "you_by_role_change" };
    expect(await inSlack()).toEqual([
      ["Kim", "admin_added", toKim],
      ["Lee", "admin_added", facts],
    ]);
    expect(await inConsole(kim)).toEqual([toKim]);
    expect(await inConsole(lee)).toEqual([facts]);
    expect(await inConsole(park)).toEqual([]);
    expect(await inConsole(member)).toEqual([]);
  });

  test("an invite, once it is accepted and not when it is sent", async () => {
    await ownApp();
    const park = await someone("Park", "owner");
    const lee = await someone("Lee", "owner");
    const { tokenHash } = await invite(park, "kim@example.invalid", "owner");
    expect(await inSlack()).toEqual([]);
    expect(await inConsole(lee)).toEqual([]);
    expect(await accept(tokenHash, { name: "Kim" })).toMatchObject({
      outcome: "accepted",
      role: "owner",
    });
    // Linked before the notices go out: it is not for want of a way to reach
    // them that the person who joined gets none.
    const kim = await idByName("Kim");
    await link(kim.id);
    expect(await inSlack()).toEqual(INVITED);
    expect(await inConsole(lee)).toEqual([INVITE]);
    expect(await inConsole(park)).toEqual([OWN_INVITE]);
    expect(await inConsole(kim)).toEqual([]);
  });

  test("an invite whose sender is no owner any more, or has left, since it was taken is told to the rest by their name", async () => {
    await ownApp();
    const lee = await someone("Lee", "owner");
    for (const leaves of [false, true]) {
      const park = await someone("Park", "owner");
      const { tokenHash } = await invite(
        park,
        `${randomUUID()}@example.invalid`,
        "owner",
      );
      expect(await accept(tokenHash, { name: "Kim" })).toMatchObject({
        outcome: "accepted",
        role: "owner",
      });
      await db
        .update(memberships)
        .set(leaves ? { disabledAt: new Date() } : { role: "member" })
        .where(eq(memberships.userId, park.id));
      expect(await inSlack()).toEqual([["Lee", "admin_added", INVITE]]);
      if (!leaves) expect(await inConsole(park)).toEqual([]);
    }
    expect(await inConsole(lee)).toEqual([INVITE, INVITE]);
  });

  test("an invite taken by signing in with the invited address", async () => {
    await ownApp();
    const park = await someone("Park", "owner");
    await someone("Lee", "owner");
    const { email } = await invite(park, "kim@example.invalid", "owner");
    expect(await signIn(email, "Kim", null)).toMatchObject({
      outcome: "signed_in",
      via: "invite",
      role: "owner",
    });
    expect(await inSlack()).toEqual(INVITED);
    expect(await inConsole(await idByName("Kim"))).toEqual([]);
  });

  test("an invite taken by its link through a sign-in service", async () => {
    await ownApp();
    const park = await someone("Park", "owner");
    await someone("Lee", "owner");
    const { id } = await invite(park, "kim@example.invalid", "owner");
    expect(
      await signUpWithInvite(db, {
        ...(await atProvider()),
        inviteId: id,
        name: "Kim",
        vouchedEmail: null,
      }),
    ).toMatchObject({ outcome: "signed_in", via: "invite", role: "owner" });
    expect(await inSlack()).toEqual(INVITED);
    expect(await inConsole(await idByName("Kim"))).toEqual([]);
  });

  test("a suspended person an invite brings back as an owner", async () => {
    const park = await someone("Park", "owner");
    const kim = await someone("Kim", "member");
    const email = `${kim.id}@example.invalid`;
    // By the company account they signed in with.
    const company = await atProvider();
    await db.insert(loginMethods).values({
      id: randomUUID(),
      userId: kim.id,
      kind: "oidc",
      issuer: company.issuer,
      subject: company.subject,
    });
    await db
      .update(memberships)
      .set({ disabledAt: new Date() })
      .where(eq(memberships.userId, kim.id));
    const { id } = await invite(park, email, "owner");
    expect(
      await signUpWithInvite(db, {
        ...company,
        inviteId: id,
        name: "Kim",
        vouchedEmail: email,
      }),
    ).toMatchObject({ outcome: "signed_in", userId: kim.id, role: "owner" });
    expect(await inConsole(park)).toEqual([OWN_INVITE]);
    expect(await inConsole(kim)).toEqual([]);
  });

  test("the owner the server's operator recovers", async () => {
    await ownApp();
    const park = await someone("Park", "owner");
    const recover = async () =>
      bootstrapAdmin(db, {
        requestId: null,
        setupTokenHash: await liveSetupLinkHash(db),
        userId: randomUUID(),
        email: "kim@example.invalid",
        displayName: "Kim",
        passwordHash: "argon2id$placeholder",
        loginMethodId: randomUUID(),
        workspaceId: randomUUID(),
        workspaceSlug: "ws",
        workspaceName: "ws",
        receiptId: randomUUID(),
      });
    // While there is an owner to tell, nobody is recovered.
    await expect(recover()).rejects.toBeInstanceOf(BootstrapDoneError);
    expect(await inConsole(park)).toEqual([]);

    // Only a workspace the triggers no longer keep has no live owner.
    await client.exec("SET session_replication_role = replica");
    await client.exec("UPDATE memberships SET disabled_at = now()");
    await client.exec("SET session_replication_role = origin");
    const { user, recovered } = await recover();
    expect(recovered).toBe(true);
    await link(user.id);
    const facts: NewAdminFacts = {
      owner_name: "Kim",
      by_name: null,
      via: "you_by_operator",
    };
    expect(await inSlack()).toEqual([["Kim", "admin_added", facts]]);
    expect(await inConsole(user)).toEqual([facts]);

    // One suspended when it happened is not told once they are back.
    await db
      .update(memberships)
      .set({ disabledAt: null })
      .where(eq(memberships.userId, park.id));
    expect(await inSlack()).toEqual([]);
  });
});

describe("what makes nobody an owner is told to nobody", () => {
  test("a member joining by themselves, or by an invite", async () => {
    await ownApp();
    const park = await someone("Park", "owner");
    const lee = await someone("Lee", "owner");
    expect(
      await signIn("choi@example.invalid", "Choi", "member"),
    ).toMatchObject({ via: "jit", role: "member" });
    const { tokenHash } = await invite(park, "kim@example.invalid", "member");
    expect(await accept(tokenHash, { name: "Kim" })).toMatchObject({
      outcome: "accepted",
      role: "member",
    });
    expect(await inSlack()).toEqual([]);
    expect(await inConsole(lee)).toEqual([]);
  });

  test("no sign-in service may let people join by themselves as owners", async () => {
    // Joining by themselves writes no receipt, so nobody would be told.
    const refused = await seedLoginProvider(db, {
      issuer: "https://keycloak.example.invalid",
      allowedDomains: ["example.invalid"],
      jitRole: "owner" as "member",
    }).then(
      () => null,
      (error: unknown) => findPgError(error, "23514")?.constraint,
    );
    expect(refused).toBe("login_providers_jit_role_check");
  });

  test("the same change again, an owner made a member, an owner's own invite", async () => {
    await ownApp();
    const park = await someone("Park", "owner");
    const lee = await someone("Lee", "owner");
    const kim = await someone("Kim", "owner");
    expect(await changeRole(park, kim, "owner")).toBe("unchanged");
    expect(await changeRole(park, kim, "member")).toBe("changed");
    // An invite from before they joined some other way.
    const tokenHash = randomBytes(32);
    await db.insert(invites).values({
      id: randomUUID(),
      workspaceId,
      email: `${lee.id}@example.invalid`,
      role: "owner",
      tokenHash,
      invitedBy: park.id,
      expiresAt: new Date(Date.now() + 60_000),
    });
    expect(await accept(tokenHash, { existing: lee.id })).toMatchObject({
      outcome: "accepted",
      role: "owner",
    });
    expect(await inSlack()).toEqual([]);
    expect(await inConsole(lee)).toEqual([]);
  });
});

test("a person is told once, and of no owner made before they were one", async () => {
  await ownApp();
  const park = await someone("Park", "owner");
  const lee = await someone("Lee", "owner");
  const kim = await someone("Kim", "member");
  const choi = await someone("Choi", "member");
  await changeRole(park, kim, "owner");
  expect(await inSlack()).toHaveLength(2);
  expect(await inSlack()).toEqual([]);

  await changeRole(park, choi, "owner");
  const facts: NewAdminFacts = {
    owner_name: "Choi",
    by_name: "Park",
    via: "role_change",
  };
  const toChoi: NewAdminFacts = { ...facts, via: "you_by_role_change" };
  expect(await inSlack()).toEqual([
    ["Choi", "admin_added", toChoi],
    ["Kim", "admin_added", facts],
    ["Lee", "admin_added", facts],
  ]);
  expect(await inConsole(choi)).toEqual([toChoi]);
  // Kim, an owner by now, is told of both: of themselves, and of Choi.
  expect((await inConsole(kim)).map((one) => one.via)).toEqual([
    "role_change",
    "you_by_role_change",
  ]);
  expect((await inConsole(lee)).map((one) => one.owner_name)).toEqual([
    "Choi",
    "Kim",
  ]);
});

describe("a new owner's notice goes only to people who are owners when it is sent", () => {
  test.each([
    ["an owner still", {}, null],
    ["a member by then", { role: "member" as const }, "not_an_admin"],
    ["suspended by then", { disabledAt: new Date() }, "not_a_member"],
  ])("%s", async (_label, change, errorCode) => {
    await ownApp();
    const park = await someone("Park", "owner");
    const lee = await someone("Lee", "owner");
    const kim = await someone("Kim", "member");
    // An owner elsewhere, which counts for nothing here.
    const elsewhere = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: elsewhere, slug: `ws-${elsewhere}`, name: "Globex" });
    await db
      .insert(memberships)
      .values({ workspaceId: elsewhere, userId: lee.id, role: "owner" });
    expect(await changeRole(park, kim, "owner")).toBe("changed");
    await createPostgresMemberNoticeStore(db).collect(50);
    if (errorCode !== null) {
      await db
        .update(memberships)
        .set(change)
        .where(
          and(
            eq(memberships.workspaceId, workspaceId),
            eq(memberships.userId, lee.id),
          ),
        );
    }
    expect((await inSlack()).map(([to]) => to)).toEqual(
      errorCode === null ? ["Kim", "Lee"] : ["Kim"],
    );
    const [kept] = await db
      .select({
        status: slackMemberNotices.status,
        errorCode: slackMemberNotices.errorCode,
        facts: slackMemberNotices.facts,
      })
      .from(slackMemberNotices)
      .where(eq(slackMemberNotices.userId, lee.id));
    expect(kept).toEqual({
      status: errorCode === null ? "sent" : "skipped",
      errorCode,
      facts: {},
    });
  });
});

test("a malicious package's notice goes to no one who is a member by then", async () => {
  await ownApp();
  const park = await someone("Park", "owner");
  const lee = await someone("Lee", "owner");
  const kim = await someone("Kim", "member");
  await changeRole(park, kim, "owner");
  await createPostgresMemberNoticeStore(db).collect(50);
  await db
    .update(slackMemberNotices)
    .set({ kind: "malicious_package_found" })
    .where(eq(slackMemberNotices.userId, lee.id));
  await db
    .update(memberships)
    .set({ role: "member" })
    .where(eq(memberships.userId, lee.id));
  expect((await inSlack()).map(([to]) => to)).toEqual(["Kim"]);
  const [kept] = await db
    .select({ errorCode: slackMemberNotices.errorCode })
    .from(slackMemberNotices)
    .where(eq(slackMemberNotices.userId, lee.id));
  expect(kept).toEqual({ errorCode: "not_an_admin" });
});

test("another workspace's owners are told nothing", async () => {
  const park = await someone("Park", "owner");
  const kim = await someone("Kim", "member");
  const elsewhere = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: elsewhere, slug: `ws-${elsewhere}`, name: "Globex" });
  const other = idOf(await person(db, elsewhere, "owner"));
  const both = await someone("Lee", "owner");
  await db
    .insert(memberships)
    .values({ workspaceId: elsewhere, userId: both.id, role: "owner" });
  await changeRole(park, kim, "owner");
  expect(await inConsole(both)).toHaveLength(1);
  expect(await inConsole(both, elsewhere)).toEqual([]);
  expect(await inConsole({ id: other }, elsewhere)).toEqual([]);
  expect(await inConsole({ id: other })).toEqual([]);
});

test("with no linked account, or no app, it is in the console alone", async () => {
  const park = await someone("Park", "owner");
  const lee = await someone("Lee", "owner", false);
  const kim = await someone("Kim", "member", false);
  await changeRole(park, kim, "owner");
  expect(await inSlack()).toEqual([]);
  expect(await db.$count(slackMemberNotices)).toBe(0);
  expect(await inConsole(lee)).toHaveLength(1);

  await ownApp();
  await changeRole(park, kim, "member");
  await changeRole(park, kim, "owner");
  expect(await inSlack()).toEqual([]);
  const skipped = await db
    .select({ code: slackMemberNotices.errorCode })
    .from(slackMemberNotices)
    .where(eq(slackMemberNotices.status, "skipped"));
  expect(skipped).toEqual([{ code: "not_linked" }, { code: "not_linked" }]);
  expect(await inConsole(lee)).toHaveLength(2);
});

test("a role changes even while no notice can be kept", async () => {
  await ownApp();
  const park = await someone("Park", "owner");
  await someone("Lee", "owner");
  const kim = await someone("Kim", "member");
  await client.exec(
    "ALTER TABLE slack_member_notices RENAME TO slack_member_notices_away",
  );
  expect(await changeRole(park, kim, "owner")).toBe("changed");
  await expect(inSlack()).rejects.toThrow();
  const [now] = await db
    .select({ role: memberships.role })
    .from(memberships)
    .where(eq(memberships.userId, kim.id));
  expect(now?.role).toBe("owner");
  await client.exec(
    "ALTER TABLE slack_member_notices_away RENAME TO slack_member_notices",
  );
  expect(await inSlack()).toHaveLength(2);
});

test("a receipt from before the notice says nothing of a new owner", async () => {
  await ownApp();
  const park = await someone("Park", "owner");
  const lee = await someone("Lee", "owner");
  const kim = await someone("Kim", "owner");
  await db.insert(receipts).values({
    id: randomUUID(),
    ownerId: workspaceId,
    operation: "change_member_role",
    targetRef: { user_id: kim.id, workspace_id: workspaceId },
    status: "succeeded",
    result: { from: "member", to: "owner" },
    actor: { actor_user_id: park.id, agent_id: null },
  });
  expect(await inSlack()).toEqual([]);
  expect(await inConsole(lee)).toEqual([]);
  expect(
    await db.$count(
      receipts,
      and(
        eq(receipts.ownerId, workspaceId),
        eq(receipts.operation, "change_member_role"),
      ),
    ),
  ).toBe(1);
});
