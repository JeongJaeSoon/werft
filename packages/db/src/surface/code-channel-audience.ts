import {
  SLACK_MEMBER_CACHE_TTL_MS,
  SLACK_PEOPLE_KINDS_MAX_AGE_MS,
} from "@werft-ai/contracts";
import type { CodeChannelAudience } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  codeChannelPrivateNow,
  originPrivateNow,
} from "../access-control/index.ts";

const freshList = (alias: SQL, cc: SQL, channelId: SQL) => sql`
  ${alias}.installation_id = ${cc}.installation_id
  AND ${alias}.channel_id = ${channelId}
  AND ${alias}.fetched_at > statement_timestamp()
    - make_interval(secs => ${SLACK_MEMBER_CACHE_TTL_MS / 1000})
  AND cardinality(${alias}.member_ids) > 0`;

/**
 * Whether everyone in the code channel of `cc` is in the channel its work came
 * from, by lists Slack gave lately enough to go by. Of a public one, every
 * member of the company counts as in it; a guest or a person of another
 * organization only when they are. The code channel of a private one has to be
 * private too. What is not known is not that.
 */
export const allInOriginNow = (cc: SQL) => sql<boolean>`((
  NOT ${originPrivateNow(cc)} OR ${codeChannelPrivateNow(cc)}) AND EXISTS (
  SELECT 1 FROM slack_channel_member_cache cm
  WHERE ${freshList(sql.raw("cm"), cc, sql`${cc}.channel_id`)}
    AND NOT EXISTS (
      SELECT 1 FROM unnest(cm.member_ids) AS m (id)
      WHERE NOT EXISTS (
          SELECT 1 FROM slack_channel_member_cache om
          WHERE ${freshList(sql.raw("om"), cc, sql`${cc}.origin_channel_id`)}
            AND m.id = ANY (om.member_ids))
        AND NOT (NOT ${originPrivateNow(cc)} AND EXISTS (
          SELECT 1 FROM slack_people_kinds k
          JOIN slack_people_reads pr ON pr.installation_id = k.installation_id
          WHERE k.installation_id = ${cc}.installation_id
            AND k.slack_user_id = m.id AND k.kind = 'member'
            AND pr.read_at > statement_timestamp()
              - make_interval(secs => ${SLACK_PEOPLE_KINDS_MAX_AGE_MS / 1000}))))))`;

/**
 * The other channels that everyone in `channelId` but the Slack users `bots`
 * is in too, by lists as fresh: those that work of a private channel, which
 * the session handed on, is read in only by people in both.
 */
export const alsoIn = (at: {
  sessionId: string;
  installationId: string;
  channelId: string;
  bots: readonly string[];
}) => {
  const other = sql`(CASE WHEN cc.channel_id = ${at.channelId}
    THEN cc.origin_channel_id ELSE cc.channel_id END)`;
  return sql<{ channelId: string }>`SELECT ${other} AS "channelId"
    FROM code_channels cc
    JOIN slack_channel_member_cache cm
      ON ${freshList(sql.raw("cm"), sql.raw("cc"), sql`${at.channelId}::text`)}
    JOIN slack_channel_member_cache om
      ON ${freshList(sql.raw("om"), sql.raw("cc"), other)}
    WHERE cc.session_id = ${at.sessionId}::uuid
      AND cc.installation_id = ${at.installationId}::uuid
      AND cc.link_id IS NOT NULL AND cc.state <> 'returned'
      AND ${at.channelId} IN (cc.channel_id, cc.origin_channel_id)
      AND ${originPrivateNow(sql.raw("cc"))}
      AND NOT EXISTS (
        SELECT 1 FROM unnest(cm.member_ids) AS m (id)
        WHERE NOT m.id = ANY (om.member_ids)
          AND m.id NOT IN (
            SELECT jsonb_array_elements_text(${JSON.stringify(at.bots)}::jsonb)))`;
};

/** The parts of a `CodeChannelAudience`, of `cc` and a row sent to `channelId`. */
const audience = (cc: SQL, toOrigin: SQL) => sql`json_build_object(
  'id', ${cc}.id, 'workspaceId', ${cc}.workspace_id, 'agentId', ${cc}.agent_id,
  'installationId', ${cc}.installation_id, 'channelId', ${cc}.channel_id,
  'originChannelId', ${cc}.origin_channel_id, 'toOrigin', ${toOrigin})`;

const cc = sql.raw("cc");

// The session that handed on the work the row `row` is a line of; null for a
// row of any other kind.
const giverOfLine = (row: SQL) => sql`(SELECT hl.giver_session_id
  FROM handoff_lines hl WHERE hl.id = CASE WHEN ${row}.kind = 'handoff_line'
    THEN split_part(${row}.dedupe_key, ':', 2)::uuid END)`;

// The code channel whose rule holds outbox row `row`: one that carries its
// session's words, or names whom it handed work, to the origin thread, or to
// the code channel of a private origin. So is what a person's own session posts
// in such a code channel, though it has no link: one attached to the origin
// thread was told nothing of the code channel. A line of Werft's own names no
// session and is held by none. Work that went back to its thread is no longer
// held there; what is still said in the code channel is, whatever its state.
const ruleOf = (row: SQL) => sql`FROM code_channels cc
  WHERE cc.link_id IS NOT NULL
    AND ((cc.link_id = ${row}.session_link_id AND ${row}.session_id IS NOT NULL)
      OR cc.session_id = ${giverOfLine(row)}
      OR (${row}.kind = 'thread_post' AND cc.channel_id = ${row}.channel_id
        AND cc.installation_id = ${row}.installation_id))
    AND ((${row}.channel_id = cc.origin_channel_id AND cc.state <> 'returned')
      OR (${row}.channel_id = cc.channel_id AND ${originPrivateNow(cc)}))`;

// Whether `row` edits a line of handed-on work that stands in Slack. Such an
// edit goes even when the line may not be read there: it takes the line away.
const editsLine = (row: SQL) => sql`(${row}.kind = 'handoff_line' AND EXISTS (
  SELECT 1 FROM slack_outbox st
  WHERE st.progress_key = ${row}.progress_key AND st.slack_ts IS NOT NULL))`;

/** What decides whether outbox row `row` may go, null for one nothing holds. */
export const codeChannelAudienceOf = (row: SQL) =>
  sql<CodeChannelAudience | null>`(SELECT ${audience(cc, sql`${row}.channel_id = cc.origin_channel_id`)} ${ruleOf(row)})`;

/** The last word on outbox row `row` as its send begins. */
export const codeChannelMayTake = (row: SQL) =>
  sql`(NOT EXISTS (SELECT 1 ${ruleOf(row)} AND NOT ${allInOriginNow(cc)})
    OR ${editsLine(row)})`;

/** The audience of the origin thread's messages to the work under `linkId`. */
export const originAudienceOfLink = (linkId: SQL) =>
  sql<CodeChannelAudience>`SELECT ${audience(cc, sql`true`)} AS audience
    FROM code_channels cc WHERE cc.link_id = ${linkId} AND cc.state = 'open'`;

/**
 * Where a turn under link `link` asked in `askedIn`, a Slack channel, at
 * `askedAt` is answered: the thread the work came from for one asked there
 * since it moved, else null for the link's own thread.
 */
export const originThreadOfTurn = (link: SQL, askedIn: SQL, askedAt: SQL) =>
  sql<{ channelId: string; threadTs: string } | null>`(
    SELECT json_build_object('channelId', cc.origin_channel_id,
      'threadTs', cc.origin_thread_ts)
    FROM code_channels cc
    WHERE cc.link_id = ${link} AND cc.origin_channel_id = ${askedIn}
      AND cc.state <> 'returned' AND ${askedAt} >= cc.opened_at)`;
