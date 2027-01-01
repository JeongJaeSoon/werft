import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  LISTED_NOTICE_KINDS,
  type Notice,
  type NoticeFacts,
  noticeBand,
} from "@werft-ai/contracts/notices";
import type { Caller } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  consumePasswordReset,
  issueOperatorPasswordReset,
  issuePasswordReset,
} from "../access-control/identity.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { agentAdmins, receipts, systemNotices, users } from "../schema.ts";
import { type HidingWorld, hidingWorld } from "../testing/hiding.ts";
import { idOf, person } from "../testing/people.ts";
import {
  collectNoticesOfReceipts,
  dropOldSystemNotices,
  keepNotices,
  listSystemNotices,
  markNoticesRead,
} from "./system-notices.ts";

const DAY = 86_400_000;

let client: PGlite;
let db: Database;
let world: HidingWorld;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 120_000);
afterAll(() => client.close());
beforeEach(async () => {
  await db.delete(systemNotices);
  world = await hidingWorld(db);
});

const readerOf = (who: Caller) => ({
  workspaceId: world.workspaceId,
  userId: idOf(who),
});

/** What the person's list holds, of sessions that `opens` says they open. */
const listed = (who: Caller, opens = false) =>
  listSystemNotices(db, readerOf(who), async () => opens);
const kindsOf = async (who: Caller) =>
  (await listed(who)).map(({ notice }) => notice.kind);
const factsOf = async (who: Caller, opens = false) =>
  (await listed(who, opens)).map(({ notice }) => notice.facts as unknown);

const keep = (who: Caller, notice: Notice, daysAgo = 0) =>
  keepNotices(db, [
    {
      ...readerOf(who),
      sourceKey: `test:${randomUUID()}`,
      notice,
      at: new Date(Date.now() - daysAgo * DAY),
    },
  ]);

const keyRevoked: Notice = {
  kind: "api_key_revoked",
  facts: { name: "deploy script" },
};
const blockedOf = (who: Caller): Notice => ({
  kind: "member_access_ended",
  facts: { how: "blocked", person: { user: idOf(who) } },
});
const ofAgent = (): Notice => ({
  kind: "isolation_lowered",
  facts: { agent: { agent: world.agentId } },
});
const addressesAllowed = (askedIn?: string): Notice => ({
  kind: "address_requests_settled",
  facts: {
    agent: { agent: world.agentId },
    addresses: ["api.example.com:443"],
    state: "allowed",
    ...(askedIn && { asked_in: { session: askedIn } }),
  },
});

const setBlocked = (who: Caller, blocked: boolean) =>
  db.execute(sql`
    UPDATE memberships SET blocked_at = ${blocked ? sql`now() - interval '100 days'` : sql`NULL`},
      blocked_via = ${blocked ? "directory" : null}
    WHERE user_id = ${idOf(who)}::uuid`);
const setRole = (who: Caller, role: string) =>
  db.execute(sql`
    UPDATE memberships SET role = ${role} WHERE user_id = ${idOf(who)}::uuid`);
const manages = (who: Caller) =>
  db.insert(agentAdmins).values({
    workspaceId: world.workspaceId,
    agentId: world.agentId,
    userId: idOf(who),
  });
const closeAgent = () =>
  db.execute(sql`
    INSERT INTO agent_usage (agent_id, workspace_id, scope)
    VALUES (${world.agentId}::uuid, ${world.workspaceId}::uuid, 'private')
    ON CONFLICT (agent_id) DO UPDATE SET scope = 'private'`);

/** The server operator's link, used by its owner. */
async function passwordByOperator(who: Caller) {
  const tokenHash = randomBytes(32);
  const issued = await issueOperatorPasswordReset(db, {
    id: randomUUID(),
    tokenHash,
    ttlMs: 60_000,
    receiptId: randomUUID(),
    email: `${idOf(who)}@example.invalid`,
  });
  expect(issued.outcome).toBe("issued");
  const used = await consumePasswordReset(db, {
    tokenHash,
    passwordHash: randomBytes(16).toString("hex"),
    receiptId: randomUUID(),
    requestId: randomUUID(),
  });
  expect(used?.outcome).toBe("reset");
}

test("a password the server operator's link set is told once, as set or as changed, to who has it", async () => {
  await db.execute(sql`
    UPDATE users SET password_hash = NULL WHERE id = ${idOf(world.admin)}::uuid`);
  await passwordByOperator(world.admin);
  await collectNoticesOfReceipts(db, 200);
  await passwordByOperator(world.admin);
  await collectNoticesOfReceipts(db, 200);
  await collectNoticesOfReceipts(db, 200);
  expect(await factsOf(world.admin)).toEqual([
    { method: null, change: "operator_changed" },
    { method: null, change: "operator_set" },
  ]);
  expect(await listed(world.primaryOwner)).toEqual([]);
  expect(await listed(world.member)).toEqual([]);
});

test("a password set through an owner's link is told to nobody", async () => {
  const tokenHash = randomBytes(32);
  const [issuer] = await db
    .select({ hash: users.passwordHash })
    .from(users)
    .where(eq(users.id, idOf(world.admin)));
  const issued = await issuePasswordReset(db, {
    id: randomUUID(),
    userId: idOf(world.member),
    workspaceId: world.workspaceId,
    tokenHash,
    issuedBy: idOf(world.admin),
    issuerPasswordHash: issuer?.hash ?? "",
    ttlMs: 60_000,
    receiptId: randomUUID(),
    requestId: randomUUID(),
  });
  expect(issued.outcome).toBe("issued");
  const used = await consumePasswordReset(db, {
    tokenHash,
    passwordHash: randomBytes(16).toString("hex"),
    receiptId: randomUUID(),
    requestId: randomUUID(),
  });
  expect(used?.outcome).toBe("reset");
  await collectNoticesOfReceipts(db, 200);
  const here = eq(systemNotices.workspaceId, world.workspaceId);
  expect(await db.$count(systemNotices, here)).toBe(0);
});

test("a notice is kept by ids alone: no name, title or address that came with it", async () => {
  const [who, agent, session] = [
    idOf(world.member),
    world.agentId,
    randomUUID(),
  ];
  const person_ = { user: who, name: "Kim Dohyun", off: true };
  const address = { holder: who, mail: "dohyun@example.invalid" };
  const nobody = {
    ...{ unmatched: [], held_off: [], unlinked: [], unlinked_off: [] },
    ...{ primary_owner: [], renamed: [], unnumbered: [], sign_in_changed: [] },
  };
  await keep(world.admin, {
    kind: "company_accounts_off",
    facts: {
      ...nobody,
      from: "Okta",
      disabled: [person_],
      blocked: [person_],
      blocked_primary_owner: person_,
      held: [address],
      stuck: [address],
      invites: 0,
      agents: [{ agent, name: "Deploy keeper" }],
    },
  });
  await keep(world.admin, {
    kind: "address_requests_settled",
    facts: {
      agent: { agent, name: "Deploy keeper" },
      addresses: ["api.example.com:443"],
      state: "allowed",
      asked_in: { session, title: "Fix the payment", opens: true },
    },
  });
  const rows = await db
    .select({ kind: systemNotices.kind, facts: systemNotices.facts })
    .from(systemNotices);
  expect(
    Object.fromEntries(rows.map(({ kind, facts }) => [kind, facts])),
  ).toEqual({
    company_accounts_off: {
      ...nobody,
      from: "Okta",
      disabled: [{ user: who }],
      blocked: [{ user: who }],
      blocked_primary_owner: { user: who },
      held: [{ holder: who }],
      stuck: [{ holder: who }],
      invites: 0,
      agents: [{ agent }],
    },
    address_requests_settled: {
      agent: { agent },
      addresses: ["api.example.com:443"],
      state: "allowed",
      asked_in: { session },
    },
  });
  const held = async () =>
    (await listed(world.admin)).flatMap(({ notice }) =>
      notice.kind === "company_accounts_off" ? notice.facts.held : [],
    );
  await db.execute(sql`
    UPDATE users SET email = 'renamed@example.invalid' WHERE id = ${who}::uuid`);
  expect(await held()).toEqual([
    { holder: who, mail: "renamed@example.invalid" },
  ]);
  // The one they had, where it went on to a new account.
  await db
    .update(users)
    .set({ formerEmail: "before@example.invalid" })
    .where(eq(users.id, who));
  expect(await held()).toEqual([
    { holder: who, mail: "before@example.invalid" },
  ]);
  // Who is no member here has no address to tell of, a member elsewhere or not.
  const elsewhere = await hidingWorld(db);
  await db.execute(sql`
    UPDATE memberships SET workspace_id = ${elsewhere.workspaceId}::uuid
    WHERE user_id = ${who}::uuid`);
  expect(await held()).toEqual([{ holder: who }]);
  await db.execute(sql`DELETE FROM memberships WHERE user_id = ${who}::uuid`);
  expect(await held()).toEqual([{ holder: who }]);
});

test("the notice of the primary owner's role says whether they have it still", async () => {
  await keep(world.primaryOwner, {
    kind: "primary_owner_received",
    facts: { from: null, by_operator: true },
  });
  await keep(world.primaryOwner, {
    kind: "primary_owner_given",
    facts: { to: { user: idOf(world.admin) }, by_operator: true },
  });
  const bands = async () =>
    Object.fromEntries(
      (await listed(world.primaryOwner)).map(({ notice }) => [
        notice.kind,
        noticeBand(notice),
      ]),
    );
  // Both stay listed; only the one that is so now goes above the screens.
  expect(await bands()).toEqual({
    primary_owner_received: "rest",
    primary_owner_given: null,
  });
  await db.execute(sql`
    UPDATE workspaces SET primary_owner_user_id = ${idOf(world.admin)}::uuid
    WHERE id = ${world.workspaceId}::uuid`);
  expect(await bands()).toEqual({
    primary_owner_received: null,
    primary_owner_given: "first",
  });
});

test("the end of the workspace's Slack app is told to the primary owner, but not of their own doing", async () => {
  const ended = async (
    operation: "disconnect_slack_system_app" | "delete_slack_app",
    by: Caller | null,
    result: Record<string, unknown> = {},
  ) => {
    await db.delete(systemNotices);
    await db.delete(receipts);
    await db.insert(receipts).values({
      id: randomUUID(),
      ownerId: world.workspaceId,
      operation,
      targetRef: {},
      status: "succeeded",
      result,
      ...(by && { actor: { actor_user_id: idOf(by), agent_id: null } }),
    });
    await collectNoticesOfReceipts(db, 200);
    expect(await listed(world.admin)).toEqual([]);
    return (await factsOf(world.primaryOwner)) as unknown[];
  };
  const byAdmin = { by: expect.objectContaining({ user: idOf(world.admin) }) };
  expect(await ended("disconnect_slack_system_app", world.admin)).toEqual([
    byAdmin,
  ]);
  expect(
    await ended("disconnect_slack_system_app", world.primaryOwner),
  ).toEqual([]);
  // Slack ended the app's token.
  expect(await ended("disconnect_slack_system_app", null)).toEqual([
    { by: null },
  ]);
  // A deleted app, only when it sent notices until then.
  expect(await ended("delete_slack_app", world.admin)).toEqual([]);
  expect(
    await ended("delete_slack_app", world.admin, { notices_ended: true }),
  ).toEqual([byAdmin]);
});

test("a person reads and marks their own notices alone", async () => {
  await keep(world.member, keyRevoked);
  await keep(world.admin, keyRevoked);
  const [mine] = await listed(world.member);
  expect(mine?.readAt).toBeNull();
  const ids = [mine?.id ?? ""];
  await markNoticesRead(db, readerOf(world.admin), ids);
  expect((await listed(world.member))[0]?.readAt).toBeNull();
  await markNoticesRead(db, readerOf(world.member), ids);
  expect((await listed(world.member))[0]?.readAt).toBeInstanceOf(Date);
  expect((await listed(world.admin))[0]?.readAt).toBeNull();
});

test("one event is listed once, and for nobody without an account", async () => {
  const one = { sourceKey: "receipt:1", notice: keyRevoked };
  const stranger = { workspaceId: world.workspaceId, userId: randomUUID() };
  await keepNotices(db, [
    { ...one, ...readerOf(world.member) },
    { ...one, ...stranger },
  ]);
  await keepNotices(db, [{ ...one, ...readerOf(world.member) }]);
  expect(await db.$count(systemNotices)).toBe(1);
});

test("an owner's notices go with their role, and the primary owner's with theirs", async () => {
  await keep(world.admin, blockedOf(world.member));
  const released: Notice = { kind: "deletions_released", facts: { count: 2 } };
  await keep(world.primaryOwner, released);
  await keep(world.admin, released);
  expect(await kindsOf(world.admin)).toEqual(["member_access_ended"]);
  expect(await kindsOf(world.primaryOwner)).toEqual(["deletions_released"]);
  await setRole(world.admin, "member");
  expect(await kindsOf(world.admin)).toEqual([]);
  await db.execute(sql`
    UPDATE workspaces SET primary_owner_user_id = ${idOf(await person(db, world.workspaceId, "owner"))}::uuid
    WHERE id = ${world.workspaceId}::uuid`);
  expect(await kindsOf(world.primaryOwner)).toEqual([]);
});

test("an agent's notices are its managers' while they manage it", async () => {
  await keep(world.member, ofAgent());
  expect(await kindsOf(world.member)).toEqual([]);
  await manages(world.member);
  expect(await kindsOf(world.member)).toEqual(["isolation_lowered"]);
  await db.delete(agentAdmins).where(eq(agentAdmins.agentId, world.agentId));
  expect(await kindsOf(world.member)).toEqual([]);
});

test("addresses asked for in a session are told to who opens it, or manages the agent", async () => {
  await keep(world.member, addressesAllowed(randomUUID()));
  expect(await listed(world.member, true)).toHaveLength(1);
  expect(await listed(world.member, false)).toEqual([]);
  await manages(world.member);
  expect(await listed(world.member, false)).toHaveLength(1);
});

test("an agent is named to who sees it now, and a renamed person by their new name", async () => {
  await keep(world.member, addressesAllowed());
  const agentNow = async () =>
    (
      (
        await factsOf(world.member)
      )[0] as NoticeFacts<"address_requests_settled">
    ).agent;
  expect((await agentNow()).name).toBeString();
  await closeAgent();
  expect((await agentNow()).name).toBeNull();

  await keep(world.admin, blockedOf(world.member));
  await db.execute(sql`
    UPDATE users SET display_name = 'Renamed' WHERE id = ${idOf(world.member)}::uuid`);
  expect(await factsOf(world.admin)).toEqual([
    {
      how: "blocked",
      person: { user: idOf(world.member), name: "Renamed" },
      waiting: false,
    },
  ]);
  const [row] = await db
    .select({ facts: systemNotices.facts })
    .from(systemNotices)
    .where(eq(systemNotices.userId, idOf(world.admin)));
  expect(JSON.stringify(row?.facts)).not.toContain("Renamed");
});

test("a notice that asks for something stays until anyone has done it; the others go after 90 days", async () => {
  await setBlocked(world.member, true);
  await keep(world.admin, blockedOf(world.member), 91);
  await keep(world.admin, keyRevoked, 91);
  await keep(world.admin, keyRevoked, 89);
  expect(await kindsOf(world.admin)).toEqual([
    "api_key_revoked",
    "member_access_ended",
  ]);
  expect(await dropOldSystemNotices(db, 200)).toBe(1);
  expect(await db.$count(systemNotices)).toBe(2);

  await setBlocked(world.member, false);
  expect(await kindsOf(world.admin)).toEqual(["api_key_revoked"]);
  expect(await dropOldSystemNotices(db, 200)).toBe(1);
  expect(await db.$count(systemNotices)).toBe(1);
});

test("a kind that only a newer build has words for waits", async () => {
  await keep(world.member, keyRevoked);
  await db.execute(sql`UPDATE system_notices SET kind = 'of_tomorrow'`);
  expect(LISTED_NOTICE_KINDS as readonly string[]).not.toContain("of_tomorrow");
  expect(await listed(world.member)).toEqual([]);
});
