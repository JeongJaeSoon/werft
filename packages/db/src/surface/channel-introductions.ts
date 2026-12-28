import {
  type ChannelIntroductionPlace,
  type ChannelIntroductionSkip,
  type ChannelIntroductionState,
  type ChannelIntroductionStore,
  channelIntroductionStep,
  effectiveListen,
  type SurfaceBindingRecord,
  shadowDayOf,
} from "@werft-ai/platform";
import { and, eq, isNull, type SQL, sql } from "drizzle-orm";
import { madeBy } from "../deletion-records.ts";
import type { Database } from "../queries.ts";
import {
  agents,
  channelIntroductions as rows,
  surfaceBindings,
} from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";
import { rowsOf } from "../statement-rows.ts";

// The channel's live binding and its agent's switch, held shared until the
// write, so a change of either waits for it or is seen by it.
export async function placeOfIntroduction(
  tx: Database,
  installationId: string,
  channelId: string,
): Promise<
  | (ChannelIntroductionPlace & {
      workspaceId: string;
      agentId: string;
      quiet: boolean;
    })
  | null
> {
  const [row] = await tx
    .select({
      workspaceId: surfaceBindings.workspaceId,
      agentId: surfaceBindings.agentId,
      mode: surfaceBindings.mode,
      listen: surfaceBindings.listen,
      status: surfaceBindings.status,
      externalShared: surfaceBindings.externalShared,
      rollout: agents.conversationRollout,
      proactiveEnabled: agents.proactiveEnabled,
      awaitsInvite: agents.conversationShadowAwaitsInvite,
      since: agents.conversationShadowSince,
    })
    .from(surfaceBindings)
    .innerJoin(
      agents,
      and(
        eq(agents.workspaceId, surfaceBindings.workspaceId),
        eq(agents.id, surfaceBindings.agentId),
        notDeleted(agents),
      ),
    )
    .where(
      and(
        eq(surfaceBindings.installationId, installationId),
        eq(surfaceBindings.externalSurfaceId, channelId),
        isNull(surfaceBindings.revokedAt),
      ),
    )
    .limit(1)
    .for("share");
  if (row === undefined) return null;
  return {
    workspaceId: row.workspaceId,
    agentId: row.agentId,
    mode: row.mode,
    listen: row.listen,
    status: row.status,
    rollout: row.rollout,
    shadowDay: shadowDayOf(row),
    quiet:
      row.externalShared ||
      effectiveListen(row.listen, row.proactiveEnabled) !== "free",
  };
}

/** Channels' introductions, each written once before any model is asked. */
export function createPostgresChannelIntroductionStore(
  db: Database,
): ChannelIntroductionStore {
  return {
    claim: (input) =>
      db.transaction(async (tx) => {
        const place = await placeOfIntroduction(
          tx,
          input.installationId,
          input.channelId,
        );
        if (place === null) return "no_binding";
        const step = channelIntroductionStep(place);
        if (step !== "queued" && step !== "awaiting_approval") return step;
        const written = await tx
          .insert(rows)
          .values({
            installationId: input.installationId,
            channelId: input.channelId,
            workspaceId: place.workspaceId,
            agentId: place.agentId,
            inviterSlackUserId: input.inviterSlackUserId,
            state: step,
            queuedAt: step === "queued" ? sql`now()` : null,
          })
          .onConflictDoNothing()
          .returning({ state: rows.state });
        if (written.length > 0) return step;
        // A channel chosen in the console takes its first invite's person.
        const taken = await tx
          .update(rows)
          .set({
            inviterSlackUserId: input.inviterSlackUserId,
            state: step,
            queuedAt: step === "queued" ? sql`now()` : null,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(rows.installationId, input.installationId),
              eq(rows.channelId, input.channelId),
              eq(rows.state, "awaiting_join"),
            ),
          )
          .returning({ state: rows.state });
        return taken.length === 0 ? "introduced_before" : step;
      }),

    approved: (installationId, channelId) =>
      db.transaction((tx) =>
        moveWaiting(tx, installationId, channelId, "awaiting_approval"),
      ),
  };
}

/**
 * The introduction waiting in `from` for its channel: moved to where the
 * channel stands now (queued from this moment, or held for its private
 * channel's approval), or removed when it is no longer one to introduce, so a
 * later choice or invite writes it again. A channel not ready is removed when
 * it waited for an approval, and left as it is when it waited for its join.
 * The row's lock comes first, then the channel's binding, shared.
 */
export async function moveWaiting(
  tx: Database,
  installationId: string,
  channelId: string,
  from: "awaiting_join" | "awaiting_approval",
): Promise<ChannelIntroductionState | ChannelIntroductionSkip | "none"> {
  const at = and(
    eq(rows.installationId, installationId),
    eq(rows.channelId, channelId),
  );
  const [row] = await tx
    .select({ state: rows.state })
    .from(rows)
    .where(at)
    .for("update");
  if (row?.state !== from) return "none";
  const place = await placeOfIntroduction(tx, installationId, channelId);
  const step = place === null ? "not_ready" : channelIntroductionStep(place);
  if (step === "queued" || step === "awaiting_approval") {
    if (step !== from) {
      await tx
        .update(rows)
        .set({
          state: step,
          queuedAt: step === "queued" ? sql`now()` : null,
          updatedAt: new Date(),
        })
        .where(at);
    }
  } else if (
    place === null ||
    step !== "not_ready" ||
    from !== "awaiting_join"
  ) {
    await tx.delete(rows).where(at);
  }
  return step;
}

/**
 * Up to `limit` channels whose introduction awaits its join and can be moved:
 * the app is in the channel and the agent has a release, or its binding is
 * gone. A channel the bot left or Slack deleted is not one of them.
 */
export async function joinedIntroductions(
  db: Database,
  limit: number,
): Promise<{ installationId: string; channelId: string }[]> {
  const found = rowsOf<{ installation_id: string; channel_id: string }>(
    await db.execute(sql`
      SELECT ci.installation_id, ci.channel_id
      FROM channel_introductions ci
      LEFT JOIN surface_bindings b
        ON b.installation_id = ci.installation_id
        AND b.external_surface_id = ci.channel_id AND b.revoked_at IS NULL
      LEFT JOIN agents a ON a.id = b.agent_id
      WHERE ci.state = 'awaiting_join'
        AND (b.id IS NULL
          OR (b.membership = 'joined'
            AND b.status IN ('ready', 'pending_approval')
            AND a.active_release_id IS NOT NULL))
      ORDER BY ci.installation_id, ci.channel_id
      LIMIT ${limit}`),
  );
  return found.map((row) => ({
    installationId: row.installation_id,
    channelId: row.channel_id,
  }));
}

type ChannelOfAgent = { agentId: string; teamId: string; channelId: string };

const introductionsOf = (at: ChannelOfAgent) => sql`
  channel_introductions ci
  WHERE ci.agent_id = ${at.agentId}::uuid AND ci.channel_id = ${at.channelId}
    AND ci.installation_id IN (
      SELECT i.id FROM slack_installations i WHERE i.team_id = ${at.teamId})`;

/** Holds the channel's introduction, ahead of its conversation and turns. */
export const lockIntroductions = (at: ChannelOfAgent) => sql`
  SELECT 1 FROM ${introductionsOf(at)}
  ORDER BY ci.installation_id FOR UPDATE OF ci`;

/**
 * Clears the channel's introductions for a delete of its conversation's
 * records, and returns how many: those whose turn, if any, is gone or among
 * `going`, and that offer tasks or are on their way. The row stays, so the
 * channel is not introduced again: with no tasks where it had decided some,
 * `withdrawn` when its post never went out, `posted` when Slack has it or
 * may. Read before the post's outbox row goes. `which` narrows them, as `ci`.
 */
export async function clearIntroductions(
  tx: Database,
  at: ChannelOfAgent,
  going: SQL,
  upTo: string,
  which = sql``,
): Promise<number> {
  return rowsOf(
    await tx.execute(sql`
      UPDATE channel_introductions c
      SET drafts = CASE WHEN c.drafts IS NOT NULL THEN '[]'::jsonb END,
        state = CASE
          WHEN c.state = 'posting' AND found.went_out THEN 'posted'
          WHEN c.state IN ('queued', 'turn_queued', 'posting') THEN 'withdrawn'
          ELSE c.state END,
        posted_ts = coalesce(c.posted_ts, found.slack_ts),
        updated_at = now()
      FROM (
        SELECT x.installation_id, x.channel_id, o.slack_ts,
          coalesce(o.status IN ('sending', 'sent', 'uncertain'), false) AS went_out
        FROM (SELECT ci.* FROM ${introductionsOf(at)}
          AND (ci.drafts <> '[]'::jsonb
            OR ci.state IN ('queued', 'turn_queued', 'posting'))
          AND NOT EXISTS (SELECT 1 FROM conversation_turns t
            WHERE t.id = ci.turn_id AND t.id NOT IN (${going}))
          ${madeBy("ci.created_at", upTo)} ${which}) x
        LEFT JOIN slack_outbox o
          ON o.dedupe_key = 'channel_introduction:' || x.turn_id::text
      ) found
      WHERE c.installation_id = found.installation_id
        AND c.channel_id = found.channel_id
      RETURNING c.channel_id`),
  ).length;
}

/**
 * A channel the console saved, in the transaction of its save: a binding made
 * now, or a channel chosen as the home now, is written as an introduction
 * awaiting its join, unless it listens to nothing or is off, or the channel
 * already heard the agent's welcome. A channel that has one keeps it.
 */
export async function noteChosenChannel(
  tx: Database,
  chosen: Pick<
    SurfaceBindingRecord,
    | "workspaceId"
    | "agentId"
    | "installationId"
    | "channelId"
    | "mode"
    | "listen"
    | "home"
  >,
  before: { home: boolean } | undefined,
): Promise<void> {
  const { workspaceId, agentId, installationId, channelId } = chosen;
  if (
    channelId === null ||
    installationId === null ||
    chosen.mode === "off" ||
    chosen.listen === "off" ||
    (before !== undefined && !(chosen.home && !before.home))
  ) {
    return;
  }
  await tx.execute(sql`
    INSERT INTO channel_introductions
      (installation_id, channel_id, workspace_id, agent_id, state)
    SELECT ${installationId}::uuid, ${channelId}, ${workspaceId}::uuid,
      ${agentId}::uuid, 'awaiting_join'
    WHERE NOT EXISTS (
      SELECT 1 FROM slack_outbox o
      JOIN slack_installations oi ON oi.id = o.installation_id
      JOIN slack_installations i ON i.id = ${installationId}::uuid
        AND i.team_id = oi.team_id
      WHERE o.kind = 'welcome' AND o.agent_id = ${agentId}::uuid
        AND o.channel_id = ${channelId})
    ON CONFLICT DO NOTHING`);
}
