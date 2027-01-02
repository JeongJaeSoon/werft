// Every public page cursor is minted and checked here. Anything a decoder
// does not recognise is InvalidCursorError, which the routes answer with 400.
import {
  AGENT_NAME_MAX_LENGTH,
  type AuditEventKind,
  auditEventKindSchema,
  TEAM_NAME_MAX,
  type TimelineEventKind,
  timelineEventKindSchema,
  userIdSchema,
  sessionIdSchema as uuidSchema,
} from "@werft-ai/contracts";
import { InvalidCursorError, type ModelCallSort } from "@werft-ai/platform";
import { WIRE_VALUES } from "@werft-ai/system";
import { type SQL, sql } from "drizzle-orm";
import { SEQUENCE_MAX } from "./control-shared.ts";

// The public SSE `id:` and the worker's append cursor are the same value: the
// events row id in base36 behind a prefix. Opaque to clients, but
// stable across the worker protocol and the public stream so a client that
// saw the gateway's cursor can resume the stream from it.
const EVENT_CURSOR_PREFIX = WIRE_VALUES.eventCursor.prefix;
const EVENT_CURSOR = new RegExp(`^${EVENT_CURSOR_PREFIX}[0-9a-z]{1,11}$`);

export function encodeEventCursor(id: number): string {
  return `${EVENT_CURSOR_PREFIX}${id.toString(36)}`;
}

// 0 means "from the beginning"; there is no row 0, so `> 0` reads everything.
export function decodeEventCursor(cursor: string | undefined): number {
  if (cursor === undefined) return 0;
  if (!EVENT_CURSOR.test(cursor)) throw new InvalidCursorError();
  const id = Number.parseInt(cursor.slice(3), 36);
  if (!Number.isSafeInteger(id) || id < 0) throw new InvalidCursorError();
  return id;
}

function encodeJsonCursor(cursor: object): string {
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

function decodeJsonCursor<T>(
  value: string,
  accept: (parsed: Record<string, unknown>) => T | undefined,
): T {
  try {
    const cursor = accept(
      JSON.parse(Buffer.from(value, "base64url").toString()),
    );
    if (cursor !== undefined) return cursor;
  } catch {}
  throw new InvalidCursorError();
}

// Sessions, agents and API keys page on (created_at, id). created_at is the database's
// own text rendering so microsecond precision survives the round trip (JS Date
// would truncate to milliseconds).
export type CreatedAtCursor = { created_at: string; id: string };
// Only the exact shape PostgreSQL renders; JS Date.parse is far more lenient
// than the timestamptz cast and a forged cursor must not reach the query.
const PG_TIMESTAMPTZ_TEXT =
  /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?[+-]\d{2}(:\d{2})?$/;

export function encodeCreatedAtCursor(cursor: CreatedAtCursor): string {
  return encodeJsonCursor(cursor);
}

const isUuid = (id: unknown) => uuidSchema.safeParse(id).success;

/** An id of a text column as stored, which may be one no schema takes. */
export const isStoredText = (id: unknown) =>
  typeof id === "string" && !id.includes("\0");

export function decodeCreatedAtCursor(
  value: string,
  isId: (id: unknown) => boolean = isUuid,
): CreatedAtCursor {
  return decodeJsonCursor(value, (parsed) =>
    typeof parsed.created_at === "string" &&
    PG_TIMESTAMPTZ_TEXT.test(parsed.created_at) &&
    isId(parsed.id)
      ? (parsed as CreatedAtCursor)
      : undefined,
  );
}

// A DM topic's messages page on (when, id), the time in whole microseconds
// since the epoch, as the database's exact extract gives it.
export type MicrosCursor = { us: string; id: string };

export function encodeMicrosCursor(cursor: MicrosCursor): string {
  return encodeJsonCursor(cursor);
}

export function decodeMicrosCursor(value: string): MicrosCursor {
  return decodeJsonCursor(value, (parsed) =>
    typeof parsed.us === "string" &&
    /^\d{1,20}$/.test(parsed.us) &&
    uuidSchema.safeParse(parsed.id).success
      ? { us: parsed.us, id: parsed.id as string }
      : undefined,
  );
}

// A DM's threads page on (group, when, id), the group as its place in order.
export type RankedCursor = MicrosCursor & { rank: number };

export function encodeRankedCursor(cursor: RankedCursor): string {
  return encodeJsonCursor(cursor);
}

export function decodeRankedCursor(value: string): RankedCursor {
  return decodeJsonCursor(value, (parsed) =>
    typeof parsed.rank === "number" &&
    [0, 1, 2].includes(parsed.rank) &&
    typeof parsed.us === "string" &&
    /^\d{1,20}$/.test(parsed.us) &&
    uuidSchema.safeParse(parsed.id).success
      ? { rank: parsed.rank, us: parsed.us, id: parsed.id as string }
      : undefined,
  );
}

// The audit log pages two tables on (at, kind, id), newest first. `at` is
// the UTC text the reader renders, microseconds included.
export type AuditCursor = {
  at: string;
  kind: AuditEventKind;
  id: string;
};
const AUDIT_AT_TEXT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

export function encodeAuditCursor(cursor: AuditCursor): string {
  return encodeJsonCursor(cursor);
}

export function decodeAuditCursor(value: string): AuditCursor {
  return decodeJsonCursor(value, (parsed) =>
    typeof parsed.at === "string" &&
    AUDIT_AT_TEXT.test(parsed.at) &&
    auditEventKindSchema.safeParse(parsed.kind).success &&
    uuidSchema.safeParse(parsed.id).success
      ? (parsed as AuditCursor)
      : undefined,
  );
}

// Audit targets mix conversations and sessions, newest activity first, `at`
// as the audit cursor writes it.
export type AuditTargetCursor = { at: string; id: string };

export function encodeAuditTargetCursor(cursor: AuditTargetCursor): string {
  return encodeJsonCursor(cursor);
}

export function decodeAuditTargetCursor(value: string): AuditTargetCursor {
  return decodeJsonCursor(value, (parsed) =>
    typeof parsed.at === "string" &&
    AUDIT_AT_TEXT.test(parsed.at) &&
    uuidSchema.safeParse(parsed.id).success
      ? (parsed as AuditTargetCursor)
      : undefined,
  );
}

// The cleanup's owner list pages on (at, session id), `at` as the audit
// cursor writes it, or `infinity` for a notice whose time is not set yet.
// The list it was minted for comes with it.
export type SessionCleanupCursor = { list: string; at: string; id: string };

export function encodeSessionCleanupCursor(
  cursor: SessionCleanupCursor,
): string {
  return encodeJsonCursor(cursor);
}

export function decodeSessionCleanupCursor(
  value: string,
  list: string,
): SessionCleanupCursor {
  return decodeJsonCursor(value, (parsed) =>
    parsed.list === list &&
    typeof parsed.at === "string" &&
    (parsed.at === "infinity" || AUDIT_AT_TEXT.test(parsed.at)) &&
    uuidSchema.safeParse(parsed.id).success
      ? (parsed as SessionCleanupCursor)
      : undefined,
  );
}

// The timeline pages several tables on (at, kind, id), newest first, `at` as
// the audit cursor writes it. Each table's id is its own kind of text (a
// session's uuid, a turn's number, a request's id), compared byte-wise.
export type TimelineCursor = {
  at: string;
  kind: TimelineEventKind;
  id: string;
};
const TIMELINE_ID_MAX = 200;

export function encodeTimelineCursor(cursor: TimelineCursor): string {
  return encodeJsonCursor(cursor);
}

export function decodeTimelineCursor(value: string): TimelineCursor {
  return decodeJsonCursor(value, (parsed) =>
    typeof parsed.at === "string" &&
    AUDIT_AT_TEXT.test(parsed.at) &&
    timelineEventKindSchema.safeParse(parsed.kind).success &&
    typeof parsed.id === "string" &&
    parsed.id.length > 0 &&
    parsed.id.length <= TIMELINE_ID_MAX &&
    !parsed.id.includes("\0")
      ? { at: parsed.at, kind: parsed.kind as TimelineEventKind, id: parsed.id }
      : undefined,
  );
}

/**
 * One timeline source's rows inside (since, until] and after `cursor`, for
 * a source whose rows are all of `kind`: the triple's order worked out here,
 * so each source's own time index serves it.
 */
export function timelineBound(
  input: { since: string; until: string; cursor: TimelineCursor | null },
  kind: TimelineEventKind,
  at: SQL,
  id: SQL,
): SQL {
  const window = sql`${at} > ${input.since}::timestamptz AND ${at} <= ${input.until}::timestamptz`;
  const cursor = input.cursor;
  if (cursor === null) return window;
  const cursorAt = sql`${cursor.at}::timestamptz`;
  const after =
    kind === cursor.kind
      ? sql`(${at} < ${cursorAt} OR (${at} = ${cursorAt} AND ${id} COLLATE "C" < ${cursor.id}::text COLLATE "C"))`
      : kind < cursor.kind
        ? sql`${at} <= ${cursorAt}`
        : sql`${at} < ${cursorAt}`;
  return sql`${window} AND ${after}`;
}

/** UTC to the microsecond, as the timeline and audit cursors carry it. */
export const microsecondText = (at: SQL): SQL<string> =>
  sql<string>`to_char(${at} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

// A well-formed but out-of-range timestamp (month 13) only fails at the
// cast: SQLSTATE 22007/22008 mean the cursor, not the DB.
export function rethrowCursorCastError(error: unknown): never {
  const code = (error as { cause?: { code?: unknown } })?.cause?.code;
  if (code === "22007" || code === "22008") throw new InvalidCursorError();
  throw error;
}

// A memory folder's refusals page on (last_at, path, body hash), newest
// first: the three make a row's key under its agent.
export type MemoryRefusalCursor = {
  last_at: string;
  path: string;
  sha: string;
};

export function encodeMemoryRefusalCursor(cursor: MemoryRefusalCursor): string {
  return encodeJsonCursor(cursor);
}

export function decodeMemoryRefusalCursor(value: string): MemoryRefusalCursor {
  return decodeJsonCursor(value, (parsed) =>
    typeof parsed.last_at === "string" &&
    PG_TIMESTAMPTZ_TEXT.test(parsed.last_at) &&
    typeof parsed.path === "string" &&
    parsed.path.length > 0 &&
    parsed.path.length <= 400 &&
    typeof parsed.sha === "string" &&
    /^[0-9a-f]{64}$/.test(parsed.sha)
      ? { last_at: parsed.last_at, path: parsed.path, sha: parsed.sha }
      : undefined,
  );
}

// Refused destinations page on the UTC day last refused, newest first, then
// on what names the line; "" for one of sessions without an agent.
export type EgressDenialSummaryCursor = {
  last_on: string;
  host: string;
  port: number;
  agent: string;
};

export function encodeEgressDenialSummaryCursor(
  cursor: EgressDenialSummaryCursor,
): string {
  return encodeJsonCursor(cursor);
}

export function decodeEgressDenialSummaryCursor(
  value: string,
): EgressDenialSummaryCursor {
  return decodeJsonCursor(value, (parsed) =>
    isAddressCursor(parsed, ["agent"])
      ? (parsed as EgressDenialSummaryCursor)
      : undefined,
  );
}

/** A UTC day, a port and a host, and with them `named`, each a text. */
const isAddressCursor = (
  parsed: Record<string, unknown>,
  named: readonly string[],
) =>
  typeof parsed.last_on === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(parsed.last_on) &&
  Number.isInteger(parsed.port) &&
  (parsed.port as number) >= 1 &&
  (parsed.port as number) <= 65535 &&
  // PostgreSQL holds no NUL in text.
  ["host", ...named].every((name) => {
    const text = parsed[name];
    return typeof text === "string" && !text.includes("\0");
  });

// The access log pages on the UTC day last reached or refused, newest first,
// then on what names the line; "" for what it has none of.
export type EgressLogCursor = {
  last_on: string;
  host: string;
  port: number;
  result: string;
  route: string;
  route_ref: string;
  agent: string;
};

export function encodeEgressLogCursor(cursor: EgressLogCursor): string {
  return encodeJsonCursor(cursor);
}

export function decodeEgressLogCursor(value: string): EgressLogCursor {
  return decodeJsonCursor(value, (parsed) =>
    isAddressCursor(parsed, ["result", "route", "route_ref", "agent"])
      ? (parsed as EgressLogCursor)
      : undefined,
  );
}

// Reached addresses page on the UTC day last reached, newest first, then on
// what names the line; "" for what it has none of.
export type EgressAccessSummaryCursor = {
  last_on: string;
  host: string;
  port: number;
  route: string;
  route_ref: string;
  network: string;
  agent: string;
};

export function encodeEgressAccessSummaryCursor(
  cursor: EgressAccessSummaryCursor,
): string {
  return encodeJsonCursor(cursor);
}

export function decodeEgressAccessSummaryCursor(
  value: string,
): EgressAccessSummaryCursor {
  return decodeJsonCursor(value, (parsed) =>
    isAddressCursor(parsed, ["route", "route_ref", "network", "agent"])
      ? (parsed as EgressAccessSummaryCursor)
      : undefined,
  );
}

// A memory folder's held revisions page on (created_at, document, revision),
// newest first.
export type MemoryHeldCursor = {
  created_at: string;
  document_id: string;
  revision: number;
};

export function encodeMemoryHeldCursor(cursor: MemoryHeldCursor): string {
  return encodeJsonCursor(cursor);
}

export function decodeMemoryHeldCursor(value: string): MemoryHeldCursor {
  return decodeJsonCursor(value, (parsed) =>
    typeof parsed.created_at === "string" &&
    PG_TIMESTAMPTZ_TEXT.test(parsed.created_at) &&
    uuidSchema.safeParse(parsed.document_id).success &&
    typeof parsed.revision === "number" &&
    Number.isSafeInteger(parsed.revision) &&
    parsed.revision >= 1 &&
    parsed.revision <= 2_147_483_647
      ? {
          created_at: parsed.created_at,
          document_id: parsed.document_id as string,
          revision: parsed.revision,
        }
      : undefined,
  );
}

// Turns page in FIFO order; the cursor is the last sequence on the page.
export type TurnCursor = { sequence: number };

export function encodeTurnCursor(cursor: TurnCursor): string {
  return encodeJsonCursor(cursor);
}

export function decodeTurnCursor(value: string): TurnCursor {
  return decodeJsonCursor(value, (parsed) =>
    typeof parsed.sequence === "number" &&
    Number.isInteger(parsed.sequence) &&
    parsed.sequence >= 1 &&
    parsed.sequence <= SEQUENCE_MAX
      ? { sequence: parsed.sequence }
      : undefined,
  );
}

// A session's checkpoints page newest first; the cursor is the last
// revision a page showed.
export type CheckpointCursor = { revision: number };

export function encodeCheckpointCursor(cursor: CheckpointCursor): string {
  return encodeJsonCursor(cursor);
}

export function decodeCheckpointCursor(value: string): CheckpointCursor {
  return decodeJsonCursor(value, (parsed) =>
    typeof parsed.revision === "number" &&
    Number.isInteger(parsed.revision) &&
    parsed.revision >= 0 &&
    parsed.revision <= SEQUENCE_MAX
      ? { revision: parsed.revision }
      : undefined,
  );
}

// A tool's calls page newest or slowest first, ties on (use_event_id, ord).
// `at` is text for the same reason; `ms` is null past the timed calls.
export type ToolCallCursor =
  | { sort: "recent"; at: string; id: number; ord: number }
  | { sort: "slowest"; ms: number | null; id: number; ord: number };

const positive = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
// tool_calls.ord is a Postgres integer; a larger one fails the cast as 500.
const ordinal = (value: unknown): value is number =>
  positive(value) && value <= 2_147_483_647;

export function encodeToolCallCursor(cursor: ToolCallCursor): string {
  return encodeJsonCursor(cursor);
}

/** A cursor minted for the other sort is no cursor for this one. */
export function decodeToolCallCursor(
  value: string,
  sort: ToolCallCursor["sort"],
): ToolCallCursor {
  return decodeJsonCursor(value, (parsed): ToolCallCursor | undefined => {
    if (parsed.sort !== sort || !positive(parsed.id) || !ordinal(parsed.ord)) {
      return undefined;
    }
    if (
      sort === "recent" &&
      typeof parsed.at === "string" &&
      PG_TIMESTAMPTZ_TEXT.test(parsed.at)
    ) {
      return { sort, at: parsed.at, id: parsed.id, ord: parsed.ord };
    }
    if (
      sort === "slowest" &&
      (parsed.ms === null ||
        (typeof parsed.ms === "number" &&
          Number.isSafeInteger(parsed.ms) &&
          parsed.ms >= 0))
    ) {
      return { sort, ms: parsed.ms, id: parsed.id, ord: parsed.ord };
    }
    return undefined;
  });
}

// Model calls page on (what the sort is by, the call's number): a time as text
// for the same reason, or a whole number.
export type ModelCallCursor = {
  sort: ModelCallSort;
  at: string | number;
  id: string;
};
const MODEL_CALL_ID_MAX = 200;

export function encodeModelCallCursor(cursor: ModelCallCursor): string {
  return encodeJsonCursor(cursor);
}

/** A cursor minted for another sort is no cursor for this one. */
export function decodeModelCallCursor(
  value: string,
  sort: ModelCallSort,
): ModelCallCursor {
  return decodeJsonCursor(value, (parsed) => {
    const { at, id } = parsed;
    const placed =
      sort === "recent"
        ? typeof at === "string" && PG_TIMESTAMPTZ_TEXT.test(at)
        : at === 0 || ordinal(at);
    return parsed.sort === sort &&
      placed &&
      typeof id === "string" &&
      id.length > 0 &&
      id.length <= MODEL_CALL_ID_MAX &&
      !id.includes("\0")
      ? { sort, at: at as string | number, id }
      : undefined;
  });
}

// Members page oldest membership first; created_at is text for the same reason.
/** A read whose cursor's timestamp is well formed and out of range fails only at the cast. */
export function refuseUncastCursor(error: unknown): never {
  const code = (error as { cause?: { code?: unknown } })?.cause?.code;
  if (code === "22007" || code === "22008") throw new InvalidCursorError();
  throw error;
}

export type MemberCursor = { created_at: string; user_id: string };

export function encodeMemberCursor(cursor: MemberCursor): string {
  return encodeJsonCursor(cursor);
}

export function decodeMemberCursor(value: string): MemberCursor {
  return decodeJsonCursor(value, (parsed) =>
    typeof parsed.created_at === "string" &&
    PG_TIMESTAMPTZ_TEXT.test(parsed.created_at) &&
    userIdSchema.safeParse(parsed.user_id).success
      ? { created_at: parsed.created_at, user_id: parsed.user_id as string }
      : undefined,
  );
}

// Teams, and agents' budgets, page by name, then id. A NUL never reaches the
// query: PostgreSQL text cannot hold one and would answer 500 instead of 400.
export type NameCursor = { name: string; id: string };

export function encodeNameCursor(cursor: NameCursor): string {
  return encodeJsonCursor({ name: cursor.name, id: cursor.id });
}

const decodeNameCursor = (maxLength: number) => (value: string) =>
  decodeJsonCursor<NameCursor>(value, (parsed) =>
    typeof parsed.name === "string" &&
    parsed.name.length >= 1 &&
    parsed.name.length <= maxLength &&
    !parsed.name.includes("\0") &&
    uuidSchema.safeParse(parsed.id).success
      ? { name: parsed.name, id: parsed.id as string }
      : undefined,
  );
export const decodeTeamCursor = decodeNameCursor(TEAM_NAME_MAX);
export const decodeAgentNameCursor = decodeNameCursor(AGENT_NAME_MAX_LENGTH);

// A routine's runs page on their scheduled time, newest first: a routine has
// one row per scheduled time. `at` as the audit cursor writes it.
export type RoutineRunCursor = { at: string };

export function encodeRoutineRunCursor(cursor: RoutineRunCursor): string {
  return encodeJsonCursor({ at: cursor.at });
}

export function decodeRoutineRunCursor(value: string): RoutineRunCursor {
  return decodeJsonCursor(value, (parsed) =>
    typeof parsed.at === "string" && AUDIT_AT_TEXT.test(parsed.at)
      ? { at: parsed.at }
      : undefined,
  );
}

// The refused and the taken package versions page on (at, key), newest first,
// `at` as the audit cursor writes it and `key` the version's own names. The
// list and the filter it was minted for come with it.
export type PackageCursor = { list: string; at: string; key: string };

export function encodePackageCursor(cursor: PackageCursor): string {
  return encodeJsonCursor(cursor);
}

export function decodePackageCursor(
  value: string,
  list: string,
): PackageCursor {
  return decodeJsonCursor(value, (parsed) =>
    parsed.list === list &&
    typeof parsed.at === "string" &&
    AUDIT_AT_TEXT.test(parsed.at) &&
    typeof parsed.key === "string" &&
    !parsed.key.includes("\0")
      ? (parsed as PackageCursor)
      : undefined,
  );
}
