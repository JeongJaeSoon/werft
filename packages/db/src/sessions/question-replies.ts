import type { PendingQuestion } from "@werft-ai/contracts";
import { REPLY_ANSWER_KEY, type RepliedQuestion } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

type AskedPayload = { questions?: PendingQuestion[] };

// The key an answer came under, of request `pr` of session `s`.
const answeredUnder = sql`(
  SELECT ik.key FROM idempotency_keys ik
  WHERE ik.principal = s.owner_id AND ik.operation = 'answer'
    AND ik.resource = pr.session_id::text
    AND ik.receipt_id = pr.answer_receipt_id)`;

/**
 * The question of the session that a reply under `key` answers: the one it
 * answered already, else the last asked that may still take an answer. Null
 * for none. Whether the writer may answer it is not read here.
 */
export async function repliedQuestion(
  db: Database,
  sessionId: string,
  key: string,
): Promise<RepliedQuestion | null> {
  const [asked] = rowsOf<{ request_id: string; payload: AskedPayload }>(
    await db.execute(sql`
      SELECT q.request_id, q.payload FROM (
        SELECT pr.request_id, pr.payload, pr.created_at, pr.answered_at,
          ${answeredUnder} AS key
        FROM pending_requests pr JOIN sessions s ON s.id = pr.session_id
        WHERE pr.session_id = ${sessionId}::uuid AND pr.kind = 'question'
          AND (pr.answered_at IS NOT NULL OR pr.resolved_at IS NULL
            -- Lapsed, yet its park may still hold the work on it.
            OR pr.settled_outcome = 'expired')
      ) q
      WHERE q.key = ${key} OR q.answered_at IS NULL
      ORDER BY q.key IS NOT DISTINCT FROM ${key} DESC, q.created_at DESC
      LIMIT 1`),
  );
  const questions = asked?.payload.questions ?? [];
  return asked === undefined || questions.length === 0
    ? null
    : {
        requestId: asked.request_id,
        questionIds: questions.map((question) => question.question_id),
      };
}

const askedWords = ({ questions = [] }: AskedPayload) =>
  JSON.stringify(
    questions.map((question) => [
      question.prompt,
      question.multi_select,
      question.options.map((option) => option.label),
    ]),
  );

/**
 * The request `requestId` asks again: the session's question just before it,
 * in the same words, that a reply in the thread took the answer of. The reply
 * was about something else, and its question still waits. Null for any other.
 */
export async function questionAskedAgain(
  db: Database,
  requestId: string,
): Promise<string | null> {
  const [row] = rowsOf<{
    asked: AskedPayload;
    request_id: string;
    before: AskedPayload;
  }>(
    await db.execute(sql`
      SELECT asked.payload AS asked, pr.request_id, pr.payload AS before
      FROM pending_requests asked
      JOIN sessions s ON s.id = asked.session_id
      JOIN LATERAL (
        SELECT p.* FROM pending_requests p
        WHERE p.session_id = asked.session_id AND p.kind = 'question'
          AND p.request_id <> asked.request_id
          AND p.created_at < asked.created_at
        ORDER BY p.created_at DESC LIMIT 1
      ) pr ON true
      WHERE asked.request_id = ${requestId} AND asked.kind = 'question'
        AND starts_with(${answeredUnder}, ${REPLY_ANSWER_KEY})`),
  );
  return row !== undefined && askedWords(row.asked) === askedWords(row.before)
    ? row.request_id
    : null;
}
