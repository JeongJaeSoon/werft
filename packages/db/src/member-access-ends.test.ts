import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresAccessEnds,
  createPostgresMemberStore,
} from "./index.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import { memberships, receipts, users } from "./schema.ts";
import {
  type DepartingMember,
  departingMember,
  signedIn,
  slackLink,
  standingOf,
} from "./testing/departing-member.ts";
import { FOLLOW_UP_TEAM } from "./testing/follow-ups.ts";
import { allowFor } from "./testing/member-manage-allow.ts";
import { acting, idOf, person } from "./testing/people.ts";

const BEFORE = {
  web_sessions: 1,
  personal_keys: 1,
  linked_accounts: 2,
  invites: 1,
  mcp_connections: "agent,user,workspace",
  session_turns: "queued",
  conversation_turns: "running",
  waits: "waiting",
  follow_ups: "pending",
  address_requests: 1,
  frozen_sessions: 0,
  role: "owner",
  teams: 1,
};
// What the workspace's or an agent's connection is does not turn on who made
// it; the role and the teams are asked for as they are used.
const AFTER = {
  ...BEFORE,
  web_sessions: 0,
  personal_keys: 0,
  linked_accounts: 0,
  invites: 0,
  mcp_connections: "agent,workspace",
  session_turns: "cancelled",
  conversation_turns: "no_decision",
  waits: "ended",
  follow_ups: "dropped",
  address_requests: 0,
  frozen_sessions: 1,
};

describe("what ends, freezes and stays as a member's access ends", () => {
  let client: PGlite;
  let db: Database;
  const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
  });
  afterAll(async () => {
    await client.close();
  });

  const press = (w: DepartingMember, disabled: boolean) =>
    createPostgresMemberStore(db).setAccess({
      decision: allowFor(acting(w.admin)),
      actor: acting(w.admin),
      userId: w.userId,
      scope: "membership",
      disabled,
      reason: null,
      receiptId: randomUUID(),
    });
  const ends = () => createPostgresAccessEnds(db);
  const slackSays = (
    w: Pick<DepartingMember, "workspaceId">,
    accounts: Record<string, boolean>,
    at = new Date(),
  ) =>
    ends().slackAccountsSeen({
      workspaceId: w.workspaceId,
      teamId: FOLLOW_UP_TEAM,
      at,
      accounts: Object.entries(accounts).map(([slackUserId, deactivated]) => ({
        slackUserId,
        deactivated,
      })),
    });
  const membership = async (
    w: Pick<DepartingMember, "workspaceId">,
    userId: string,
  ) => {
    const [row] = await db
      .select()
      .from(memberships)
      .where(
        and(
          eq(memberships.workspaceId, w.workspaceId),
          eq(memberships.userId, userId),
        ),
      );
    if (!row) throw new Error("no membership");
    return row;
  };
  const receiptsOf = async (
    w: Pick<DepartingMember, "workspaceId">,
    operation: string,
  ) =>
    (
      await db
        .select({ result: receipts.result, actor: receipts.actor })
        .from(receipts)
        .where(
          and(
            eq(receipts.ownerId, w.workspaceId),
            eq(receipts.operation, operation),
          ),
        )
    ).map((row) => row);

  test("disabled, everything personal ends; enabled again, only the frozen session, the role and the teams are back", async () => {
    const w = await departingMember(db, key);
    expect(await standingOf(db, w)).toEqual(BEFORE);

    expect((await press(w, true)).outcome).toBe("changed");
    expect(await standingOf(db, w)).toEqual(AFTER);

    expect((await press(w, false)).outcome).toBe("changed");
    expect(await standingOf(db, w)).toEqual({ ...AFTER, frozen_sessions: 0 });
    expect(await membership(w, w.userId)).toMatchObject({
      disabledAt: null,
      disabledVia: null,
    });
  });

  test("a failure in the middle leaves everything as it was", async () => {
    const w = await departingMember(db, key);
    await db.execute(sql`
      CREATE FUNCTION refuse_invite_change() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'cut off midway'; END $$`);
    await db.execute(sql`
      CREATE TRIGGER refuse_invite_change BEFORE UPDATE ON invites
      FOR EACH ROW EXECUTE FUNCTION refuse_invite_change()`);
    try {
      await expect(press(w, true)).rejects.toThrow();
    } finally {
      await db.execute(sql`DROP TRIGGER refuse_invite_change ON invites`);
      await db.execute(sql`DROP FUNCTION refuse_invite_change()`);
    }
    expect(await standingOf(db, w)).toEqual(BEFORE);
    expect((await membership(w, w.userId)).disabledAt).toBeNull();
  });

  test("a check ends what a person disabled before still has, once, and touches nobody who is active", async () => {
    const w = await departingMember(db, key);
    // As an earlier version left them: disabled, with all of it standing.
    await db
      .update(memberships)
      .set({ disabledAt: sql`now() - interval '200 days'` })
      .where(
        and(
          eq(memberships.workspaceId, w.workspaceId),
          eq(memberships.userId, w.userId),
        ),
      );
    await signedIn(db, w.admin);

    expect(await ends().endLeftovers()).toBe(1);
    expect(await standingOf(db, w)).toEqual(AFTER);
    const { cutOffAt } = await membership(w, w.userId);
    // The ninety days of what is kept for them begin now, not back then.
    expect(Date.now() - (cutOffAt?.getTime() ?? 0)).toBeLessThan(60_000);
    expect(await receiptsOf(w, "finish_disable_member")).toHaveLength(1);

    expect(await ends().endLeftovers()).toBe(0);
    expect(await receiptsOf(w, "finish_disable_member")).toHaveLength(1);

    // A key that came by some other way later goes too, on the same clock.
    await signedIn(db, w.member);
    expect(await ends().endLeftovers()).toBe(1);
    expect(await standingOf(db, w)).toEqual(AFTER);
    expect((await membership(w, w.userId)).cutOffAt).toEqual(cutOffAt);
    expect(await standingOf(db, { ...w, userId: idOf(w.admin) })).toMatchObject(
      { web_sessions: 1, personal_keys: 1 },
    );
  });

  describe("a Slack account that was deactivated", () => {
    test("ends what the button ends, and says it was Slack", async () => {
      const byButton = await departingMember(db, key);
      const bySlack = await departingMember(db, key);
      await press(byButton, true);
      await slackSays(bySlack, { [bySlack.slackUserId]: true });

      expect(await standingOf(db, bySlack)).toEqual(AFTER);
      const [button] = await receiptsOf(byButton, "disable_member");
      const [slack] = await receiptsOf(bySlack, "disable_member");
      const told = (result: unknown) => {
        const {
          reason: _,
          via: __,
          revoked_invite_ids,
          agents_left_without_manager,
          ...rest
        } = result as Record<string, unknown> & {
          revoked_invite_ids: string[];
          agents_left_without_manager: string[];
        };
        return {
          ...rest,
          invites: revoked_invite_ids.length,
          agents: agents_left_without_manager.length,
        };
      };
      expect(told(slack?.result)).toEqual(told(button?.result));
      expect(told(slack?.result)).toMatchObject({ invites: 1, agents: 1 });
      expect(slack?.result).toMatchObject({ via: "slack" });
      expect(await membership(bySlack, bySlack.userId)).toMatchObject({
        disabledVia: "slack",
      });
      expect(await membership(byButton, byButton.userId)).toMatchObject({
        disabledVia: "manager",
      });
    });

    test("disables once: a person enabled again stays so until Slack turns the account off anew", async () => {
      const w = await departingMember(db, key);
      const off = { [w.slackUserId]: true };
      await slackSays(w, off);
      await press(w, false);
      await relink(w);
      await slackSays(w, off);
      expect((await membership(w, w.userId)).disabledAt).toBeNull();

      await slackSays(w, { [w.slackUserId]: false });
      await slackSays(w, off);
      expect((await membership(w, w.userId)).disabledAt).not.toBeNull();
    });

    test("brings nobody back when Slack turns the account on again", async () => {
      const w = await departingMember(db, key);
      await slackSays(w, { [w.slackUserId]: true });
      await slackSays(w, { [w.slackUserId]: false });
      expect((await membership(w, w.userId)).disabledAt).not.toBeNull();
    });

    test("an answer asked for before the last one changes nothing", async () => {
      const w = await departingMember(db, key);
      const now = Date.now();
      await slackSays(w, { [w.slackUserId]: true }, new Date(now - 2000));
      await press(w, false);
      await relink(w);
      await slackSays(w, { [w.slackUserId]: false }, new Date(now));
      await slackSays(w, { [w.slackUserId]: true }, new Date(now - 1000));
      expect((await membership(w, w.userId)).disabledAt).toBeNull();
    });

    test("an account that is not in the answer, or is nobody's, disables nobody", async () => {
      const w = await departingMember(db, key);
      await slackSays(w, { U0STRANGER: true });
      await slackSays(w, {});
      expect(await standingOf(db, w)).toEqual(BEFORE);
    });

    test("ends nothing while another Slack account of theirs is not deactivated", async () => {
      const w = await departingMember(db, key);
      const other = await slackLink(db, w.member, "T0OTHER");
      await slackSays(w, { [w.slackUserId]: true });
      expect(await standingOf(db, w)).toEqual({
        ...BEFORE,
        linked_accounts: 3,
      });
      expect(await receiptsOf(w, "note_slack_deactivation")).toHaveLength(1);

      await ends().slackAccountsSeen({
        workspaceId: w.workspaceId,
        teamId: "T0OTHER",
        at: new Date(),
        accounts: [{ slackUserId: other, deactivated: true }],
      });
      expect((await membership(w, w.userId)).disabledVia).toBe("slack");
    });

    /** The admin leaves, so the member is the one owner. */
    async function oneOwner() {
      const w = await departingMember(db, key);
      await db
        .update(memberships)
        .set({ role: "member" })
        .where(
          and(
            eq(memberships.workspaceId, w.workspaceId),
            eq(memberships.userId, idOf(w.admin)),
          ),
        );
      return w;
    }

    test("the one owner is only kept from signing in, and is disabled once somebody else is an owner", async () => {
      const w = await oneOwner();
      await slackSays(w, { [w.slackUserId]: true });
      expect(await standingOf(db, w)).toEqual({
        ...BEFORE,
        web_sessions: 0,
        personal_keys: 0,
      });
      expect(await membership(w, w.userId)).toMatchObject({
        disabledAt: null,
        blockedVia: "slack",
      });
      expect(await ends().disableBlocked()).toBe(0);

      await person(db, w.workspaceId, "owner");
      expect(await ends().disableBlocked()).toBe(1);
      expect(await standingOf(db, w)).toEqual(AFTER);
      expect(await membership(w, w.userId)).toMatchObject({
        disabledVia: "slack",
        blockedAt: null,
      });
    });

    test("the primary owner is only kept from signing in, whoever else is an owner", async () => {
      const w = await departingMember(db, key);
      await db.execute(sql`
        UPDATE workspaces SET primary_owner_user_id = ${w.userId}::uuid
        WHERE id = ${w.workspaceId}::uuid`);
      await slackSays(w, { [w.slackUserId]: true });
      expect(await membership(w, w.userId)).toMatchObject({
        disabledAt: null,
        blockedVia: "slack",
      });
      await db.execute(sql`
        UPDATE workspaces SET primary_owner_user_id = ${idOf(w.admin)}::uuid
        WHERE id = ${w.workspaceId}::uuid`);
      expect(await ends().disableBlocked()).toBe(1);
    });

    test("Slack turning the account on again, or another owner, lets a blocked owner back; no key comes back", async () => {
      const bySlack = await oneOwner();
      await slackSays(bySlack, { [bySlack.slackUserId]: true });
      await slackSays(bySlack, { [bySlack.slackUserId]: false });
      expect((await membership(bySlack, bySlack.userId)).blockedAt).toBeNull();
      expect(await standingOf(db, bySlack)).toMatchObject({ personal_keys: 0 });
      expect(await receiptsOf(bySlack, "unblock_member")).toMatchObject([
        { result: { via: "slack" } },
      ]);

      const w = await oneOwner();
      await slackSays(w, { [w.slackUserId]: true });
      const other = await person(db, w.workspaceId, "owner");
      const unblock = (by: typeof other) =>
        createPostgresMemberStore(db).unblock({
          decision: allowFor(acting(by)),
          actor: acting(by),
          userId: w.userId,
          receiptId: randomUUID(),
        });
      expect((await unblock(w.admin)).outcome).toBe("actor_inactive");
      expect((await unblock(w.member)).outcome).toBe("self_protected");
      expect((await unblock(other)).outcome).toBe("changed");
      expect((await unblock(other)).outcome).toBe("unchanged");
      // The same deactivation does not block them again.
      await slackSays(w, { [w.slackUserId]: true });
      expect((await membership(w, w.userId)).blockedAt).toBeNull();
      expect(await standingOf(db, w)).toMatchObject({ personal_keys: 0 });
    });

    test("one person's failure leaves the others done", async () => {
      const failing = await departingMember(db, key);
      const second = await person(db, failing.workspaceId, "member");
      const secondSlack = await slackLink(db, second);
      await db.execute(sql`
        CREATE FUNCTION refuse_one() RETURNS trigger LANGUAGE plpgsql
        AS $$ BEGIN RAISE EXCEPTION 'one person'; END $$`);
      await db.execute(sql`
        CREATE TRIGGER refuse_one BEFORE UPDATE ON invites
        FOR EACH ROW EXECUTE FUNCTION refuse_one()`);
      const off = { [failing.slackUserId]: true, [secondSlack]: true };
      try {
        await expect(slackSays(failing, off)).rejects.toThrow();
      } finally {
        await db.execute(sql`DROP TRIGGER refuse_one ON invites`);
        await db.execute(sql`DROP FUNCTION refuse_one()`);
      }
      expect(
        (await membership(failing, idOf(second))).disabledAt,
      ).not.toBeNull();
      expect((await membership(failing, failing.userId)).disabledAt).toBeNull();
      // Not forgotten: the next answer says it again.
      await slackSays(failing, off);
      expect(
        (await membership(failing, failing.userId)).disabledAt,
      ).not.toBeNull();
    });
  });

  /** The person links the same Slack account again after they are back. */
  async function relink(w: DepartingMember) {
    await db.execute(sql`
      UPDATE linked_accounts SET status = 'active', revoked_at = NULL,
        revoked_reason = NULL
      WHERE workspace_id = ${w.workspaceId}::uuid AND user_id = ${w.userId}::uuid
        AND external_user_id = ${w.slackUserId}`);
  }

  test("what a leaving would leave to see to is counted before it happens", async () => {
    const w = await departingMember(db, key);
    const store = createPostgresMemberStore(db);
    const left = await store.departureOf(w.workspaceId, w.userId);
    expect(left).toEqual({
      agentsWithoutManager: [{ id: w.agentId, name: "agent" }],
      pendingInvites: 1,
    });
    expect(await standingOf(db, w)).toEqual(BEFORE);
    expect(await store.departureOf(w.workspaceId, idOf(w.admin))).toEqual({
      agentsWithoutManager: [],
      pendingInvites: 0,
    });
    const [stranger] = await db
      .insert(users)
      .values({
        id: randomUUID(),
        email: `${randomUUID()}@example.invalid`,
        displayName: "x",
      })
      .returning({ id: users.id });
    expect(
      await store.departureOf(w.workspaceId, stranger?.id ?? ""),
    ).toBeNull();
  });
});
