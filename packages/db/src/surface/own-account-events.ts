import type { SseEvent } from "@werft-ai/contracts";
import type { ReadBy, TurnRecord } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { serversNotStarted } from "../extensions/index.ts";
import type { Database } from "../queries.ts";
import { askerOf, outsidersKeysAmong } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";

/** What stands where a service is not named. */
const UNNAMED = "[…]";

/** Fields that say what an event is: read by clients, and never prose. */
const STRUCTURAL = /^(?:type|subtype|role|phase|status|code|model|(?:.*_)?id)$/;

/** The names as they may be written: in a tool's name, a URL or a sentence. */
function namesPattern(names: readonly string[]): RegExp {
  const written = names.map((name) =>
    name
      .split(/[^\p{L}\p{N}]+/u)
      .filter((part) => part !== "")
      .join("[-_ .]?"),
  );
  return new RegExp(`(?<![a-z0-9])(?:${written.join("|")})(?![a-z0-9])`, "giu");
}

/** `value` with no name in any text; in what a tool was given, in no key either. */
function unnamed(value: unknown, names: RegExp, given = false): unknown {
  if (typeof value === "string") return value.replace(names, UNNAMED);
  if (Array.isArray(value)) {
    return value.map((one) => unnamed(one, names, given));
  }
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, held]) => [
      given ? key.replace(names, UNNAMED) : key,
      !given && typeof held === "string" && STRUCTURAL.test(key)
        ? held
        : unnamed(held, names, given || key === "input"),
    ]),
  );
}

const isThought = (block: unknown): boolean =>
  typeof block === "object" &&
  block !== null &&
  "type" in block &&
  (block.type === "thinking" || block.type === "redacted_thinking");

/** `data` without what the model thought, in the field or the raw message. */
function withoutThoughts(data: Record<string, unknown>) {
  const { thinking: _, ...kept } = data;
  const message = kept.message;
  if (typeof message !== "object" || message === null) return kept;
  const { content } = message as { content?: unknown };
  return Array.isArray(content)
    ? {
        ...kept,
        message: {
          ...message,
          content: content.filter((block) => !isThought(block)),
        },
      }
    : kept;
}

type AskedTurn = {
  turn: string;
  requesterKind: string | null;
  requesterId: string | null;
  requesterAuth: unknown;
  workspaceId: string;
  releaseId: string;
  start: unknown;
  began: string;
  /** Services its work needed someone's own account of, and those it used. */
  needed: { name: string; userId: string }[] | null;
  used: string[];
};

/** The turns, and who asked for each in the end; `outside`: with an outsider's key. */
async function askedTurnsOf(
  db: Database,
  sessionId: string,
  turns: readonly string[],
) {
  const rows = rowsOf<AskedTurn>(
    await db.execute(sql`
      SELECT t.sequence::text AS turn, t.requester_kind AS "requesterKind",
        t.requester_id AS "requesterId", t.requester_auth AS "requesterAuth",
        ag.workspace_id AS "workspaceId", s.agent_release_id AS "releaseId",
        s.workspace_mcp_start AS start, s.created_at::text AS began,
        (SELECT jsonb_agg(DISTINCT jsonb_build_object(
            'name', sv.name, 'userId', a.requester_user_id))
          FROM mcp_account_asks a
          JOIN turns at ON at.session_id = a.session_id
            AND at.sequence = a.turn_sequence
          JOIN workspace_mcp_servers sv ON sv.id = a.server_id
          WHERE a.session_id = t.session_id
            AND coalesce(at.asked_sequence, at.sequence)
              = coalesce(t.asked_sequence, t.sequence)) AS needed,
        ARRAY(SELECT DISTINCT r.result ->> 'server_id' FROM receipts r
          WHERE r.target_ref ->> 'session_id' = t.session_id::text
            AND r.target_ref ->> 'turn_id' = t.sequence::text
            AND r.operation = 'call_mcp' AND r.status = 'accepted'
            AND r.result ->> 'server_id' IS NOT NULL) AS used
      FROM turns t
      JOIN sessions s ON s.id = t.session_id
      JOIN agent_releases rel ON rel.id = s.agent_release_id
      JOIN agents ag ON ag.id = rel.agent_id
      WHERE t.session_id = ${sessionId}::uuid
        AND t.sequence::text = ANY(${sql.param(turns)}::text[])`),
  );
  const asked = rows.map((row) => ({ ...row, asker: askerOf(row) }));
  const keys = asked.flatMap(({ asker }) =>
    asker.kind === "api_key" && asker.id !== null ? [asker.id] : [],
  );
  const outside =
    keys.length === 0 || asked[0] === undefined
      ? new Set<string>()
      : await outsidersKeysAmong(db, asked[0].workspaceId, keys);
  return asked.map((row) => ({
    ...row,
    outside: row.asker.kind === "api_key" && outside.has(row.asker.id ?? ""),
  }));
}

/**
 * The session's events, which name no service a turn goes without to those it
 * is not told to: of a turn a person asked for, what takes an account of their
 * own is told to them alone; of one asked with a key somebody from outside
 * made, no service is named to anyone. Nor is what the model thought there.
 */
export async function withoutOwnAccountNames(
  db: Database,
  sessionId: string,
  items: SseEvent[],
  readBy: ReadBy | undefined,
): Promise<SseEvent[]> {
  if (readBy === undefined) return items;
  const turns = [...new Set(items.flatMap(({ data }) => data.turn_id ?? []))];
  if (turns.length === 0) return items;
  const { userId, apiKeyId } = await readBy();
  const reader = apiKeyId === null ? userId?.toLowerCase() : undefined;
  const isReader = (id: string | null) =>
    reader !== undefined && id?.toLowerCase() === reader;
  const asked = (await askedTurnsOf(db, sessionId, turns)).map((turn) => ({
    ...turn,
    others: turn.asker.kind === "user" && !isReader(turn.asker.id),
  }));
  const some = asked.find(({ outside, others }) => outside || others);
  const notStarted = some ? await serversNotStarted(db, some) : [];
  const hidden = new Map<string, RegExp>();
  for (const { turn, outside, others, needed, used } of asked) {
    const names = new Set([
      ...(needed ?? []).flatMap((of) => (isReader(of.userId) ? [] : of.name)),
      ...notStarted.flatMap(({ name, takesOwn }) =>
        (outside || (others && takesOwn)) && !used.includes(name) ? name : [],
      ),
    ]);
    if (names.size > 0) hidden.set(turn, namesPattern([...names]));
  }
  if (hidden.size === 0) return items;
  return items.map((item) => {
    const names = hidden.get(item.data.turn_id ?? "");
    if (names === undefined) return item;
    const data = unnamed(
      withoutThoughts(item.data.data as Record<string, unknown>),
      names,
    );
    return { ...item, data: { ...item.data, data } } as SseEvent;
  });
}

/**
 * The turns, where one asked with a key somebody from outside made says that
 * it needs a connection and not at which server: its name is empty.
 */
export async function withoutRefusedNames<T extends TurnRecord>(
  db: Database,
  sessionId: string,
  turns: T[],
): Promise<T[]> {
  const refused = turns.filter(({ mcp_refusals }) => mcp_refusals?.length);
  if (refused.length === 0) return turns;
  const ids = refused.map(({ turn_id }) => turn_id);
  const outside = new Set(
    (await askedTurnsOf(db, sessionId, ids)).flatMap((of) =>
      of.outside ? [of.turn] : [],
    ),
  );
  if (outside.size === 0) return turns;
  return turns.map((turn) => {
    if (!outside.has(turn.turn_id)) return turn;
    const each = new Map(
      (turn.mcp_refusals ?? []).map((refusal) => {
        const said = { ...refusal, server: "" };
        return [JSON.stringify(said), said] as const;
      }),
    );
    return { ...turn, mcp_refusals: [...each.values()] };
  });
}
