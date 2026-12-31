import {
  DEFAULT_USER_LOCALE,
  routineNoticeText,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  type PersonRoutinePassDeps,
  ROUTINE_RUN_GRACE_MS,
  type RoutinePerson,
  type SurfaceOutboxStatus,
  type SurfaceOutboxWriter,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { dmTopicLinkedSince } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { noticeLocale } from "./notice-locale.ts";
import {
  agentAppInstallJoin,
  slackDmTurnedOff,
} from "./slack-input-mirrors.ts";

/** One line per run of a person's routine: the run's row keys it. */
export const personRoutineRunKey = (runId: string) =>
  `person-routine-run:${runId}`;

/**
 * Where a person's Slack DM with the assistant is, and the language of a line
 * there; no channel where none of it is known. Null for a person it has none
 * with now.
 */
export async function assistantsDm(
  db: Database,
  person: RoutinePerson,
  of: { conversationId: SQL; releaseId: SQL },
) {
  const [dm] = rowsOf<{
    slack_app_id: string;
    installation_id: string;
    slack_user_id: string;
    channel_id: string | null;
    locale: UserLocale | null;
  }>(
    await db.execute(sql`
      SELECT a.id AS slack_app_id, inst.id AS installation_id,
        la.external_user_id AS slack_user_id,
        (SELECT o.slack_channel_id FROM conversation_topics o
          WHERE o.conversation_id = ${of.conversationId}
            AND o.slack_team_id = la.external_tenant
            AND o.slack_channel_id IS NOT NULL
            AND ${dmTopicLinkedSince({
              topic: sql`o`,
              workspaceId: sql`la.workspace_id`,
              personUserId: sql`la.user_id`,
            })}
          ORDER BY o.created_at DESC, o.id LIMIT 1) AS channel_id,
        ${noticeLocale(
          of.releaseId,
          sql`(SELECT u.locale FROM users u WHERE u.id = la.user_id)`,
        )} AS locale
      FROM linked_accounts la
      ${agentAppInstallJoin({
        workspaceId: sql`la.workspace_id`,
        agentId: sql`${person.agentId}::uuid`,
        teamId: sql`la.external_tenant`,
      })}
      WHERE la.workspace_id = ${person.workspaceId}::uuid
        AND la.user_id = ${person.userId}::uuid
        AND la.provider = 'slack' AND la.status = 'active'
        AND NOT ${slackDmTurnedOff(sql`${person.agentId}::uuid`)}
      ORDER BY la.created_at, la.id
      LIMIT 1`),
  );
  return dm ?? null;
}

/**
 * The first line of a run of a person's routine, at the top of their Slack DM
 * with the assistant: the assistant's own post, naming the routine, with no
 * button. The run's work is told in its thread. Written to the outbox once,
 * then read for where Slack put it.
 */
export function createPostgresPersonRunLines(
  db: Database,
  outbox: Pick<SurfaceOutboxWriter, "enqueue">,
  deps: {
    /** The DM's channel; `later` when Slack did not answer. */
    openDm(dm: {
      workspaceId: string;
      slackAppId: string;
      slackUserId: string;
    }): Promise<{ channelId: string } | "refused" | "later">;
    now?: () => number;
  },
): PersonRoutinePassDeps["post"] {
  const now = deps.now ?? Date.now;
  return async ({ routine, run }, { conversationId, releaseId }) => {
    const dedupeKey = personRoutineRunKey(run.id);
    const [post] = rowsOf<{
      status: SurfaceOutboxStatus;
      slack_ts: string | null;
      channel_id: string;
      installation_id: string;
      team_id: string;
    }>(
      await db.execute(sql`
        SELECT o.status, o.slack_ts, o.channel_id, o.installation_id,
          i.team_id
        FROM slack_outbox o
        JOIN slack_installations i ON i.id = o.installation_id
        WHERE o.dedupe_key = ${dedupeKey}`),
    );
    if (post !== undefined) {
      if (post.status === "pending" || post.status === "sending") {
        return "pending";
      }
      return post.status === "sent" && post.slack_ts !== null
        ? {
            installationId: post.installation_id,
            teamId: post.team_id,
            channelId: post.channel_id,
            ts: post.slack_ts,
          }
        : "none";
    }
    const dm = await assistantsDm(db, routine, {
      conversationId: sql`${conversationId}::uuid`,
      releaseId: sql`${releaseId}`,
    });
    if (dm === null) return "none";
    let channelId = dm.channel_id;
    if (channelId === null) {
      const opened = await deps.openDm({
        workspaceId: routine.workspaceId,
        slackAppId: dm.slack_app_id,
        slackUserId: dm.slack_user_id,
      });
      if (opened === "refused") return "none";
      if (opened === "later") {
        // The run is not lost to a Slack that does not answer.
        return now() < run.scheduledAt + ROUTINE_RUN_GRACE_MS
          ? "pending"
          : "none";
      }
      channelId = opened.channelId;
    }
    const locale = dm.locale ?? DEFAULT_USER_LOCALE;
    await outbox.enqueue({
      workspaceId: routine.workspaceId,
      agentId: routine.agentId.toLowerCase(),
      appId: dm.slack_app_id,
      installationId: dm.installation_id,
      kind: "routine_notice",
      channelId,
      threadTs: "",
      surfaceUserId: null,
      sessionLinkId: null,
      sessionId: null,
      body: {
        from: "agent",
        look: "answer",
        in_talk: true,
        text: routineNoticeText(locale, {
          kind: "run_started",
          name: routine.name,
          createdBy: null,
        }),
        locale,
      },
      dedupeKey,
    });
    return "pending";
  };
}
