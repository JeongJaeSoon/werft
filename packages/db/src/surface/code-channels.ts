import { randomUUID } from "node:crypto";
import {
  type CodeChannelAskRefusal,
  codeChannelId,
  DEFAULT_SURFACE_CEILING,
  formatSurfaceRef,
  SLACK_CHANNEL_THREAD_TS,
  SLACK_FEATURES,
  slackClock,
  slackMessageUrl,
  slackWerftWord,
  TURN_EMERGENCY_STOPPED_REASON,
  type UserLocale,
  withStoredNeutralFields,
} from "@werft-ai/contracts";
import {
  type CodeChannelApp,
  type CodeChannelAudience,
  type CodeChannelPullRequest,
  type CodeChannelStore,
  type CodeChannelToEnd,
  type CodeChannelToOpen,
  type CodeChannelToShut,
  type CodeChannelToTell,
  codeChannelKeys,
  type StoredSourceSet,
  surfaceOutboxSaid,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  createPostgresConversationStore,
  servedTitle,
} from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import {
  answersSaid,
  fromSessions,
  fromToldSession,
  fromTurns,
  insertSystemReceipt,
  joinLatestPullRequest,
  joinSession,
  leftReason,
  linkedSessionNarrowed,
  sessionAdmission,
  sessionAlias,
  sessionHiddenByAdmin,
  sessionHidingOf,
  turnCompleted,
  turnOnlyMoved,
} from "../sessions/index.ts";
import { wakeSlack } from "../slack-wake.ts";
import { rowsOf } from "../statement-rows.ts";
import { lockChannelKind } from "./channel-scope.ts";
import {
  allInOriginNow,
  codeChannelAudienceOf,
  originAudienceOfLink,
} from "./code-channel-audience.ts";
import { linkInCodeChannel } from "./code-channel-links.ts";
import { linkDetached } from "./detached-threads.ts";
import { stopHoldsWork } from "./emergency-stop-hold.ts";
import { reportModeOf } from "./link-posting.ts";
import { slackAppCanSql } from "./slack-app-features.ts";

const cc = sql.raw("cc");

/** Why the work of closed link `l`, of session `s`, ended. */
const endReason = () => sql`CASE WHEN l.closed_reason <> 'abandoned'
  THEN l.closed_reason ELSE ${leftReason(sessionAlias("s"))} END`;

// What every step reads of a row, with where its thread is. An install Slack
// revoked is asked nothing more.
const place = sql`cc.id, cc.workspace_id AS "workspaceId",
  cc.agent_id AS "agentId", sa.id AS "slackAppId",
  cc.installation_id AS "installationId", si.team_id AS "teamId",
  cc.session_id AS "sessionId", cc.origin_channel_id AS "originChannelId",
  cc.origin_thread_ts AS "originThreadTs",
  cc.requested_slack_user_id AS "requestedSlackUserId", cc.locale`;
const installedOf = (row: "cc" | "l") => sql`
  JOIN slack_installations si ON si.id = ${sql.raw(row)}.installation_id
    AND si.status <> 'revoked'
  JOIN slack_apps sa ON sa.app_id = si.app_id`;
const installed = installedOf("cc");

const installationOf = (app: CodeChannelApp) => sql`(
  SELECT id FROM slack_installations
  WHERE app_id = ${app.appId} AND team_id = ${app.teamId}
    AND status <> 'revoked') i`;

const secondsOf = (ms: number) =>
  sql`make_interval(secs => ${Math.max(0, ms) / 1000})`;

/** How long the origin thread is told of an end that does not get there. */
const END_TELL_MS = 24 * 60 * 60_000;

// While an owner hid the work nothing is done with its channel, which stays as
// it is: restored, the work goes on there.
const shown = sql`NOT ${sessionHiddenByAdmin(sql`cc.session_id`)}`;
// Nor while an emergency stop holds the work (markCodeChannelsTold).
const goesOn = () => sql`(${shown} AND NOT ${stopHoldsWork(cc)})`;

/** Whether the conversation the work was of is deleted for good. */
const conversationDeleted = sql`EXISTS (SELECT 1 FROM hidden_sessions hs
  JOIN hidden_conversations hc ON hc.id = hs.hidden_id
  WHERE hs.session_id = cc.session_id AND hc.state = 'deleted')`;

/** Holds `limit` due rows that `which` says from other passes for `leaseMs`. */
const claimed = async (
  db: Database,
  which: SQL,
  limit: number,
  leaseMs: number,
): Promise<string[]> =>
  rowsOf<{ id: string }>(
    await db.execute(sql`
      UPDATE code_channels SET attempts = attempts + 1,
        next_attempt_at = now() + ${secondsOf(leaseMs)}
      WHERE id IN (
        SELECT cc.id FROM code_channels cc
        WHERE ${which} AND cc.next_attempt_at <= now()
        ORDER BY cc.next_attempt_at LIMIT ${limit} FOR UPDATE SKIP LOCKED)
      RETURNING id`),
  ).map((row) => row.id);

/**
 * Leaves the code channels of a conversation just deleted to the Slack pass,
 * which archives them (`toShut`): Slack is not asked as the deletion runs, so
 * nothing it answers holds that back. An ask that has no channel yet is over.
 */
export async function shutDeletedCodeChannels(
  tx: Database,
  hiddenId: string,
): Promise<void> {
  const left = rowsOf(
    await tx.execute(sql`
      UPDATE code_channels cc SET
        state = CASE WHEN cc.channel_id IS NULL THEN 'refused'
          WHEN cc.state = 'open' THEN 'ended' ELSE cc.state END,
        refusal = CASE WHEN cc.channel_id IS NULL THEN 'ended' END,
        ended_at = CASE WHEN cc.state = 'asked' THEN NULL
          ELSE coalesce(cc.ended_at, now()) END,
        attempts = 0, next_attempt_at = now(),
        told_at = coalesce(cc.told_at, now())
      WHERE cc.state IN ('asked', 'open', 'ended') AND cc.session_id IN (
        SELECT session_id FROM hidden_sessions
        WHERE hidden_id = ${hiddenId}::uuid)
      RETURNING cc.id`),
  );
  if (left.length > 0) await wakeSlack(tx, "outbox");
}

const idsIn = (ids: readonly string[]) =>
  sql`cc.id IN (${sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  )})`;

function pullRequestAt(url: string) {
  const [, repository = "", number = "0"] =
    /^https:\/\/[^/]+\/([^/]+\/[^/]+)\/pull\/(\d+)$/.exec(url) ?? [];
  return { url, repository, number: Number(number) };
}

/** The link the work goes on under, else as the one before it was. */
type NextLink = {
  id: string;
  /** The link the work leaves. */
  from: string;
  bindingId: string;
  channelId: string;
  threadTs: string;
  /** Set for a code channel, which always keeps a progress message. */
  progress: boolean;
};

/**
 * Closes the link `from` and opens the work's next one, in the caller's
 * transaction. What was told under the old link is not told again under the
 * new: its mark starts past every turn the old one answered. False when the
 * old link is no longer the work's.
 */
async function relink(tx: Database, next: NextLink): Promise<boolean> {
  const [closed] = rowsOf<{ id: string }>(
    await tx.execute(sql`
      UPDATE session_links SET closed_at = now(), closed_reason = 'abandoned',
        report_mode = ${reportModeOf(sql.raw('"session_links"'))}
      WHERE id = ${next.from}::uuid AND closed_at IS NULL AND revoked_at IS NULL
      RETURNING id`),
  );
  if (closed === undefined) return false;
  await tx.execute(sql`
    INSERT INTO session_links (id, workspace_id, owner_id, session_id, surface,
      installation_id, surface_binding_id, surface_ref, channel_id, thread_id,
      opened_by_ts, agent_id, release_id, role, report_mode,
      mirror_instructions, post_prompts, muted, answered_through,
      after_turn_since, created_by, created_at)
    SELECT ${next.id}::uuid, l.workspace_id, l.owner_id, l.session_id, l.surface,
      l.installation_id, ${next.bindingId}::uuid,
      ${formatSurfaceRef(next.channelId, next.threadTs)}, ${next.channelId},
      ${next.threadTs}, l.opened_by_ts, l.agent_id, l.release_id, l.role,
      ${next.progress ? sql`'progress'` : sql`NULL`},
      l.mirror_instructions, l.post_prompts,
      ${next.progress ? sql`false` : sql`l.muted`},
      greatest(l.answered_through, coalesce((
        SELECT max(split_part(o.dedupe_key, ':', 3)::int) FROM slack_outbox o
        WHERE o.session_link_id = l.id AND o.kind IN ('reply', 'failure_notice')
          AND o.dedupe_key ~ '^(reply|failure):[0-9a-f-]{36}:[0-9]{1,9}$'), 0)),
      now(), l.created_by, l.created_at
    FROM session_links l WHERE l.id = ${next.from}::uuid`);
  return true;
}

/** What the key of a progress message's last edit ends in. */
const PROGRESS_ENDED = ":0:closed:0:abandoned";

/**
 * The last edit of the progress message of link `linkId`, when one is up: what
 * became of it and where, no button, and none of the session's words.
 */
async function endProgressPost(
  tx: Database,
  linkId: string,
  channelId: string,
  locale: UserLocale,
): Promise<void> {
  const said = slackWerftWord(locale, "moved");
  const key = `progress:${linkId}`;
  const { kind, body } = surfaceOutboxSaid({
    kind: "progress",
    body: {
      text: said,
      locale,
      foot: {
        text: `${said} · ${slackClock(Date.now() / 1000)}`,
        link: {
          url: slackMessageUrl(channelId, SLACK_CHANNEL_THREAD_TS),
          label: slackWerftWord(locale, "openChannel"),
        },
      },
      progress: { stage: "ended", note: null },
    },
  });
  await tx.execute(sql`
    INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
      installation_id, kind, channel_id, thread_ts, body, dedupe_key, progress_key)
    SELECT ${randomUUID()}::uuid, p.workspace_id, p.agent_id, p.slack_app_id,
      p.installation_id, ${kind}, p.channel_id, p.thread_ts,
      ${JSON.stringify(body)}::jsonb, ${`${key}${PROGRESS_ENDED}`}, ${key}
    FROM slack_outbox p
    WHERE p.progress_key = ${key} AND p.status IN ('sent', 'sending')
    ORDER BY p.seq DESC LIMIT 1
    ON CONFLICT (dedupe_key) DO NOTHING`);
}

export function createPostgresCodeChannelStore(db: Database): CodeChannelStore {
  const setState = (id: string, change: SQL, only: SQL) =>
    db.execute(
      sql`UPDATE code_channels SET ${change} WHERE id = ${id}::uuid AND ${only}`,
    );

  return {
    ask(input) {
      return db.transaction(async (tx) => {
        const refused = (reason: CodeChannelAskRefusal) => ({
          outcome: "refused" as const,
          reason,
        });
        const [link] = rowsOf<{
          id: string;
          workspaceId: string;
          agentId: string;
          installationId: string;
          channelId: string;
          threadTs: string;
          narrowed: boolean;
          can: boolean;
          shared: boolean;
          kind: string | null;
          nested: boolean;
          active: string | null;
          activeChannel: string | null;
        }>(
          await tx.execute(sql`
            SELECT l.id, l.workspace_id AS "workspaceId",
              l.agent_id AS "agentId", l.installation_id AS "installationId",
              l.channel_id AS "channelId", l.thread_id AS "threadTs",
              ${linkedSessionNarrowed} AS narrowed,
              ${linkInCodeChannel} AS nested,
              ${slackAppCanSql(sql`sa.bot_scopes`, SLACK_FEATURES.code_channels)} AS can,
              b.external_shared AS shared, b.surface_kind AS kind,
              cc.state AS active, cc.channel_id AS "activeChannel"
            FROM session_links l
            JOIN surface_bindings b ON b.id = l.surface_binding_id
            ${installedOf("l")}
            LEFT JOIN code_channels cc ON cc.session_id = l.session_id
              AND cc.state IN ('asked', 'open')
            WHERE l.session_id = ${input.sessionId}::uuid
              AND l.closed_at IS NULL AND l.revoked_at IS NULL
            FOR UPDATE OF l`),
        );
        if (
          (await sessionAdmission(tx, input.sessionId)) === "closed" ||
          (await sessionHidingOf(tx, input.sessionId)) !== null
        ) {
          return refused("ended");
        }
        if (link === undefined) return refused("no_thread");
        if (link.active === "asked") return { outcome: "opening" };
        if (link.active === "open" && link.activeChannel !== null) {
          return { outcome: "there", channelId: link.activeChannel };
        }
        if (link.nested) return { outcome: "nested" };
        if (link.channelId.startsWith("D")) return refused("direct");
        if (link.narrowed) return refused("private_session");
        if (link.shared) return refused("shared");
        if (!link.can) return refused("not_approved");
        const id = randomUUID();
        await tx.execute(sql`
          INSERT INTO code_channels (id, workspace_id, agent_id, session_id,
            installation_id, origin_link_id, origin_channel_id,
            origin_thread_ts, origin_private, requested_by,
            requested_slack_user_id, locale)
          VALUES (${id}::uuid, ${link.workspaceId}::uuid, ${link.agentId}::uuid,
            ${input.sessionId}::uuid, ${link.installationId}::uuid,
            ${link.id}::uuid, ${link.channelId}, ${link.threadTs},
            ${link.kind !== "public_channel"}, ${input.requestedBy}::uuid,
            ${input.slackUserId}, ${input.locale})`);
        await wakeSlack(tx, "outbox");
        return { outcome: "asked", id: codeChannelId(id) };
      });
    },

    async toOpen(limit, leaseMs) {
      const ids = await claimed(
        db,
        sql`cc.state = 'asked' AND ${goesOn()}`,
        limit,
        leaseMs,
      );
      if (ids.length === 0) return [];
      return rowsOf<CodeChannelToOpen>(
        await db.execute(sql`
          SELECT ${place}, cc.channel_id AS "channelId", cc.attempts,
            (SELECT ${servedTitle("s", "posted")} ${fromSessions("s")}
             WHERE s.id = cc.session_id) AS title
          FROM code_channels cc ${installed} WHERE ${idsIn(ids)}`),
      );
    },

    async opened(id, channelId) {
      await setState(
        id,
        sql`channel_id = ${channelId}`,
        sql`state = 'asked' AND channel_id IS NULL`,
      );
    },

    move(id, { originPrivate, isPrivate }) {
      return db.transaction(async (tx) => {
        const [row] = rowsOf<{
          sessionId: string;
          installationId: string;
          workspaceId: string;
          agentId: string;
          teamId: string;
          channelId: string;
          originLinkId: string;
          locale: UserLocale;
        }>(
          await tx.execute(sql`
            SELECT ${place}, cc.channel_id AS "channelId",
              cc.origin_link_id AS "originLinkId"
            FROM code_channels cc ${installed}
            WHERE cc.id = ${id}::uuid AND cc.state = 'asked'
              AND cc.channel_id IS NOT NULL
            FOR UPDATE OF cc`),
        );
        if (row === undefined) return "gone";
        if ((await sessionHidingOf(tx, row.sessionId)) !== null) {
          return "hidden";
        }
        await lockChannelKind(tx, row.installationId, row.channelId);
        // The link as an ask, a detach and a close take it; the work may have
        // left its thread, or ended, while Slack was asked.
        const [link] = rowsOf<{ bindingId: string }>(
          await tx.execute(sql`
            SELECT l.surface_binding_id AS "bindingId" FROM session_links l
            WHERE l.id = ${row.originLinkId}::uuid AND l.closed_at IS NULL
              AND NOT ${linkDetached()}
            FOR UPDATE OF l`),
        );
        if (
          link === undefined ||
          (await sessionAdmission(tx, row.sessionId)) === "closed"
        ) {
          return "gone";
        }
        const conversation = await createPostgresConversationStore(
          tx,
        ).findOrCreateConversation({
          kind: "channel",
          workspaceId: row.workspaceId,
          agentId: row.agentId,
          teamId: row.teamId,
          channelId: row.channelId,
        });
        const { disclosure } = DEFAULT_SURFACE_CEILING;
        // Approved as the channel the work came from is: whoever may read the
        // code channel is held to the origin's members besides. A join event
        // that came first left it waiting for an approval nobody has to give.
        const [binding] = rowsOf<{ id: string }>(
          await tx.execute(sql`
            INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
              installation_id, external_surface_id, surface_kind, mode, status,
              ceiling_actions, ceiling_disclosure, agent_account, membership,
              approved_at, approved_lifecycle_us, external_shared,
              external_shared_at)
            SELECT ${randomUUID()}::uuid, ob.workspace_id, ob.agent_id, 'slack',
              ob.installation_id, ${row.channelId},
              ${isPrivate ? "private_channel" : "public_channel"},
              ob.mode, 'ready', ob.ceiling_actions, ${disclosure},
              ob.agent_account, 'joined', now(),
              (extract(epoch FROM now()) * 1000000)::bigint, false, now()
            FROM surface_bindings ob WHERE ob.id = ${link.bindingId}::uuid
            ON CONFLICT (installation_id, external_surface_id)
              WHERE revoked_at IS NULL
              DO UPDATE SET status = 'ready', membership = 'joined',
                surface_kind = excluded.surface_kind, mode = excluded.mode,
                approved_at = excluded.approved_at,
                approved_lifecycle_us = excluded.approved_lifecycle_us,
                external_shared = false,
                external_shared_at = excluded.external_shared_at,
                revision = surface_bindings.revision + 1, updated_at = now()
            RETURNING id`),
        );
        if (binding === undefined) throw new Error("a code channel's binding");
        const linkId = randomUUID();
        const moved = await relink(tx, {
          id: linkId,
          from: row.originLinkId,
          bindingId: binding.id,
          channelId: row.channelId,
          threadTs: SLACK_CHANNEL_THREAD_TS,
          progress: true,
        });
        if (!moved) return "gone";
        await tx.execute(sql`
          UPDATE code_channels SET state = 'open', opened_at = now(),
            origin_private = origin_private OR ${originPrivate},
            conversation_id = ${conversation.id}::uuid, link_id = ${linkId}::uuid,
            attempts = 0
          WHERE id = ${id}::uuid`);
        await endProgressPost(tx, row.originLinkId, row.channelId, row.locale);
        return "moved";
      });
    },

    async refuse(id, reason) {
      await setState(
        id,
        sql`state = 'refused', refusal = ${reason},
          archived_at = CASE WHEN channel_id IS NOT NULL THEN now() END`,
        sql`state = 'asked'`,
      );
    },

    async retry(id, delayMs) {
      await setState(
        id,
        sql`next_attempt_at = now() + ${secondsOf(delayMs)}`,
        sql`state IN ('asked', 'open', 'ended')`,
      );
    },

    async toTell(limit) {
      const rows = rowsOf<
        Omit<CodeChannelToTell, "openedAt"> & { openedAt: string | null }
      >(
        await db.execute(sql`
          SELECT ${place}, cc.state, cc.refusal AS reason,
            cc.channel_id AS "channelId", cc.opened_at AS "openedAt",
            EXISTS (SELECT 1 FROM slack_outbox p WHERE p.dedupe_key =
              'progress:' || cc.origin_link_id || ${PROGRESS_ENDED}
              AND p.status IN ('pending', 'sending', 'sent')) AS "onProgress",
            CASE WHEN cc.state = 'returned' THEN (
              SELECT l.id FROM session_links l
              WHERE l.session_id = cc.session_id AND l.closed_at IS NULL
              LIMIT 1) ELSE cc.link_id END AS "linkId"
          FROM code_channels cc ${installed}
          WHERE cc.told_at IS NULL AND cc.state IN ('open', 'refused', 'returned')
            AND ${goesOn()}
          ORDER BY cc.created_at LIMIT ${limit}`),
      );
      return rows.map(
        (row) =>
          ({
            ...row,
            ...(row.openedAt === null
              ? {}
              : { openedAt: new Date(row.openedAt) }),
          }) as CodeChannelToTell,
      );
    },

    async told(id) {
      await setState(id, sql`told_at = now()`, sql`told_at IS NULL`);
    },

    returnToThread(app, channelId, heardAt) {
      return db.transaction(async (tx) => {
        const [row] = rowsOf<{
          id: string;
          sessionId: string;
          linkId: string;
          originLinkId: string;
          originChannelId: string;
          originThreadTs: string;
          state: "open" | "returned";
        }>(
          await tx.execute(sql`
            SELECT ${place}, cc.link_id AS "linkId",
              cc.origin_link_id AS "originLinkId", cc.state
            FROM code_channels cc ${installed}
            WHERE si.app_id = ${app.appId} AND si.team_id = ${app.teamId}
              AND cc.channel_id = ${channelId} AND (cc.state = 'open' OR (
                cc.state = 'returned'
                AND cc.archived_at >= ${heardAt?.toISOString() ?? null}::timestamptz))
            FOR UPDATE OF cc`),
        );
        if (row === undefined) return null;
        const answer = {
          id: codeChannelId(row.id),
          sessionId: row.sessionId,
        };
        if (row.state === "returned") return answer;
        const [origin] = rowsOf<{ bindingId: string }>(
          await tx.execute(sql`
            SELECT surface_binding_id AS "bindingId" FROM session_links
            WHERE id = ${row.originLinkId}::uuid`),
        );
        if (origin === undefined) return null;
        const back = await relink(tx, {
          id: randomUUID(),
          from: row.linkId,
          bindingId: origin.bindingId,
          channelId: row.originChannelId,
          threadTs: row.originThreadTs,
          progress: false,
        });
        // The work closed first: its end is told as any other's.
        if (!back) return null;
        await tx.execute(sql`
          UPDATE code_channels SET state = 'returned', told_at = NULL,
            archived_at = now()
          WHERE id = ${row.id}::uuid`);
        return answer;
      });
    },

    async markEnded() {
      return rowsOf(
        await db.execute(sql`
          UPDATE code_channels cc SET state = 'ended', ended_at = now(),
            attempts = 0, next_attempt_at = now(),
            told_at = coalesce(cc.told_at, now())
          FROM session_links l
          WHERE l.id = cc.link_id AND cc.state = 'open'
            AND l.closed_at IS NOT NULL AND ${shown}
          RETURNING cc.id`),
      ).length;
    },

    async toShut(limit, leaseMs) {
      const ids = await claimed(
        db,
        sql`cc.state IN ('asked', 'ended') AND ${conversationDeleted}`,
        limit,
        leaseMs,
      );
      if (ids.length === 0) return [];
      return rowsOf<CodeChannelToShut>(
        await db.execute(sql`
          SELECT cc.id, cc.workspace_id AS "workspaceId", sa.id AS "slackAppId",
            cc.channel_id AS "channelId", cc.attempts
          FROM code_channels cc
          JOIN slack_installations si ON si.id = cc.installation_id
          JOIN slack_apps sa ON sa.app_id = si.app_id
          WHERE ${idsIn(ids)}`),
      );
    },

    shut(id, failed) {
      return db.transaction(async (tx) => {
        const [row] = rowsOf<{ workspaceId: string; sessionId: string }>(
          await tx.execute(sql`
            UPDATE code_channels SET
              state = CASE WHEN state = 'asked' THEN 'refused' ELSE 'archived' END,
              refusal = CASE WHEN state = 'asked' THEN 'ended' END,
              archived_at = ${failed === undefined ? sql`now()` : sql`NULL`}
            WHERE id = ${id}::uuid AND state IN ('asked', 'ended')
            RETURNING workspace_id AS "workspaceId", session_id AS "sessionId"`),
        );
        if (row === undefined || failed === undefined) return;
        await insertSystemReceipt(tx, {
          id: randomUUID(),
          requestId: null,
          ownerId: row.workspaceId,
          operation: "archive_deleted_code_channel",
          targetRef: {
            session_id: row.sessionId,
            turn_id: null,
            request_id: null,
          },
          status: "failed",
          result: { code_channel_id: id, reason: failed },
        });
      });
    },

    async toEnd(limit, leaseMs) {
      const ids = await claimed(
        db,
        sql`cc.state = 'ended' AND ${goesOn()}`,
        limit,
        leaseMs,
      );
      if (ids.length === 0) return [];
      return rowsOf<CodeChannelToEnd>(
        await db.execute(sql`
          SELECT ${place}, cc.channel_id AS "channelId",
            cc.link_id AS "linkId", ${endReason()} AS reason, cc.attempts
          FROM code_channels cc ${installed}
          JOIN session_links l ON l.id = cc.link_id
          ${joinSession("s", "l.session_id")}
          WHERE ${idsIn(ids)}`),
      );
    },

    async endTold(id) {
      const key = codeChannelKeys.end(id, 0).slice(0, -1);
      const [row] = rowsOf<{
        over: boolean;
        status: "told" | "waiting" | null;
      }>(
        await db.execute(sql`
          SELECT ${linkDetached()}
              OR cc.ended_at < now() - ${secondsOf(END_TELL_MS)} AS over, (
            SELECT CASE
              WHEN bool_or(o.status = 'sent') THEN 'told'
              -- An emergency stop met the end: nothing more is said of it.
              WHEN bool_or(o.error_code = ${TURN_EMERGENCY_STOPPED_REASON}
                AND o.status = 'failed') THEN 'told'
              WHEN bool_or(o.status IN ('pending', 'sending')) THEN 'waiting'
              -- Slack may hold it. Of a reply the thread is told that instead;
              -- of any other line, and of that notice, nothing more is said.
              WHEN bool_or(o.status = 'uncertain' AND o.kind = 'reply'
                AND o.session_id IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM slack_outbox n
                  WHERE n.dedupe_key = 'uncertain:' || o.id)) THEN 'waiting'
              WHEN bool_or(o.status = 'uncertain') THEN 'told' END
            FROM slack_outbox o
            WHERE starts_with(o.dedupe_key, ${key})
              OR o.dedupe_key IN (SELECT 'uncertain:' || u.id FROM slack_outbox u
                WHERE starts_with(u.dedupe_key, ${key}))
          ) AS status
          FROM code_channels cc JOIN session_links l ON l.id = cc.link_id
          WHERE cc.id = ${id}::uuid`),
      );
      return row === undefined || row.over ? "told" : (row.status ?? "none");
    },

    async queueResult(id) {
      const key = codeChannelKeys.end(id, 0).slice(0, -1);
      const rows = rowsOf(
        await db.execute(sql`
          INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
            installation_id, kind, channel_id, thread_ts, session_id,
            session_link_id, body, dedupe_key, sources, sources_turn)
          SELECT ${randomUUID()}::uuid, o.workspace_id, o.agent_id,
            o.slack_app_id, o.installation_id, 'reply', cc.origin_channel_id,
            cc.origin_thread_ts, o.session_id, o.session_link_id, o.body,
            ${key} || (SELECT count(*) FROM slack_outbox e
              WHERE starts_with(e.dedupe_key, ${key})), o.sources, o.sources_turn
          FROM code_channels cc
          JOIN slack_outbox o ON o.session_link_id = cc.link_id
            AND o.kind = 'reply' AND NOT starts_with(o.dedupe_key, ${key})
            AND o.status <> 'voided_by_delete' AND o.body ->> 'text' <> ''
            AND NOT ${turnOnlyMoved(sql`o.session_id`, sql`o.sources_turn`)}
          WHERE cc.id = ${id}::uuid AND cc.state = 'ended'
            -- An answer the thread was given already is not given again, nor one
            -- an emergency stop ended, or an older one in its place.
            AND NOT EXISTS (SELECT 1 FROM slack_outbox g
              WHERE g.session_link_id = cc.link_id AND g.kind = 'reply'
                AND ((g.channel_id = cc.origin_channel_id AND g.status = 'sent')
                  OR (g.status = 'failed'
                    AND g.error_code = ${TURN_EMERGENCY_STOPPED_REASON}))
                AND g.seq >= o.seq AND NOT starts_with(g.dedupe_key, ${key}))
          ORDER BY o.seq DESC LIMIT 1
          ON CONFLICT (dedupe_key) DO NOTHING
          RETURNING id`),
      );
      return rows.length > 0;
    },

    async unsaidOfEnd(id) {
      const key = codeChannelKeys.end(id, 0).slice(0, -1);
      const [turn] = rowsOf<{
        rowId: number | string;
        turnId: number;
        sources: StoredSourceSet | null;
      }>(
        await db.execute(sql`
          SELECT last.id AS "rowId", last.sequence AS "turnId", last.sources
          FROM code_channels cc
          JOIN session_links ol ON ol.id = cc.origin_link_id AND NOT ol.muted
          CROSS JOIN LATERAL (
            SELECT t.id, t.sequence, t.sources, t.created_at ${fromTurns("t")}
            WHERE t.session_id = cc.session_id AND ${turnCompleted("t")}
              AND NOT ${turnOnlyMoved(sql`t.session_id`, sql`t.sequence`)}
            ORDER BY t.sequence DESC LIMIT 1) last
          WHERE cc.id = ${id}::uuid AND cc.state = 'ended'
            AND last.created_at >= ol.created_at
            AND last.created_at < cc.opened_at
            -- Any row of it, one that failed or was ended included.
            AND NOT EXISTS (SELECT 1 FROM slack_outbox o
              WHERE o.session_link_id IN (cc.origin_link_id, cc.link_id)
                AND o.kind = 'reply' AND o.sources_turn = last.sequence
                AND NOT starts_with(o.dedupe_key, ${key}))`),
      );
      const [pull] = rowsOf<{ url: string }>(
        await db.execute(sql`
          SELECT pr.url FROM code_channels cc
          ${joinLatestPullRequest("cc.session_id")}
          WHERE cc.id = ${id}::uuid`),
      );
      return {
        result:
          turn === undefined
            ? null
            : {
                turnId: turn.turnId,
                sources: turn.sources,
                events: (await answersSaid(db, [Number(turn.rowId)])).map(
                  ({ payload, neutral }) => ({
                    payload: withStoredNeutralFields(payload, neutral),
                  }),
                ),
              },
        pullRequest: pull === undefined ? null : pullRequestAt(pull.url),
      };
    },

    async archived(id) {
      await setState(
        id,
        sql`state = 'archived', archived_at = now()`,
        sql`state = 'ended'`,
      );
    },

    async channelOf(app, channelId) {
      const [row] = rowsOf<{
        openedAt: string | null;
        open: boolean;
        hidden: boolean;
        asked: boolean;
      }>(
        await db.execute(sql`
          SELECT coalesce(cc.opened_at, cc.archived_at) AS "openedAt",
            coalesce(cc.state = 'open', false) AS open,
            ${sessionHiddenByAdmin(sql`cc.session_id`)} AS hidden,
            (EXISTS (SELECT 1 FROM code_channels a
              WHERE a.installation_id = i.id AND a.state = 'asked'
                AND (a.channel_id IS NULL OR a.channel_id = ${channelId})
                AND a.created_at > now() - interval '10 minutes')
             AND NOT EXISTS (SELECT 1 FROM surface_bindings b
              WHERE b.installation_id = i.id
                AND b.external_surface_id = ${channelId}
                AND b.revoked_at IS NULL)) AS asked
          FROM ${installationOf(app)} LEFT JOIN code_channels cc
            ON cc.installation_id = i.id AND cc.channel_id = ${channelId}
            -- One made and then given up is Werft's too.
            AND cc.state NOT IN ('asked', 'returned')`),
      );
      if (row?.openedAt) {
        const { open, hidden } = row;
        return { openedAt: new Date(row.openedAt), open, hidden };
      }
      return row?.asked ? "opening" : null;
    },

    async isOpen(app, channelId) {
      return (
        rowsOf(
          await db.execute(sql`
            SELECT 1 FROM ${installationOf(app)}
            JOIN code_channels cc ON cc.installation_id = i.id
            WHERE cc.channel_id = ${channelId} AND cc.state = 'open'`),
        ).length > 0
      );
    },

    async movedLink(app, channelId, threadTs) {
      const [row] = rowsOf<{ id: string }>(
        await db.execute(sql`
          SELECT cc.link_id AS id FROM ${installationOf(app)}
          JOIN session_links ol ON ol.installation_id = i.id
            AND ol.surface_ref = ${formatSurfaceRef(channelId, threadTs)}
          JOIN code_channels cc ON cc.origin_link_id = ol.id
            AND cc.state = 'open' AND ${shown}
          LIMIT 1`),
      );
      return row?.id ?? null;
    },

    async allInOrigin(id) {
      const [row] = rowsOf<{ all: boolean }>(
        await db.execute(sql`
          SELECT ${allInOriginNow(cc)} AS all FROM code_channels cc
          WHERE cc.id = ${id}::uuid`),
      );
      return row?.all === true;
    },

    async audienceOfRow(rowId) {
      const [row] = rowsOf<{
        audience: CodeChannelAudience | null;
        lastWent: string | null;
      }>(
        await db.execute(sql`
          SELECT a.audience, CASE WHEN a.audience IS NOT NULL THEN (
            SELECT w.id FROM slack_outbox w
            WHERE w.session_id = o.session_id AND w.channel_id = o.channel_id
              AND w.thread_ts = o.thread_ts AND w.status = 'sent'
              AND w.kind NOT IN ('progress', 'reaction')
            ORDER BY w.seq DESC LIMIT 1) END AS "lastWent"
          FROM slack_outbox o CROSS JOIN LATERAL (
            SELECT ${codeChannelAudienceOf(sql.raw("o"))} AS audience) a
          WHERE o.id = ${rowId}::uuid`),
      );
      return row?.audience ? { ...row.audience, lastWent: row.lastWent } : null;
    },

    async audienceOfLink(linkId) {
      const [row] = rowsOf<{ audience: CodeChannelAudience }>(
        await db.execute(originAudienceOfLink(sql`${linkId}::uuid`)),
      );
      return row?.audience ?? null;
    },

    async pullRequestsToShow(limit) {
      const rows = rowsOf<
        Omit<CodeChannelPullRequest, "repository" | "number" | "shows">
      >(
        await db.execute(sql`
          SELECT ${place}, cc.channel_id AS "channelId", cc.link_id AS "linkId",
            pr.url, pr.state,
            (SELECT json_build_object('workspaceId', cc.workspace_id,
              'agentId', cc.agent_id, 'installationId', cc.installation_id,
              'channelId', cc.channel_id, 'channels', ts.told_channel_ids,
              'dm', false, 'personUserId', NULL)
              ${fromToldSession("cc")}) AS told
          FROM code_channels cc ${installed}
          ${joinLatestPullRequest("cc.session_id")}
          WHERE cc.state = 'open' AND cc.told_at IS NOT NULL AND ${goesOn()}
            AND cc.next_attempt_at <= now()
            AND cc.pull_request_shown IS DISTINCT FROM pr.url || ' ' || pr.state
          ORDER BY cc.created_at LIMIT ${limit}`),
      );
      return rows.map((row) => ({
        ...row,
        ...pullRequestAt(row.url),
        shows: `${row.url} ${row.state}`,
      }));
    },

    async pullRequestShown(id, shows) {
      await setState(id, sql`pull_request_shown = ${shows}`, sql`true`);
    },
  };
}
