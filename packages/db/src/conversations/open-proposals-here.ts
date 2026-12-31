import type {
  ConversationTurnId,
  LookAroundSource,
  LookAroundTargetKey,
} from "@werft-ai/contracts";
import {
  type ConversationTaskDraft,
  sameItem,
  sameThreadItem,
  type TargetItem,
  type ThreadProposalWords,
  targetItemOf,
  threadProposalIsOf,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { proposalOfHidden, topicHidden } from "./hidden-conversations.ts";
import { lookAroundChannel } from "./look-around-channels.ts";

type ChannelOfAgent = { agentId: string; teamId: string; channelId: string };

/** What the turn `t` of the topic `tp` says its proposal is about, but the goal. */
const wordsOfTurn = sql`
  (SELECT rel.repository_id FROM agent_releases rel
    WHERE rel.id = coalesce(t.release_id, (SELECT a.active_release_id
      FROM agents a WHERE a.id = t.agent_id))) AS own_repository,
  (SELECT coalesce(json_agg(json_build_object('kind', r.kind,
      'repository', r.repository, 'number', r.number)), '[]'::json)
    FROM conversation_turn_repository_reads r
    WHERE r.turn_id = t.id) AS reads,
  tp.slack_channel_id AS channel_id, tp.slack_thread_ts AS thread_ts`;

type TurnWords = {
  own_repository: string | null;
  reads: ThreadProposalWords["reads"];
  channel_id: string;
  thread_ts: string;
};

const wordsOf = (
  turn: TurnWords,
  draft: ConversationTaskDraft,
  sourceTs: string,
): ThreadProposalWords => ({
  goal: draft.goal,
  repository: draft.repository ?? turn.own_repository,
  reads: turn.reads,
  channelId: turn.channel_id,
  posts: [sourceTs, turn.thread_ts],
});

/** What a proposal the turn is about to make says it is about. */
export async function threadProposalWords(
  db: Database,
  input: {
    turnId: ConversationTurnId;
    draft: ConversationTaskDraft;
    sourceTs: string;
  },
): Promise<ThreadProposalWords | null> {
  const [turn] = rowsOf<TurnWords>(
    await db.execute(sql`
      SELECT ${wordsOfTurn} FROM conversation_turns t
      JOIN conversation_topics tp ON tp.id = t.topic_id
      WHERE t.id = ${input.turnId}::uuid`),
  );
  return turn === undefined ? null : wordsOf(turn, input.draft, input.sourceTs);
}

/**
 * Whether the agent has a proposal open in the channel about the same thing,
 * whichever routine or thread made it. One an owner hid, or in another
 * channel, is not counted: whoever is told of this may not see it. Held to
 * the end of the transaction against another proposal of the agent there.
 */
export async function itemProposedIn(
  tx: Database,
  at: ChannelOfAgent,
  about: { item: TargetItem } | { thread: ThreadProposalWords },
): Promise<boolean> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`task_proposals:${at.agentId}:in:${at.teamId}:${at.channelId}`}, 0))`,
  );
  const open: SQL = sql`p.agent_id = ${at.agentId}::uuid
    AND p.state = 'open' AND p.expires_at > now()`;
  const looked = rowsOf<{
    target_key: LookAroundTargetKey;
    sources: LookAroundSource[] | null;
  }>(
    await tx.execute(sql`
      SELECT p.target_key, r.sources FROM task_proposals p
      JOIN routine_runs rr ON rr.id = p.routine_run_id
      JOIN routines r ON r.id = rr.routine_id
      JOIN slack_installations i ON i.id = r.installation_id
      WHERE p.source_kind = 'look_around' AND ${open}
        AND i.team_id = ${at.teamId}
        AND ${lookAroundChannel()} = ${at.channelId}
        AND NOT ${proposalOfHidden()}`),
  );
  for (const row of looked) {
    const item = targetItemOf(row.target_key, row.sources ?? []);
    if (item === null) continue;
    if (
      "item" in about
        ? sameItem(about.item, item)
        : threadProposalIsOf(about.thread, item)
    ) {
      return true;
    }
  }
  const threads = rowsOf<
    TurnWords & { draft: ConversationTaskDraft; source_ts: string }
  >(
    await tx.execute(sql`
      SELECT p.draft, p.source_ts, ${wordsOfTurn} FROM task_proposals p
      JOIN conversation_turns t ON t.id = p.turn_id
      JOIN conversation_topics tp ON tp.id = p.topic_id
      WHERE p.source_kind = 'conversation' AND ${open}
        AND tp.slack_team_id = ${at.teamId}
        AND tp.slack_channel_id = ${at.channelId}
        AND NOT ${topicHidden("tp")}`),
  );
  return threads.some((row) => {
    const words = wordsOf(row, row.draft, row.source_ts);
    return "item" in about
      ? threadProposalIsOf(words, about.item)
      : sameThreadItem(words, about.thread);
  });
}
