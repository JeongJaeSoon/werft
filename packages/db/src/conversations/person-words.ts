import type { PendingQuestion, QuestionAnswer } from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { personSpoke } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { sourceDeletedAt, turnSourcesStand } from "./deleted-sources.ts";

/**
 * What people wrote in the session, a text each: their own messages without
 * what the platform put under them, their answers to its questions, what was
 * said in the conversation it carries on, and the saved instructions of a
 * routine that runs in it. Nothing an agent, a bot or a key wrote, and no
 * message that was deleted.
 */
export async function personWordsIn(
  db: Database,
  sessionId: string,
): Promise<string[]> {
  const said = rowsOf<{
    requesterKind: string | null;
    requesterAuth: unknown;
    sentByPerson: boolean;
    fromPersonMessage: boolean;
    message: string | null;
    own: number | null;
    instructions: string | null;
  }>(
    await db.execute(sql`
      SELECT t.requester_kind AS "requesterKind",
        t.requester_auth AS "requesterAuth",
        t.sent_by_person AS "sentByPerson",
        t.from_person_message AS "fromPersonMessage",
        -- A task's first message is the agent's, made of the person's request.
        CASE WHEN t.sequence = 1 AND t.from_person_message
          THEN s.task_request ->> 'text' ELSE t.message END AS message,
        t.own_message_length AS own,
        (SELECT r.instructions FROM routines r
          WHERE t.requester_kind = 'routine' AND r.id::text = t.requester_id
        ) AS instructions
      FROM turns t JOIN sessions s ON s.id = t.session_id
      WHERE t.session_id = ${sessionId}::uuid
        AND ${turnSourcesStand(sql`t`, sql`s.workspace_id`)}`),
  );
  const answered = rowsOf<{
    questions: PendingQuestion[] | null;
    answers: QuestionAnswer[] | null;
  }>(
    await db.execute(sql`
      SELECT p.payload -> 'questions' AS questions,
        p.answer -> 'answers' AS answers
      FROM pending_requests p
      WHERE p.session_id = ${sessionId}::uuid AND p.kind = 'question'
        AND p.answered_by #>> '{principal,kind}' = 'user'`),
  );
  const carried = rowsOf<{ asked: string }>(
    await db.execute(sql`
      SELECT c.asked FROM session_carried_turns c
      JOIN sessions s ON s.id = c.session_id
      WHERE c.session_id = ${sessionId}::uuid AND c.asked IS NOT NULL
        AND ${sourceDeletedAt(sql`c.sources`, sql`s.workspace_id`)} IS NULL`),
  );
  return [
    ...said.flatMap(({ message, own, instructions, ...turn }) => {
      if (instructions !== null) return [instructions];
      if (message === null || !personSpoke(turn)) return [];
      return [message.slice(0, own ?? undefined)];
    }),
    ...answered.flatMap(({ questions, answers }) =>
      (answers ?? []).flatMap((answer) => [
        ...(answer.free_text === undefined ? [] : [answer.free_text]),
        ...(questions ?? [])
          .filter(({ question_id }) => question_id === answer.question_id)
          .flatMap(({ options }) => options)
          .filter(({ option_id }) =>
            answer.selected_option_ids.includes(option_id),
          )
          .map(({ label }) => label),
      ]),
    ),
    ...carried.map(({ asked }) => asked),
  ];
}
