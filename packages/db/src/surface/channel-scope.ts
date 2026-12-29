import { AsyncLocalStorage } from "node:async_hooks";
import { slackScopeSegmentSchema } from "@werft-ai/contracts";
import type {
  ChannelKindInside,
  ChannelKindNow,
  ChannelScopeChange,
  ChannelScopePlan,
  ChannelSessionPlace,
} from "@werft-ai/platform";
import { and, eq, inArray, sql } from "drizzle-orm";
import { channelKindOf, keepChosenShares } from "../access-control/index.ts";
import { UUID } from "../control-shared.ts";
import {
  channelConversationIdOf,
  createPostgresConversationStore,
} from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { slackInstallations, surfaceBindings } from "../schema.ts";
import {
  condition,
  fillEmptyParents,
  isChosen,
  lockSessionsOf,
  moveSessionShare,
  narrowSessionToChannel,
  type SessionScopeRow,
  sessionScopes,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * The status a binding takes as its channel's kind changes: a private
 * channel waits for approval; a left one keeps its kind (null), which only a
 * private binding may be in.
 */
export function bindingStatusAfter<S extends string>(
  status: S,
  nowPrivate: boolean,
): S | "ready" | "pending_approval" | null {
  if (status === "ready" || status === "pending_approval") {
    return nowPrivate ? "pending_approval" : "ready";
  }
  return status === "left" ? null : status;
}

/** A session of a channel, as its scope is read now (no share row: workspace). */
export type ChannelSessionRow = SessionScopeRow;

const lower = (value: string) => value.toLowerCase();

/**
 * The channels a scope pass looks at: those with linked sessions, and those
 * an agent only has a conversation of, revoked and closed links and bindings
 * included. One Slack deleted is not among them: it stays the kind it was.
 * The one the scheduled check saw longest ago comes first, one it never saw
 * before any.
 */
export async function channelSessionPlaces(
  db: Database,
): Promise<ChannelSessionPlace[]> {
  const rows = rowsOf<{
    workspace_id: string;
    agent_id: string;
    installation_id: string;
    team_id: string;
    channel_id: string;
  }>(
    await db.execute(sql`
      SELECT p.workspace_id, p.agent_id, p.installation_id, p.team_id,
        p.channel_id
      FROM (
        SELECT l.workspace_id, l.agent_id, l.installation_id, i.team_id,
          l.channel_id
        FROM session_links l
        JOIN surface_bindings b ON b.id = l.surface_binding_id
        JOIN slack_installations i ON i.id = l.installation_id
        WHERE l.session_id IS NOT NULL
          AND b.surface_kind IN ('public_channel', 'private_channel')
        UNION
        SELECT c.workspace_id, c.agent_id, held.installation_id, c.team_id,
          c.channel_id
        FROM conversations c
        JOIN LATERAL (
          SELECT b.installation_id
          FROM surface_bindings b
          JOIN slack_installations i ON i.id = b.installation_id
          WHERE b.agent_id = c.agent_id AND i.team_id = c.team_id
            AND b.external_surface_id = c.channel_id
          ORDER BY b.revoked_at DESC NULLS FIRST, b.id
          LIMIT 1
        ) held ON true
        WHERE c.kind = 'channel'
      ) p
      LEFT JOIN slack_channel_kind_checks k
        ON k.installation_id = p.installation_id
        AND k.agent_id = p.agent_id AND k.channel_id = p.channel_id
      WHERE NOT EXISTS (
          SELECT 1 FROM conversations d
          WHERE d.workspace_id = p.workspace_id AND d.team_id = p.team_id
            AND d.channel_id = p.channel_id AND d.channel_state = 'deleted')
      ORDER BY k.checked_at NULLS FIRST,
        p.workspace_id, p.agent_id, p.channel_id, p.installation_id`),
  );
  return rows.map((row) => ({
    workspaceId: row.workspace_id,
    agentId: row.agent_id,
    installationId: row.installation_id,
    teamId: row.team_id,
    channelId: row.channel_id,
  }));
}

/**
 * Every place, of any agent, whose binding records one of these channels as
 * public, revoked bindings included: reads go by them once none is live.
 * `onlyTeam`: no install is of a Slack team other than the place's.
 */
export async function publicChannelPlaces(
  db: Database,
  channelIds: readonly string[],
): Promise<(ChannelSessionPlace & { onlyTeam: boolean })[]> {
  if (channelIds.length === 0) return [];
  const rows = await db
    .selectDistinct({
      workspaceId: surfaceBindings.workspaceId,
      agentId: surfaceBindings.agentId,
      installationId: slackInstallations.id,
      teamId: slackInstallations.teamId,
      channelId: surfaceBindings.externalSurfaceId,
      onlyTeam: sql<boolean>`NOT EXISTS (
        SELECT 1 FROM slack_installations other
        WHERE other.team_id <> ${slackInstallations.teamId})`,
    })
    .from(surfaceBindings)
    .innerJoin(
      slackInstallations,
      eq(slackInstallations.id, surfaceBindings.installationId),
    )
    .where(
      and(
        inArray(surfaceBindings.externalSurfaceId, [...channelIds]),
        eq(surfaceBindings.surfaceKind, "public_channel"),
      ),
    );
  return rows.flatMap(({ channelId, ...row }) =>
    channelId === null ? [] : [{ ...row, channelId }],
  );
}

const moving = new AsyncLocalStorage<true>();

/**
 * The kind a change of the channel writes. One change of a channel at a time,
 * Slack asked after the lock: of two racing, the later read is written.
 * Nothing else is held while asking.
 */
export async function askChannelKind(
  tx: Database,
  place: ChannelSessionPlace,
  kindNow: (inside: ChannelKindInside) => Promise<ChannelKindNow | null>,
): Promise<ChannelKindNow | null> {
  await lockChannelKind(tx, place.installationId, place.channelId);
  return moving.run(true, () =>
    kindNow({ bindingKind: () => channelBindingKind(tx, place) }),
  );
}

/** Whether this is asked from inside such a change: another would wait on it. */
export const insideChannelMove = (): boolean => moving.getStore() === true;

/** Notes that the scheduled check looked at the place's channel just now. */
export async function markChannelKindChecked(
  db: Database,
  place: ChannelSessionPlace,
): Promise<void> {
  await db.execute(sql`
    INSERT INTO slack_channel_kind_checks
      (installation_id, agent_id, channel_id, checked_at)
    VALUES (${place.installationId}::uuid, ${place.agentId}::uuid,
      ${place.channelId}, now())
    ON CONFLICT (installation_id, agent_id, channel_id)
    DO UPDATE SET checked_at = now()`);
}

/**
 * The kind the bindings of the place's channel record, read as the private
 * channel's door reads them. Null when none knows it, which the door holds
 * private.
 */
export async function channelBindingKind(
  db: Database,
  place: ChannelSessionPlace,
): Promise<ChannelKindNow | null> {
  if (!UUID.test(place.workspaceId)) return null;
  // A DM's binding names no channel, so it is never one of them.
  const [row] = rowsOf<{ kind: ChannelKindNow | null }>(
    await db.execute(sql`
      SELECT ${channelKindOf(sql`p`)} AS kind
      FROM (VALUES (${lower(place.workspaceId)}::uuid, ${place.teamId}::text,
        ${place.channelId}::text)) p(workspace_id, team_id, channel_id)`),
  );
  return row?.kind ?? null;
}

const linkedSessionIds = (place: ChannelSessionPlace) => sql`
  SELECT l.session_id FROM session_links l
  JOIN surface_bindings b ON b.id = l.surface_binding_id
  WHERE l.installation_id = ${place.installationId}::uuid
    AND l.channel_id = ${place.channelId}
    AND l.agent_id = ${place.agentId}::uuid
    AND b.surface_kind IN ('public_channel', 'private_channel')`;

/**
 * One change of a channel's kind at a time, and a session attached to one
 * of its threads waits for it: the transaction's advisory lock on
 * (installation, channel).
 */
export async function lockChannelKind(
  tx: Database,
  installationId: string,
  channelId: string,
): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(
    ${`channel_kind:${installationId.toLowerCase()}:${channelId}`}, 0))`);
}

/**
 * The session a link of a private channel's thread was just filled with is
 * narrowed to the channel, as a conversion would have: from any scope but a
 * private one. The caller holds the channel's kind lock and the link. The
 * link picks the session; `sessionId` only names it to the streams woken.
 * People or a team chosen for it stay, behind the channel's door.
 */
export async function narrowLinkedSession(
  tx: Database,
  linkId: string,
  sessionId: string,
): Promise<void> {
  await narrowSessionToChannel(
    tx,
    condition(sql`s.id IN (SELECT l.session_id FROM session_links l
      JOIN surface_bindings b ON b.id = l.surface_binding_id
      WHERE l.id = ${linkId}::uuid AND b.surface_kind = 'private_channel')`),
    sessionId,
    async () => {
      const [place] = rowsOf<{
        workspace_id: string;
        agent_id: string;
        installation_id: string;
        team_id: string;
        channel_id: string;
      }>(
        await tx.execute(sql`
          SELECT l.workspace_id, l.agent_id, l.installation_id, i.team_id,
            l.channel_id
          FROM session_links l
          JOIN slack_installations i ON i.id = l.installation_id
          WHERE l.id = ${linkId}::uuid`),
      );
      return place === undefined
        ? null
        : await channelConversationOf(tx, {
            workspaceId: place.workspace_id,
            agentId: place.agent_id,
            installationId: place.installation_id,
            teamId: place.team_id,
            channelId: place.channel_id,
          });
    },
  );
}

/** The channel's conversation, found or made; null where it can have none. */
const channelConversationOf = async (
  tx: Database,
  place: ChannelSessionPlace,
): Promise<string | null> =>
  usableChannel(place)
    ? (
        await createPostgresConversationStore(tx).findOrCreateConversation(
          channelKey(place),
        )
      ).id
    : null;

/**
 * Locks the sessions linked from the place's channel threads, in id order,
 * as a share change takes them.
 */
export async function lockChannelSessions(
  tx: Database,
  place: ChannelSessionPlace,
): Promise<ReadonlySet<string>> {
  return await lockSessionsOf(
    tx,
    condition(sql`id IN (${linkedSessionIds(place)})`),
  );
}

/** The sessions linked from the place's channel threads, each once. */
export async function channelSessions(
  db: Database,
  place: ChannelSessionPlace,
): Promise<ChannelSessionRow[]> {
  return await sessionScopes(
    db,
    condition(sql`s.id IN (${linkedSessionIds(place)})`),
  );
}

const channelKey = (place: ChannelSessionPlace) => ({
  kind: "channel" as const,
  workspaceId: lower(place.workspaceId),
  agentId: lower(place.agentId),
  teamId: place.teamId,
  channelId: place.channelId,
});

const usableChannel = (place: ChannelSessionPlace) =>
  slackScopeSegmentSchema.safeParse(place.teamId).success &&
  slackScopeSegmentSchema.safeParse(place.channelId).success;

const conversationKey = (place: ChannelSessionPlace) => ({
  agentId: lower(place.agentId),
  teamId: place.teamId,
  channelId: place.channelId,
});

/**
 * What moving the place's sessions to match the channel's kind would do,
 * read alone: a private channel's sessions go to `private_channel` (a
 * `private` one stays), a public channel's `private_channel` ones to
 * `workspace`. One shared with chosen people or a team keeps them either
 * way. A session whose parent is empty goes behind a private channel's door
 * once it is filled with the channel's conversation; one
 * whose parent is another conversation is skipped either way, since it
 * belongs to that channel.
 */
export function planChannelScope(
  rows: readonly ChannelSessionRow[],
  kind: ChannelKindNow,
  channel: { usable: boolean; conversationId: string | null },
): ChannelScopePlan {
  const plan: ChannelScopePlan = {
    moves: [],
    keptPrivate: [],
    keptChosen: [],
    unchanged: [],
    skipped: [],
  };
  for (const row of rows) {
    if (kind === "public_channel") {
      if (
        isChosen(row) &&
        channel.conversationId !== null &&
        row.parentConversationId === channel.conversationId
      ) {
        plan.keptChosen.push(row.sessionId);
      } else if (row.scope !== "private_channel") {
        plan.unchanged.push(row.sessionId);
      } else if (
        channel.conversationId === null ||
        row.parentConversationId !== channel.conversationId
      ) {
        plan.skipped.push({
          sessionId: row.sessionId,
          reason: "no_channel_conversation",
        });
      } else {
        plan.moves.push({
          sessionId: row.sessionId,
          from: row.scope,
          to: "workspace",
        });
      }
      continue;
    }
    if (row.scope === "private_channel") {
      plan.unchanged.push(row.sessionId);
    } else if (row.scope === "private") {
      plan.keptPrivate.push(row.sessionId);
    } else if (row.workspaceId === null) {
      plan.skipped.push({ sessionId: row.sessionId, reason: "no_workspace" });
    } else if (
      !channel.usable ||
      (row.parentConversationId !== null &&
        row.parentConversationId !== channel.conversationId)
    ) {
      plan.skipped.push({
        sessionId: row.sessionId,
        reason: "no_channel_conversation",
      });
    } else if (isChosen(row)) {
      plan.keptChosen.push(row.sessionId);
    } else {
      plan.moves.push({
        sessionId: row.sessionId,
        from: row.scope,
        to: "private_channel",
      });
    }
  }
  return plan;
}

/** Holds the place's agent, once its sessions are held. */
export async function lockPlaceAgent(
  tx: Database,
  place: ChannelSessionPlace,
): Promise<void> {
  if (!UUID.test(place.agentId)) return;
  await tx.execute(sql`
    SELECT id FROM agents WHERE id = ${lower(place.agentId)}::uuid FOR SHARE`);
}

/**
 * Gives the channel's revoked bindings, whichever agent's, the kind it is now.
 * Locked in id order: another agent's change of the channel takes them too.
 */
export async function moveRevokedBindings(
  tx: Database,
  place: ChannelSessionPlace,
  kind: ChannelKindNow,
): Promise<void> {
  await tx.execute(sql`
    UPDATE surface_bindings SET surface_kind = ${kind}, updated_at = now()
    WHERE id IN (
      SELECT b.id FROM surface_bindings b
      JOIN slack_installations i ON i.id = b.installation_id
      WHERE b.workspace_id = ${place.workspaceId}::uuid
        AND i.team_id = ${place.teamId}
        AND b.external_surface_id = ${place.channelId}
        AND b.revoked_at IS NOT NULL
        AND b.surface_kind IN ('public_channel', 'private_channel')
        AND b.surface_kind <> ${kind}
      ORDER BY b.id FOR UPDATE OF b)`);
}

/**
 * Moves the place's sessions to match the channel's kind, in the caller's
 * transaction: an empty parent is filled with the channel's conversation
 * first (found or made), so the channel's members find the session. The
 * people or team chosen for a session stay (`keepChosenShares`). Running it
 * again moves nothing more. Only what was written is reported as moved.
 * `locked` is the session set the caller already holds; a session linked
 * after it is left for the next run (`share_changed`), so no session is
 * locked after what the caller took next. Given a `change`, each session
 * written gets its `share_session` receipt here, so a failed receipt rolls
 * the move back with it.
 */
export async function moveChannelSessionScope(
  tx: Database,
  place: ChannelSessionPlace,
  kind: ChannelKindNow,
  locked?: ReadonlySet<string>,
  change?: ChannelScopeChange,
): Promise<ChannelScopePlan> {
  const held = locked ?? (await lockChannelSessions(tx, place));
  const linked = await channelSessions(tx, place);
  const rows = linked.filter((row) => held.has(row.sessionId));
  const usable = usableChannel(place);
  let conversationId = usable
    ? await channelConversationIdOf(tx, conversationKey(place))
    : null;
  const plan = planChannelScope(rows, kind, { usable, conversationId });
  for (const row of linked) {
    if (!held.has(row.sessionId)) {
      plan.skipped.push({ sessionId: row.sessionId, reason: "share_changed" });
    }
  }
  if (
    kind === "private_channel" &&
    usable &&
    plan.moves.length + plan.keptChosen.length > 0
  ) {
    conversationId ??= await channelConversationOf(tx, place);
  }
  if (plan.keptChosen.length > 0) {
    await fillEmptyParents(tx, plan.keptChosen, conversationId);
    await keepChosenShares(tx, plan.keptChosen, kind);
  }
  const moved: ChannelScopePlan["moves"] = [];
  for (const move of plan.moves) {
    const row = rows.find(
      (candidate) => candidate.sessionId === move.sessionId,
    );
    if (row === undefined || row.workspaceId === null) continue;
    const written = await moveSessionShare(
      tx,
      {
        sessionId: row.sessionId,
        ownerId: row.ownerId,
        workspaceId: row.workspaceId,
      },
      move,
      {
        parentConversationId: conversationId,
        // Ids and scopes only. `by` names who did it, as no person asked.
        receipt:
          change === undefined
            ? null
            : () => ({
                scope: move.to,
                previous_scope: move.from,
                reason: change.reason,
                no_install: change.noInstall(),
                // Members are not read: who loses the sessions is not counted.
                people_losing: null,
                ...change.ref,
                by: change.by,
              }),
      },
    );
    if (!written) {
      plan.skipped.push({ sessionId: row.sessionId, reason: "share_changed" });
      continue;
    }
    moved.push(move);
  }
  return { ...plan, moves: moved };
}
