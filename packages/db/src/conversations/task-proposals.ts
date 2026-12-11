import type {
  ConversationId,
  ConversationTopicId,
  ConversationTurnId,
  TaskProposalId,
  TaskProposalState,
} from "@werft-ai/contracts";
import {
  type ClosedTaskProposal,
  type ConversationTaskDraft,
  type OpenTaskWork,
  type RecordedTaskProposal,
  sessionWorkClosed,
  type TaskProposalStore,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { threadWorkAdmission, threadWorkLinkedAt } from "./session-work.ts";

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

const closed = (row: ProposalRow): ClosedTaskProposal => ({
  proposalId: row.id,
  workspaceId: row.workspace_id,
  agentId: row.agent_id,
  topicId: row.topic_id,
  turnId: row.turn_id,
});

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
          now: Date | string;
        }>(
          await tx.execute(sql`
            SELECT tp.slack_team_id AS team_id,
              tp.slack_channel_id AS channel_id,
              tp.slack_thread_ts AS thread_ts, now() AS now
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

        const [opened] = rowsOf<{
          opened_at: Date | string;
          expires_at: Date | string;
        }>(
          await tx.execute(sql`
            INSERT INTO task_proposals (
              id, workspace_id, agent_id, conversation_id, topic_id, turn_id,
              source_ts, draft, state, opened_at, expires_at
            ) VALUES (
              ${input.proposalId}::uuid, ${input.workspaceId}::uuid,
              ${input.agentId}::uuid, ${input.conversationId}::uuid,
              ${input.topicId}::uuid, ${input.turnId}::uuid,
              ${input.sourceTs}, ${JSON.stringify(input.draft)}::jsonb, 'open',
              now(), now() + ${input.openForMs} * interval '1 millisecond'
            )
            RETURNING opened_at, expires_at`),
        );
        if (opened === undefined) throw new Error("task proposal not written");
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
        const [started] = rowsOf<ProposalRow>(
          await tx.execute(sql`
            UPDATE task_proposals
            SET state = 'started', started_by_user_id = ${input.starter}::uuid,
              started_at = now()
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
      const rows = rowsOf<ProposalRow>(
        await db.execute(sql`
          UPDATE task_proposals SET state = 'expired', ended_at = now()
          WHERE id IN (
            SELECT id FROM task_proposals
            WHERE state = 'open' AND expires_at <= now()
            ORDER BY expires_at, id
            LIMIT ${input.limit}
            FOR UPDATE SKIP LOCKED)
          RETURNING *`),
      );
      return { expired: rows.map(closed) };
    },

    withdrawOfSource: async (input) => {
      const rows = rowsOf<ProposalRow>(
        await db.execute(sql`
          UPDATE task_proposals p SET state = 'withdrawn', ended_at = now()
          FROM conversation_topics tp
          WHERE tp.id = p.topic_id
            AND p.workspace_id = ${input.workspaceId}::uuid
            AND tp.slack_team_id = ${input.teamId}
            AND tp.slack_channel_id = ${input.channelId}
            AND p.source_ts = ${input.ts}
            AND p.state = 'open'
          RETURNING p.*`),
      );
      return { withdrawn: rows.map(closed) };
    },
  };
}
