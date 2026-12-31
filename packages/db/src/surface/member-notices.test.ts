import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { UserLocale } from "@werft-ai/contracts";
import {
  type Caller,
  MEMBER_NOTICE_TO,
  type MemberNotice,
  type MemberNoticeInput,
  type MemberNoticeTo,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresWorkspaceKeyStore } from "../access-control/api-keys.ts";
import { signInWithExternalIdentity } from "../access-control/identity.ts";
import { createPostgresLoginMethodStore } from "../access-control/login-methods.ts";
import {
  setPrimaryOwnerAsOperator,
  transferPrimaryOwner,
} from "../access-control/primary-owner.ts";
import { createPostgresWorkspaceEmergencyStopStore } from "../agents/workspace-emergency-stop.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  apiKeys,
  linkedAccounts,
  loginMethods,
  loginProviders,
  memberships,
  receipts,
  slackApps,
  slackInstallations,
  slackMemberNotices,
  users,
  webSessions,
  workspaces,
} from "../schema.ts";
import { seedLoginProvider } from "../testing/login-provider.ts";
import { memberManageAllow } from "../testing/member-manage-allow.ts";
import { idOf, person } from "../testing/people.ts";
import { tellMaskingFile } from "./masking-file-notices.ts";
import {
  createPostgresMemberNoticeStore,
  enqueueMemberNotice,
  takeLastNotice,
} from "./member-notices.ts";
import {
  registerSlackInstallation,
  revokeSlackInstallation,
  verifySlackInstallation,
} from "./slack-installations.ts";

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

afterEach(async () => {
  await client.close();
});

const store = () => createPostgresMemberNoticeStore(db);

async function connect() {
  await registerSlackInstallation(db, { ...APP, workspaceId });
  await verifySlackInstallation(db, { ...APP, botUserId: "B0OWN" });
}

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
  await connect();
}

type Person = { caller: Caller; id: string; slackUserId: string };

async function someone(
  options: {
    role?: "owner" | "member";
    name?: string;
    locale?: UserLocale;
    /** The Slack team of their linked account; null for none. */
    linkedIn?: string | null;
  } = {},
): Promise<Person> {
  const caller = await person(db, workspaceId, options.role ?? "member");
  const id = idOf(caller);
  await db
    .update(users)
    .set({
      displayName: options.name ?? "Ada",
      locale: options.locale ?? null,
    })
    .where(eq(users.id, id));
  const slackUserId = `U${id.slice(0, 8).toUpperCase()}`;
  if (options.linkedIn !== null) {
    await db.insert(linkedAccounts).values({
      id: randomUUID(),
      workspaceId,
      userId: id,
      provider: "slack",
      externalTenant: options.linkedIn ?? TEAM,
      externalUserId: slackUserId,
      verifiedVia: "slack_oidc",
      verifiedAt: new Date(),
    });
  }
  return { caller, id, slackUserId };
}

/** `by` revokes `owner`'s personal key: as a workspace owner, or their own. */
async function revokeKey(
  by: Person,
  owner: Person,
  options: { byAdmin?: boolean } = {},
) {
  const keyId = randomUUID();
  await db.insert(apiKeys).values({
    id: keyId,
    keyHash: randomBytes(32),
    ownerId: workspaceId,
    workspaceId,
    scopes: ["sessions:read"],
    kind: "personal",
    name: "deploy script",
    createdByUserId: owner.id,
  });
  const revoked = await createPostgresWorkspaceKeyStore(db).revoke({
    decision: memberManageAllow({ workspaceId, actorUserId: by.id }),
    principal: by.caller,
    workspaceId,
    keyId,
    receiptId: randomUUID(),
    ...(options.byAdmin === false
      ? {}
      : { byAdmin: { ownerUserId: owner.id, reason: "typed by an owner" } }),
  });
  expect(revoked.outcome).toBe("revoked");
}

async function makePrimary(owner: Person) {
  await db
    .update(workspaces)
    .set({ primaryOwnerUserId: owner.id })
    .where(eq(workspaces.id, workspaceId));
}

async function transfer(from: Person, to: Person) {
  const [sender] = await db
    .select({ hash: users.passwordHash })
    .from(users)
    .where(eq(users.id, from.id));
  expect(
    await transferPrimaryOwner(db, {
      workspaceId,
      fromUserId: from.id,
      toUserId: to.id,
      proof: { kind: "password", passwordHash: sender?.hash ?? "" },
      requestId: randomUUID(),
    }),
  ).toEqual({ outcome: "transferred" });
}

/** Collects and takes every notice that goes out, each marked sent. */
async function sendAll() {
  await store().collect(50);
  const sent = [];
  for (;;) {
    const claim = await store().claim();
    if (claim === null) return sent;
    await store().settle(claim, { status: "sent", slackTs: "1.0" });
    sent.push([claim.slackUserId, claim.kind, claim.facts]);
  }
}

const rows = () =>
  db
    .select({
      userId: slackMemberNotices.userId,
      status: slackMemberNotices.status,
      errorCode: slackMemberNotices.errorCode,
      facts: slackMemberNotices.facts,
    })
    .from(slackMemberNotices);

const endedByReceipt = () =>
  db
    .select({ actor: receipts.actor, result: receipts.result })
    .from(receipts)
    .where(eq(receipts.operation, "disconnect_slack_system_app"));

const about = (to: Person, sourceKey = "test:1"): MemberNoticeInput => ({
  workspaceId,
  userId: to.id,
  sourceKey,
  kind: "api_key_revoked",
  facts: { key_name: "deploy script" },
});

test("each event is told to its people once, and not again", async () => {
  await ownApp();
  const admin = await someone({ role: "owner", name: "Park" });
  const next = await someone({ role: "owner", name: "Kim" });
  const member = await someone();
  await makePrimary(admin);
  await revokeKey(admin, member);
  await transfer(admin, next);

  const sent = await sendAll();
  expect(sent).toHaveLength(3);
  expect(sent).toEqual(
    expect.arrayContaining([
      [member.slackUserId, "api_key_revoked", { key_name: "deploy script" }],
      [next.slackUserId, "primary_owner_received", { from_name: "Park" }],
      [
        admin.slackUserId,
        "primary_owner_given",
        { to_name: "Kim", by: "self" },
      ],
    ]),
  );
  expect(await sendAll()).toEqual([]);
  // The names it said are not kept.
  expect((await rows()).map((row) => row.facts)).toEqual([{}, {}, {}]);
});

test("[보안] an emergency stop of the workspace keeps none of them back", async () => {
  await ownApp();
  const admin = await someone({ role: "owner" });
  const member = await someone();
  await makePrimary(admin);
  const { outcome } = await createPostgresWorkspaceEmergencyStopStore(db).stop({
    principal: admin.caller,
    workspaceId,
    actorUserId: admin.id,
    reason: "a drill",
  });
  expect(outcome).toBe("stopped");
  await revokeKey(admin, member);
  expect(await sendAll()).toEqual([
    [member.slackUserId, "api_key_revoked", { key_name: "deploy script" }],
  ]);
});

test("an owner the operator set is told, and the one before them; an upgrade tells no one", async () => {
  await ownApp();
  const before = await someone({ role: "owner", name: "Park" });
  const after = await someone({ role: "owner", name: "Kim" });
  await makePrimary(before);
  await db.insert(receipts).values({
    id: randomUUID(),
    ownerId: workspaceId,
    operation: "set_primary_owner",
    targetRef: {},
    status: "succeeded",
    result: { user_id: before.id, via: "upgrade" },
  });
  expect(await sendAll()).toEqual([]);

  const [{ email = "" } = {}] = await db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, after.id));
  const set = await setPrimaryOwnerAsOperator(db, {
    email,
    receiptId: randomUUID(),
    link: {
      id: randomUUID(),
      tokenHash: randomBytes(32),
      ttlMs: 60_000,
      receiptId: randomUUID(),
    },
  });
  expect(set.outcome).toBe("set");
  const sent = await sendAll();
  expect(sent).toHaveLength(2);
  expect(sent).toEqual(
    expect.arrayContaining([
      [after.slackUserId, "primary_owner_received", { from_name: null }],
      [
        before.slackUserId,
        "primary_owner_given",
        { to_name: "Kim", by: "operator" },
      ],
    ]),
  );
});

test("a way to sign in connected or removed is told to the person whose account it is", async () => {
  await ownApp();
  const to = await someone();
  await someone({ role: "owner" });
  const methods = createPostgresLoginMethodStore(db);
  const passwordMethodId = randomUUID();
  await db
    .insert(loginMethods)
    .values({ id: passwordMethodId, userId: to.id, kind: "password" });
  const [{ email = "" } = {}] = await db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, to.id));
  const google = await seedLoginProvider(db, {
    issuer: "https://google.example.invalid",
    displayName: "Google",
  });
  const keycloak = await seedLoginProvider(db, {
    issuer: "https://keycloak.example.invalid",
    displayName: "Keycloak",
  });
  const accountAt = (provider: typeof google) => ({
    provider: { id: provider.id, configRevision: provider.configRevision },
    issuer: provider.issuer,
    subject: randomUUID(),
    requestId: randomUUID(),
    newLoginMethodId: randomUUID(),
  });

  // Joined by its address, as they signed in.
  const sessionId = randomUUID();
  const joined = accountAt(google);
  const signedIn = await signInWithExternalIdentity(db, {
    ...joined,
    kind: "oidc",
    email,
    displayName: "Ada",
    jitRole: null,
    ownsEmail: true,
    newUserId: randomUUID(),
    receiptId: randomUUID(),
    session: {
      id: sessionId,
      tokenHash: randomBytes(32),
      ttlMs: 60_000,
      userAgent: null,
      maxLive: 5,
    },
  });
  expect(signedIn.outcome).toBe("signed_in");
  // Connected by them, from a session made with their password.
  const own = randomUUID();
  await db.insert(webSessions).values({
    id: own,
    userId: to.id,
    tokenHash: randomBytes(32),
    expiresAt: new Date(Date.now() + 60_000),
    loginMethodId: passwordMethodId,
  });
  const linked = await methods.link({
    ...accountAt(keycloak),
    vouchedEmail: null,
    userId: to.id,
    sessionId: own,
    proof: { kind: "password_entered" },
    workspaceId,
  });
  expect(linked.outcome).toBe("linked");
  for (const loginMethodId of [joined.newLoginMethodId, passwordMethodId]) {
    const unlinked = await methods.unlink({
      userId: to.id,
      sessionId: own,
      maxAgeMs: 60_000,
      loginMethodId,
      workspaceId,
      receiptId: randomUUID(),
      requestId: randomUUID(),
    });
    expect(unlinked.outcome).toBe("unlinked");
  }
  // A service deleted since is still called by its name.
  await db
    .update(loginProviders)
    .set({ deletedAt: new Date(), deletedBy: to.id })
    .where(eq(loginProviders.id, google.id));

  const sent = await sendAll();
  expect(sent).toHaveLength(4);
  expect(sent).toEqual(
    expect.arrayContaining([
      [to.slackUserId, "login_method_linked", { method: "Google" }],
      [to.slackUserId, "login_method_linked", { method: "Keycloak" }],
      [to.slackUserId, "login_method_unlinked", { method: "Google" }],
      [to.slackUserId, "login_method_unlinked", { method: null }],
    ]),
  );
  expect(await sendAll()).toEqual([]);
});

test("a key revoked by its owner is told to no one, whichever way they did it", async () => {
  await ownApp();
  const admin = await someone({ role: "owner" });
  await revokeKey(admin, admin, { byAdmin: false });
  await revokeKey(admin, admin);
  expect(await sendAll()).toEqual([]);
  expect(await rows()).toEqual([]);
});

test("nothing from before the app was installed, or while it was disconnected, is told", async () => {
  const admin = await someone({ role: "owner" });
  const member = await someone();
  await revokeKey(admin, member);
  expect(await sendAll()).toEqual([]);
  await ownApp();
  expect(await sendAll()).toEqual([]);

  await revokeSlackInstallation(db, APP);
  await revokeKey(admin, member);
  expect(await sendAll()).toEqual([]);
  await connect();
  expect(await sendAll()).toEqual([]);

  // A check that finds the install still working is no new start.
  await revokeKey(admin, member);
  await verifySlackInstallation(db, { ...APP, botUserId: "B0OWN" });
  expect(await sendAll()).toHaveLength(1);
});

test("a person with no linked account is skipped, and not told once they link one", async () => {
  await ownApp();
  const admin = await someone({ role: "owner" });
  const member = await someone({ linkedIn: null });
  await revokeKey(admin, member);
  expect(await sendAll()).toEqual([]);
  expect(await rows()).toEqual([
    {
      userId: member.id,
      status: "skipped",
      errorCode: "not_linked",
      facts: {},
    },
  ]);
  await db.insert(linkedAccounts).values({
    id: randomUUID(),
    workspaceId,
    userId: member.id,
    provider: "slack",
    externalTenant: TEAM,
    externalUserId: member.slackUserId,
    verifiedVia: "slack_oidc",
    verifiedAt: new Date(),
  });
  expect(await sendAll()).toEqual([]);
});

test("an account linked in another Slack team is no way to reach a person", async () => {
  await ownApp();
  const to = await someone({ linkedIn: "T0OTHER" });
  expect(await enqueueMemberNotice(db, about(to))).toBe("skipped");
  expect(await store().claim()).toBeNull();
});

test("workspaces of one Slack team each tell their own members", async () => {
  await ownApp();
  const elsewhere = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: elsewhere, slug: `ws-${elsewhere}`, name: "Globex" });
  const here = await someone();
  const memberElsewhere = await someone();
  const linkedElsewhere = await someone();
  for (const to of [here, memberElsewhere, linkedElsewhere]) {
    expect(await enqueueMemberNotice(db, about(to, "bundle:a"))).toBe("queued");
  }
  await db
    .update(memberships)
    .set({ workspaceId: elsewhere })
    .where(eq(memberships.userId, memberElsewhere.id));
  await db
    .update(linkedAccounts)
    .set({ workspaceId: elsewhere })
    .where(eq(linkedAccounts.userId, linkedElsewhere.id));

  expect((await sendAll()).map(([slackUserId]) => slackUserId)).toEqual([
    here.slackUserId,
  ]);
  for (const to of [memberElsewhere, linkedElsewhere]) {
    expect(await enqueueMemberNotice(db, about(to, "bundle:b"))).toBe(
      "skipped",
    );
  }
  const codes = async (to: Person) =>
    (await rows())
      .filter((row) => row.userId === to.id)
      .map((row) => row.errorCode);
  expect(await codes(memberElsewhere)).toEqual([
    "not_a_member",
    "not_a_member",
  ]);
  expect(await codes(linkedElsewhere)).toEqual(["not_linked", "not_linked"]);
});

test("what became of the masking rule file is told once a commit, to who is an owner as it is sent", async () => {
  await ownApp();
  const [kim, lee] = [
    await someone({ role: "owner" }),
    await someone({ role: "owner" }),
  ];
  await someone();
  const told = {
    workspaceId,
    kind: "masking_file_refused",
    repository: "hanbit/werft",
    commit: "c".repeat(40),
  } as const;
  await tellMaskingFile(db, told);
  await tellMaskingFile(db, told);
  expect(await rows()).toHaveLength(2);
  await db
    .update(memberships)
    .set({ role: "member" })
    .where(eq(memberships.userId, lee.id));
  expect((await sendAll()).map(([slackUserId]) => slackUserId)).toEqual([
    kim.slackUserId,
  ]);
  expect((await rows()).find((row) => row.userId === lee.id)).toMatchObject({
    status: "skipped",
    errorCode: "not_an_admin",
  });
});

test("a kind this build has no words for waits, and holds nothing up", async () => {
  await ownApp();
  const to = await someone();
  await enqueueMemberNotice(db, about(to, "bundle:newer"));
  await db
    .update(slackMemberNotices)
    .set({ kind: "from_a_newer_build" as MemberNotice["kind"] });
  await enqueueMemberNotice(db, about(to));

  expect(await sendAll()).toHaveLength(1);
  const [waiting] = await db
    .select()
    .from(slackMemberNotices)
    .where(eq(slackMemberNotices.sourceKey, "bundle:newer"));
  expect(waiting).toMatchObject({
    status: "pending",
    attempts: 0,
    facts: { key_name: "deploy script" },
  });
});

test.each([
  [
    "left the workspace",
    "not_a_member",
    (to: Person) =>
      db
        .update(memberships)
        .set({ disabledAt: new Date() })
        .where(
          and(
            eq(memberships.workspaceId, workspaceId),
            eq(memberships.userId, to.id),
          ),
        ),
  ],
  [
    "had their account turned off",
    "not_a_member",
    (to: Person) =>
      db
        .update(users)
        .set({ disabledAt: new Date() })
        .where(eq(users.id, to.id)),
  ],
  [
    "unlinked their Slack account",
    "not_linked",
    (to: Person) =>
      db
        .update(linkedAccounts)
        .set({
          status: "revoked",
          revokedReason: "unlinked",
          revokedAt: new Date(),
        })
        .where(eq(linkedAccounts.userId, to.id)),
  ],
  [
    "linked an account of another Slack team instead",
    "not_linked",
    (to: Person) =>
      db
        .update(linkedAccounts)
        .set({ externalTenant: "T0OTHER" })
        .where(eq(linkedAccounts.userId, to.id)),
  ],
  [
    "linked another account of the same team",
    "account_changed",
    (to: Person) =>
      db
        .update(linkedAccounts)
        .set({ externalUserId: "U0ELSE" })
        .where(eq(linkedAccounts.userId, to.id)),
  ],
])(
  "a person who %s before the send is not sent to",
  async (_label, errorCode, change) => {
    await ownApp();
    const to = await someone();
    expect(await enqueueMemberNotice(db, about(to))).toBe("queued");
    await change(to);
    expect(await store().claim()).toBeNull();
    expect(await rows()).toEqual([
      { userId: to.id, status: "skipped", errorCode, facts: {} },
    ]);
  },
);

describe("[보안] each kind goes only to who may have it at that moment", () => {
  const kinds = Object.entries(MEMBER_NOTICE_TO) as [
    MemberNotice["kind"],
    MemberNoticeTo,
  ][];
  const set = (to: Person, now: Partial<typeof memberships.$inferInsert>) =>
    db.transaction(async (tx) => {
      // No trigger keeps the primary owner in, or an owner.
      await tx.execute(sql`SET LOCAL session_replication_role = replica`);
      await tx
        .update(memberships)
        .set(now)
        .where(eq(memberships.userId, to.id));
    });
  const BLOCKED = { blockedAt: new Date(), blockedVia: "slack" } as const;
  const LOSES = {
    "still the primary owner": async () => {},
    "an owner, and the primary owner no more": (_to, next) => makePrimary(next),
    "a member": async (to, next) => {
      await makePrimary(next);
      await set(to, { role: "member" });
    },
    disabled: (to) => set(to, { disabledAt: new Date() }),
    "kept from signing in": (to) => set(to, BLOCKED),
  } satisfies Record<string, (to: Person, next: Person) => Promise<unknown>>;
  /** Why it is not sent; null for one that is. */
  const kept = (
    kind: MemberNotice["kind"],
    needed: MemberNoticeTo,
    now: keyof typeof LOSES,
  ) => {
    if (now === "disabled" || now === "kept from signing in") {
      return "not_a_member";
    }
    if (needed === "primary_owner" && now !== "still the primary owner") {
      return "not_primary_owner";
    }
    if (needed === "owner" && now === "a member") return "not_an_admin";
    // These two stand for something as well, and here there is none.
    if (kind === "slack_apps_to_approve") return "nothing_to_approve";
    if (kind === "conversation_deletion_scheduled") return "already_settled";
    return null;
  };
  const tell = (to: Person, kind: MemberNotice["kind"], sourceKey: string) =>
    enqueueMemberNotice(db, {
      workspaceId,
      userId: to.id,
      sourceKey,
      kind,
      facts: kind === "slack_apps_to_approve" ? { scopes: [] } : {},
    } as unknown as MemberNoticeInput);

  test.each(
    Object.keys(LOSES).flatMap((now) =>
      ["first", "next"].map((nth) => [now as keyof typeof LOSES, nth] as const),
    ),
  )("%s by the %s try", async (now, nth) => {
    await ownApp();
    const next = await someone({ role: "owner" });
    const to = await someone({ role: "owner" });
    await makePrimary(to);
    for (const [kind] of kinds) await tell(to, kind, "event:1");
    if (nth === "next") {
      for (;;) {
        const claim = await store().claim();
        if (claim === null) break;
        await store().settle(claim, {
          status: "pending",
          errorCode: "rate_limited",
          retryInMs: 60_000,
        });
      }
      await db.update(slackMemberNotices).set({ nextAttemptAt: new Date(0) });
    }
    await LOSES[now](to, next);
    const sent = (await sendEach()).sort();
    const why = kinds.map(([kind, needed]) => {
      const before =
        nth === "next" ? kept(kind, needed, "still the primary owner") : null;
      return [kind, before ?? kept(kind, needed, now)] as const;
    });
    expect(sent).toEqual(
      why.flatMap(([kind, code]) => (code === null ? [kind] : [])).sort(),
    );
    const skipped = await db
      .select({
        kind: slackMemberNotices.kind,
        code: slackMemberNotices.errorCode,
        facts: slackMemberNotices.facts,
      })
      .from(slackMemberNotices)
      .where(eq(slackMemberNotices.status, "skipped"));
    expect(
      Object.fromEntries(skipped.map(({ kind, code }) => [kind, code])),
    ).toEqual(Object.fromEntries(why.filter(([, code]) => code !== null)));
    expect(skipped.every(({ facts }) => Object.keys(facts).length === 0)).toBe(
      true,
    );
  });

  test("and who may again is told of what comes after", async () => {
    await ownApp();
    const next = await someone({ role: "owner" });
    const to = await someone({ role: "owner" });
    await makePrimary(to);
    const kinds = ["conversation_hidden", "conversation_hide_asked"] as const;
    const told = async (event: string) => {
      for (const kind of kinds) await tell(to, kind, event);
      return (await sendEach()).sort();
    };
    await set(to, BLOCKED);
    expect(await told("event:1")).toEqual([]);
    await set(to, { blockedAt: null, blockedVia: null });
    expect(await told("event:2")).toEqual([...kinds]);
    await LOSES["a member"](to, next);
    expect(await told("event:3")).toEqual([]);
    await set(to, { role: "owner" });
    expect(await told("event:4")).toEqual(["conversation_hide_asked"]);
    await makePrimary(to);
    expect(await told("event:5")).toEqual([...kinds]);
  });

  test("an app's last one goes to the primary owner, unless they are kept from signing in", async () => {
    await ownApp();
    const by = await someone({ role: "owner", name: "Kim" });
    const to = await someone({ role: "owner" });
    await makePrimary(to);
    const [app] = await db.select({ id: slackApps.id }).from(slackApps);
    const last = async () =>
      (
        await takeLastNotice(db, {
          workspaceId,
          slackAppId: app?.id ?? "",
          actorUserId: by.id,
          receiptId: randomUUID(),
          canSend: true,
        })
      ).notice?.slackUserId;
    expect(await last()).toBe(to.slackUserId);
    await set(to, BLOCKED);
    expect(await last()).toBeUndefined();
  });

  /** The kinds taken to be sent, each marked sent. */
  async function sendEach() {
    const sent: string[] = [];
    for (;;) {
      const claim = await store().claim();
      if (claim === null) return sent;
      await store().settle(claim, { status: "sent", slackTs: "1.0" });
      sent.push(claim.kind);
    }
  }
});

test("one event has one notice per person and kind, under any key", async () => {
  await ownApp();
  const to = await someone();
  const other = await someone();
  expect(await enqueueMemberNotice(db, about(to, "bundle:a"))).toBe("queued");
  expect(await enqueueMemberNotice(db, about(to, "bundle:a"))).toBe(
    "duplicate",
  );
  expect(await enqueueMemberNotice(db, about(other, "bundle:a"))).toBe(
    "queued",
  );
  expect(await enqueueMemberNotice(db, about(to, "bundle:b"))).toBe("queued");
});

test("without the app nothing is kept", async () => {
  const to = await someone();
  expect(await enqueueMemberNotice(db, about(to))).toBe("not_connected");
  expect(await rows()).toEqual([]);
});

test("a notice being sent is no one else's to take, and one its pass died on is never sent again", async () => {
  await ownApp();
  await enqueueMemberNotice(db, about(await someone()));
  const claim = await store().claim();
  expect(claim).toMatchObject({ attempts: 1, workspaceName: "Acme" });
  expect(await store().claim()).toBeNull();

  await db
    .update(slackMemberNotices)
    .set({ attemptedAt: new Date(Date.now() - 10 * 60_000) });
  expect(await store().claim()).toBeNull();
  expect(await rows()).toMatchObject([
    { status: "uncertain", errorCode: "send_interrupted" },
  ]);
});

test("a retry waits its time and counts its tries", async () => {
  await ownApp();
  await enqueueMemberNotice(db, about(await someone()));
  const first = await store().claim();
  if (first === null) throw new Error("nothing to send");
  await store().settle(first, {
    status: "pending",
    errorCode: "rate_limited",
    retryInMs: 60_000,
  });
  expect(await store().claim()).toBeNull();
  await db.update(slackMemberNotices).set({ nextAttemptAt: new Date(0) });
  const second = await store().claim();
  expect(second?.attempts).toBe(2);
  // The first try's late word changes nothing.
  await store().settle(first, { status: "failed", errorCode: "late" });
  expect(await rows()).toMatchObject([{ status: "sending" }]);
});

test("a dead token disconnects the app and closes what still waits", async () => {
  await ownApp();
  await enqueueMemberNotice(db, about(await someone()));
  await enqueueMemberNotice(db, about(await someone()));
  const claim = await store().claim();
  if (claim === null) throw new Error("nothing to send");
  await store().settle(claim, {
    status: "failed",
    errorCode: "token_revoked",
    disconnected: true,
  });
  expect(
    await db
      .select({ status: slackInstallations.status })
      .from(slackInstallations),
  ).toEqual([{ status: "revoked" }]);
  expect(await endedByReceipt()).toEqual([
    {
      actor: null,
      result: { app_id: APP.appId, team_id: TEAM, via: "slack" },
    },
  ]);

  // Installed again at once, what waited from before is still not sent.
  await connect();
  expect(await store().claim()).toBeNull();
  expect((await rows()).map((row) => row.errorCode).sort()).toEqual([
    "app_disconnected",
    "token_revoked",
  ]);
});

test("a token that died before a reinstall leaves the new install connected", async () => {
  await ownApp();
  await enqueueMemberNotice(db, about(await someone()));
  const claim = await store().claim();
  if (claim === null) throw new Error("nothing to send");
  await revokeSlackInstallation(db, APP);
  await connect();
  await store().settle(claim, {
    status: "failed",
    errorCode: "token_revoked",
    disconnected: true,
  });
  expect(
    await db
      .select({ status: slackInstallations.status })
      .from(slackInstallations),
  ).toEqual([{ status: "verified" }]);
  expect(await endedByReceipt()).toEqual([]);
});

test("the notice speaks the person's own language, else the default", async () => {
  await ownApp();
  await enqueueMemberNotice(db, about(await someone({ locale: "ja" })));
  expect((await store().claim())?.locale).toBe("ja");
  await enqueueMemberNotice(db, about(await someone()));
  expect((await store().claim())?.locale).toBe("en");
});
