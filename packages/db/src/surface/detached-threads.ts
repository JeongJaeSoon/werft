import { randomUUID } from "node:crypto";
import {
  DEFAULT_USER_LOCALE,
  slackClock,
  slackNoticeSaid,
  slackWerftWord,
} from "@werft-ai/contracts";
import { type SessionShareStore, surfaceOutboxSaid } from "@werft-ai/platform";
import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import { approvalDmRecipientHolds } from "../access-control/index.ts";
import { hastenLinesOfSession } from "../handoffs/index.ts";
import type { Database } from "../queries.ts";
import { lookAroundRowKept } from "../routines/index.ts";
import {
  sessionLinks,
  slackApps,
  slackInstallations,
  slackOutbox,
} from "../schema.ts";
import {
  expression,
  fromToldSession,
  linkedSessionNarrowed,
  type OutboxRowName,
  sessionAdmission,
} from "../sessions/index.ts";
import { wakeSlack } from "../slack-wake.ts";
import { rowsOf } from "../statement-rows.ts";
import { codeChannelMayTake } from "./code-channel-audience.ts";
import { AFTER_TURN_CLOSED_LINK_GRACE, reportModeOf } from "./link-posting.ts";
import { sessionNoticeLocale } from "./notice-locale.ts";
import { tellsKeptRun } from "./routine-digest-rows.ts";
import { callsTurnedOff } from "./shared-channel-sql.ts";
import { channelReadByMembersNow } from "./slack-channel-left.ts";
import { reopenSlackRequestMarks } from "./slack-request-marks.ts";

/** The dedupe key prefix of the line a detached thread is told once. */
const DETACHED_KEY_PREFIX = "thread_detached:";

/**
 * Whether link `l`'s channel thread is no longer its session's: detached
 * (`revoked_at`), or its session shown to fewer people than the channel, which
 * detaches it. A DM's thread is its person's alone (`closeUnlessPrivate`). The
 * one test of it for everything a session says in Slack, read as it is sent.
 * A function, as `sessions/` may still be loading when this module is.
 */
export const linkDetached = () => sql`(l.revoked_at IS NOT NULL
  OR (l.channel_id NOT LIKE 'D%' AND ${linkedSessionNarrowed}))`;

/**
 * Whether outbox row `row`, claimed before now, may still go: its thread not
 * detached since, nor, for the line that work is done, the one it was asked in,
 * an approval wait's direct message to someone who still sees the session, and
 * the runs a digest or a line tells of still their channel's to see.
 */
export const stillShared = (db: Database, row: SQL) => sql`(
  CASE ${row}.kind
  WHEN 'approval_dm' THEN ${approvalDmRecipientHolds(db, row)}
  WHEN 'finish_dm' THEN NOT EXISTS (
    SELECT 1 FROM session_links l
    WHERE l.session_id = (${row}.body->'finished'->>'session_id')::uuid
      AND l.installation_id = ${row}.installation_id
      AND l.channel_id = ${row}.body->'finished'->>'channel_id'
      AND ${linkDetached()})
  ELSE NOT EXISTS (
    SELECT 1 FROM session_links l
    WHERE l.id = ${row}.session_link_id AND ${linkDetached()})
    AND NOT (${row}.kind = 'routine_notice' AND ${tellsKeptRun(db, row)})
  END)`;

// An approval wait's direct message names its person's Slack account, and any
// other row the DM it goes to.
const toDm = (row: SQL) =>
  sql`(${row}.kind = 'approval_dm' OR ${row}.channel_id LIKE 'D%')`;

/**
 * What decides whether row `row`'s session, told of other channels, may speak
 * where the row goes (`SurfaceToldPlace`); null for any other session's. A DM
 * is its session's person's, or the person an approval wait's row is for.
 */
export const toldPlaceOf = (name: OutboxRowName) => {
  const row = sql.raw(name);
  return sql`(
  SELECT json_build_object('workspaceId', ${row}.workspace_id,
    'agentId', ${row}.agent_id, 'installationId', ${row}.installation_id,
    'channelId', ${row}.channel_id, 'channels', ts.told_channel_ids,
    'dm', ${toDm(row)}, 'personUserId',
    CASE WHEN ${row}.kind = 'approval_dm' THEN split_part(${row}.dedupe_key, ':', 4)
      ELSE ts.created_by_user_id::text END)
  ${fromToldSession(name)})`;
};

/**
 * What a card edited in place is told of where row `name` stands: `detached`,
 * for a thread no longer its session's or a shared channel with calls turned
 * off, and `told` (`toldPlaceOf`).
 */
export const cardStanding = (db: Database, name: OutboxRowName) => {
  const row = sql.raw(name);
  return sql`NOT ${stillShared(db, row)}
    OR ${callsTurnedOff(sql`${row}.installation_id`, sql`${row}.channel_id`)}
    AS detached, ${toldPlaceOf(name)} AS told`;
};

/**
 * The last word on outbox row `row` as its send begins: `stillShared`, and
 * for a session told of other channels, a channel known to be read by members
 * alone; and nothing of a look-around run kept from the channel. Slack was asked
 * just before; who came in since is caught here.
 */
export const maySendNow = (db: Database, name: OutboxRowName) => {
  const row = sql.raw(name);
  return sql`(${stillShared(db, row)} AND ${codeChannelMayTake(row)}
  AND NOT ${lookAroundRowKept(row)}
  AND (${toDm(row)} OR NOT EXISTS (
    SELECT 1 ${fromToldSession(name)}
      AND NOT ${channelReadByMembersNow(sql`${row}.installation_id`, sql`${row}.channel_id`)})))`;
};

/**
 * Detaches for good the channel threads of narrowed sessions, among the links
 * `only` picks: the session goes on on the web alone, a wider share later
 * brings no thread back, and the thread is free for a new session. A thread
 * whose work had not ended is told once that it ended here. The agent's emoji
 * come off the messages that asked for the work, ended or not.
 */
const detach = (tx: Database, only: SQL, busy: "wait" | "skip") =>
  detachThreads(tx, sql`${linkDetached()} AND ${only}`, busy, true);

/**
 * Detaches every thread the agent's sessions have in a channel, as another
 * organization comes to share it: what a session read before is not for its
 * people, so it goes on in Werft alone. `enqueueSharedChannelNotices` tells
 * who asked, and nothing is said in the thread.
 */
export const detachChannelThreads = (
  tx: Database,
  channel: { agentId: string; channelId: string },
): Promise<number> =>
  detachThreads(
    tx,
    sql`l.agent_id = ${channel.agentId}::uuid
      AND l.channel_id = ${channel.channelId}
      AND (l.closed_at IS NULL
        OR l.closed_at > now() - ${AFTER_TURN_CLOSED_LINK_GRACE})`,
    "wait",
    false,
  );

/** `told`: a thread whose work had not ended is told so. */
async function detachThreads(
  tx: Database,
  which: SQL,
  busy: "wait" | "skip",
  told: boolean,
): Promise<number> {
  const links = rowsOf<{ id: string; session_id: string; open: boolean }>(
    await tx.execute(sql`
      SELECT l.id, l.session_id, l.closed_at IS NULL AS open
      FROM session_links l
      WHERE l.revoked_at IS NULL AND ${which}
      ORDER BY l.id
      FOR NO KEY UPDATE OF l ${sql.raw(busy === "skip" ? "SKIP LOCKED" : "")}`),
  );
  if (links.length === 0) return 0;
  const ids = links.map((link) => link.id);
  await tx
    .update(sessionLinks)
    .set({
      revokedAt: sql`now()`,
      closedAt: sql`coalesce(${sessionLinks.closedAt}, now())`,
      closedReason: sql`coalesce(${sessionLinks.closedReason}, 'abandoned')`,
      reportMode: reportModeOf(sql.raw('"session_links"')),
    })
    .where(inArray(sessionLinks.id, ids));
  await reopenSlackRequestMarks(tx, ids);
  for (const link of links) {
    if (!link.open) continue;
    if ((await sessionAdmission(tx, link.session_id)) === "closed") continue;
    await endDetached(tx, link.id, told);
  }
  return links.length;
}

// Under no session and no link: a detached link's own rows never go.
async function endDetached(
  tx: Database,
  linkId: string,
  told: boolean,
): Promise<void> {
  const [link] = await tx
    .select({
      workspaceId: sessionLinks.workspaceId,
      agentId: sessionLinks.agentId,
      slackAppId: slackApps.id,
      installationId: sessionLinks.installationId,
      channelId: sessionLinks.channelId,
      threadTs: sessionLinks.threadId,
      locale: sessionNoticeLocale(
        expression(sql`"session_links"."session_id"`),
        sql`${sessionLinks.createdBy}`,
      ),
    })
    .from(sessionLinks)
    .innerJoin(
      slackInstallations,
      eq(slackInstallations.id, sessionLinks.installationId),
    )
    .innerJoin(slackApps, eq(slackApps.appId, slackInstallations.appId))
    .where(eq(sessionLinks.id, linkId));
  if (link === undefined) return;
  const { locale: preferred, ...place } = link;
  const locale = preferred ?? DEFAULT_USER_LOCALE;
  const line = {
    ...place,
    slackUserId: null,
    sessionId: null,
    sessionLinkId: null,
  };
  if (told) {
    const said = slackNoticeSaid(locale, { message: "threadEndedHere" });
    await tx.insert(slackOutbox).values({
      ...line,
      id: randomUUID(),
      // A `notice` is for one person; this line is for the thread.
      ...surfaceOutboxSaid({
        kind: "failure_notice",
        body: { ...said, locale },
      }),
      dedupeKey: `${DETACHED_KEY_PREFIX}${linkId}`,
    });
  }
  const progressKey = `progress:${linkId}`;
  const [posted] = await tx
    .select({ id: slackOutbox.id })
    .from(slackOutbox)
    .where(
      and(
        eq(slackOutbox.installationId, place.installationId),
        eq(slackOutbox.progressKey, progressKey),
        inArray(slackOutbox.status, ["sent", "sending"]),
      ),
    )
    .limit(1);
  if (posted === undefined) return;
  const closed = slackWerftWord(locale, "closed");
  await tx.insert(slackOutbox).values({
    ...line,
    id: randomUUID(),
    // As the message of any session closed with nobody asking ends: the same
    // line and no button, keyed as one, so it only ever edits the post. None of
    // the session's words: under no session, the row outlives its purge, and
    // this is the post's last edit, whatever they were made from.
    ...surfaceOutboxSaid({
      kind: "progress",
      body: {
        text: closed,
        locale,
        foot: { text: `${closed} · ${slackClock(Date.now() / 1000)}` },
        progress: { stage: "ended", note: null },
      },
    }),
    dedupeKey: `${progressKey}:0:closed:0:abandoned`,
    progressKey,
  });
}

/**
 * `storeOn`'s share store, whose change of a session's share detaches the
 * session's channel threads with it: both commit or neither does.
 */
export function detachingShareStore(
  db: Database,
  storeOn: (db: Database) => SessionShareStore,
): SessionShareStore {
  return {
    ...storeOn(db),
    set: (input) =>
      db.transaction(async (tx) => {
        const result = await storeOn(tx).set(input);
        if (result.outcome !== "changed") return result;
        await hastenLinesOfSession(tx, result.share.sessionId);
        const only = sql`l.session_id = ${result.share.sessionId}::uuid`;
        if ((await detach(tx, only, "wait")) > 0) {
          await wakeSlack(tx, "outbox");
        }
        return result;
      }),
  };
}

/**
 * Detaches the threads of narrowed sessions that are still open, such as one
 * that was still learning its session as the share changed. A link closed for
 * longer takes nothing more and is left.
 */
export const detachLinks = (db: Database): Promise<number> =>
  db.transaction((tx) =>
    detach(
      tx,
      sql`(l.closed_at IS NULL
        OR l.closed_at > now() - ${AFTER_TURN_CLOSED_LINK_GRACE})`,
      "skip",
    ),
  );
