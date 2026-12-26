import type {
  BotTalkFacts,
  BotTalkStore,
  BotTalkToolUse,
  BotTalkTurn,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { eventWithNeutralFields } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";

const neutral = eventWithNeutralFields(sql`e`);

/**
 * When a person last took part in the session: a turn neither a bot, a
 * routine's run nor another agent started (the words are none of a person's,
 * so they do not start the talk over), an answer, a post in an open thread of
 * it that is not a bot's (the inbox keeps its thread and time once handled,
 * as the task close reads it), or the end of its archived events.
 */
function personAt(sessionId: string) {
  return sql`greatest(
    (SELECT max(t.created_at) FROM turns t WHERE t.session_id = ${sessionId}::uuid
      AND coalesce(t.requester_kind, '') NOT IN ('slack_bot', 'routine')
      AND t.requester_auth->'via' IS NULL),
    (SELECT max(p.answered_at) FROM pending_requests p
      WHERE p.session_id = ${sessionId}::uuid),
    (SELECT max(ie.received_at) FROM session_links l
      JOIN slack_installations si ON si.id = l.installation_id
      JOIN slack_apps sa ON sa.app_id = si.app_id
      JOIN slack_inbound_events ie ON ie.team_id = si.team_id
        AND ie.from_bot IS NOT TRUE
        AND ie.conversation_key =
          sa.id::text || ':' || l.channel_id || ':' || l.thread_id
      WHERE l.session_id = ${sessionId}::uuid AND l.closed_at IS NULL),
    (SELECT max(a.last_created_at) FROM session_event_archives a
      WHERE a.session_id = ${sessionId}::uuid))`;
}

type TurnRow = { sequence: number; message: string };
type EventRow = { sequence: number; type: string; payload: unknown };

/** The turn's text, calls and results from its events, in their order. */
function turnOf(row: TurnRow, events: readonly EventRow[]): BotTalkTurn {
  const said: string[] = [];
  const tools: (BotTalkToolUse & { id: unknown })[] = [];
  for (const event of events) {
    const payload = (event.payload ?? {}) as Record<string, unknown>;
    if (event.type === "assistant") {
      if (
        payload.parent_tool_use_id == null &&
        typeof payload.text === "string"
      )
        said.push(payload.text);
      continue;
    }
    if (event.type === "tool_use") {
      const call = (payload.tool_call ?? {}) as Record<string, unknown>;
      tools.push({
        id: call.id,
        // A call whose name is unread is no wait tool: it counts as work.
        name: typeof call.name === "string" ? call.name : "",
        input: call.input ?? null,
        isError: null,
        text: null,
      });
      continue;
    }
    const result = (payload.tool_result ?? {}) as Record<string, unknown>;
    const tool = tools.find((t) => t.id === result.tool_call_id);
    if (tool === undefined) continue;
    tool.isError =
      typeof result.is_error === "boolean" ? result.is_error : null;
    tool.text = typeof result.text === "string" ? result.text : null;
  }
  return {
    sequence: row.sequence,
    message: row.message,
    reply: said.join("\n"),
    tools: tools.map(({ id: _, ...tool }) => tool),
  };
}

export function createPostgresBotTalkFacts(db: Database): BotTalkStore {
  return {
    async facts(sessionId, waitTools, turnsRead): Promise<BotTalkFacts> {
      const wait = sql`ARRAY[${sql.join(
        waitTools.map((name) => sql`${name}`),
        sql`, `,
      )}]::text[]`;
      const [head] = rowsOf<{
        now_ms: number;
        last_sequence: number;
        talk_since_ms: number | null;
      }>(
        await db.execute(sql`
          WITH person AS (SELECT ${personAt(sessionId)} AS at),
          -- The last turn that worked, read from the newest event back.
          work AS (
            SELECT t.sequence FROM events e JOIN turns t ON t.id = e.turn_id
            WHERE e.session_id = ${sessionId}::uuid AND e.type = 'tool_use'
              AND NOT coalesce(${neutral}->'tool_call'->>'name', '') = ANY(${wait})
            ORDER BY e.id DESC LIMIT 1
          )
          SELECT (extract(epoch FROM ${DB_NOW}) * 1000)::float8 AS now_ms,
            coalesce((SELECT max(t.sequence) FROM turns t
              WHERE t.session_id = ${sessionId}::uuid), 0) AS last_sequence,
            (SELECT (extract(epoch FROM min(t.ended_at)) * 1000)::float8
              FROM turns t, person
              WHERE t.session_id = ${sessionId}::uuid
                AND t.requester_kind = 'slack_bot' AND t.ended_at IS NOT NULL
                AND (person.at IS NULL OR t.created_at > person.at)
                AND t.sequence > coalesce((SELECT sequence FROM work), 0)
            ) AS talk_since_ms`),
      );
      if (head === undefined) throw new Error("The bot talk read no row");
      const turnRows = rowsOf<TurnRow>(
        await db.execute(sql`
          WITH person AS (SELECT ${personAt(sessionId)} AS at)
          SELECT t.sequence, t.message FROM turns t, person
          WHERE t.session_id = ${sessionId}::uuid
            AND t.requester_kind = 'slack_bot' AND t.ended_at IS NOT NULL
            AND (person.at IS NULL OR t.created_at > person.at)
          ORDER BY t.sequence DESC LIMIT ${turnsRead}`),
      ).reverse();
      // By the session's event index: the turns read are its last ones.
      const events =
        turnRows.length === 0
          ? []
          : rowsOf<EventRow>(
              await db.execute(sql`
                SELECT t.sequence, e.type, ${neutral} AS payload
                FROM events e JOIN turns t ON t.id = e.turn_id
                WHERE e.session_id = ${sessionId}::uuid
                  AND e.type IN ('assistant', 'tool_use', 'tool_result')
                  AND t.session_id = ${sessionId}::uuid
                  AND t.sequence IN (${sql.join(
                    turnRows.map((row) => sql`${row.sequence}::int`),
                    sql`, `,
                  )})
                ORDER BY e.id`),
            );
      return {
        now: new Date(head.now_ms),
        lastSequence: head.last_sequence,
        talkSince:
          head.talk_since_ms === null ? null : new Date(head.talk_since_ms),
        turns: turnRows.map((row) =>
          turnOf(
            row,
            events.filter((event) => event.sequence === row.sequence),
          ),
        ),
      };
    },
  };
}
