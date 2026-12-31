import { randomUUID } from "node:crypto";
import {
  EGRESS_CONNECTION_DENIAL_REASONS,
  EGRESS_DENIAL_HINTS,
  EGRESS_DENIAL_REASONS,
  type EgressDenialHint,
  type EgressDenialReason,
} from "@werft-ai/contracts";
import type { EgressDenialReadStore } from "@werft-ai/platform";
import { and, asc, desc, eq, gt, isNull, type SQL, sql } from "drizzle-orm";
import { presentTeamSince } from "../access-control/index.ts";
import {
  agentIdOfRelease,
  releaseOfAssistant,
  unarchivedAgents,
} from "../agents/index.ts";
import {
  decodeCreatedAtCursor,
  decodeEgressDenialSummaryCursor,
  encodeCreatedAtCursor,
  encodeEgressDenialSummaryCursor,
  rethrowCursorCastError,
} from "../cursors.ts";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  attempts,
  egressDenials,
  providerConnections,
  sessions,
  turns,
  workerCredentials,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { viewedTurns } from "./egress-viewed-turns.ts";
import { attemptHoldsConditions } from "./fence.ts";
import { noteSessionSignals, type SignalTelling } from "./signal-windows.ts";

/** The longest a DNS name may be, and the most of a host a row keeps. */
export const EGRESS_HOST_MAX_LENGTH = 253;

/**
 * A host as a row keeps it: one no name may be is refused before any
 * connection, but its record stays, cut, and says it was.
 */
export function storedEgressHost(host: string): {
  host: string;
  truncated: boolean;
} {
  // Counted as Postgres counts it (char_length), in code points.
  const characters = Array.from(host);
  return characters.length > EGRESS_HOST_MAX_LENGTH
    ? {
        host: characters.slice(0, EGRESS_HOST_MAX_LENGTH).join(""),
        truncated: true,
      }
    : { host, truncated: false };
}

export type EgressDenialReport = {
  /**
   * sha256 of the egress trace ID the proxy read off the request; of
   * the attempt's `provider` token for a `web_search_off` refusal.
   */
  tokenHash: Uint8Array;
  host: string;
  port: number;
  /** Left out for a destination off the lists. */
  reason?: Exclude<EgressDenialReason, "not_listed"> | undefined;
  /** The method refused, of a request the proxy read. */
  method?: string | undefined;
  hint?: EgressDenialHint | undefined;
  /** A credential is carried to the address, so no owner opens it. */
  credentialRoute?: boolean | undefined;
};

export type EgressDenialOutcome =
  /** `recorded` a row of its own; `counted` on the row it came again to. */
  | {
      outcome: "recorded" | "counted";
      sessionId: string;
      turnId: number | null;
    }
  /** Unknown, revoked, expired, or a token of another purpose. */
  | { outcome: "invalid_token" }
  /** The attempt ended, lost its lease, or no longer owns its session. */
  | { outcome: "stale" }
  /**
   * A web search refusal of a session whose provider connection names no
   * endpoint that can be read: there is no host to keep it under.
   */
  | { outcome: "unbound" };

type KeptRefusal = {
  sessionId: string;
  attemptId: string;
  turnId: number | null;
  host: string;
  port: number;
  reason?: Exclude<EgressDenialReason, "not_listed"> | undefined;
  method?: string | undefined;
  hint?: EgressDenialHint | undefined;
  credentialRoute?: boolean | undefined;
};

/**
 * Keeps one refusal: a row of its own the first time, and from then on the
 * count and the last time of the row the same turn, destination, method and
 * reason already have. No refusal is dropped and none past the first adds a
 * row, so an attempt that loops over one address fills nothing. One
 * statement, so two reports of the same refusal at once both count. Each is
 * also one signal of the session's, for its agent's managers, unless it came
 * `again` too soon after one to the same address.
 */
export async function keepEgressDenial(
  tx: Database,
  refusal: KeptRefusal,
  telling: SignalTelling,
  again = false,
): Promise<"recorded" | "counted"> {
  const stored = storedEgressHost(refusal.host);
  const ofConnection = EGRESS_CONNECTION_DENIAL_REASONS.find(
    (one) => one === refusal.reason,
  );
  // created_at's own default, so a first refusal's three times are one.
  const at = sql<Date>`now()`;
  const [row] = await tx
    .insert(egressDenials)
    .values({
      id: randomUUID(),
      sessionId: refusal.sessionId,
      attemptId: refusal.attemptId,
      turnId: refusal.turnId,
      host: stored.host,
      hostTruncated: stored.truncated,
      port: refusal.port,
      // A turn's first connection reason stands for a destination and method.
      reason:
        ofConnection === undefined
          ? ((refusal.reason as typeof egressDenials.$inferInsert.reason) ??
            null)
          : null,
      connectionReason: ofConnection ?? null,
      method: refusal.method ?? null,
      hint: refusal.hint ?? null,
      credentialRoute: refusal.credentialRoute ?? false,
      firstAt: at,
      lastAt: at,
    })
    .onConflictDoUpdate({
      target: [
        egressDenials.attemptId,
        egressDenials.turnId,
        egressDenials.host,
        egressDenials.port,
        egressDenials.method,
        egressDenials.reason,
      ],
      // Read once the callers' session lock is held: a transaction that began
      // before the row's did never puts the last time before the first.
      set: {
        count: sql`${egressDenials.count} + 1`,
        lastAt: DB_NOW,
        credentialRoute: sql`${egressDenials.credentialRoute} OR excluded.credential_route`,
      },
    })
    .returning({ count: egressDenials.count });
  if (!again) {
    await noteSessionSignals(tx, telling, refusal.sessionId, { egress: 1 });
  }
  return row?.count === 1 ? "recorded" : "counted";
}

/**
 * How long a session's refusals at one address are one signal. The proxy
 * holds its own reports to the same (apps/egress-proxy/src/denial-report.ts).
 */
const ONE_SIGNAL_SECONDS = 5;

/**
 * Keeps one refusal the server itself gave, where every call comes here: each
 * is counted on its row, and only the first of each five seconds from the
 * address's first is a signal. The session is locked first, as in
 * `recordEgressDenial`, so of two at once the later sees the earlier.
 */
export function keepOwnRefusal(
  db: Database,
  refusal: KeptRefusal,
  telling: SignalTelling,
): Promise<"recorded" | "counted"> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL lock_timeout = '2s'`);
    await tx
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.id, refusal.sessionId))
      .for("update");
    const first = sql`min(coalesce(${egressDenials.firstAt}, ${egressDenials.createdAt}))`;
    const last = sql`max(coalesce(${egressDenials.lastAt}, ${egressDenials.createdAt}))`;
    const spanOf = (at: SQL) =>
      sql`floor(extract(epoch FROM (${at} - ${first})) / ${ONE_SIGNAL_SECONDS}::int)`;
    const [seen] = await tx
      .select({
        // Null, not true, for an address never refused before.
        again: sql<boolean | null>`${spanOf(sql`${DB_NOW}`)} = ${spanOf(last)}`,
      })
      .from(egressDenials)
      .where(
        and(
          eq(egressDenials.sessionId, refusal.sessionId),
          eq(egressDenials.host, storedEgressHost(refusal.host).host),
          eq(egressDenials.port, refusal.port),
        ),
      );
    return keepEgressDenial(tx, refusal, telling, seen?.again === true);
  });
}

/**
 * Records one refusal the forward proxy reported, against the turn the
 * attempt is running now. The session and attempt rows are locked in the
 * order every gateway path takes them (lease-reconcile.ts), and everything is
 * judged again after the locks: a release, a revocation or a claim replay
 * that committed while this waited is seen.
 */
export function recordEgressDenial(
  db: Database,
  report: EgressDenialReport,
  telling: SignalTelling,
): Promise<EgressDenialOutcome> {
  return db.transaction(async (tx) => {
    // A report waits on the rows a heartbeat or a release holds; it is not
    // worth a proxy's slot for longer than one heartbeat waits.
    await tx.execute(sql`SET LOCAL lock_timeout = '2s'`);
    // A model call refused for its web search tool is reported with the
    // attempt's provider token, the only one the proxy holds for it; no
    // other refusal is taken on that token.
    const byToken = and(
      eq(workerCredentials.tokenHash, report.tokenHash),
      eq(
        workerCredentials.purpose,
        report.reason === "web_search_off" ? "provider" : "egress_report",
      ),
    );
    const [token] = await tx
      .select({
        attemptId: workerCredentials.attemptId,
        sessionId: attempts.sessionId,
      })
      .from(workerCredentials)
      .innerJoin(attempts, eq(attempts.id, workerCredentials.attemptId))
      .where(and(byToken, isNull(workerCredentials.revokedAt)))
      .limit(1);
    if (!token) return { outcome: "invalid_token" };
    await tx
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.id, token.sessionId))
      .for("update");
    await tx
      .select({ id: attempts.id })
      .from(attempts)
      .where(eq(attempts.id, token.attemptId))
      .for("update");
    // One statement after the locks, so its clock is read after any wait.
    const [judged] = await tx
      .select({
        live: sql<boolean>`${isNull(workerCredentials.revokedAt)} AND ${gt(workerCredentials.expiresAt, DB_NOW)}`,
        owns: sql<boolean>`${and(...attemptHoldsConditions("egressDenial", DB_NOW))}`,
      })
      .from(workerCredentials)
      .innerJoin(attempts, eq(attempts.id, workerCredentials.attemptId))
      .innerJoin(sessions, eq(sessions.id, attempts.sessionId))
      .where(byToken)
      .limit(1);
    if (!judged?.live) return { outcome: "invalid_token" };
    if (!judged.owns) return { outcome: "stale" };
    const [turn] = await tx
      .select({ id: turns.id })
      .from(turns)
      .where(
        and(
          eq(turns.sessionId, token.sessionId),
          eq(turns.attemptId, token.attemptId),
          eq(turns.status, "running"),
        ),
      )
      .orderBy(desc(turns.id))
      .limit(1);
    const turnId = turn?.id ?? null;
    // A web search refusal is kept under the session's own provider
    // connection, whatever host the report names.
    const where =
      report.reason === "web_search_off"
        ? await providerHostOf(tx, token.sessionId)
        : { host: report.host, port: report.port };
    if (where === null) return { outcome: "unbound" };
    const outcome = await keepEgressDenial(
      tx,
      {
        sessionId: token.sessionId,
        attemptId: token.attemptId,
        turnId,
        host: where.host,
        port: where.port,
        reason: report.reason,
        method: report.method,
        hint: report.hint,
        credentialRoute: report.credentialRoute,
      },
      telling,
    );
    return { outcome, sessionId: token.sessionId, turnId };
  });
}

/** The host and port of the endpoint the session's provider connection names. */
async function providerHostOf(
  tx: Database,
  sessionId: string,
): Promise<{ host: string; port: number } | null> {
  const [row] = await tx
    .select({
      endpoint: sql<unknown>`${providerConnections.definition} ->> 'endpoint'`,
    })
    .from(sessions)
    .innerJoin(
      providerConnections,
      eq(
        providerConnections.id,
        sql`${sessions.runtimeSpec} -> 'connection' ->> 'id'`,
      ),
    )
    .where(eq(sessions.id, sessionId))
    .limit(1);
  if (typeof row?.endpoint !== "string" || !URL.canParse(row.endpoint)) {
    return null;
  }
  const url = new URL(row.endpoint);
  return {
    host: url.hostname.replace(/^\[|\]$/g, "").toLowerCase(),
    port: Number(url.port) || (url.protocol === "http:" ? 80 : 443),
  };
}

/** The agent of the session's release; null for a session without one. */
export async function sessionAgentOf(db: Database, sessionId: string) {
  const [row] = await db
    .select({ agentId: agentIdOfRelease(sessions.agentReleaseId) })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1);
  return row?.agentId ?? null;
}

export function createPostgresEgressDenialRead(
  db: Database,
): EgressDenialReadStore {
  return {
    sessionAgent: (sessionId) => sessionAgentOf(db, sessionId),

    async listOfSession({ sessionId, cursor: after, limit }) {
      const cursor = after ? decodeCreatedAtCursor(after) : null;
      const rows = await db
        .select({
          id: egressDenials.id,
          sequence: turns.sequence,
          host: egressDenials.host,
          port: egressDenials.port,
          reason: egressDenials.reason,
          connectionReason: egressDenials.connectionReason,
          method: egressDenials.method,
          hint: egressDenials.hint,
          createdAt: egressDenials.createdAt,
          cursorAt: sql<string>`${egressDenials.createdAt}::text`,
        })
        .from(egressDenials)
        .leftJoin(turns, eq(turns.id, egressDenials.turnId))
        .where(
          and(
            eq(egressDenials.sessionId, sessionId),
            // One line a turn and destination, the first refused there, as
            // before a second method or reason got a row of its own.
            sql`NOT EXISTS (
              SELECT 1 FROM ${egressDenials} AS earlier
              WHERE earlier.attempt_id = ${egressDenials.attemptId}
                AND earlier.turn_id IS NOT DISTINCT FROM ${egressDenials.turnId}
                AND earlier.host = ${egressDenials.host}
                AND earlier.port = ${egressDenials.port}
                AND (earlier.created_at, earlier.id) < (${egressDenials.createdAt}, ${egressDenials.id})
            )`,
            cursor
              ? sql`(${egressDenials.createdAt}, ${egressDenials.id}) > (${cursor.created_at}::timestamptz, ${cursor.id}::uuid)`
              : undefined,
          ),
        )
        .orderBy(asc(egressDenials.createdAt), asc(egressDenials.id))
        .limit(limit + 1)
        .catch(rethrowCursorCastError);
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        items: page.map((row) => ({
          turn_id: row.sequence === null ? null : String(row.sequence),
          host: row.host,
          port: row.port,
          created_at: row.createdAt.toISOString(),
          reason: row.connectionReason ?? row.reason ?? "not_listed",
          ...(row.method === null ? {} : { method: row.method }),
          ...(row.hint === null ? {} : { hint: row.hint }),
        })),
        nextCursor:
          rows.length > limit && last
            ? encodeCreatedAtCursor({ created_at: last.cursorAt, id: last.id })
            : null,
      };
    },

    async summaries(input) {
      const cursor = input.cursor
        ? decodeEgressDenialSummaryCursor(input.cursor)
        : null;
      const workspaceId = input.workspaceId.toLowerCase();
      const agentId = input.agentId?.toLowerCase();
      if (
        agentId !== undefined &&
        !(await unarchivedAgents(db, workspaceId, [agentId])).has(agentId)
      ) {
        return null;
      }
      const lastOn = utcDate(sql`max(r.last_at)`);
      const named = sql`r.host, r.port, coalesce(r.agent_id::text, '')`;
      const rows = rowsOf<
        FoldedRefusals & {
          agent_id: string | null;
          host: string;
          port: number;
          first_on: string;
          last_on: string;
        }
      >(
        await db.execute(sql`
          SELECT r.agent_id, r.host, r.port,
            ${utcDate(sql`min(r.first_at)`)} AS first_on, ${lastOn} AS last_on,
            ${FOLDED_REFUSALS}
          FROM (${refusalRows({ ...input, workspaceId, agentId })}) r
          GROUP BY r.agent_id, r.host, r.port
          ${
            cursor === null
              ? sql``
              : sql`HAVING ${lastOn} < ${cursor.last_on} OR (${lastOn} = ${cursor.last_on} AND (${named}) > (${cursor.host}, ${cursor.port}::integer, ${cursor.agent}))`
          }
          ORDER BY ${lastOn} DESC, ${named}
          LIMIT ${input.limit + 1}`),
      );
      const page = rows
        .slice(0, input.limit)
        .map((row) => ({ ...row, port: Number(row.port) }));
      const last = page.at(-1);
      const turnsOf = await viewedTurns(
        db,
        input.viewer,
        page.map(({ agent_id, host, port }) => ({ agent_id, host, port })),
        sql`
          SELECT line.n, r.session_id, ${REFUSED_TURNS} AS turns
          FROM line JOIN (${refusalRows({ ...input, workspaceId, agentId })}) r
            ON r.host = line.host AND r.port = line.port
            AND r.agent_id IS NOT DISTINCT FROM line.agent_id
          GROUP BY line.n, r.session_id`,
      );
      return {
        items: page.map((row, n) => {
          const denied_turns = turnsOf[n];
          return {
            agent_id: row.agent_id,
            host: row.host,
            port: row.port,
            first_denied_on: row.first_on,
            last_denied_on: row.last_on,
            ...(denied_turns === undefined ? {} : { denied_turns }),
            ...foldedReasons(row),
          };
        }),
        nextCursor:
          rows.length > input.limit && last
            ? encodeEgressDenialSummaryCursor({
                last_on: last.last_on,
                host: last.host,
                port: last.port,
                agent: last.agent_id ?? "",
              })
            : null,
      };
    },
  };
}

export const utcDate = (at: SQL) =>
  sql<string>`to_char(${at} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`;

/**
 * A workspace's refusals as `r`: each with its session, agent, first and last
 * time. `presentTeamOnly` leaves out those of before the agent's managing team
 * came to it, and dates one of a turn that went on through the change from it.
 */
export function refusalRows(of: {
  workspaceId: string;
  agentId?: string | undefined;
  presentTeamOnly?: boolean | undefined;
  address?: { host: string; port: number } | undefined;
}): SQL {
  const agentId = agentIdOfRelease(sessions.agentReleaseId);
  const since =
    of.agentId !== undefined && of.presentTeamOnly
      ? presentTeamSince(sql`${of.agentId}::uuid`)
      : sql`'-infinity'`;
  return sql`
    SELECT ${agentId} AS agent_id, d.session_id,
      d.host, d.port, d.attempt_id, d.turn_id,
      greatest(coalesce(d.first_at, d.created_at), ${since}) AS first_at,
      coalesce(d.last_at, d.created_at) AS last_at,
      coalesce(d.connection_reason, d.reason, 'not_listed') AS reason,
      d.method, d.hint
    FROM ${egressDenials} d
    JOIN ${sessions} ON ${sessions.id} = d.session_id
    WHERE ${sessions.workspaceId} = ${of.workspaceId}::uuid
      AND NOT ${releaseOfAssistant(sessions.agentReleaseId)}
      AND coalesce(d.last_at, d.created_at) >= ${since}
      ${of.agentId === undefined ? sql`` : sql`AND ${agentId} = ${of.agentId}::uuid`}
      ${of.address === undefined ? sql`` : sql`AND d.host = ${of.address.host} AND d.port = ${of.address.port}`}`;
}

/** The turns the refusals `r` are of. */
export const REFUSED_TURNS = sql`count(DISTINCT (r.attempt_id, r.turn_id))::int`;

/** What the refusals `r` of one line are folded into. */
export const FOLDED_REFUSALS = sql`
  array_agg(DISTINCT r.reason) AS reasons,
  (array_agg(r.reason ORDER BY r.last_at DESC))[1] AS last_reason,
  array_remove(array_agg(DISTINCT r.method), NULL) AS methods,
  array_remove(array_agg(DISTINCT r.hint), NULL) AS hints`;

export type FoldedRefusals = {
  reasons: string[];
  last_reason: string;
  methods: string[];
  hints: string[];
};

export const foldedReasons = (row: FoldedRefusals) => ({
  // Ordered here: the database's collation is not this order.
  reasons: EGRESS_DENIAL_REASONS.filter((one) => row.reasons.includes(one)),
  last_reason: EGRESS_DENIAL_REASONS.find((one) => one === row.last_reason),
  methods: [...row.methods].sort(),
  hints: EGRESS_DENIAL_HINTS.filter((one) => row.hints.includes(one)),
});

/** One agent's refusals of one address, with their times; null for none. */
export async function refusalsOfAddress(
  db: Database,
  of: {
    workspaceId: string;
    agentId: string;
    presentTeamOnly?: boolean | undefined;
    address: { host: string; port: number };
    /** Only what was refused up to it; a row that went on past it counts. */
    until?: string | undefined;
  },
) {
  const [row] = rowsOf<
    FoldedRefusals & {
      turns: number | string;
      first_at: Date | string;
      last_at: Date | string;
    }
  >(
    await db.execute(sql`
      SELECT min(r.first_at) AS first_at, max(r.last_at) AS last_at,
        ${REFUSED_TURNS} AS turns, ${FOLDED_REFUSALS}
      FROM (${refusalRows(of)}) r
      WHERE ${of.until === undefined ? sql`true` : sql`r.first_at <= ${of.until}::timestamptz`}
      HAVING count(*) > 0`),
  );
  return row === undefined
    ? null
    : {
        ...foldedReasons(row),
        turns: Number(row.turns),
        firstAt: new Date(row.first_at),
        lastAt: new Date(row.last_at),
      };
}

// Read by tests only.
export const egressDenialsOf = (db: Database, attemptId: string) =>
  db
    .select({
      turnId: egressDenials.turnId,
      host: egressDenials.host,
      port: egressDenials.port,
    })
    .from(egressDenials)
    .where(eq(egressDenials.attemptId, attemptId))
    .orderBy(sql`${egressDenials.createdAt}`);
