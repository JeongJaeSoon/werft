import { TURN_EMERGENCY_STOPPED_REASON } from "@werft-ai/contracts";
import { CODE_CHANNEL_END_PREFIX } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { joinLatestPullRequest } from "../sessions/index.ts";

/** A move the person asked for and Slack has not made is not made; no one is told. */
export async function refuseCodeChannelsAskedBy(
  tx: Database,
  person: { workspaceId: string; userId: string },
): Promise<void> {
  await tx.execute(sql`
    UPDATE code_channels SET state = 'refused', refusal = 'not_permitted',
      told_at = now()
    WHERE workspace_id = ${person.workspaceId}::uuid
      AND requested_by = ${person.userId}::uuid AND state = 'asked'`);
}

/**
 * Has the steps an emergency stop met, of the rows `which` says of `cc`, say
 * nothing in Slack, then or once it is over: a move asked for is not made, and
 * what became of one, its pull request and its end are told already.
 */
export async function markCodeChannelsTold(
  tx: Database,
  which: SQL,
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
      installation_id, kind, channel_id, thread_ts, session_link_id, body,
      dedupe_key, status, error_code)
    SELECT gen_random_uuid(), cc.workspace_id, cc.agent_id, a.id,
      cc.installation_id, 'failure_notice', cc.origin_channel_id,
      cc.origin_thread_ts, cc.link_id, '{"text":""}'::jsonb,
      ${CODE_CHANNEL_END_PREFIX} || cc.id || ':0', 'failed',
      ${TURN_EMERGENCY_STOPPED_REASON}
    FROM code_channels cc
    JOIN slack_installations i ON i.id = cc.installation_id
    JOIN slack_apps a ON a.app_id = i.app_id
    JOIN session_links l ON l.id = cc.link_id
    WHERE ${which} AND cc.state IN ('open', 'ended') AND l.closed_at IS NOT NULL
    ON CONFLICT (dedupe_key) DO NOTHING`);
  await tx.execute(sql`
    UPDATE code_channels cc SET told_at = coalesce(cc.told_at, now()),
      state = CASE cc.state WHEN 'asked' THEN 'refused' ELSE cc.state END,
      refusal = CASE cc.state WHEN 'asked' THEN 'ended' ELSE cc.refusal END,
      pull_request_shown = coalesce((SELECT pr.url || ' ' || pr.state
        FROM (SELECT 1) one ${joinLatestPullRequest("cc.session_id")}),
        cc.pull_request_shown)
    WHERE ${which} AND cc.state <> 'archived'`);
}

/** Has the session's code channels take its pull request `at` as told, as it is now. */
export async function markPullRequestTold(
  tx: Database,
  { sessionId, url: at }: { sessionId: string; url: string },
): Promise<void> {
  await tx.execute(sql`
    UPDATE code_channels cc SET
      pull_request_shown = coalesce((SELECT pr.url || ' ' || pr.state
        FROM (SELECT 1) one ${joinLatestPullRequest("cc.session_id")}
        WHERE pr.url = ${at}), cc.pull_request_shown)
    WHERE cc.session_id = ${sessionId}::uuid`);
}
