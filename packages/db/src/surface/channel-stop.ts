import { randomUUID } from "node:crypto";
import {
  DEFAULT_USER_LOCALE,
  slackNoticeSaid,
  TURN_AGENT_DELETED_REASON,
  TURN_EMERGENCY_STOPPED_REASON,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  type EmergencyStopCounts,
  type Principal,
  REQUEST_CANCELLED_BY_AGENT_STOP,
  surfaceOutboxSaid,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { agentIdentityOfInstall, uuidIn } from "../access-control/index.ts";
import {
  channelConversationIds,
  dropOverheard,
  giveUpDecisions,
  stopAgentConversationTurns,
  stopChannelConversationTurns,
  stopWorkspaceConversationTurns,
  withdrawStoppedLookArounds,
} from "../conversations/index.ts";
import { dropAccountNeedsOf } from "../extensions/index.ts";
import {
  stopAgentHandoffs,
  stopChannelHandoffs,
  stopWorkspaceHandoffs,
} from "../handoffs/index.ts";
import type { Database } from "../queries.ts";
import {
  afterTurnResultOf,
  afterTurnResultSays,
  afterTurnResults,
  cancelWaitingRequests,
  cutTurnsOf,
  expression,
  type SessionStopParticipation,
  sessionMadeUnderLinkKey,
  stoppableSessions,
  stopSessionsWork,
} from "../sessions/index.ts";
import { wakeSlack } from "../slack-wake.ts";
import { rowsOf } from "../statement-rows.ts";
import { holdWaitsGivenUp, holdWaitsOfStop } from "../waits/index.ts";
import { lockChannelKind } from "./channel-scope.ts";
import { markCodeChannelsTold } from "./code-channel-stops.ts";
import {
  endsUnder,
  endsUnderChannel,
  isIn,
  type StoppedPlace,
  sessionsWorkingIn,
  sessionWorksIn,
} from "./emergency-stop-hold.ts";
import { AFTER_TURN_CLOSED_LINK_GRACE } from "./link-posting.ts";
import { giveUpAnswers } from "./m1-judgments.ts";
import { slackSessionThreadNotices } from "./model-cut-notices.ts";
import { noticeLocale } from "./notice-locale.ts";
import { stopSentFiles } from "./sent-files-hold.ts";
import { markUnpostedTold } from "./silent-attached-turns.ts";
import { forgetEndedFinishTells } from "./slack-finish-tells.ts";
import { receiptsOfRow, settleUnsent } from "./slack-input-holds.ts";
import { touchSlackThreadStatus } from "./slack-thread-status.ts";
import { markUnsureAnswers } from "./unsure-answer-marks.ts";

const EMERGENCY_STOPPED = TURN_EMERGENCY_STOPPED_REASON;

/** The Slack team of the install, as one value. */
const installationTeam = (installationId: string) =>
  sql`(SELECT i.team_id FROM slack_installations i WHERE i.id = ${installationId}::uuid)`;

/** One agent's place in one Slack channel of its install. */
export type ChannelWorkPlace = {
  workspaceId: string;
  agentId: string;
  installationId: string;
  channelId: string;
  /**
   * Every install of the channel's Slack team the agent is bound there
   * through, `installationId` among them: one stop covers them all.
   */
  installationIds: readonly string[];
};

const installsOf = (ids: readonly string[]) =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

const stoppedPlaceOf = (
  of: Pick<ChannelWorkPlace, "agentId" | "installationIds" | "channelId">,
): StoppedPlace => ({
  agentId: sql`${of.agentId}::uuid`,
  channelId: sql`${of.channelId}::text`,
  installed: (id) => sql`${id} IN (${installsOf(of.installationIds)})`,
});

/** One live binding a stop of its channel covers. */
export type StopScopeBinding = {
  id: string;
  installationId: string;
  /** ISO 8601, as a receipt says it. */
  emergencyStoppedAt: string | null;
  emergencyStoppedBy: string | null;
  emergencyStopReason: string | null;
  /** Gone (its identity revoked, the channel refused), its stop kept. */
  revoked: boolean;
};

/**
 * What one emergency stop covers, locked: the agent's bindings of one
 * channel across every install of the channel's Slack team it has (its
 * identity's, revoked or not, or one it was bound through), in id order:
 * each live one, and each revoked one that still holds a stop, which holds
 * until a save turns the channel on, whatever became of its binding. A
 * stop and a save of the channel take the scope's lock first, so a binding
 * a save writes (a new install's) is written before a stop or after it,
 * where it starts stopped. With `kinds`, each install's channel lock is
 * taken before the bindings, as a change of the channel's kind takes them.
 */
export async function lockStopScope(
  tx: Database,
  place: Omit<ChannelWorkPlace, "installationIds">,
  options: { kinds: boolean },
): Promise<{ installationIds: string[]; bindings: StopScopeBinding[] }> {
  const team = sql`(SELECT coalesce(i.team_id, i.id::text)
    FROM slack_installations i WHERE i.id = ${place.installationId}::uuid)`;
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(
    'emergency_stop:' || ${place.agentId.toLowerCase()} || ':' || ${team}
      || ':' || ${place.channelId}, 0))`);
  const bound = rowsOf<{ id: string }>(
    await tx.execute(sql`
      SELECT i.id::text AS id FROM slack_installations i
      WHERE coalesce(i.team_id, i.id::text) = ${team}
        AND (${agentIdentityOfInstall("i", place.agentId)}
        OR EXISTS (
          SELECT 1 FROM surface_bindings b
          WHERE b.installation_id = i.id
            AND b.agent_id = ${place.agentId}::uuid))`),
  ).map((row) => row.id);
  const installationIds = [
    ...new Set([...bound, place.installationId.toLowerCase()]),
  ].sort();
  if (options.kinds) {
    for (const id of installationIds) {
      await lockChannelKind(tx, id, place.channelId);
    }
  }
  const bindings = rowsOf<StopScopeBinding>(
    await tx.execute(sql`
      SELECT b.id::text AS id, b.installation_id::text AS "installationId",
        to_char(b.emergency_stopped_at AT TIME ZONE 'UTC',
          'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "emergencyStoppedAt",
        b.emergency_stopped_by::text AS "emergencyStoppedBy",
        b.emergency_stop_reason AS "emergencyStopReason",
        b.revoked_at IS NOT NULL AS revoked
      FROM surface_bindings b
      WHERE b.workspace_id = ${place.workspaceId}::uuid
        AND b.agent_id = ${place.agentId}::uuid
        AND b.external_surface_id = ${place.channelId}
        AND (b.revoked_at IS NULL OR b.emergency_stopped_at IS NOT NULL)
        AND b.installation_id IN (${installsOf(installationIds)})
      ORDER BY b.id
      FOR UPDATE`),
  );
  return { installationIds, bindings };
}

/**
 * Everything of one agent that runs or is about to post in one Slack channel,
 * stopped at once, in the caller's transaction (the emergency stop's, which
 * holds the channel's binding). The one place a stop of a channel's work is
 * made, so a single stop function can take its place.
 *
 * - Each open task session of the channel (linked from one of its threads,
 *   attached to the thread of such work for its requester alone, or whose
 *   parent conversation is the channel's) is stopped: its running
 *   turn fails as cut off, its queued input is cancelled and its worker is
 *   fenced out, so nothing it does after this is taken. One with a restore
 *   point is paused for `emergency_stopped`, one already paused is marked
 *   so; neither resumes, and no session takes input, while the stop holds.
 *   It goes on only when a person resumes it and continues the turn. What
 *   the agent handed other agents from the channel is stopped with it, and
 *   ended for good.
 * - Each running conversation turn there ends without a decision: its
 *   permit takes no more provider calls and its lease is ended, so no
 *   decision it reaches is recorded.
 * - Each approval and question those sessions wait on is cancelled, answered
 *   or not: a resume after the stop carries none of them on.
 * - Each open wait of those sessions and threads is held, and goes on only
 *   when a person asks for more there (holdWaitsOfStop).
 * - Each answer it was about to give there is given up: a reply waiting for
 *   its judgment, one decided on and not started, one not in the outbox yet;
 *   an overheard post is not judged, and no look-around proposal goes up.
 * - Each task a mention there was about to start or hand on to is not: its
 *   thread is told so.
 * - Each post to the channel not sent yet is cancelled, and every turn cut
 *   off above is marked told in its threads, so its failure is never posted.
 */
export async function stopChannelWork(
  tx: Database,
  place: ChannelWorkPlace,
  input: { now: Date; attempt: number; principal: Principal },
): Promise<EmergencyStopCounts> {
  const team = installationTeam(place.installationId);
  const open = stoppableSessions(place.workspaceId);
  const made = sessionMadeUnderLinkKey("l");
  const inChannel = channelConversationIds(place, team);
  const held = rowsOf<{ id: string }>(
    await tx.execute(sql`
      ${open.select}
        AND (
          ${open.id} IN (${sessionsWorkingIn(stoppedPlaceOf(place))})
          -- A thread's session made but not yet linked: its link holds the
          -- key the session was made under.
          OR ${open.id} IN (
            SELECT ${made.session}
            FROM session_links l
            ${made.join}
            WHERE l.installation_id IN (${installsOf(place.installationIds)})
              AND l.channel_id = ${place.channelId}
              AND l.agent_id = ${place.agentId}::uuid
              AND l.session_id IS NULL
              AND ${made.made})
        )
      ${open.order}`),
  ).map((row) => row.id);
  // The sessions other agents work in for one of these; what a conversation
  // of the channel handed on is among them already.
  const handed = rowsOf<{ id: string }>(
    await tx.execute(sql`
      ${open.select}
        AND ${uuidIn(open.handedFrom, held)}`),
  ).map((row) => row.id);
  const sessionIds = [...new Set([...held, ...handed])];
  const stopped = await stopSessionsWork(
    tx,
    sessionIds,
    input,
    slackSessionStopParticipation,
  );
  await cancelWaitingRequests(tx, {
    sessionIds,
    now: input.now,
    principal: input.principal,
    reason: REQUEST_CANCELLED_BY_AGENT_STOP,
  });
  const counts: EmergencyStopCounts = { ...stopped, posts: 0 };
  counts.turns += await holdWaitsOfStop(
    tx,
    sql`w.workspace_id = ${place.workspaceId}::uuid
      AND w.agent_id = ${place.agentId}::uuid
      AND (w.session_id = ANY(${`{${held.join(",")}}`}::uuid[])
        OR w.topic_id IN (SELECT tp.id FROM conversation_topics tp
          WHERE tp.conversation_id IN (${inChannel})))`,
    () => stopChannelConversationTurns(tx, place, team),
  );
  await dropOverheard(
    tx,
    sql`i.agent_id = ${place.agentId}::uuid AND i.slack_team_id = ${team}
      AND i.slack_channel_id = ${place.channelId}`,
  );
  await giveUpAnswers(
    tx,
    sql`j.agent_id = ${place.agentId}::uuid AND j.slack_team_id = ${team}
      AND j.slack_channel_id = ${place.channelId}`,
  );
  await giveUpTurns(
    tx,
    sql`t.conversation_id IN (${channelConversationIds(place, team)})`,
    "channel",
  );
  // After the turns: a turn that hands work on holds itself first.
  await stopChannelHandoffs(tx, {
    sessionIds: held,
    conversationIds: inChannel,
  });
  await withdrawStoppedLookArounds(
    tx,
    sql`p.agent_id = ${place.agentId}::uuid
      AND r.installation_id IN (${installsOf(place.installationIds)})`,
    place.channelId,
  );
  counts.posts += await cancelChannelPosts(tx, place);
  return counts;
}

/**
 * What the turns `covered` picks decided is given up (`giveUpDecisions`), and
 * a wait that woke one of them is held with the rest.
 */
const giveUpTurns = async (
  ...[tx, ...rest]: Parameters<typeof giveUpDecisions>
) => holdWaitsGivenUp(tx, await giveUpDecisions(tx, ...rest));

/**
 * The agent's part in stopping a session of its own: nothing is marked told
 * here. Each turn a deletion or a hiding cut is answered in its threads as any
 * turn a stop of one session ends; an emergency stop marks its own at its end
 * (`markEndedTurnsTold`).
 */
export const agentSessionStopParts: SessionStopParticipation = {
  turnsCut: async () => {},
  queuedInputCancelled: touchSlackThreadStatus,
  // Read on use: the notices module reaches this one through the sessions
  // entry, so reading it at load can run before it is initialized.
  get notices() {
    return slackSessionThreadNotices;
  },
};

type OpenSessionsStop = Parameters<typeof stopSessionsWork>[2] & {
  skip: readonly string[];
};

/**
 * Each open task session of the agent not in `skip` (stopped already in
 * this transaction) is stopped as a channel's stop stops its own, in id
 * order: its running turn fails as cut off, its queued input is cancelled
 * and its worker is fenced out; one with a restore point is paused for
 * `emergency_stopped`. Answers the sessions it went through with the counts.
 * With `cause`, each ends for the deletion of the agent instead. What the
 * agent handed on or was handed ends with it: a stop goes through the
 * sessions other agents work in for it too, while a deletion, which is not
 * theirs, leaves those to the handoffs' pass.
 */
export async function stopAgentSessions(
  tx: Database,
  place: { workspaceId: string; agentId: string },
  input: OpenSessionsStop,
): Promise<{ ids: string[]; sessions: number; turns: number }> {
  const { workspaceId, agentId } = place;
  const deleted = input.cause === TURN_AGENT_DELETED_REASON;
  const own = sql`s.agent_release_id IN (
          SELECT r.id FROM agent_releases r
          WHERE r.agent_id = ${agentId}::uuid)`;
  const stopped = await stopOpenSessions(
    tx,
    workspaceId,
    deleted
      ? sql`AND ${own}`
      : sql`AND (${own}
          OR ${stoppableSessions(workspaceId).handedBy} = ${agentId}::uuid)`,
    input,
  );
  await stopAgentHandoffs(tx, { ...place, deleted });
  return stopped;
}

/**
 * The same for every open task session of the workspace, whatever its agent
 * and one of no agent too: an emergency stop of the whole workspace.
 */
export async function stopWorkspaceSessions(
  tx: Database,
  workspaceId: string,
  input: { now: Date; attempt: number; skip: readonly string[] },
): Promise<{ ids: string[]; sessions: number; turns: number }> {
  const stopped = await stopOpenSessions(tx, workspaceId, sql``, input);
  await stopWorkspaceHandoffs(tx, workspaceId);
  return stopped;
}

async function stopOpenSessions(
  tx: Database,
  workspaceId: string,
  among: SQL,
  { skip: skipped, ...input }: OpenSessionsStop,
): Promise<{ ids: string[]; sessions: number; turns: number }> {
  const open = stoppableSessions(workspaceId);
  const skip = new Set(skipped);
  const ids = rowsOf<{ id: string }>(
    await tx.execute(sql`
      ${open.select}
        ${among}
      ${open.order}`),
  )
    .map((row) => row.id)
    .filter((id) => !skip.has(id));
  const counts = await stopSessionsWork(tx, ids, input, agentSessionStopParts);
  return { ids, ...counts };
}

/**
 * Every conversation turn of the agent ends as `stopAgentConversationTurns`
 * has it, under the agent's row the caller holds, and its open waits, of its
 * sessions too, are held for the stop. Answers the turns ended.
 */
export const stopAgentTurns = (
  tx: Database,
  place: { workspaceId: string; agentId: string },
): Promise<number> =>
  holdWaitsOfStop(
    tx,
    sql`w.workspace_id = ${place.workspaceId}::uuid
      AND w.agent_id = ${place.agentId}::uuid`,
    () => stopAgentConversationTurns(tx, place),
  );

/** The same for the workspace, whatever the agent, under its row. */
export const stopWorkspaceTurns = (
  tx: Database,
  workspaceId: string,
): Promise<number> =>
  holdWaitsOfStop(tx, sql`w.workspace_id = ${workspaceId}::uuid`, () =>
    stopWorkspaceConversationTurns(tx, workspaceId),
  );

/**
 * Every post of the agent not sent yet, in any channel or DM of any of its
 * installs, is cancelled as a channel's stop cancels its own, and every
 * answer it was about to give and task it was about to start is given up, no
 * overheard post is judged or look-around proposal put up, and a send under
 * way is marked, so a retry of it ends failed. Run once its
 * conversation turns have ended, the agent's row held as a stop writes it.
 */
export async function cancelAgentPosts(
  tx: Database,
  agentId: string,
): Promise<number> {
  await dropOverheard(tx, sql`i.agent_id = ${agentId}::uuid`);
  await giveUpAnswers(tx, sql`j.agent_id = ${agentId}::uuid`);
  await giveUpTurns(tx, sql`t.agent_id = ${agentId}::uuid`, "agent");
  await withdrawStoppedLookArounds(tx, sql`p.agent_id = ${agentId}::uuid`);
  return cancelStoppedPosts(tx, { column: "agent_id", id: agentId }, "begins");
}

/** The same for every post of the workspace, whatever its agent. */
export async function cancelWorkspacePosts(
  tx: Database,
  workspaceId: string,
): Promise<number> {
  await dropOverheard(tx, sql`i.workspace_id = ${workspaceId}::uuid`);
  await giveUpAnswers(tx, sql`j.workspace_id = ${workspaceId}::uuid`);
  await giveUpTurns(
    tx,
    sql`t.workspace_id = ${workspaceId}::uuid`,
    "workspace",
  );
  await withdrawStoppedLookArounds(
    tx,
    sql`p.workspace_id = ${workspaceId}::uuid`,
  );
  return cancelStoppedPosts(
    tx,
    { column: "workspace_id", id: workspaceId },
    "begins",
  );
}

/**
 * What the re-enable of an agent makes of the posts its stop held back: none
 * goes out late, and a line that says the agent is stopped ends with the stop.
 * Its messages in Slack still take the edit that waits. Run with the agent's
 * row held as the stop held it.
 */
export async function endAgentStopPosts(
  tx: Database,
  agentId: string,
): Promise<void> {
  await cancelStoppedPosts(tx, { column: "agent_id", id: agentId }, "over");
}

/** The same for the workspace, whatever the agent. */
export async function endWorkspaceStopPosts(
  tx: Database,
  workspaceId: string,
): Promise<void> {
  await cancelStoppedPosts(
    tx,
    { column: "workspace_id", id: workspaceId },
    "over",
  );
}

/** Whose posts: every table of the work names the agent and workspace alike. */
type PostsOf =
  | { column: "agent_id" | "workspace_id"; id: string }
  | Pick<ChannelWorkPlace, "agentId" | "installationIds" | "channelId">;

/**
 * Cancels every post `of` names that its stop ends (`endsUnder`), and marks
 * each such send under way. What no pass has written yet is told already, so
 * it is not written once the stop is over: an answer or a failure, the word
 * that work is done, a code channel's lines, what a person alone is told or
 * asked of their own account's work. The files that go under an answer later
 * have no post yet either, and are stopped first, as a send takes them.
 */
async function cancelStoppedPosts(
  tx: Database,
  of: PostsOf,
  stop: "begins" | "over",
): Promise<number> {
  const row = sql.raw("slack_outbox");
  const only =
    stop === "over" ? sql`${row}.body ->> 'under_stop' = 'only'` : sql`false`;
  if ("column" in of) {
    const theirs = (at: string) =>
      sql`${sql.raw(at)}.${sql.raw(of.column)} = ${of.id}::uuid`;
    await stopSentFiles(tx, theirs("session_links"));
    const ended = sql`${theirs("slack_outbox")} AND (${endsUnder("beyond", row)} OR ${only})`;
    const cancelled = await cancelPostsOf(tx, ended, EMERGENCY_STOPPED);
    await markUnsureAnswers(tx, ended);
    await markUntoldTold(tx, theirs, theirs("w"));
    return cancelled;
  }
  const channel = stoppedPlaceOf(of);
  // The channel's binding is held, so no session begins to work there now.
  const ids = rowsOf<{ session_id: string | null }>(
    await tx.execute(sql`${sessionsWorkingIn(channel)}
      GROUP BY wp.session_id`),
  ).flatMap((row) => row.session_id ?? []);
  const place = {
    ...channel,
    sessions: sql`${`{${ids.join(",")}}`}::uuid[]`,
  };
  const worksThere = (at: string) =>
    sql`(${sql.raw(at)}.agent_id = ${place.agentId}
      AND ${sessionWorksIn(sql.raw(`${at}.session_id`), place)})`;
  await stopSentFiles(tx, worksThere("session_links"));
  const ended = endsUnderChannel(row, place, only);
  const cancelled = await cancelPostsOf(tx, ended, EMERGENCY_STOPPED);
  await markUnsureAnswers(tx, ended);
  await markUntoldTold(
    tx,
    worksThere,
    sql`(${isIn(sql.raw("w"), place)} OR ${worksThere("w")})`,
  );
  return cancelled;
}

/** `works` is the condition on a row, by its alias, that names a session. */
async function markUntoldTold(
  tx: Database,
  works: (alias: "l" | "cc" | "p" | "a") => SQL,
  asked: SQL,
): Promise<void> {
  await markEndedTurnsTold(tx, works("l"));
  await markAfterTurnAnswersTold(tx, works("l"));
  await markUnpostedTold(tx, works("p"));
  await dropAccountNeedsOf(tx, works("a"));
  await forgetEndedFinishTells(tx, asked);
  await markCodeChannelsTold(tx, works("cc"));
}

/**
 * Cancels every post of `covered` not sent yet, and marks each send under
 * way, for `why`. In one statement: a row that goes from one to the other
 * meanwhile is found as either.
 */
export async function cancelPostsOf(
  tx: Database,
  covered: SQL,
  why: string,
): Promise<number> {
  const cancelled = rowsOf<{
    inputId: string | null;
    receiptIds: string[] | null;
    status: string;
  }>(
    await tx.execute(sql`
      UPDATE slack_outbox
      SET error_code = ${why},
        status = CASE status WHEN 'pending' THEN 'failed' ELSE status END,
        claim_token = CASE status WHEN 'pending' THEN NULL ELSE claim_token END,
        lease_expires_at =
          CASE status WHEN 'pending' THEN NULL ELSE lease_expires_at END
      WHERE ${covered} AND status IN ('pending', 'sending')
      RETURNING input_id::text AS "inputId", ${receiptsOfRow} AS "receiptIds", status`),
  ).filter((row) => row.status === "failed");
  await settleUnsent(tx, cancelled);
  return cancelled.length;
}

/**
 * Every turn of the session an emergency stop cut off is told already in
 * each thread of the session, so its failure is never posted there: the
 * keys its failure row would take. Run as the stop cuts it, and as a thread
 * takes a session made around a stop.
 */
export async function markCutTurnsTold(
  tx: Database,
  sessionId: string,
): Promise<void> {
  const cut = cutTurnsOf("l.session_id");
  await tx.execute(sql`
    INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
      installation_id, kind, channel_id, thread_ts, session_id,
      session_link_id, body, dedupe_key, status, error_code, sources_turn)
    SELECT gen_random_uuid(), l.workspace_id, l.agent_id, a.id,
      l.installation_id, 'failure_notice', l.channel_id, l.thread_id,
      l.session_id, l.id, '{"text":""}'::jsonb,
      'failure:' || l.id || ':' || ${cut.sequence}, 'failed',
      ${EMERGENCY_STOPPED}, ${cut.sequence}
    FROM session_links l
    ${cut.join}
    JOIN slack_installations i ON i.id = l.installation_id
    JOIN slack_apps a ON a.app_id = i.app_id
    WHERE l.session_id = ${sessionId}::uuid
      AND ${cut.cut}
    ON CONFLICT (dedupe_key) DO NOTHING`);
}

/**
 * The Slack threads' part in stopping a session of theirs. A requester's
 * stop that cancelled queued input changes what the thread's status says.
 */
export const slackSessionStopParticipation: SessionStopParticipation = {
  turnsCut: markCutTurnsTold,
  queuedInputCancelled: touchSlackThreadStatus,
  get notices() {
    return slackSessionThreadNotices;
  },
};

/**
 * Every turn that ended with no row in the outbox yet, in a thread `links`
 * names (over the link `l`), is told already: its answer or its failure is
 * never posted there. The keys are those its row would take.
 */
async function markEndedTurnsTold(tx: Database, links: SQL): Promise<void> {
  const turn = cutTurnsOf("l.session_id");
  await tx.execute(sql`
    INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
      installation_id, kind, channel_id, thread_ts, session_id,
      session_link_id, body, dedupe_key, status, error_code, sources_turn)
    SELECT gen_random_uuid(), l.workspace_id, l.agent_id, a.id,
      l.installation_id,
      CASE WHEN ${turn.completed} THEN 'reply' ELSE 'failure_notice' END,
      l.channel_id, l.thread_id, l.session_id, l.id, '{"text":""}'::jsonb,
      CASE WHEN ${turn.completed} THEN 'reply' ELSE 'failure' END
        || ':' || l.id || ':' || ${turn.sequence},
      'failed', ${EMERGENCY_STOPPED}, ${turn.sequence}
    FROM session_links l
    ${turn.join}
    JOIN slack_installations i ON i.id = l.installation_id
    JOIN slack_apps a ON a.app_id = i.app_id
    WHERE ${links} AND l.revoked_at IS NULL AND l.closed_at IS NULL
      AND ${turn.sequence} > l.answered_through AND ${turn.ended}
      AND ${turn.createdAt} >= l.created_at
    ON CONFLICT (dedupe_key) DO NOTHING`);
}

/**
 * The same of each answer an engine gave after its turn that may still go to
 * such a thread: one closed since still takes what it owed.
 */
async function markAfterTurnAnswersTold(
  tx: Database,
  links: SQL,
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
      installation_id, kind, channel_id, thread_ts, session_id,
      session_link_id, body, dedupe_key, status, error_code, sources_turn)
    SELECT gen_random_uuid(), l.workspace_id, l.agent_id, a.id,
      l.installation_id, 'reply', l.channel_id, l.thread_id, l.session_id, l.id,
      '{"text":""}'::jsonb, 'after_turn:' || l.id || ':' || said.turn
        || ':' || said.source_sequence,
      'failed', ${EMERGENCY_STOPPED}, said.turn
    FROM session_links l
    CROSS JOIN LATERAL (
      SELECT et.sequence AS turn, e.source_sequence
      ${afterTurnResults("e", "et")}
      WHERE ${afterTurnResultOf("e", expression(sql`l.session_id`), "0")}
        AND et.created_at >= l.created_at
        AND e.created_at > now() - ${AFTER_TURN_CLOSED_LINK_GRACE}
        AND ${afterTurnResultSays("e")}) said
    JOIN slack_installations i ON i.id = l.installation_id
    JOIN slack_apps a ON a.app_id = i.app_id
    WHERE ${links} AND l.revoked_at IS NULL
      AND (l.closed_at IS NULL
        OR l.closed_at > now() - ${AFTER_TURN_CLOSED_LINK_GRACE})
    ON CONFLICT (dedupe_key) DO NOTHING`);
}

/**
 * Every post to the channel from the agent's installs that has not gone yet,
 * a held row included, is cancelled; the stop's own line is not, nor the next
 * edit of a message Slack holds. A send already under way is Slack's by now,
 * and a retry of it while the stop holds ends failed (settle). Run again as
 * the channel is turned on, so nothing held back by the stop goes out late.
 */
export async function cancelChannelPosts(
  tx: Database,
  place: Pick<
    ChannelWorkPlace,
    "agentId" | "installationId" | "installationIds" | "channelId"
  >,
): Promise<number> {
  // The agent's through any of its installs in the channel's Slack team
  // (one whose binding is gone too, as a refused channel's notice is), and
  // never another agent's an install went on to.
  return cancelStoppedPosts(tx, place, "begins");
}

/**
 * Ends the stop on every binding `scope` (lockStopScope's) covers, in the
 * caller's transaction, as a turn-on of the channel does. What the stop held
 * back stays unsent: a row written while it held never goes out late.
 */
export async function endChannelStop(
  tx: Database,
  place: Pick<ChannelWorkPlace, "agentId" | "installationId" | "channelId">,
  scope: {
    installationIds: readonly string[];
    bindings: readonly StopScopeBinding[];
  },
): Promise<void> {
  if (scope.bindings.length > 0) {
    // The mode a stop found is cleared with it: an older version's stop
    // never writes it, and a value left over would turn the channel on when
    // a member ends that stop.
    await tx.execute(sql`
      UPDATE surface_bindings
      SET emergency_stopped_at = NULL, emergency_stopped_by = NULL,
        emergency_stop_reason = NULL, emergency_stop_prior_mode = NULL,
        revision = revision + 1,
        updated_at = clock_timestamp()
      WHERE id IN (${installsOf(scope.bindings.map((binding) => binding.id))})`);
  }
  await cancelChannelPosts(tx, {
    ...place,
    installationIds: scope.installationIds,
  });
}

/**
 * The channel's one line that its agent was stopped, once per stop, in the
 * language of the agent's active release, else of the owner who stopped it.
 */
export async function enqueueEmergencyStopNotice(
  tx: Database,
  place: ChannelWorkPlace & { receiptId: string; stoppedBy: string },
): Promise<void> {
  const [said] = rowsOf<{ locale: UserLocale | null }>(
    await tx.execute(sql`
      SELECT ${noticeLocale(
        sql`(SELECT a.active_release_id FROM agents a WHERE a.id = ${place.agentId}::uuid)`,
        sql`(SELECT u.locale FROM users u WHERE u.id = ${place.stoppedBy}::uuid)`,
      )} AS locale`),
  );
  const locale = said?.locale ?? DEFAULT_USER_LOCALE;
  const { kind, body } = surfaceOutboxSaid({
    kind: "emergency_stop_notice",
    body: { ...slackNoticeSaid(locale, { message: "emergencyStop" }), locale },
  });
  await tx.execute(sql`
    INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
      installation_id, kind, channel_id, thread_ts, body, dedupe_key, created_at)
    SELECT ${randomUUID()}::uuid, ${place.workspaceId}::uuid,
      ${place.agentId}::uuid, a.id, i.id, ${kind},
      ${place.channelId}, '', ${JSON.stringify(body)}::jsonb,
      ${`emergency-stop:${place.receiptId}`},
      -- When it is written, not when the stop began: a mention turn that
      -- ended while the stop waited for its locks reads it as after its end.
      clock_timestamp()
    FROM slack_installations i
    JOIN slack_apps a ON a.app_id = i.app_id
    WHERE i.id = ${place.installationId}::uuid
    ON CONFLICT (dedupe_key) DO NOTHING`);
  await wakeSlack(tx, "outbox");
}
