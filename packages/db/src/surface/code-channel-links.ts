import {
  isChannelThread,
  SLACK_CHANNEL_THREAD_TS,
  SLACK_FEATURES,
} from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessionLinks } from "../schema.ts";
import {
  fromTurns,
  linkedSessionNarrowed,
  turnPlace,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { originThreadOfTurn } from "./code-channel-audience.ts";
import { slackAppCanSql } from "./slack-app-features.ts";

// What a session link's readers ask of code channels.

/**
 * Whether link `l` is in a code channel, whichever work and agent's: what is
 * begun there is not moved on to another.
 */
export const linkInCodeChannel = sql<boolean>`EXISTS (
  SELECT 1 FROM code_channels ic
  JOIN slack_installations oi ON oi.id = ic.installation_id
  JOIN slack_installations li ON li.id = l.installation_id
  WHERE ic.workspace_id = l.workspace_id AND ic.channel_id = l.channel_id
    AND oi.team_id = li.team_id)`;

/**
 * Whether the button that moves work to a code channel stands under the
 * progress message of the link `linkId`. The ask judges it all again.
 */
export const linkMovable = (linkId: SQL) => sql<boolean>`EXISTS (
  SELECT 1 FROM session_links l
  JOIN surface_bindings b ON b.id = l.surface_binding_id
  JOIN slack_installations si ON si.id = l.installation_id
  JOIN slack_apps sa ON sa.app_id = si.app_id
  WHERE l.id = ${linkId} AND l.channel_id NOT LIKE 'D%'
    AND ${slackAppCanSql(sql`sa.bot_scopes`, SLACK_FEATURES.code_channels)}
    AND NOT b.external_shared AND NOT ${linkedSessionNarrowed}
    AND NOT ${linkInCodeChannel}
    AND NOT EXISTS (SELECT 1 FROM code_channels cc
      WHERE cc.session_id = l.session_id AND cc.state IN ('asked', 'open')))`;

/**
 * Whether `at` is when the work of link `link` was still under the link it
 * left as it moved, whose place is told of it.
 */
export const underEarlierLink = (link: SQL, at: SQL) => sql<boolean>`EXISTS (
  SELECT 1 FROM code_channels mc
  JOIN session_links ml ON ml.id IN (mc.origin_link_id, mc.link_id)
  WHERE mc.session_id = ${link}.session_id AND ml.id <> ${link}.id
    AND ml.closed_at > ${at})`;

/**
 * Whether the work of link `link`, in the channel `linked`, takes what is said
 * in the channel `said`: that channel, and the one it left for a code channel.
 */
export const takesFrom = (link: SQL, linked: SQL, said: SQL) => sql<boolean>`(
  ${linked} = ${said} OR EXISTS (SELECT 1 FROM code_channels cc
    WHERE cc.link_id = ${link} AND cc.state = 'open'
      AND cc.origin_channel_id = ${said}))`;

/** `originThreadOfTurn` of the turns row `turn` under the link `link`. */
const originThreadOf = (turn: SQL, link = sql`l.id`) =>
  turnPlace(turn, (askedIn, askedAt) =>
    originThreadOfTurn(link, askedIn, askedAt),
  );

/**
 * The channel the outer statement's `turns` row is answered in under its
 * `session_links` row, as `askedInOrigin` places it.
 */
export const answeredInChannel = sql<string>`coalesce(
  CASE WHEN ${sessionLinks.threadId} = ${SLACK_CHANNEL_THREAD_TS}::text
    THEN ${originThreadOf(sql.raw('"turns"'), sql`${sessionLinks.id}`)}->>'channelId'
  END, ${sessionLinks.channelId})`;

/**
 * The thread the work of link `linkId` came from, for a turn of it that was
 * asked there since it moved to a code channel; else null.
 */
export async function originThreadAskedIn(
  db: Database,
  linkId: string,
  turn: { sessionId: string; sequence: number },
): Promise<{ channelId: string; threadTs: string } | null> {
  const [row] = rowsOf<{
    place: { channelId: string; threadTs: string } | null;
  }>(
    await db.execute(sql`
      SELECT ${originThreadOf(sql`t`)} AS place
      ${fromTurns("t")} JOIN session_links l ON l.session_id = t.session_id
      WHERE l.id = ${linkId}::uuid AND t.session_id = ${turn.sessionId}::uuid
        AND t.sequence = ${turn.sequence}`),
  );
  return row?.place ?? null;
}

/**
 * Of `turns` whose answers go to a code channel, those asked in the thread the
 * work came from since it moved: they are answered there. By their row ids.
 */
export async function askedInOrigin(
  db: Database,
  turns: readonly {
    turnRowId: number;
    sessionLinkId: string;
    threadTs: string;
  }[],
): Promise<Map<number, { channelId: string; threadTs: string }>> {
  const moved = turns.filter((turn) => isChannelThread(turn.threadTs));
  if (moved.length === 0) return new Map();
  const rows = rowsOf<{
    id: number | string;
    place: { channelId: string; threadTs: string } | null;
  }>(
    await db.execute(sql`
      SELECT t.id, ${originThreadOf(sql`t`)} AS place
      ${fromTurns("t")} JOIN session_links l ON l.session_id = t.session_id
      WHERE (t.id, l.id) IN (${sql.join(
        moved.map(
          (turn) => sql`(${turn.turnRowId}, ${turn.sessionLinkId}::uuid)`,
        ),
        sql`, `,
      )})`),
  );
  return new Map(
    rows.flatMap(({ id, place }) =>
      place === null ? [] : [[Number(id), place] as const],
    ),
  );
}
