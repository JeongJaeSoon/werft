import type { ConversationTurnId } from "@werft-ai/contracts";
import type { RepositoryReadLocation } from "@werft-ai/contracts/repository-reads";
import {
  type AskedWords,
  askedWordsOf,
  type ConversationTaskDraft,
  mayBeProposed,
  type SecretKey,
  type StartedProposal,
  type TurnRecord,
  turnWordsOf,
} from "@werft-ai/platform";
import { eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { conversationTurns } from "../schema.ts";
import { readTaskFields } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { keptTurnRequest } from "./conversation-turn-queue.ts";
import { offered } from "./look-around-proposals.ts";

/**
 * The request a turn kept for its task (`keptTurnRequest`), the person's own
 * words apart from what the agent had asked them back.
 */
export async function keptTurnWords(
  db: Database,
  secretKey: SecretKey,
  turnId: ConversationTurnId,
): Promise<AskedWords | null> {
  const text = await keptTurnRequest(db, secretKey, turnId);
  if (text === null) return null;
  const [turn] = await db
    .select({ subject: conversationTurns.slackSubject })
    .from(conversationTurns)
    .where(eq(conversationTurns.id, turnId));
  return askedWordsOf(text, turn?.subject?.parts);
}

/**
 * The places the turn `p.turn_id` names read, as JSON, in the one order a
 * proposal's message lists them: what the message says is told apart by
 * writing that list again.
 */
export const proposalReads = sql`(
  SELECT coalesce(json_agg(json_build_object(
      'kind', r.kind, 'repository', r.repository, 'path', r.path,
      'number', r.number, 'commit', r.commit_sha)
    ORDER BY r.read_at, r.repository, r.kind, r.path, r.number,
      r.commit_sha), '[]'::json)
  FROM conversation_turn_repository_reads r
  WHERE r.turn_id = p.turn_id)`;

/**
 * What the card of the proposal `p` shows, of the turn `t` it came from: an
 * introduction's card shows each task's goal, another's the turn's answer
 * alone.
 */
export const offeredByTurn = sql`
  CASE t.decision WHEN 'introduce' THEN p.draft ->> 'goal'
    ELSE coalesce(t.answer_text, '') END`;

/** The proposals started into the session, the one that opened it first. */
async function startedProposals(
  db: Database,
  sessionId: string,
): Promise<StartedProposal[]> {
  const rows = rowsOf<{
    draft: ConversationTaskDraft;
    offered: string | null;
    by_reply: boolean;
    turn_sequences: number[];
    repository_reads: RepositoryReadLocation[];
  }>(
    await db.execute(sql`
      SELECT p.draft, p.start_reply_ts IS NOT NULL AS by_reply,
        (SELECT ${offeredByTurn} FROM conversation_turns t
          WHERE t.id = p.turn_id) AS offered,
        (SELECT coalesce(json_agg(st.sequence), '[]'::json) FROM turns st
          WHERE st.session_id = p.started_session_id
            AND st.slack_message ->> 'ts' = p.source_ts) AS turn_sequences,
        ${proposalReads} AS repository_reads
      FROM task_proposals p
      WHERE p.workspace_id = (SELECT s.workspace_id FROM sessions s
          WHERE s.id = ${sessionId}::uuid)
        AND p.started_session_id = ${sessionId}::uuid
      ORDER BY p.started_at, p.seq`),
  );
  return rows.map((row) => ({
    draft: row.draft,
    offered: row.offered ?? offered(row.draft),
    startedByReply: row.by_reply,
    turnSequences: row.turn_sequences,
    repositoryReads: row.repository_reads,
  }));
}

/**
 * The turns with what a person wrote of each told apart from what the
 * platform wrote around it (turnWordsOf). One whose source was deleted says
 * neither: its message is withheld, and what was read of it goes with it.
 */
export async function withTurnWords<T extends TurnRecord>(
  db: Database,
  sessionId: string,
  records: T[],
): Promise<T[]> {
  const shown = records.some((turn) => turn.source_deleted_at === null);
  const task = shown ? await readTaskFields(db, sessionId) : null;
  if (task === null || task.request === null) return records;
  const { request, interpretation } = task;
  const read = records.map((record) => ({
    record,
    turn: { sequence: Number(record.turn_id), message: record.message },
  }));
  const proposals = read.some(
    ({ record, turn }) =>
      record.source_deleted_at === null && mayBeProposed(turn, request),
  )
    ? await startedProposals(db, sessionId)
    : [];
  return read.map(({ record, turn }) => {
    if (record.source_deleted_at !== null) return record;
    const words = turnWordsOf(turn, { request, interpretation, proposals });
    return words === null
      ? record
      : {
          ...record,
          person_message: words.personMessage,
          brief: { goal: words.brief.goal, done_when: words.brief.doneWhen },
        };
  });
}
