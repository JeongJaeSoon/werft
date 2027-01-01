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
import { loginProviders, memberships, users } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { companyAccountOff } from "./company-accounts.ts";
import { emergencyLoginOf, liftBlockAsSystem } from "./login-settings.ts";
import { agentsEmptiedByDisable } from "./managing-team-keep-one.ts";
import { DEPARTED_AT, revokePasswordLinks } from "./member-blocks.ts";
import {
  type AccessCutParts,
  type AccessEnder,
  cutOff,
  cutResult,
  endSignIns,
  holdForAccess,
  offVia,
} from "./members.ts";
import { isPrimaryOwner } from "./people-locks.ts";
import type { UnlinkedReceipt } from "./unlinked-members.ts";

type Person = { workspaceId: string; userId: string };
type Held = Awaited<ReturnType<typeof holdForAccess>>;

export type AccessEndsParts = AccessCutParts & {
  /** Writes the receipt of what nobody asked for. */
  writeReceipt(
    tx: Database,
    receipt: ReturnType<typeof receiptOf> | UnlinkedReceipt,
  ): Promise<unknown>;
  /**
   * Tells the workspace's owners, in the transaction that did it.
   * `providerId`: whose word it was, null for Slack's.
   */
  tellOwners(
    tx: Database,
    person: Person,
    notice: MemberAccessNotice,
    providerId: string | null,
  ): Promise<void>;
  /** Keeps when Slack spoke of the accounts; of which it said a new thing. */
  hearAccounts(
    db: Database,
    told: { workspaceId: string; teamId: string; at: Date },
    accounts: readonly SeenAccount[],
  ): Promise<{ slackUserId: string; userId: string | null }[]>;
  /** Keeps what is new of those that are still `userId`'s, and answers it. */
  recordAccountStates(
    tx: Database,
    told: { workspaceId: string; teamId: string; at: Date },
    userId: string | null,
    accounts: readonly SeenAccount[],
  ): Promise<SeenAccount[]>;
  /** What a cut would still end, of the person `m` in its workspace. */
  hasLeftovers: ReturnType<typeof sql>;
};

export const holdToEnd = (tx: Database, { workspaceId, userId }: Person) =>
  holdForAccess(tx, {
    userId,
    actorUserId: null,
    workspaceId,
    scope: "membership",
    ends: true,
  });

export const receiptOf = (
  { workspaceId, userId }: Person,
  operation:
    | "disable_member"
    | "enable_member"
    | "block_member"
    | "unblock_member"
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
 * Why the workspace cannot do without the person now, or null: its primary
 * owner, an owner beside whom no other can sign in, or who alone signs in with
 * a password.
 */
async function needed(
  tx: Database,
  person: Person,
  held: Held,
): Promise<"primary_owner" | "sign_in" | null> {
  if (held.target?.role === "owner" && held.otherOpenOwners === 0) {
    return "sign_in";
  }
  if (await isPrimaryOwner(tx, person.userId, person.workspaceId)) {
    return "primary_owner";
  }
  return emergencyLoginOf(held.settings) === person.userId ? "sign_in" : null;
}

/** Whose word it was, as a receipt keeps it: a provider may be deleted since. */
export async function enderOf(tx: Database, { via, providerId }: AccessEnder) {
  if (providerId === null) return { via };
  const [provider] = await tx
    .select({ name: loginProviders.displayName })
    .from(loginProviders)
    .where(eq(loginProviders.id, providerId));
  return { via, provider_id: providerId, provider_name: provider?.name };
}

/** Ends the person's access, or their sign-ins alone where they are needed. */
export const endAccess = async (
  tx: Database,
  person: Person,
  held: Held,
  by: AccessEnder,
  parts: AccessEndsParts,
): Promise<void> => {
  const as = await needed(tx, person, held);
  return as === null
    ? disable(tx, person, by, parts)
    : block(tx, person, as, by, parts);
};

/** Disables the person as a manager's button does, with nobody acting. */
async function disable(
  tx: Database,
  person: Person,
  by: AccessEnder,
  parts: AccessEndsParts,
): Promise<void> {
  const { workspaceId, userId } = person;
  await tx
    .update(memberships)
    .set(offVia(by))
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
      ...(await enderOf(tx, by)),
      ...cutResult({ ...ended, agentsLeftWithoutAdmin: agents }),
    }),
  );
  await parts.tellOwners(
    tx,
    person,
    {
      how: "disabled",
      invites: ended.revokedInviteIds.length,
      agents: agents.map(({ name }) => name),
      agent_ids: agents.map(({ id }) => id),
    },
    by.providerId,
  );
}

/**
 * Ends their sign-ins and keeps new ones out; the role and the rest stay. A
 * password link made before goes too: only one made after lets them back in.
 */
async function block(
  tx: Database,
  person: Person,
  as: "primary_owner" | "sign_in",
  by: AccessEnder,
  parts: AccessEndsParts,
): Promise<void> {
  await tx
    .update(memberships)
    .set({
      blockedAt: DB_NOW,
      blockedVia: by.via,
      endedByProviderId: by.providerId,
    })
    .where(
      and(
        eq(memberships.workspaceId, person.workspaceId),
        eq(memberships.userId, person.userId),
      ),
    );
  // `hold` has the user row, which whoever makes a link takes for update: it
  // was made before and is seen here, or is made after the block.
  await revokePasswordLinks(tx, person.userId);
  const ended = await endSignIns(tx, person.userId, person.workspaceId);
  await parts.writeReceipt(
    tx,
    receiptOf(person, "block_member", {
      ...(await enderOf(tx, by)),
      revoked_web_sessions: ended.revokedWebSessions,
      revoked_personal_keys: ended.revokedPersonalKeys,
    }),
  );
  await parts.tellOwners(
    tx,
    person,
    { how: "blocked", ...(as === "primary_owner" && { primary_owner: true }) },
    by.providerId,
  );
}

/**
 * Makes a provider the one whose word keeps the person out, where what did is
 * over: only that provider's word lets them in again.
 */
export async function handEndTo(
  tx: Database,
  person: Person,
  providerId: string,
): Promise<void> {
  const via = "login_provider" satisfies AccessEndedBy;
  await tx
    .update(memberships)
    .set({
      disabledVia: sql`CASE WHEN ${memberships.disabledAt} IS NOT NULL THEN ${via} END`,
      blockedVia: sql`CASE WHEN ${memberships.blockedAt} IS NOT NULL THEN ${via} END`,
      endedByProviderId: providerId,
    })
    .where(
      and(
        eq(memberships.workspaceId, person.workspaceId),
        eq(memberships.userId, person.userId),
      ),
    );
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
          AND s.slack_user_id = la.external_user_id AND s.deactivated
          AND s.seen_at >= la.verified_at)
    LIMIT 1`);
  return rowsOf(rows).length > 0;
}

/** Runs each in turn, the rest too after one fails, and then throws. */
export async function eachOf<T>(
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
      const { workspaceId } = input;
      if (input.accounts.length === 0) return;
      const news = await parts.hearAccounts(db, input, input.accounts);
      const said = new Map(input.accounts.map((a) => [a.slackUserId, a]));
      await eachOf([...new Set(news.map((row) => row.userId))], (userId) =>
        db.transaction(async (tx) => {
          const theirs = news.flatMap((row) =>
            row.userId === userId ? (said.get(row.slackUserId) ?? []) : [],
          );
          // Nobody's now: kept, so that its next deactivation is a new one.
          if (userId === null) {
            return parts.recordAccountStates(tx, input, null, theirs);
          }
          const person = { workspaceId, userId };
          const held = await holdToEnd(tx, person);
          // An account that went to somebody else meanwhile is not among them.
          const changed = await parts.recordAccountStates(
            tx,
            input,
            userId,
            theirs,
          );
          const { target } = held;
          if (changed.some((account) => !account.deactivated)) {
            const company = await companyAccountOff(tx, { userId });
            if (company === null) {
              await liftBlockAsSystem(tx, person, "slack");
            } else if (target?.blockedVia === "slack") {
              await handEndTo(tx, person, company.id);
            }
          }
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
            return parts.tellOwners(tx, person, { how: "still_in" }, null);
          }
          return endAccess(
            tx,
            person,
            held,
            { via: "slack", providerId: null },
            parts,
          );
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
          const held = await holdToEnd(tx, person);
          const { target } = held;
          if (!target?.blockedVia || !held.live(target)) return;
          if (await needed(tx, person, held)) return;
          await disable(
            tx,
            person,
            {
              via: target.blockedVia,
              // The provider's id may outlast its word.
              providerId:
                target.blockedVia === "login_provider"
                  ? target.endedByProviderId
                  : null,
            },
            parts,
          );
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
          const { target, live } = await holdToEnd(tx, person);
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
