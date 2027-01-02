import {
  CONFIRMED_ANSWER_TOOL,
  CONFIRMED_HAND_OFF_TOOL,
  eventToolCall,
  eventToolResult,
  type HandoffId,
  type SseEvent,
} from "@werft-ai/contracts";
import {
  ANSWER_HANDOFF_TOOL,
  HAND_OFF_TOOL,
  HANDOFF_AGENTS_TOOL,
  READ_HANDOFFS_TOOL,
  type ReadBy,
  type SessionViewer,
  SPLIT_WORK_TOOL,
  type TurnRecord,
} from "@werft-ai/platform";
import { and, inArray, type SQL, sql } from "drizzle-orm";
import { agentsNamedInSessions, uuidIn } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { agentHandoffs, sessions } from "../schema.ts";
import { withheldEventPayload } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { receiverSeenBy } from "./handoff-reader.ts";

// What agents wrote each other is in the giver's session too: in the turns
// that take it, and in the calls of the tools it is written and read with.
// Whoever may not see the receiver's session reads it there no more than in
// the list of handoffs, and those calls name agents only to who is told of
// them. A turn's own text marks its agents (sessions/agent-names.ts).

const WORDED_TOOLS: ReadonlySet<string> = new Set([
  HANDOFF_AGENTS_TOOL,
  HAND_OFF_TOOL,
  ANSWER_HANDOFF_TOOL,
  READ_HANDOFFS_TOOL,
  SPLIT_WORK_TOOL,
  CONFIRMED_HAND_OFF_TOOL,
  CONFIRMED_ANSWER_TOOL,
]);
/** An engine names a tool with its server before it. */
const holdsWords = (tool: string): boolean =>
  WORDED_TOOLS.has(tool.slice(tool.lastIndexOf("__") + 2)) ||
  WORDED_TOOLS.has(tool);

/** The work the session handed on, begun or not. */
const givenBy = (db: Database, sessionId: string) =>
  db
    .select({
      id: agentHandoffs.id,
      receiverAgentId: agentHandoffs.receiverAgentId,
      receiverSessionId: agentHandoffs.receiverSessionId,
    })
    .from(agentHandoffs)
    .where(sql`${agentHandoffs.giverSessionId} = ${sessionId}::uuid`);
type Given = Awaited<ReturnType<typeof givenBy>>;

/** Of the work handed on, that whose session the reader cannot see. */
async function unseenOf(
  db: Database,
  given: Given,
  who: SessionViewer,
): Promise<HandoffId[]> {
  const opened = given.flatMap((one) => one.receiverSessionId ?? []);
  if (opened.length === 0) return [];
  const seen = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(and(inArray(sessions.id, opened), receiverSeenBy(db, who)));
  const ids = new Set<string | null>(seen.map(({ id }) => id));
  return given.flatMap(({ id, receiverSessionId }) =>
    receiverSessionId === null || ids.has(receiverSessionId) ? [] : id,
  );
}

/**
 * Whether the calls about the work handed on hold what the reader is not
 * told: words of a session they cannot see, or an agent that is not named to
 * them, whether or not it ever began.
 */
async function givesAway(
  db: Database,
  given: Given,
  who: SessionViewer,
): Promise<boolean> {
  const receivers = given.map(({ receiverAgentId }) => receiverAgentId);
  const told = await agentsNamedInSessions(db, who, receivers);
  return (
    receivers.some((id) => !told.has(id)) ||
    (await unseenOf(db, given, who)).length > 0
  );
}

const AGENT_ID =
  /agent_id\W{1,10}([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/gi;
/** The agents an event of the tools gives by id, in its call or its result. */
const agentsGiven = ({ data }: SseEvent): string[] =>
  Array.from(JSON.stringify(data.data).matchAll(AGENT_ID), ([, id]) =>
    String(id).toLowerCase(),
  );

/** The session's turns with no word an agent the reader cannot see wrote in them. */
export async function withoutUnseenWords<T extends TurnRecord>(
  db: Database,
  sessionId: string,
  turns: T[],
  readBy: ReadBy | undefined,
): Promise<T[]> {
  if (readBy === undefined || turns.length === 0) return turns;
  const given = await givenBy(db, sessionId);
  if (given.length === 0) return turns;
  const unseen = await unseenOf(db, given, await readBy());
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

/** The session's events with none of that in what its tools were told or said. */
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
  const given = await givenBy(db, sessionId);
  const listed = new Map(
    items.flatMap((item): [SseEvent, string[]][] => {
      if (callOf(item.event, item.data.data) === undefined) return [];
      const ids = agentsGiven(item);
      return ids.length === 0 ? [] : [[item, ids]];
    }),
  );
  if (given.length === 0 && listed.size === 0) return items;
  const who = await readBy();
  const ofWork = await givesAway(db, given, who);
  const told = await agentsNamedInSessions(
    db,
    who,
    [...listed.values()].flat(),
  );
  const untold = (item: SseEvent): boolean =>
    ofWork || (listed.get(item) ?? []).some((id) => !told.has(id));
  if (!items.some(untold)) return items;
  const before = await toolsCalled(db, sessionId, results);
  /** A result whose call is nowhere to be read may be of any tool. */
  const worded = (callId: string): boolean => {
    const name = calls.get(callId) ?? before.get(callId);
    return name === undefined || holdsWords(name);
  };
  return items.map((item) => {
    const callId = callOf(item.event, item.data.data);
    if (callId === undefined || !untold(item)) return item;
    if (callId !== null && !worded(callId)) return item;
    const { data } = withheldEventPayload({
      event: item.event,
      data: item.data.data,
    } as Parameters<typeof withheldEventPayload>[0]);
    return { ...item, data: { ...item.data, data } } as SseEvent;
  });
}
