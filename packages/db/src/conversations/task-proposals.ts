import type {
  ConversationId,
  ConversationTopicId,
  ConversationTurnId,
  LookAroundUnpostedReason,
  SurfaceChannelKind,
  TaskProposalId,
  TaskProposalState,
} from "@werft-ai/contracts";
import type { RepositoryReadLocation } from "@werft-ai/contracts/repository-reads";
import {
  type ClosedTaskProposal,
  type ConversationTaskDraft,
  type ConversationViewer,
  type OpenTaskProposal,
  type OpenTaskWork,
  type RecordedTaskProposal,
  type StoredSourceSet,
  sessionWorkClosed,
  type TaskProposalStore,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  conversationSeenBy,
  insideAgent,
  recordDecisionIn,
} from "../access-control/index.ts";
import { UUID } from "../control-shared.ts";
import {
  decodeCreatedAtCursor,
  encodeCreatedAtCursor,
  rethrowCursorCastError,
} from "../cursors.ts";
import type { Database } from "../queries.ts";
import { UNPOSTED_REASONS_SQL } from "../schema-shared.ts";
import { closedTaskReasonOf, turnToldOfUpdate } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  proposalOfHidden,
  topicHidden,
  topicIdHidden,
} from "./hidden-conversations.ts";
import {
  lookAroundPlace,
  lookAroundStartable,
  withdrawLookAroundForTarget,
} from "./look-around-proposals.ts";
import { itemProposedIn, threadProposalWords } from "./open-proposals-here.ts";
import { threadWorkAdmission, threadWorkLinkedAt } from "./session-work.ts";
import { offeredByTurn, proposalReads } from "./turn-words.ts";
import { takeWords } from "./work-reads.ts";

/**
 * The proposal of the turn `turnId` names, as a subquery of one row or none:
 * the decision's `effect`, its proposal's `id` and `state` (null when none
 * was posted), the started task's `task_closed_reason`, and `unanswered`: no
 * person wrote in its thread while it was open, as far as its release
 * recorded replies. No row unless the turn decided `propose_task`.
 */
export const turnProposal = (turnId: SQL) => sql`(
  SELECT t.task_effect AS effect, p.id, p.state,
    ${closedTaskReasonOf(sql`p.started_session_id`)} AS task_closed_reason,
    COALESCE(p.replies_recorded AND p.first_reply_at IS NULL, false)
      AS unanswered
  FROM conversation_turns t
  LEFT JOIN task_proposals p ON p.turn_id = t.id
  WHERE t.id = ${turnId} AND t.decision = 'propose_task')`;

type ProposalRow = {
  id: TaskProposalId;
  workspace_id: string;
  agent_id: string;
  conversation_id: ConversationId;
  topic_id: ConversationTopicId;
  turn_id: ConversationTurnId;
  source_ts: string;
  draft: ConversationTaskDraft;
  state: TaskProposalState;
  opened_at: Date | string;
  expires_at: Date | string;
};

const ms = (at: Date | string) => new Date(at).getTime();

/**
 * Notes a person's post in a topic's thread on the proposals there it came
 * after and before their expiry, in the transaction that takes the post: its
 * time, read off its Slack ts (a web post, with none, is taken now), on the
 * first alone. The caller passes a person's posts only; an agent's, a bot's
 * and a reaction never come here. Kept however the post is judged, and after
 * its buffered row is gone.
 */
export async function noteProposalReply(
  tx: Database,
  post: { topicId: string; ts: string | null },
): Promise<void> {
  const at =
    post.ts === null ? sql`now()` : sql`to_timestamp(${post.ts}::numeric)`;
  await tx.execute(sql`
    UPDATE task_proposals SET first_reply_at = ${at}
    WHERE topic_id = ${post.topicId}::uuid
      AND replies_recorded AND first_reply_at IS NULL
      AND ${at} > opened_at AND ${at} < expires_at`);
}

type ClosedRow = Pick<ProposalRow, "id" | "workspace_id" | "agent_id"> & {
  topic_id: ConversationTopicId | null;
  turn_id: ConversationTurnId | null;
  routine_run_id?: string | null;
};

const closed = (row: ClosedRow): ClosedTaskProposal => ({
  proposalId: row.id,
  workspaceId: row.workspace_id,
  agentId: row.agent_id,
  topicId: row.topic_id,
  turnId: row.turn_id,
  routineRunId: row.routine_run_id ?? null,
});

export async function reopenAbandonedTaskProposal(
  tx: Database,
  proposalId: TaskProposalId,
): Promise<void> {
  await tx.execute(sql`
    UPDATE task_proposals
    SET state = 'open', started_by_user_id = NULL, started_at = NULL,
      start_reply_ts = NULL, start_post_ts = NULL,
      start_post_claimed_at = NULL
    WHERE id = ${proposalId}::uuid AND state = 'started'
      AND started_session_id IS NULL`);
}

/**
 * Withdraws the agent's proposal open in a topic once work opened in its
 * thread another way: no [Start] could open its task there any more.
 */
export async function withdrawForThreadWork(
  tx: Database,
  input: { agentId: string; topicId: string },
): Promise<void> {
  await tx.execute(sql`
    UPDATE task_proposals SET state = 'withdrawn', ended_at = now(),
      withdrawn_reason = 'thread_work'
    WHERE topic_id = ${input.topicId}::uuid
      AND agent_id = ${input.agentId}::uuid AND state = 'open'`);
}

/**
 * Opens the proposals of a channel introduction's turn, one for each task it
 * offered, once its post has its ts: the post is the message they come from
 * and the thread they are started in. Each takes its place in the turn as
 * its `seq`; the same turn twice writes the same rows. A delete of the post,
 * or of a message the turn read, withdraws them.
 */
export async function openIntroductionProposals(
  tx: Database,
  input: {
    workspaceId: string;
    agentId: string;
    conversationId: ConversationId;
    topicId: ConversationTopicId;
    turnId: ConversationTurnId;
    team: { teamId: string; channelId: string };
    postTs: string;
    proposals: { id: TaskProposalId; draft: ConversationTaskDraft }[];
    sources: StoredSourceSet | null;
    openForMs: number;
  },
): Promise<void> {
  if (input.proposals.length === 0) return;
  const rows = input.proposals.map(
    ({ id, draft }, seq) => sql`(
      ${id}::uuid, ${input.workspaceId}::uuid, ${input.agentId}::uuid,
      ${input.conversationId}::uuid, ${input.topicId}::uuid,
      ${input.turnId}::uuid, ${seq}, ${input.postTs},
      ${JSON.stringify(draft)}::jsonb, 'open', now(),
      now() + ${input.openForMs} * interval '1 millisecond',
      ${input.sources?.overflow === true}, true)`,
  );
  await tx.execute(sql`
    INSERT INTO task_proposals (
      id, workspace_id, agent_id, conversation_id, topic_id, turn_id, seq,
      source_ts, draft, state, opened_at, expires_at, sources_overflow,
      replies_recorded
    ) VALUES ${sql.join(rows, sql`, `)}
    ON CONFLICT (turn_id, seq) DO NOTHING`);
  const refs = [
    {
      team_id: input.team.teamId,
      channel_id: input.team.channelId,
      ts: input.postTs,
    },
    ...(input.sources?.direct ?? []),
    ...(input.sources?.inherited ?? []),
  ].flatMap((key) =>
    key.team_id !== undefined &&
    key.channel_id !== undefined &&
    key.ts !== undefined
      ? input.proposals.map(
          ({ id }) =>
            sql`(${id}::uuid, ${input.workspaceId}::uuid, ${key.team_id}, ${key.channel_id}, ${key.ts})`,
        )
      : [],
  );
  await tx.execute(sql`
    INSERT INTO task_proposal_sources (
      proposal_id, workspace_id, team_id, channel_id, ts
    ) VALUES ${sql.join(refs, sql`, `)}
    ON CONFLICT DO NOTHING`);
}

/** The state of the proposal a turn made, as a SQL value; null for none. */
export const taskProposalStateOfTurn = (turnId: SQL) =>
  sql<TaskProposalState | null>`(
    SELECT p.state FROM task_proposals p WHERE p.turn_id = ${turnId})`;

/** The state of the task or routine proposal a turn made; null for none. */
export const proposalStateOfTurn = (turnId: SQL) =>
  sql<TaskProposalState | null>`COALESCE(
    ${taskProposalStateOfTurn(turnId)},
    (SELECT rp.state FROM routine_proposals rp WHERE rp.turn_id = ${turnId}))`;

// Every proposal `p` of a live agent `a`, a look-around one's place as `l`,
// in its conversation `c`.
// A function: the module of `lookAroundPlace` imports this one too, and may
// still be loading as this one is read.
const placedProposals = () => sql`
  task_proposals p
  JOIN agents a ON a.id = p.agent_id AND a.deleted_at IS NULL
  LEFT JOIN LATERAL ${lookAroundPlace()} l ON true
  LEFT JOIN conversations c
    ON c.id = coalesce(p.conversation_id, l.conversation_id)`;

// One of `placedProposals` not past its expiry, of an agent `userId` is
// inside: what a person's list may give. Open and up in Slack, where a press
// of its [Start] finds it; or, `unposted`, one that never went up, until its
// target is proposed again.
const listable = (
  db: Database,
  workspaceId: string,
  userId: string,
  unposted = false,
) => sql`
  p.workspace_id = ${workspaceId}::uuid AND p.expires_at > now()
  AND ${
    unposted
      ? sql`p.withdrawn_reason IN (${UNPOSTED_REASONS_SQL})
        AND NOT EXISTS (SELECT 1 FROM task_proposals again
          WHERE again.workspace_id = p.workspace_id
            AND again.agent_id = p.agent_id
            AND again.target_key = p.target_key
            AND (again.opened_at, again.id) > (p.opened_at, p.id))`
      : sql`p.state = 'open'`
  }
  AND (p.source_kind = 'conversation' OR l.conversation_id IS NOT NULL)
  AND NOT ${topicIdHidden(sql`p.topic_id`)} AND NOT ${proposalOfHidden()}
  AND ${insideAgent(db, workspaceId, userId, sql`p.agent_id`)}`;

// One of `placedProposals` as `viewer` may see it: its conversation theirs to
// see, and for a guest none of a run whose words are kept from guests or of a
// turn that holds what a package update says.
const seenBy = (viewer: ConversationViewer) => sql`(
  ${conversationSeenBy(viewer, sql`c`)}
  ${
    viewer.guest
      ? sql`AND NOT coalesce(l.closed_to_guests, false)
        AND NOT ${turnToldOfUpdate(sql`p.turn_id`)}`
      : sql``
  })`;

export function createPostgresTaskProposalStore(
  db: Database,
): TaskProposalStore {
  return {
    openAtomic: (input) =>
      db.transaction(async (tx) => {
        const [thread] = rowsOf<{
          team_id: string;
          channel_id: string;
          thread_ts: string;
          sources: StoredSourceSet | null;
          now: Date | string;
        }>(
          await tx.execute(sql`
            SELECT tp.slack_team_id AS team_id,
              tp.slack_channel_id AS channel_id,
              tp.slack_thread_ts AS thread_ts, t.sources, now() AS now
            FROM conversation_turns t
            JOIN conversation_topics tp ON tp.id = t.topic_id
            WHERE t.id = ${input.turnId}::uuid
              AND t.workspace_id = ${input.workspaceId}::uuid
              AND t.agent_id = ${input.agentId}::uuid
              AND t.conversation_id = ${input.conversationId}::uuid
              AND t.topic_id = ${input.topicId}::uuid
              AND t.requester_kind = 'agent'
              AND tp.slack_thread_ts IS NOT NULL`),
        );
        if (thread === undefined) return { outcome: "unknown_turn" };
        // Two turns of one thread proposing at once judge it in turn.
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${`task_proposals:${input.topicId}`}, 0))`,
        );
        const here = {
          channelId: thread.channel_id,
          threadTs: thread.thread_ts,
        };
        const rows = rowsOf<ProposalRow>(
          await tx.execute(sql`
            SELECT * FROM task_proposals
            WHERE agent_id = ${input.agentId}::uuid
              AND topic_id = ${input.topicId}::uuid`),
        );
        if (rows.some((row) => row.turn_id === input.turnId)) {
          return { outcome: "duplicate" };
        }
        const proposals: RecordedTaskProposal[] = rows.map((row) => ({
          thread: here,
          sourceTs: row.source_ts,
          state: row.state,
          openedAt: ms(row.opened_at),
          expiresAt: ms(row.expires_at),
        }));
        const agent = sql`${input.agentId}::uuid`;
        const topic = sql`${input.topicId}::uuid`;
        const [work] = rowsOf<{
          admission: string | null;
          linked_at: Date | string | null;
        }>(
          await tx.execute(sql`
            SELECT ${threadWorkAdmission(agent, topic)} AS admission,
              ${threadWorkLinkedAt(agent, topic)} AS linked_at`),
        );
        const openWork: OpenTaskWork[] =
          work?.admission != null &&
          work.linked_at != null &&
          !sessionWorkClosed(work.admission)
            ? [{ thread: here, startedAt: ms(work.linked_at) }]
            : [];
        const reason = input.skip({
          now: ms(thread.now),
          proposals,
          openWork,
        });
        if (reason !== null) return { outcome: "skipped", reason };
        const words = await threadProposalWords(tx, input);
        if (
          words !== null &&
          (await itemProposedIn(
            tx,
            {
              agentId: input.agentId,
              teamId: thread.team_id,
              channelId: thread.channel_id,
            },
            { thread: words },
          ))
        ) {
          return { outcome: "skipped", reason: "open_proposal" };
        }

        const [opened] = rowsOf<{
          opened_at: Date | string;
          expires_at: Date | string;
        }>(
          await tx.execute(sql`
            INSERT INTO task_proposals (
              id, workspace_id, agent_id, conversation_id, topic_id, turn_id,
              source_ts, draft, state, opened_at, expires_at, sources_overflow,
              replies_recorded
            ) VALUES (
              ${input.proposalId}::uuid, ${input.workspaceId}::uuid,
              ${input.agentId}::uuid, ${input.conversationId}::uuid,
              ${input.topicId}::uuid, ${input.turnId}::uuid,
              ${input.sourceTs}, ${JSON.stringify(input.draft)}::jsonb, 'open',
              now(), now() + ${input.openForMs} * interval '1 millisecond',
              ${thread.sources?.overflow === true}, true
            )
            RETURNING opened_at, expires_at`),
        );
        if (opened === undefined) throw new Error("task proposal not written");
        // Its sources as refs alone: the message it is made from, and what
        // its turn came from in Slack.
        const refs = [
          {
            team_id: thread.team_id,
            channel_id: thread.channel_id,
            ts: input.sourceTs,
          },
          ...(thread.sources?.direct ?? []),
          ...(thread.sources?.inherited ?? []),
        ].flatMap((key) =>
          key.team_id !== undefined &&
          key.channel_id !== undefined &&
          key.ts !== undefined
            ? [
                sql`(${input.proposalId}::uuid, ${input.workspaceId}::uuid, ${key.team_id}, ${key.channel_id}, ${key.ts})`,
              ]
            : [],
        );
        await tx.execute(sql`
          INSERT INTO task_proposal_sources (
            proposal_id, workspace_id, team_id, channel_id, ts
          ) VALUES ${sql.join(refs, sql`, `)}
          ON CONFLICT DO NOTHING`);
        // The agent spoke first on the message; one engaged already keeps
        // the engagement it has.
        await tx.execute(sql`
          INSERT INTO conversation_engagements (
            workspace_id, agent_id, team_id, channel_id, ts, kind,
            conversation_turn_id
          ) VALUES (
            ${input.workspaceId}::uuid, ${input.agentId}::uuid,
            ${thread.team_id}, ${thread.channel_id}, ${input.sourceTs},
            'proactive', ${input.turnId}::uuid
          )
          ON CONFLICT DO NOTHING`);
        return {
          outcome: "opened",
          openedAt: new Date(opened.opened_at),
          expiresAt: new Date(opened.expires_at),
        };
      }),

    startAtomic: (input) =>
      db.transaction(async (tx) => {
        const [started] = rowsOf<
          Omit<ProposalRow, "conversation_id" | "topic_id" | "turn_id"> & {
            conversation_id: ConversationId | null;
            topic_id: ConversationTopicId | null;
            turn_id: ConversationTurnId | null;
          }
        >(
          await tx.execute(sql`
            UPDATE task_proposals
            SET state = 'started', started_by_user_id = ${input.starter}::uuid,
              started_at = now(), start_reply_ts = ${input.replyTs ?? null}
            WHERE id = ${input.proposalId}::uuid
              AND agent_id = ${input.agentId}::uuid
              AND state = 'open' AND expires_at > now()
            RETURNING *`),
        );
        if (started !== undefined) {
          return {
            outcome: "started",
            proposalId: started.id,
            workspaceId: started.workspace_id,
            conversationId: started.conversation_id,
            topicId: started.topic_id,
            turnId: started.turn_id,
            draft: started.draft,
          };
        }
        const [row] = rowsOf<{ state: TaskProposalState }>(
          await tx.execute(sql`
            SELECT state FROM task_proposals
            WHERE id = ${input.proposalId}::uuid
              AND agent_id = ${input.agentId}::uuid`),
        );
        switch (row?.state) {
          case "started":
            return { outcome: "already_started" };
          // Open past its expiry, before the pass closes it.
          case "open":
          case "expired":
            return { outcome: "expired" };
          default:
            return { outcome: "unavailable" };
        }
      }),

    expireDue: async (input) => {
      const due = sql`
        SELECT id FROM task_proposals
        WHERE state = 'open' AND expires_at <= now()
        ORDER BY expires_at, id
        LIMIT ${input.limit}`;
      const rows = rowsOf<ClosedRow & { expires_at: Date | string }>(
        await db.execute(
          input.dryRun
            ? sql`SELECT * FROM task_proposals WHERE id IN (${due})`
            : sql`
              UPDATE task_proposals SET state = 'expired', ended_at = now()
              WHERE id IN (${due} FOR UPDATE SKIP LOCKED)
              RETURNING *`,
        ),
      );
      // RETURNING keeps no order of its own.
      rows.sort(
        (a, b) =>
          ms(a.expires_at) - ms(b.expires_at) || a.id.localeCompare(b.id),
      );
      return { expired: rows.map(closed) };
    },

    withdrawForTarget: (input) => withdrawLookAroundForTarget(db, input),

    withdrawOfSource: async (input) => {
      const rows = rowsOf<ProposalRow>(
        await db.execute(sql`
          UPDATE task_proposals SET state = 'withdrawn', ended_at = now(),
            withdrawn_reason = CASE source_kind
              WHEN 'look_around' THEN 'target_gone' ELSE 'source_deleted' END
          WHERE state = 'open' AND id IN (
            SELECT proposal_id FROM task_proposal_sources
            WHERE (workspace_id, team_id, channel_id, ts) =
              (${input.workspaceId}::uuid, ${input.teamId}, ${input.channelId},
               ${input.ts}))
          RETURNING *`),
      );
      return { withdrawn: rows.map(closed) };
    },

    async startable(input) {
      const [row] = rowsOf<
        ProposalRow & {
          started_by_user_id: string | null;
          started_session_id: string | null;
          start_reply_ts: string | null;
          sibling_session_id: string | null;
          offered: string;
          sources_overflow: boolean;
          sources: StoredSourceSet | null;
          release_id: string | null;
          installation_id: string | null;
          team_id: string | null;
          channel_id: string | null;
          thread_ts: string | null;
          binding_id: string | null;
          surface_kind: SurfaceChannelKind | null;
          repository_reads: RepositoryReadLocation[];
        }
      >(
        await db.execute(sql`
          SELECT p.*, t.sources,
            ${offeredByTurn} AS offered,
            (SELECT q.started_session_id FROM task_proposals q
              WHERE q.turn_id = p.turn_id AND q.id <> p.id
                AND q.started_session_id IS NOT NULL
              ORDER BY q.seq LIMIT 1) AS sibling_session_id,
            ${proposalReads} AS repository_reads,
            coalesce(t.release_id, (SELECT a.active_release_id FROM agents a
              WHERE a.id = p.agent_id)) AS release_id,
            t.slack_installation_id AS installation_id,
            tp.slack_team_id AS team_id, tp.slack_channel_id AS channel_id,
            tp.slack_thread_ts AS thread_ts,
            b.id AS binding_id, b.surface_kind
          FROM task_proposals p
          JOIN conversation_turns t ON t.id = p.turn_id
          JOIN conversation_topics tp ON tp.id = p.topic_id
          LEFT JOIN LATERAL (
            SELECT sb.id, sb.surface_kind FROM surface_bindings sb
            WHERE sb.installation_id = t.slack_installation_id
              AND sb.agent_id = p.agent_id AND sb.status = 'ready'
              AND sb.external_surface_id = tp.slack_channel_id
            ORDER BY sb.created_at DESC LIMIT 1) b ON true
          WHERE p.id = ${input.proposalId}::uuid
            AND p.agent_id = ${input.agentId}::uuid
            AND NOT ${topicHidden("tp")}`),
      );
      if (row === undefined) return lookAroundStartable(db, input);
      if (
        row.installation_id === null ||
        row.team_id === null ||
        row.channel_id === null ||
        !row.thread_ts
      ) {
        return null;
      }
      return {
        proposalId: row.id,
        workspaceId: row.workspace_id,
        agentId: row.agent_id,
        conversationId: row.conversation_id,
        topicId: row.topic_id,
        turnId: row.turn_id,
        lookAround: null,
        draft: row.draft,
        offered: row.offered,
        state: row.state,
        startedByUserId: row.started_by_user_id,
        startedSessionId: row.started_session_id,
        startReplyTs: row.start_reply_ts,
        siblingSessionId: row.sibling_session_id,
        sourceTs: row.source_ts,
        sources: row.sources,
        sourcesOverflow: row.sources_overflow,
        repositoryReads: row.repository_reads,
        releaseId: row.release_id,
        thread: {
          installationId: row.installation_id,
          surfaceBindingId: row.binding_id,
          teamId: row.team_id,
          channelId: row.channel_id,
          threadTs: row.thread_ts,
        },
        shareScope:
          row.surface_kind === "private_channel" ? "private_channel" : null,
      };
    },

    async notePress(input) {
      await db.execute(sql`
        UPDATE task_proposals SET pressed_at = now()
        WHERE id = ${input.proposalId}::uuid
          AND agent_id = ${input.agentId}::uuid AND state = 'open'`);
    },

    async gone(input) {
      const rows = rowsOf(
        await db.execute(sql`
          SELECT 1 FROM task_proposals
          WHERE id = ${input.proposalId}::uuid
            AND agent_id = ${input.agentId}::uuid`),
      );
      return rows.length === 0;
    },

    async expireOnPress(input) {
      const rows = rowsOf(
        await db.execute(sql`
          UPDATE task_proposals SET state = 'expired', ended_at = now()
          WHERE id = ${input.proposalId}::uuid
            AND agent_id = ${input.agentId}::uuid AND state = 'open'
          RETURNING id`),
      );
      return rows.length > 0;
    },

    reopen: (input) =>
      db.transaction(async (tx) => {
        const rows = rowsOf(
          await tx.execute(sql`
            UPDATE task_proposals
            SET state = 'open', started_by_user_id = NULL, started_at = NULL,
              start_reply_ts = NULL, start_post_ts = NULL,
              start_post_claimed_at = NULL
            WHERE id = ${input.proposalId}::uuid
              AND agent_id = ${input.agentId}::uuid AND state = 'started'
              AND started_by_user_id = ${input.starter}::uuid
              AND started_session_id IS NULL
            RETURNING id`),
        );
        if (rows.length === 0) return false;
        await recordDecisionIn(tx, input.denial);
        return true;
      }),

    recordSession: (input) =>
      db.transaction(async (tx) => {
        const [made] = rowsOf<{ turns: string[]; sessions: string[] }>(
          await tx.execute(sql`
            SELECT array_remove(ARRAY[p.turn_id], NULL) AS turns,
              array_remove(ARRAY[rr.session_id], NULL) AS sessions
            FROM task_proposals p
            LEFT JOIN routine_runs rr ON rr.id = p.routine_run_id
            WHERE p.id = ${input.proposalId}::uuid
              AND p.agent_id = ${input.agentId}::uuid`),
        );
        if (made === undefined) return false;
        // The task goes by the proposal's words, whoever pressed [Start].
        await takeWords(tx, { sessionId: input.sessionId }, made);
        const rows = rowsOf(
          await tx.execute(sql`
            UPDATE task_proposals
            SET started_session_id = ${input.sessionId}::uuid
            WHERE id = ${input.proposalId}::uuid
              AND agent_id = ${input.agentId}::uuid AND state = 'started'
              AND started_session_id IS NULL
            RETURNING id`),
        );
        return rows.length > 0;
      }),

    async claimStartPost(input) {
      // A claim a stopped process left ends by itself, well past the one
      // Slack call it is held for.
      const rows = rowsOf(
        await db.execute(sql`
          UPDATE task_proposals SET start_post_claimed_at = now()
          WHERE id = ${input.proposalId}::uuid
            AND agent_id = ${input.agentId}::uuid
            AND started_by_user_id = ${input.starter}::uuid
            AND start_post_ts IS NULL
            AND (start_post_claimed_at IS NULL
              OR start_post_claimed_at <= now() - interval '1 minute')
          RETURNING id`),
      );
      return rows.length > 0;
    },

    async recordStartPost(input) {
      const [row] = rowsOf<{ start_post_ts: string | null }>(
        await db.execute(sql`
          UPDATE task_proposals
          SET start_post_ts = coalesce(start_post_ts, ${input.ts}),
            start_post_claimed_at = NULL
          WHERE id = ${input.proposalId}::uuid
            AND agent_id = ${input.agentId}::uuid
            AND source_kind = 'look_around' AND state = 'started'
            AND started_by_user_id = ${input.starter}::uuid
          RETURNING start_post_ts`),
      );
      return row?.start_post_ts ?? null;
    },

    async skip(input) {
      const userId = input.userId.toLowerCase();
      const rows = rowsOf(
        await db.execute(sql`
          WITH listed AS (
            SELECT p.id, p.workspace_id FROM ${placedProposals()}
            WHERE p.id = ${input.proposalId}::uuid
              AND ${listable(db, input.workspaceId, userId)}
              AND ${seenBy(input.viewer)}
          ), skipped AS (
            INSERT INTO task_proposal_skips (proposal_id, workspace_id, user_id)
            SELECT id, workspace_id, ${userId}::uuid FROM listed
            ON CONFLICT (proposal_id, user_id) DO NOTHING
          )
          SELECT id FROM listed`),
      );
      return rows.length > 0;
    },

    async openAgentIds(input) {
      if (!UUID.test(input.userId) || !UUID.test(input.workspaceId)) return [];
      const rows = rowsOf<{ agent_id: string }>(
        await db.execute(sql`
          SELECT DISTINCT p.agent_id FROM ${placedProposals()}
          WHERE ${listable(db, input.workspaceId, input.userId.toLowerCase(), input.unposted)}`),
      );
      return rows.map((row) => row.agent_id);
    },

    async openPage(input) {
      const cursor = input.cursor ? decodeCreatedAtCursor(input.cursor) : null;
      // A malformed id names nobody; it must not reach a uuid comparison.
      if (
        !UUID.test(input.userId) ||
        !UUID.test(input.workspaceId) ||
        (input.agentId !== undefined && !UUID.test(input.agentId))
      ) {
        return { items: [], nextCursor: null };
      }
      const ofAgent =
        input.agentId === undefined
          ? sql`true`
          : sql`p.agent_id = ${input.agentId}::uuid`;
      const ofRoutine =
        input.routineId === undefined
          ? sql`true`
          : sql`l.routine_id = ${input.routineId}::uuid`;
      const after =
        cursor === null
          ? sql`true`
          : sql`(p.opened_at, p.id) > (${cursor.created_at}::timestamptz, ${cursor.id}::uuid)`;
      const rows = rowsOf<
        ProposalRow & {
          cursor_at: string;
          agent_name: string;
          answer_text: string | null;
          decision_reason: string | null;
          team_id: string | null;
          channel_id: string | null;
          thread_ts: string | null;
          place_id: ConversationId;
          routine_id: string | null;
          routine_name: string;
          routine_name_shown_to: string | null;
          routine_run_id: string | null;
          looked_at: OpenTaskProposal["lookedAt"] | null;
          withdrawn_reason: LookAroundUnpostedReason | null;
          repository_reads: (Omit<RepositoryReadLocation, "kind"> & {
            kind: string;
            read_at: string;
          })[];
        }
      >(
        await db
          .execute(sql`
            SELECT p.*, p.opened_at::text AS cursor_at, a.name AS agent_name,
              t.answer_text, t.decision_reason,
              c.id AS place_id,
              coalesce(tp.slack_team_id, l.team_id) AS team_id,
              coalesce(tp.slack_channel_id, l.channel_id) AS channel_id,
              coalesce(tp.slack_thread_ts, nullif(l.card_thread_ts, ''),
                l.card_ts) AS thread_ts,
              CASE WHEN l.routine_state <> 'deleted' THEN l.routine_id END
                AS routine_id, l.routine_name,
              l.routine_name_shown_to, l.looked_at,
              (SELECT coalesce(json_agg(json_build_object(
                  'kind', r.kind, 'repository', r.repository, 'path', r.path,
                  'number', r.number, 'commit', r.commit_sha,
                  'read_at', r.read_at)
                ORDER BY r.read_at, r.kind, r.repository, r.path, r.number,
                  r.commit_sha), '[]'::json)
                FROM conversation_turn_repository_reads r
                WHERE r.turn_id = p.turn_id) AS repository_reads
            FROM ${placedProposals()}
            LEFT JOIN conversation_turns t ON t.id = p.turn_id
            LEFT JOIN conversation_topics tp ON tp.id = p.topic_id
            WHERE ${listable(db, input.workspaceId, input.userId.toLowerCase(), input.unposted)}
              AND ${seenBy(input.viewer)}
              AND NOT EXISTS (SELECT 1 FROM task_proposal_skips s
                WHERE s.proposal_id = p.id
                  AND s.user_id = ${input.userId.toLowerCase()}::uuid)
              AND ${ofAgent}
              AND ${ofRoutine}
              AND ${after}
            ORDER BY p.opened_at, p.id
            LIMIT ${input.limit + 1}`)
          .catch(rethrowCursorCastError),
      );
      const page = rows.slice(0, input.limit);
      const last = page[page.length - 1];
      return {
        items: page.map((row) => ({
          proposalId: row.id,
          agentId: row.agent_id,
          agentName: row.agent_name,
          routine:
            row.routine_id === null
              ? null
              : {
                  id: row.routine_id,
                  name: row.routine_name,
                  nameShownTo: row.routine_name_shown_to,
                  runId: row.routine_run_id,
                },
          conversationId: row.place_id,
          openedAt: new Date(row.opened_at),
          expiresAt: new Date(row.expires_at),
          draft: row.draft,
          words: row.answer_text,
          reason: row.decision_reason,
          lookedAt: row.looked_at ?? [],
          unpostedReason: row.withdrawn_reason,
          repositoryReads: row.repository_reads.map((read) => ({
            ...read,
            read_at: new Date(read.read_at).toISOString(),
          })),
          thread:
            row.team_id !== null && row.channel_id !== null && row.thread_ts
              ? {
                  teamId: row.team_id,
                  channelId: row.channel_id,
                  threadTs: row.thread_ts,
                }
              : null,
        })),
        nextCursor:
          rows.length > input.limit && last !== undefined
            ? encodeCreatedAtCursor({ created_at: last.cursor_at, id: last.id })
            : null,
      };
    },
  };
}
