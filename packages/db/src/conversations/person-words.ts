import type { PendingQuestion, QuestionAnswer } from "@werft-ai/contracts";
import {
  commentWords,
  requestsIn,
  typedWords,
  unquoted,
} from "@werft-ai/platform";
import { eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { agentReleases, agents, sessions } from "../schema.ts";
import { callersInside, keySpoke, personSpoke } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { sourceDeletedAt, turnSourcesStand } from "./deleted-sources.ts";

/**
 * The session, and each its work was handed on from, back to the first, with
 * when the last of it was: what was written there since is not of this work.
 */
const cameFrom = (sessionId: string) => sql`WITH RECURSIVE came AS (
  SELECT ${sessionId}::uuid AS session_id, 'infinity'::timestamptz AS until
  UNION ALL
  SELECT h.giver_session_id,
    (SELECT max(m.created_at) FROM handoff_messages m
      WHERE m.handoff_id = h.id AND m.kind IN ('request', 'answer')
        AND m.created_at <= c.until)
  FROM came c JOIN agent_handoffs h ON h.receiver_session_id = c.session_id)`;

/**
 * What people wrote in the session and where its work was handed on from, a
 * text each: their own messages without what the platform put under them,
 * those sent with a key, their answers to its questions, what was said in the
 * conversation it carries on, the ask a conversation handed its work on for,
 * the saved instructions of a routine that runs in it, and a comment on GitHub
 * whose writer is known to be inside the agent. Of a message, what they typed
 * (`typedWords`); of posts put together, what was asked (`requestsIn`).
 * Nothing an agent or a bot wrote, and no message that was deleted.
 */
export async function personWordsIn(
  db: Database,
  sessionId: string,
): Promise<string[]> {
  const came = cameFrom(sessionId);
  const said = rowsOf<{
    requesterKind: string | null;
    requesterAuth: unknown;
    sentByPerson: boolean;
    fromPersonMessage: boolean;
    message: string | null;
    own: number | null;
    instructions: string | null;
    mentionId: string | null;
    /** An emoji asked, and its message quotes the one the emoji is on. */
    pointed: boolean;
  }>(
    await db.execute(sql`${came}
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
        ) AS instructions,
        -- The issue or pull request itself is no comment.
        (SELECT g.id FROM github_mentions g
          WHERE t.requester_auth ->> 'method' = 'github_mention'
            AND g.id::text = t.requester_auth ->> 'mention_id'
            AND g.source <> 'item') AS "mentionId",
        EXISTS (SELECT 1 FROM slack_emoji_asks x
          WHERE x.workspace_id = s.workspace_id
            AND x.team_id = t.slack_message ->> 'team_id'
            AND x.channel_id = t.slack_message ->> 'channel_id'
            AND x.ts = t.slack_message ->> 'ts') AS pointed
      FROM came c JOIN turns t ON t.session_id = c.session_id
        AND t.created_at <= c.until
      JOIN sessions s ON s.id = t.session_id
      WHERE ${turnSourcesStand(sql`t`, sql`s.workspace_id`)}
      ORDER BY c.until DESC, t.sequence`),
  );
  const mentions = new Set(said.flatMap(({ mentionId }) => mentionId ?? []));
  const inside = await writtenInside(db, sessionId, mentions);
  const answered = rowsOf<{
    questions: PendingQuestion[] | null;
    answers: QuestionAnswer[] | null;
  }>(
    await db.execute(sql`${came}
      SELECT p.payload -> 'questions' AS questions,
        p.answer -> 'answers' AS answers
      FROM came c JOIN pending_requests p ON p.session_id = c.session_id
        AND p.answered_at <= c.until
      WHERE p.kind = 'question'
        AND p.answered_by #>> '{principal,kind}' IN ('user', 'api_key')`),
  );
  const carried = rowsOf<{ asked: string }>(
    await db.execute(sql`${came}
      SELECT b.asked FROM came c
      JOIN session_carried_turns b ON b.session_id = c.session_id
      JOIN sessions s ON s.id = b.session_id
      WHERE b.asked IS NOT NULL
        AND ${sourceDeletedAt(sql`b.sources`, sql`s.workspace_id`)} IS NULL`),
  );
  const begun = rowsOf<{ asked: string }>(
    await db.execute(sql`${came}
      SELECT asked.post ->> 'text' AS asked FROM came c
      JOIN agent_handoffs h ON h.receiver_session_id = c.session_id
      JOIN handoff_messages m ON m.handoff_id = h.id AND m.kind = 'request'
      CROSS JOIN LATERAL jsonb_array_elements(h.asked_posts)
        WITH ORDINALITY AS asked (post, n)
      WHERE asked.post ? 'text' AND m.body IS NOT NULL
      ORDER BY h.created_at, asked.n`),
  );
  return [
    ...begun.map(({ asked }) => typedWords(asked)),
    ...said.flatMap(
      ({ message, own, instructions, mentionId, pointed, ...turn }) => {
        if (instructions !== null) return [instructions];
        if (message === null) return [];
        if (mentionId !== null) {
          return inside.has(mentionId) ? [commentWords(message)] : [];
        }
        if (!personSpoke(turn) && !keySpoke(turn)) return [];
        return requestsIn(message.slice(0, own ?? undefined)).map((words) =>
          typedWords(pointed ? unquoted(words) : words),
        );
      },
    ),
    ...answered.flatMap(({ questions, answers }) =>
      (answers ?? []).flatMap((answer) => [
        ...(answer.free_text === undefined
          ? []
          : [typedWords(answer.free_text)]),
        ...(questions ?? [])
          .filter(({ question_id }) => question_id === answer.question_id)
          .flatMap(({ options }) => options)
          .filter(({ option_id }) =>
            answer.selected_option_ids.includes(option_id),
          )
          .map(({ label }) => label),
      ]),
    ),
    ...carried.flatMap(({ asked }) => requestsIn(asked).map(typedWords)),
  ];
}

/** Of the comments, those whose writer is inside the session's agent now. */
async function writtenInside(
  db: Database,
  sessionId: string,
  mentionIds: ReadonlySet<string>,
): Promise<Set<string>> {
  const inside = new Set<string>();
  if (mentionIds.size === 0) return inside;
  const [agent] = await db
    .select({ workspaceId: agents.workspaceId, agentId: agents.id })
    .from(sessions)
    .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .innerJoin(agents, eq(agents.id, agentReleases.agentId))
    .where(eq(sessions.id, sessionId));
  if (agent === undefined) return inside;
  for (const id of mentionIds) {
    if (await callersInside(db, agent, [id])) inside.add(id);
  }
  return inside;
}
