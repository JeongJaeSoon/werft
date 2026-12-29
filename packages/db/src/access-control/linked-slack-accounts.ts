import type { SlackUserKind } from "@werft-ai/contracts";
import {
  type HeldKind,
  heldKindOf,
  type LinkedSurfaceAccount,
  type LinkedSurfaceAccountStore,
  type SeenAccount,
  storedStandingOf,
} from "@werft-ai/platform";
import { and, asc, eq, inArray, type SQL, sql } from "drizzle-orm";
import { UUID } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import {
  agentIdentities,
  apiKeys,
  linkedAccounts,
  slackAccountStates,
  slackInstallations,
  slackPeopleKinds,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { findLiveRole } from "./identity-reader.ts";
import { createPostgresSlackGuestSetting } from "./workspace-settings.ts";

// A lost event is made up for within this long.
const TOLD_FOR = sql`interval '24 hours'`;

/**
 * The latest word of any install of the team on the account of `link`, an
 * alias of linked_accounts. A revoked install's counts too: a guest does not
 * stop being one because the app that said so is gone.
 */
const toldOf = (link: SQL) => sql`(
  SELECT k.kind, k.seen_at FROM ${slackPeopleKinds} k
  JOIN ${slackInstallations} i ON i.id = k.installation_id
  WHERE i.workspace_id = ${link}.workspace_id
    AND i.team_id = ${link}.external_tenant
    AND k.slack_user_id = ${link}.external_user_id
  ORDER BY k.seen_at DESC, (k.kind = 'member') LIMIT 1)`;

/**
 * A user's account in a Slack team, as a row to select from, with what they
 * are told to be now: the one linked, else the last taken off, whose reading
 * says why its person is refused.
 */
export const slackAccountOf = (of: {
  workspaceId: SQL;
  teamId: SQL;
  userId: SQL;
}) => sql`(
  SELECT la.id AS account_id, la.revision, la.external_user_id AS slack_user_id,
    told.kind
  FROM ${linkedAccounts} la
  LEFT JOIN LATERAL ${toldOf(sql`la`)} told ON true
  WHERE la.provider = 'slack' AND la.workspace_id = ${of.workspaceId}
    AND la.external_tenant = ${of.teamId} AND la.user_id::text = ${of.userId}
  ORDER BY (la.status = 'revoked'), la.created_at DESC LIMIT 1)`;

/**
 * Whether what is told of `la`'s account still says what its person is: the
 * link stands, or was taken off with no later one in its team that is to the
 * same account or told to be a member's.
 */
export const linkSpeaks = sql`(la.status <> 'revoked' OR NOT EXISTS (
  SELECT 1 FROM ${linkedAccounts} later
  LEFT JOIN LATERAL ${toldOf(sql`later`)} said ON true
  WHERE later.provider = la.provider AND later.user_id = la.user_id
    AND later.workspace_id = la.workspace_id
    AND later.external_tenant = la.external_tenant
    AND later.created_at > la.created_at
    AND (later.external_user_id = la.external_user_id OR said.kind = 'member')))`;

/** Nothing is told of `la`'s account since it was linked and its apps verified. */
const TOLD_BEFORE = sql`(told.seen_at IS NULL
  OR told.seen_at < greatest(live.since, la.verified_at))`;

/** What the people kinds say of each linked Slack account. */
export function createPostgresLinkedSlackAccountStore(
  db: Database,
): LinkedSurfaceAccountStore {
  const read = async (tail: SQL): Promise<LinkedSurfaceAccount[]> =>
    rowsOf<{
      workspace_id: string;
      team_id: string;
      slack_user_id: string;
      kind: SlackUserKind | null;
      installs: { installationId: string; agentId: string }[] | null;
      ask: boolean;
    }>(
      await db.execute(sql`
        SELECT la.workspace_id, la.external_tenant AS team_id,
          la.external_user_id AS slack_user_id, told.kind, live.installs,
          (la.status <> 'revoked' AND live.since IS NOT NULL
            AND ${TOLD_BEFORE}) AS ask
        FROM ${linkedAccounts} la
        LEFT JOIN LATERAL ${toldOf(sql`la`)} told ON true
        LEFT JOIN LATERAL (
          SELECT min(i.verified_at) AS since,
            jsonb_agg(jsonb_build_object('installationId', i.id, 'agentId', ai.agent_id)
              ORDER BY ai.created_at DESC, ai.id DESC) AS installs
          FROM ${agentIdentities} ai
          JOIN ${slackInstallations} i ON i.id = ai.installation_id
          WHERE ai.workspace_id = la.workspace_id AND ai.status = 'active'
            AND i.status = 'verified' AND i.team_id = la.external_tenant) live ON true
        WHERE la.provider = 'slack' AND ${tail}`),
    ).map((row) => ({
      workspaceId: row.workspace_id,
      teamId: row.team_id,
      slackUserId: row.slack_user_id,
      kind: row.kind,
      installs: row.installs ?? [],
      ask: row.ask,
    }));
  return {
    async accountsOf(workspaceId, userId) {
      if (!UUID.test(workspaceId) || !UUID.test(userId)) return [];
      return read(
        sql`la.workspace_id = ${workspaceId}::uuid AND la.user_id = ${userId}::uuid
          AND (la.status <> 'revoked' OR told.kind <> 'member') AND ${linkSpeaks}`,
      );
    },
    due: (limit) =>
      read(sql`la.status <> 'revoked' AND live.since IS NOT NULL
        AND (${TOLD_BEFORE} OR told.seen_at < statement_timestamp() - ${TOLD_FOR})
        ORDER BY told.seen_at NULLS FIRST, la.id LIMIT ${limit}`),
  };
}

/** A Slack team people of a workspace are linked to, and who can ask it. */
export type LinkedSlackTeam = {
  workspaceId: string;
  teamId: string;
  /** Agents whose apps are installed in it. */
  agentIds: string[];
};

/**
 * The Slack teams with an account linked to someone, or one that was linked
 * and deactivated, which an agent's app can be asked about now.
 */
export async function linkedSlackTeams(
  db: Database,
): Promise<LinkedSlackTeam[]> {
  return rowsOf<{ workspace_id: string; team_id: string; agent_ids: string[] }>(
    await db.execute(sql`
      SELECT ai.workspace_id, i.team_id,
        jsonb_agg(ai.agent_id ORDER BY ai.created_at DESC, ai.id DESC) AS agent_ids
      FROM ${agentIdentities} ai
      JOIN ${slackInstallations} i ON i.id = ai.installation_id
      WHERE ai.status = 'active' AND i.status = 'verified'
        AND (EXISTS (SELECT 1 FROM ${linkedAccounts} la
            WHERE la.workspace_id = ai.workspace_id AND la.provider = 'slack'
              AND la.external_tenant = i.team_id AND la.status = 'active')
          OR EXISTS (SELECT 1 FROM ${slackAccountStates} s
            WHERE s.workspace_id = ai.workspace_id AND s.team_id = i.team_id
              AND s.deactivated))
      GROUP BY ai.workspace_id, i.team_id
      ORDER BY ai.workspace_id, i.team_id`),
  ).map((row) => ({
    workspaceId: row.workspace_id,
    teamId: row.team_id,
    agentIds: row.agent_ids,
  }));
}

/** Writes what Slack says of the accounts; which it had not said before. */
export async function recordAccountStates(
  tx: Database,
  {
    workspaceId,
    teamId,
    at,
  }: { workspaceId: string; teamId: string; at: Date },
  accounts: readonly SeenAccount[],
): Promise<SeenAccount[]> {
  const known = await tx
    .select()
    .from(slackAccountStates)
    .where(
      and(
        eq(slackAccountStates.workspaceId, workspaceId),
        eq(slackAccountStates.teamId, teamId),
        inArray(
          slackAccountStates.slackUserId,
          accounts.map((account) => account.slackUserId),
        ),
      ),
    )
    .orderBy(asc(slackAccountStates.slackUserId))
    .for("update");
  const before = new Map(known.map((row) => [row.slackUserId, row]));
  const changed = accounts.filter(({ slackUserId, deactivated }) => {
    const row = before.get(slackUserId);
    // What was read before the row's own word is older news.
    if (row && row.seenAt >= at) return false;
    return (row?.deactivated ?? false) !== deactivated;
  });
  if (changed.length > 0) {
    await tx
      .insert(slackAccountStates)
      .values(
        changed.map((account) => ({
          ...account,
          workspaceId,
          teamId,
          seenAt: at,
        })),
      )
      .onConflictDoUpdate({
        target: [
          slackAccountStates.workspaceId,
          slackAccountStates.teamId,
          slackAccountStates.slackUserId,
        ],
        set: {
          deactivated: sql`excluded.deactivated`,
          seenAt: sql`excluded.seen_at`,
        },
      });
  }
  return changed;
}

/**
 * The person a personal key is of, for a turn from before such a key's named
 * its person; null for any other key.
 */
export async function personalKeyOwner(
  db: Database,
  keyId: string | null,
): Promise<string | null> {
  if (keyId === null || !UUID.test(keyId)) return null;
  const [key] = await db
    .select({ userId: apiKeys.createdByUserId })
    .from(apiKeys)
    .where(and(eq(apiKeys.id, keyId), eq(apiKeys.kind, "personal")));
  return key?.userId ?? null;
}

/**
 * Whether the guest setting, as it reads now, keeps a turn from the person it
 * is known they are: a guest or someone of another organization. One not told
 * of now is left as they were when they asked.
 */
export const guestTurnClosed = async (
  db: Database,
  workspaceId: string,
  kind: HeldKind | SlackUserKind | "unknown" | null | undefined,
): Promise<boolean> =>
  (kind === "guest" || kind === "external") &&
  !(await createPostgresSlackGuestSetting(db).enabled(workspaceId));

/**
 * What is stored of the person behind a requester, and who they are when they
 * have an account: Slack is not asked in the middle of a write. Null when no
 * person stands behind it, or they are a member.
 */
export async function storedRequester(
  db: Database,
  workspaceId: string,
  requester: { kind: string | null; id: string | null },
): Promise<{ kind: HeldKind; userId: string | null } | null> {
  // One with no linked account, whose team the requester does not name.
  if (requester.kind === "slack_user") {
    const [told] = rowsOf<{ kind: SlackUserKind }>(
      await db.execute(sql`
        SELECT k.kind FROM ${slackPeopleKinds} k
        JOIN ${slackInstallations} i ON i.id = k.installation_id
        WHERE i.workspace_id = ${workspaceId}::uuid
          AND k.slack_user_id = ${requester.id}
        ORDER BY k.seen_at DESC, (k.kind = 'member') LIMIT 1`),
    );
    return told?.kind === "member"
      ? null
      : { kind: told?.kind ?? "unconfirmed", userId: null };
  }
  const userId =
    requester.kind === "user"
      ? requester.id
      : requester.kind === "api_key"
        ? await personalKeyOwner(db, requester.id)
        : null;
  if (userId === null || !UUID.test(userId)) return null;
  const { kind } = storedStandingOf(
    await createPostgresLinkedSlackAccountStore(db).accountsOf(
      workspaceId,
      userId,
    ),
  );
  return kind === "member" ? null : { kind, userId };
}

/**
 * What holds the person behind a requester to the guest setting. Null does
 * not say "member": it is for one the setting does not hold, an owner among
 * them, and for a requester no person stands behind.
 */
export async function heldRequesterKind(
  db: Database,
  workspaceId: string,
  requester: { kind: string | null; id: string | null },
): Promise<HeldKind | null> {
  return heldOf(
    db,
    workspaceId,
    await storedRequester(db, workspaceId, requester),
  );
}

const heldOf = async (
  db: Database,
  workspaceId: string,
  stored: Awaited<ReturnType<typeof storedRequester>>,
): Promise<HeldKind | null> =>
  stored === null
    ? null
    : heldKindOf(
        stored.kind,
        stored.userId === null
          ? null
          : await findLiveRole(db, stored.userId, workspaceId),
      );

/**
 * The same of a user for what they write and what their work is lent, where
 * another organization's person is `external` whatever their role: the setting
 * does not hold an owner who is one, who is still no member.
 */
export async function outsideKindOfUser(
  db: Database,
  workspaceId: string,
  userId: string | null,
): Promise<HeldKind | null> {
  const stored = await storedRequester(db, workspaceId, {
    kind: "user",
    id: userId,
  });
  return stored?.kind === "external"
    ? "external"
    : heldOf(db, workspaceId, stored);
}
