import {
  eventToolCall,
  eventToolResult,
  type HandoffId,
  type SseEvent,
} from "@werft-ai/contracts";
import {
  ANSWER_HANDOFF_TOOL,
  HAND_OFF_TOOL,
  READ_HANDOFFS_TOOL,
  type ReadBy,
  type TurnRecord,
} from "@werft-ai/platform";
import { and, inArray, isNotNull, type SQL, sql } from "drizzle-orm";
import { uuidIn } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { agentHandoffs, sessions } from "../schema.ts";
import { withheldEventPayload } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { receiverSeenBy } from "./handoff-reader.ts";

// What agents wrote each other is in the giver's session too: in the turns
// that take it, and in the calls of the tools it is written and read with.
// Whoever may not see the receiver's session reads it there no more than in
// the list of handoffs.

const WORDED_TOOLS: ReadonlySet<string> = new Set([
  HAND_OFF_TOOL,
  ANSWER_HANDOFF_TOOL,
  READ_HANDOFFS_TOOL,
]);
/** An engine names a tool with its server before it. */
const holdsWords = (tool: string): boolean =>
  WORDED_TOOLS.has(tool.slice(tool.lastIndexOf("__") + 2)) ||
  WORDED_TOOLS.has(tool);

/** Of the work the session handed on, that whose session the reader cannot see. */
async function unseenOf(
  db: Database,
  sessionId: string,
  readBy: ReadBy,
): Promise<HandoffId[]> {
  const given = await db
    .select({
      id: agentHandoffs.id,
      receiverSessionId: agentHandoffs.receiverSessionId,
    })
    .from(agentHandoffs)
    .where(
      and(
        sql`${agentHandoffs.giverSessionId} = ${sessionId}::uuid`,
        isNotNull(agentHandoffs.receiverSessionId),
      ),
    );
  if (given.length === 0) return [];
  const seen = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(
      and(
        inArray(
          sessions.id,
          given.flatMap((one) => one.receiverSessionId ?? []),
        ),
        receiverSeenBy(db, await readBy()),
      ),
    );
  const ids = new Set<string | null>(seen.map(({ id }) => id));
  return given.flatMap((one) => (ids.has(one.receiverSessionId) ? [] : one.id));
}

/** The session's turns with no word an agent the reader cannot see wrote in them. */
export async function withoutUnseenWords<T extends TurnRecord>(
  db: Database,
  sessionId: string,
  turns: T[],
  readBy: ReadBy | undefined,
): Promise<T[]> {
  if (readBy === undefined || turns.length === 0) return turns;
  const unseen = await unseenOf(db, sessionId, readBy);
  if (unseen.length === 0) return turns;
  // A turn run again copies the words of the one before it, whoever has it
  // run: only that one need say whose they are.
  const rows = rowsOf<{ sequence: number }>(
    await db.execute(sql`
      SELECT t.sequence FROM turns t
      WHERE t.session_id = ${sessionId}::uuid
        AND ${sequenceIn(turns.map(({ turn_id }) => turn_id))}
        AND EXISTS (SELECT 1 FROM turns o
          JOIN agent_handoffs h ON h.giver_session_id = o.session_id
          WHERE o.session_id = t.session_id
            AND o.message = t.message AND o.message <> ''
            AND ${uuidIn(sql`h.id`, unseen)}
            AND o.requester_auth -> 'via' @> jsonb_build_array(
              jsonb_build_object('agent_id', h.receiver_agent_id::text)))`),
  );
  const withheld = new Set(rows.map(({ sequence }) => String(sequence)));
  return turns.map((turn) => {
    if (!withheld.has(turn.turn_id)) return turn;
    const { person_message: _, brief: __, ...rest } = turn;
    return { ...rest, message: "", message_withheld: true } as T;
  });
}

const sequenceIn = (turnIds: readonly (string | null)[]): SQL =>
  sql`t.sequence IN (${sql.join(
    [...new Set(turnIds)].map((id) => sql`${Number(id)}`),
    sql`, `,
  )})`;

/** Which of the calls, made before what is read of the session, were of which tool. */
async function toolsCalled(
  db: Database,
  sessionId: string,
  results: readonly { callId: string; turnId: string | null }[],
): Promise<Map<string, string>> {
  const inTurn = results.flatMap(({ turnId }) => turnId ?? []);
  if (inTurn.length === 0) return new Map();
  const call = sql`coalesce(e.neutral -> 'tool_call', e.payload -> 'tool_call')`;
  const rows = rowsOf<{ id: string; name: string }>(
    await db.execute(sql`
      SELECT ${call} ->> 'id' AS id, ${call} ->> 'name' AS name FROM events e
      JOIN turns t ON t.id = e.turn_id
      WHERE e.session_id = ${sessionId}::uuid
        AND t.session_id = e.session_id AND ${sequenceIn(inTurn)}
        AND e.type IN ('assistant', 'tool_use')
        AND ${call} ->> 'id' IN (${sql.join(
          results.map(({ callId }) => sql`${callId}`),
          sql`, `,
        )})`),
  );
  return new Map(rows.map(({ id, name }) => [id, name]));
}

/**
 * The call an event is of: undefined for one of no tool, null for one of a
 * tool that does not say of which call.
 */
function callOf(event: SseEvent["event"], data: unknown) {
  const id =
    eventToolCall(data)?.id ??
    (event === "tool_result" ? eventToolResult(data)?.tool_call_id : undefined);
  if (id !== undefined) return id;
  return event === "tool_use" || event === "tool_result" ? null : undefined;
}

/** The session's events with none of those words in what its tools were told or said. */
export async function withoutUnseenCalls(
  db: Database,
  sessionId: string,
  items: SseEvent[],
  readBy: ReadBy | undefined,
): Promise<SseEvent[]> {
  if (readBy === undefined) return items;
  const calls = new Map<string, string>();
  const results: { callId: string; turnId: string | null }[] = [];
  let unread = false;
  for (const { event, data } of items) {
    const callId = callOf(event, data.data);
    if (callId === null) unread = true;
    if (callId == null) continue;
    const call = eventToolCall(data.data);
    if (call !== null) calls.set(call.id, call.name);
    else if (!calls.has(callId)) results.push({ callId, turnId: data.turn_id });
  }
  const mayHold =
    unread ||
    results.length > 0 ||
    [...calls.values()].some((name) => holdsWords(name));
  if (!mayHold) return items;
  if ((await unseenOf(db, sessionId, readBy)).length === 0) return items;
  const before = await toolsCalled(db, sessionId, results);
  /** A result whose call is nowhere to be read may be of any tool. */
  const withheld = (callId: string): boolean => {
    const name = calls.get(callId) ?? before.get(callId);
    return name === undefined || holdsWords(name);
  };
  return items.map((item) => {
    const callId = callOf(item.event, item.data.data);
    if (callId === undefined) return item;
    if (callId !== null && !withheld(callId)) return item;
    const { data } = withheldEventPayload({
      event: item.event,
      data: item.data.data,
    } as Parameters<typeof withheldEventPayload>[0]);
    return { ...item, data: { ...item.data, data } } as SseEvent;
  });
}
