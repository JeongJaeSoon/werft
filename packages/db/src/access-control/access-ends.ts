import { randomUUID } from "node:crypto";
import type { AccessEndedBy } from "@werft-ai/contracts";
import type {
  AccessEnds,
  MemberAccessNotice,
  SeenAccount,
} from "@werft-ai/platform";
import { and, asc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { memberships, users } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { emergencyLoginOf, liftBlockAsSystem } from "./login-settings.ts";
import { agentsEmptiedByDisable } from "./managing-team-keep-one.ts";
import { DEPARTED_AT } from "./member-blocks.ts";
import {
  type AccessCutParts,
  cutOff,
  cutResult,
  endSignIns,
  holdForAccess,
  offVia,
} from "./members.ts";
import { isPrimaryOwner } from "./people-locks.ts";

type Person = { workspaceId: string; userId: string };
type Held = Awaited<ReturnType<typeof holdForAccess>>;

export type AccessEndsParts = AccessCutParts & {
  /** Writes the receipt of what nobody asked for. */
  writeReceipt(
    tx: Database,
    receipt: ReturnType<typeof receiptOf>,
  ): Promise<unknown>;
  /** Tells the workspace's owners, in the transaction that did it. */
  tellOwners(
    tx: Database,
    person: Person,
    notice: MemberAccessNotice,
  ): Promise<void>;
  /** Writes what Slack says of the accounts; which it had not said before. */
  recordAccountStates(
    tx: Database,
    of: { workspaceId: string; teamId: string; at: Date },
    accounts: readonly SeenAccount[],
  ): Promise<SeenAccount[]>;
  /** What a cut would still end, of the person `m` in its workspace. */
  hasLeftovers: ReturnType<typeof sql>;
};

const hold = (tx: Database, { workspaceId, userId }: Person) =>
  holdForAccess(tx, {
    userId,
    actorUserId: null,
    workspaceId,
    scope: "membership",
    ends: true,
  });

const receiptOf = (
  { workspaceId, userId }: Person,
  operation:
    | "disable_member"
    | "block_member"
    | "finish_disable_member"
    | "note_slack_deactivation",
  result: Record<string, unknown>,
) => ({
  id: randomUUID(),
  ownerId: workspaceId,
  requestId: null,
  operation,
  targetRef: { user_id: userId, workspace_id: workspaceId },
  status: "succeeded" as const,
  result,
});

/**
 * Whether the workspace cannot do without the person now: its primary owner,
 * its one live owner, or who alone signs in with a password.
 */
async function needed(tx: Database, person: Person, held: Held) {
  return (
    (held.target?.role === "owner" && held.otherLiveOwners === 0) ||
    emergencyLoginOf(held.settings) === person.userId ||
    (await isPrimaryOwner(tx, person.userId, person.workspaceId))
  );
}

/** Disables the person as a manager's button does, with nobody acting. */
async function disable(
  tx: Database,
  person: Person,
  via: AccessEndedBy,
  parts: AccessEndsParts,
): Promise<void> {
  const { workspaceId, userId } = person;
  await tx
    .update(memberships)
    .set(offVia(via))
    .where(
      and(
        eq(memberships.workspaceId, workspaceId),
        eq(memberships.userId, userId),
      ),
    );
  const ended = await cutOff(tx, userId, workspaceId, null, parts);
  const agents = await agentsEmptiedByDisable(tx, workspaceId, userId);
  await parts.writeReceipt(
    tx,
    receiptOf(person, "disable_member", {
      via,
      ...cutResult({ ...ended, agentsLeftWithoutAdmin: agents }),
    }),
  );
  await parts.tellOwners(tx, person, {
    how: "disabled",
    invites: ended.revokedInviteIds.length,
    agents: agents.map(({ name }) => name),
  });
}

/** Ends their sign-ins and keeps new ones out; the role and the rest stay. */
async function block(
  tx: Database,
  person: Person,
  via: AccessEndedBy,
  parts: AccessEndsParts,
): Promise<void> {
  await tx
    .update(memberships)
    .set({ blockedAt: DB_NOW, blockedVia: via })
    .where(
      and(
        eq(memberships.workspaceId, person.workspaceId),
        eq(memberships.userId, person.userId),
      ),
    );
  const ended = await endSignIns(tx, person.userId, person.workspaceId);
  await parts.writeReceipt(
    tx,
    receiptOf(person, "block_member", {
      via,
      revoked_web_sessions: ended.revokedWebSessions,
      revoked_personal_keys: ended.revokedPersonalKeys,
    }),
  );
  await parts.tellOwners(tx, person, { how: "blocked" });
}

/** Whether a Slack account linked to them is one Slack has not turned off. */
async function hasOtherSlack(tx: Database, { workspaceId, userId }: Person) {
  const rows = await tx.execute(sql`
    SELECT 1 FROM linked_accounts la
    WHERE la.workspace_id = ${workspaceId}::uuid AND la.user_id = ${userId}::uuid
      AND la.provider = 'slack' AND la.status = 'active'
      AND NOT EXISTS (
        SELECT 1 FROM slack_account_states s
        WHERE s.workspace_id = la.workspace_id AND s.team_id = la.external_tenant
          AND s.slack_user_id = la.external_user_id AND s.deactivated)
    LIMIT 1`);
  return rowsOf(rows).length > 0;
}

/** Runs each in turn, the rest too after one fails, and then throws. */
async function eachOf<T>(
  items: readonly T[],
  run: (item: T) => Promise<unknown>,
) {
  const errors: unknown[] = [];
  for (const item of items) {
    await run(item).catch((error: unknown) => errors.push(error));
  }
  if (errors.length > 0) {
    throw new AggregateError(errors, "some people's access was not settled");
  }
}

/** What ends or blocks a person's access with no person acting. */
export function createPostgresAccessEnds(
  db: Database,
  parts: AccessEndsParts,
): AccessEnds {
  return {
    async slackAccountsSeen(input) {
      const { workspaceId, teamId } = input;
      const accounts = [
        ...new Map(input.accounts.map((a) => [a.slackUserId, a])).values(),
      ];
      if (accounts.length === 0) return;
      const listed = sql`${JSON.stringify(accounts)}::jsonb`;
      // Of those linked to someone, or said to be off before: what is new.
      const news = rowsOf<{ slack_user_id: string; user_id: string | null }>(
        await db.execute(sql`
          SELECT a ->> 'slackUserId' AS slack_user_id, la.user_id
          FROM jsonb_array_elements(${listed}) a
          LEFT JOIN linked_accounts la ON la.workspace_id = ${workspaceId}::uuid
            AND la.provider = 'slack' AND la.external_tenant = ${teamId}
            AND la.external_user_id = a ->> 'slackUserId'
            AND la.status = 'active'
          LEFT JOIN slack_account_states s ON s.workspace_id = ${workspaceId}::uuid
            AND s.team_id = ${teamId} AND s.slack_user_id = a ->> 'slackUserId'
          WHERE (la.id IS NOT NULL OR s.deactivated)
            AND coalesce(s.deactivated, false) <> (a ->> 'deactivated')::boolean
          ORDER BY la.user_id, slack_user_id`),
      );
      const said = new Map(accounts.map((a) => [a.slackUserId, a]));
      await eachOf([...new Set(news.map((row) => row.user_id))], (userId) =>
        db.transaction(async (tx) => {
          const theirs = news.flatMap((row) =>
            row.user_id === userId ? (said.get(row.slack_user_id) ?? []) : [],
          );
          // Nobody's now: kept, so that its next deactivation is a new one.
          if (userId === null) {
            return parts.recordAccountStates(tx, input, theirs);
          }
          const person = { workspaceId, userId };
          const held = await hold(tx, person);
          const changed = await parts.recordAccountStates(tx, input, theirs);
          if (changed.some((account) => !account.deactivated)) {
            await liftBlockAsSystem(tx, person, "slack");
          }
          const { target } = held;
          if (
            !changed.some((account) => account.deactivated) ||
            target === undefined ||
            !held.live(target) ||
            target.blockedAt !== null
          ) {
            return;
          }
          if (await hasOtherSlack(tx, person)) {
            await parts.writeReceipt(
              tx,
              receiptOf(person, "note_slack_deactivation", { via: "slack" }),
            );
            return parts.tellOwners(tx, person, { how: "still_in" });
          }
          return (await needed(tx, person, held))
            ? block(tx, person, "slack", parts)
            : disable(tx, person, "slack", parts);
        }),
      );
    },

    async disableBlocked() {
      const blocked = await db
        .select({
          workspaceId: memberships.workspaceId,
          userId: memberships.userId,
        })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(
          and(
            isNotNull(memberships.blockedAt),
            isNull(memberships.disabledAt),
            isNull(users.disabledAt),
          ),
        )
        .orderBy(asc(memberships.userId));
      let disabled = 0;
      await eachOf(blocked, (person) =>
        db.transaction(async (tx) => {
          const held = await hold(tx, person);
          const { target } = held;
          if (!target?.blockedVia || !held.live(target)) return;
          if (await needed(tx, person, held)) return;
          await disable(tx, person, target.blockedVia, parts);
          disabled += 1;
        }),
      );
      return disabled;
    },

    async endLeftovers() {
      const left = sql`${DEPARTED_AT} IS NOT NULL AND (
        "memberships"."cut_off_at" >= ${DEPARTED_AT} IS NOT TRUE
        OR ${parts.hasLeftovers})`;
      const people = await db
        .select({
          workspaceId: memberships.workspaceId,
          userId: memberships.userId,
        })
        .from(memberships)
        .where(left)
        .orderBy(asc(memberships.userId));
      let ended = 0;
      await eachOf(people, (person) =>
        db.transaction(async (tx) => {
          const { target, live } = await hold(tx, person);
          if (!target || live(target)) return;
          const { workspaceId, userId } = person;
          const effects = await cutOff(tx, userId, workspaceId, null, parts);
          // The agents were named as the person was disabled.
          await parts.writeReceipt(
            tx,
            receiptOf(
              person,
              "finish_disable_member",
              cutResult({ ...effects, agentsLeftWithoutAdmin: [] }),
            ),
          );
          ended += 1;
        }),
      );
      return ended;
    },
  };
}
