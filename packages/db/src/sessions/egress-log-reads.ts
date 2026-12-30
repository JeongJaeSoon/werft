import {
  ALLOWED_BY_PUBLIC_WEB_READ,
  EGRESS_LOG_SESSIONS_MAX,
  type EgressAllowRequestState,
  type EgressLogReached,
  type EgressLogRoute,
} from "@werft-ai/contracts";
import {
  type EgressLogReadStore,
  type EgressLogRefusal,
  egressLogActionOf,
  egressLogNoticeOf,
} from "@werft-ai/platform";
import { egressHostsOpening } from "@werft-ai/system/entry-rules";
import { and, desc, eq, inArray, type SQL, sql } from "drizzle-orm";
import {
  agentsNamedInSessions,
  presentTeamSince,
  sessionShownTo,
  userKindNow,
} from "../access-control/index.ts";
import { notOfAssistant, unarchivedAgents } from "../agents/index.ts";
import { decodeEgressLogCursor, encodeEgressLogCursor } from "../cursors.ts";
import { agentApiConnectionFieldsOfEach } from "../extensions/index.ts";
import type { Database } from "../queries.ts";
import {
  agents,
  egressAccesses,
  egressAllowRequestAgents,
  egressAllowRequests,
  egressBundleEntries,
  egressBundlePlaces,
  egressDenials,
  sessions,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { turnsAskedByEach } from "./attempt-requesters.ts";
import { askersOf } from "./egress-allow-requests.ts";
import { plainAllow } from "./egress-bundle-match.ts";
import {
  FOLDED_REFUSALS,
  type FoldedRefusals,
  foldedReasons,
  refusalRows,
  refusalsOfAddress,
  sessionAgentOf,
  utcDate,
} from "./egress-denials.ts";

type Named = { id: string; title: string | null; last_at: string };

type LineRow = {
  agent_id: string | null;
  agent_name: string | null;
  host: string;
  port: number | string;
  first_on: string;
  last_on: string;
  last_at: Date | string;
  /** Null, with `sessions`, when the reader may view none of the line's. */
  turns: number | string | null;
  sessions: Named[] | null;
  route: string;
  route_ref: string;
} & (
  | {
      result: "reached";
      detail: {
        network: EgressLogReached["network"];
        allowed_by: string[];
        requests: number;
        bytes_sent: number;
        bytes_received: number;
        uncounted: boolean;
      };
    }
  | { result: "denied"; detail: FoldedRefusals }
);

/**
 * A count that is not all of it is told apart from one that is: `uncounted`,
 * or none came yet.
 */
const countsOf = ({
  uncounted,
  requests,
  bytes_sent,
  bytes_received,
}: Extract<LineRow, { result: "reached" }>["detail"]) => {
  const counted = { requests, bytes_sent, bytes_received };
  if (!uncounted && requests > 0) return counted;
  return {
    requests: null,
    bytes_sent: null,
    bytes_received: null,
    ...(requests > 0 ? { at_least: counted } : {}),
  };
};

/**
 * Which of a session's turns ran the person's own request; none for anyone who
 * is no member of the workspace.
 */
async function turnsAskedBy(
  db: Database,
  workspaceId: string,
  sessionId: string,
  sequences: Iterable<number>,
  userId: string,
): Promise<Set<number>> {
  if ((await userKindNow(db, workspaceId, userId)) !== "member") {
    return new Set();
  }
  const named = [...new Set(sequences)].map((sequence) => ({
    sessionId,
    sequence,
  }));
  const theirs = await turnsAskedByEach(db, named, [userId]);
  return new Set(theirs.get(userId)?.map(({ sequence }) => sequence));
}

export function createPostgresEgressLogRead(db: Database): EgressLogReadStore {
  return {
    sessionAgent: (sessionId) => sessionAgentOf(db, sessionId),

    async refusalsOfSession(input) {
      const workspaceId = input.workspaceId.toLowerCase();
      const agentId = input.agentId ?? undefined;
      const readerId = input.readerId.toLowerCase();
      const { ownOnly, sessionId, presentTeamOnly } = input;
      const rows = rowsOf<
        FoldedRefusals & {
          sequence: number | string;
          host: string;
          port: number | string;
          last_at: Date | string;
        }
      >(
        await db.execute(sql`
          SELECT t.sequence, r.host, r.port, max(r.last_at) AS last_at,
            ${FOLDED_REFUSALS}
          FROM (${refusalRows({ workspaceId, agentId, presentTeamOnly })}) r
          JOIN turns t ON t.id = r.turn_id AND t.ended_at IS NOT NULL
          WHERE r.session_id = ${sessionId}::uuid
          GROUP BY t.sequence, r.host, r.port
          ORDER BY t.sequence, r.host, r.port`),
      );
      const theirs = ownOnly
        ? await turnsAskedBy(
            db,
            workspaceId,
            sessionId,
            rows.map((row) => Number(row.sequence)),
            readerId,
          )
        : null;
      const lines = rows
        .filter((row) => theirs === null || theirs.has(Number(row.sequence)))
        .map(({ sequence, host, port, last_at, ...detail }) => ({
          turn_id: String(sequence),
          agent_id: input.agentId,
          host,
          port: Number(port),
          last_at,
          detail,
        }));
      if (lines.length === 0) return [];
      const now = await stateOf(
        db,
        workspaceId,
        lines,
        agentId !== undefined && presentTeamOnly
          ? presentTeamSince(sql`${agentId}::uuid`)
          : sql`'-infinity'`,
      );
      const states = lines.map((line) => now(line));
      const askers = await askersOf(
        db,
        states.flatMap(({ request }) => request?.id ?? []),
      );
      const told = await agentsNamedInSessions(db, { userId: readerId }, [
        input.agentId,
      ]);
      return lines.map(({ detail, last_at: _, ...line }, n) => {
        const { request, ...state } = states[n] as (typeof states)[number];
        const { last_reason, ...refusal } = foldedReasons(detail);
        const asked = askers.some(
          (one) =>
            one.request_id === request?.id &&
            one.agent_id === input.agentId &&
            one.user_id === readerId,
        );
        return {
          ...line,
          // Without it nothing is asked for: the ask itself is refused too.
          agent_id: told.size > 0 ? line.agent_id : null,
          ...refusal,
          last_reason: last_reason ?? null,
          ...state,
          asked,
          request: request && {
            ...request,
            // Why it was returned was told to those who asked.
            reason: asked || !ownOnly ? request.reason : null,
          },
        };
      });
    },

    async list(input) {
      const workspaceId = input.workspaceId.toLowerCase();
      const agentId = input.agentId?.toLowerCase();
      if (
        agentId !== undefined &&
        !(await unarchivedAgents(db, workspaceId, [agentId])).has(agentId)
      ) {
        return null;
      }
      const cursor = input.cursor ? decodeEgressLogCursor(input.cursor) : null;
      const presentTeamOnly =
        agentId !== undefined && input.presentTeamOnly === true;
      const since = presentTeamOnly
        ? presentTeamSince(sql`${agentId}::uuid`)
        : sql`'-infinity'`;
      const asked = (row: SQL) =>
        sql`${input.from === undefined ? sql`true` : sql`${row}.last_at >= ${input.from}::date::timestamp AT TIME ZONE 'UTC'`}
          AND ${input.q === undefined ? sql`true` : sql`strpos(${row}.host || ':' || ${row}.port, lower(${input.q})) > 0`}`;
      const named = sql`u.host, u.port, u.result, u.route, u.route_ref, coalesce(u.agent_id::text, '')`;
      const rows = rowsOf<LineRow>(
        await db.execute(sql`
          WITH reached AS (
            SELECT e.*,
              -- A proxy that counts a grant counts every request of it, so an
              -- attempt with none after a minute is one that was not counted.
              sum(e.connections + e.bytes_sent + e.bytes_received) OVER (
                PARTITION BY e.attempt_id, e.route, e.route_ref, e.host, e.port
              ) = 0 AND e.last_at < now() - interval '1 minute' AS uncounted
            FROM (
              SELECT a.agent_id, a.session_id, a.attempt_id, a.turn_id,
                CASE WHEN a.allowed_by = ${ALLOWED_BY_PUBLIC_WEB_READ}
                  THEN 'public_web_read' ELSE a.route END AS route,
                coalesce(a.route_ref, '') AS route_ref, a.host, a.port,
                a.network, a.allowed_by, a.connections, a.bytes_sent,
                a.bytes_received,
                greatest(a.first_allowed_at, ${since}) AS first_at, a.last_at
              FROM ${egressAccesses} a
              WHERE a.workspace_id = ${workspaceId}::uuid
                AND ${notOfAssistant(sql`a.agent_id`)}
                AND ${agentId === undefined ? sql`true` : sql`a.agent_id = ${agentId}::uuid`}
                AND a.last_at >= ${since}
                AND ${input.result === "denied" ? sql`false` : asked(sql`a`)}
            ) e
          ), refused AS (
            SELECT * FROM (${refusalRows({ workspaceId, agentId, presentTeamOnly })}) d
            WHERE ${input.result === "reached" ? sql`false` : asked(sql`d`)}
          ), l AS (
            SELECT * FROM (
              SELECT 'reached' AS result, r.agent_id, r.host, r.port, r.route,
                r.route_ref, ${utcDate(sql`min(r.first_at)`)} AS first_on,
                ${utcDate(sql`max(r.last_at)`)} AS last_on,
                max(r.last_at) AS last_at,
                json_build_object(
                  'network', max(r.network),
                  'allowed_by', coalesce(json_agg(DISTINCT r.allowed_by) FILTER (WHERE r.allowed_by <> ${ALLOWED_BY_PUBLIC_WEB_READ}), '[]'),
                  'requests', sum(r.connections),
                  'bytes_sent', sum(r.bytes_sent),
                  'bytes_received', sum(r.bytes_received),
                  'uncounted', bool_or(r.uncounted AND r.route IN ('repository', 'packages'))
                ) AS detail
              FROM reached r
              GROUP BY r.agent_id, r.host, r.port, r.route, r.route_ref
              UNION ALL
              SELECT 'denied', f.agent_id, f.host, f.port, '', '',
                ${utcDate(sql`f.first_at`)}, ${utcDate(sql`f.last_at`)},
                f.last_at, json_build_object('reasons', f.reasons, 'last_reason', f.last_reason,
                  'methods', f.methods, 'hints', f.hints)
              FROM (
                SELECT r.agent_id, r.host, r.port, min(r.first_at) AS first_at,
                  max(r.last_at) AS last_at, ${FOLDED_REFUSALS}
                FROM refused r GROUP BY r.agent_id, r.host, r.port
              ) f
            ) u
            WHERE ${
              cursor === null
                ? sql`true`
                : sql`u.last_on < ${cursor.last_on} OR (u.last_on = ${cursor.last_on} AND (${named}) > (${cursor.host}, ${cursor.port}::integer, ${cursor.result}, ${cursor.route}, ${cursor.route_ref}, ${cursor.agent}))`
            }
            ORDER BY u.last_on DESC, ${named}
            LIMIT ${input.limit + 1}
          ), line AS MATERIALIZED (
            SELECT l.*, row_number() OVER (ORDER BY l.last_on DESC, l.host,
              l.port, l.result, l.route, l.route_ref,
              coalesce(l.agent_id::text, '')) AS n
            FROM l
          ), of_line AS MATERIALIZED (
            SELECT line.n, r.session_id, max(r.last_at) AS last_at,
              count(r.turn_id) AS turns
            FROM line JOIN reached r ON line.result = 'reached'
              AND r.host = line.host AND r.port = line.port
              AND r.route = line.route AND r.route_ref = line.route_ref
              AND r.agent_id IS NOT DISTINCT FROM line.agent_id
            GROUP BY line.n, r.session_id
            UNION ALL
            SELECT line.n, r.session_id, max(r.last_at),
              count(DISTINCT (r.attempt_id, r.turn_id))
            FROM line JOIN refused r ON line.result = 'denied'
              AND r.host = line.host AND r.port = line.port
              AND r.agent_id IS NOT DISTINCT FROM line.agent_id
            GROUP BY line.n, r.session_id
          ), shown AS MATERIALIZED (
            -- Asked once a session, however many of the lines are its.
            SELECT ${sessions.id} AS id, ${sessions.title} AS title
            FROM ${sessions}
            WHERE ${sessions.id} IN (SELECT o.session_id FROM of_line o)
              AND ${sessionShownTo(db, input.viewer)}
          ), viewed AS (
            SELECT v.n, sum(v.turns) AS turns,
              json_agg(json_build_object('id', v.id, 'title', v.title, 'last_at', v.last_at) ORDER BY v.nth)
                FILTER (WHERE v.nth <= ${EGRESS_LOG_SESSIONS_MAX}) AS sessions
            FROM (
              SELECT o.n, o.turns, o.last_at, shown.id, shown.title,
                row_number() OVER (PARTITION BY o.n ORDER BY o.last_at DESC, shown.id) AS nth
              FROM of_line o JOIN shown ON shown.id = o.session_id
            ) v
            GROUP BY v.n
          )
          SELECT line.*, viewed.turns, viewed.sessions,
            (SELECT ag.name FROM ${agents} ag
              WHERE ag.id = line.agent_id AND ag.deleted_at IS NULL) AS agent_name
          FROM line LEFT JOIN viewed ON viewed.n = line.n
          ORDER BY line.n`),
      );
      const page = rows.slice(0, input.limit);
      const refusals = page.filter((row) => row.result === "denied");
      const now = await stateOf(db, workspaceId, refusals, since);
      const last = page.at(-1);
      return {
        items: page.map((row) => {
          const line = {
            agent_id: row.agent_id,
            agent_name: row.agent_name,
            host: row.host,
            port: Number(row.port),
            first_on: row.first_on,
            last_on: row.last_on,
            ...(row.sessions === null
              ? {}
              : {
                  turns: Number(row.turns),
                  sessions: row.sessions.map(({ last_at, ...session }) => ({
                    ...session,
                    last_at: new Date(last_at).toISOString(),
                  })),
                }),
          };
          if (row.result === "denied") {
            const { last_reason, ...refusal } = foldedReasons(row.detail);
            return {
              result: "denied" as const,
              ...line,
              ...refusal,
              last_reason: last_reason ?? null,
              ...now(row),
            };
          }
          const { network, allowed_by } = row.detail;
          return {
            result: "reached" as const,
            ...line,
            route: row.route as EgressLogRoute,
            route_ref: row.route_ref || null,
            network,
            allowed_by,
            ...countsOf(row.detail),
          };
        }),
        nextCursor:
          rows.length > input.limit && last
            ? encodeEgressLogCursor({
                last_on: last.last_on,
                host: last.host,
                port: Number(last.port),
                result: last.result,
                route: last.route,
                route_ref: last.route_ref,
                agent: last.agent_id ?? "",
              })
            : null,
      };
    },
  };
}

type RefusedLine = Pick<
  Extract<LineRow, { result: "denied" }>,
  "agent_id" | "detail" | "host" | "last_at" | "port"
>;

/**
 * `not_opened`: allowing the address ends no refusal of it. `asked` has a
 * request open. `returned`: an owner turned one down since the session was
 * first refused the address.
 */
export type RefusedAddress = {
  port: number;
  stands:
    | "address_blocked"
    | "already_allowed"
    | "asked"
    | "not_opened"
    | "returned"
    | "unasked";
  /** When the agent's last request for it was decided; null for none. */
  decidedAt: Date | null;
};

/**
 * Where an ask for a host the session was refused stands, at `port` or the one
 * it was last refused at; null when the session has no refusal of it. It is
 * `unasked` only where the console shows the button that asks.
 */
export async function refusedAddressIn(
  db: Database,
  at: {
    workspaceId: string;
    agentId: string;
    sessionId: string;
    host: string;
    port: number | undefined;
  },
  routes: Parameters<typeof egressLogNoticeOf>[1],
): Promise<RefusedAddress | null> {
  const { workspaceId, agentId, sessionId, host } = at;
  const refusedAt = sql<Date>`coalesce(${egressDenials.lastAt}, ${egressDenials.createdAt})`;
  const [refused] = await db
    .select({ port: egressDenials.port })
    .from(egressDenials)
    .where(
      and(
        eq(egressDenials.sessionId, sessionId),
        eq(egressDenials.host, host),
        at.port === undefined ? undefined : eq(egressDenials.port, at.port),
      ),
    )
    .orderBy(desc(refusedAt))
    .limit(1);
  if (refused === undefined) return null;
  const { port } = refused;
  const folded = await refusalsOfAddress(db, {
    workspaceId,
    agentId,
    address: { host, port },
  });
  if (folded === null) return null;
  const last_reason = folded.last_reason ?? null;
  const line = {
    agent_id: agentId,
    host,
    port,
    last_at: folded.lastAt,
    detail: { ...folded, last_reason: last_reason ?? "" },
  };
  const now = await stateOf(db, workspaceId, [line], sql`'-infinity'`);
  const [last] = await db
    .select({
      state: egressAllowRequests.state,
      decidedAt: egressAllowRequests.decidedAt,
      here: sql<boolean>`${egressAllowRequests.decidedAt} >= (
        SELECT min(d.created_at) FROM ${egressDenials} d
        WHERE d.session_id = ${sessionId} AND d.host = ${host}
          AND d.port = ${port})`,
    })
    .from(egressAllowRequests)
    .innerJoin(
      egressAllowRequestAgents,
      eq(egressAllowRequestAgents.requestId, egressAllowRequests.id),
    )
    .where(
      and(
        eq(egressAllowRequests.workspaceId, workspaceId),
        eq(egressAllowRequestAgents.agentId, agentId),
        eq(egressAllowRequests.host, host),
        eq(egressAllowRequests.port, port),
      ),
    )
    .orderBy(desc(egressAllowRequests.createdAt), desc(egressAllowRequests.id))
    .limit(1);
  const judged = {
    ...now(line),
    agent_id: agentId,
    last_reason,
    notice: egressLogNoticeOf({ host, port, last_reason }, routes),
  };
  const asks = (over: Partial<typeof judged> = {}) =>
    egressLogActionOf(
      { ...judged, ...over },
      { allow: false, request: true },
    ) === "request";
  const stands = (): RefusedAddress["stands"] => {
    if (judged.blocked) return "address_blocked";
    // Whether allowing it helps, whatever was asked or allowed by now.
    if (!asks({ allowed: false, request: null })) return "not_opened";
    if (judged.allowed) return "already_allowed";
    if (last?.state === "open") return "asked";
    if (!asks()) return "already_allowed";
    return last?.state === "returned" && last.here ? "returned" : "unasked";
  };
  return { port, stands: stands(), decidedAt: last?.decidedAt ?? null };
}

/** How refused addresses stand now: blocked, allowed since, asked for. */
async function stateOf(
  db: Database,
  workspaceId: string,
  lines: readonly RefusedLine[],
  /** From when an agent's requests are read. */
  since: SQL,
): Promise<
  (
    line: RefusedLine,
  ) => Pick<
    EgressLogRefusal,
    "agent_gone" | "blocked" | "allowed" | "secret_levels" | "request"
  >
> {
  if (lines.length === 0) {
    return () => {
      throw new Error("no line was asked of");
    };
  }
  const hosts = [
    ...new Set(lines.flatMap((line) => egressHostsOpening(line.host))),
  ];
  const agentIds = [...new Set(lines.flatMap((line) => line.agent_id ?? []))];
  const live = await unarchivedAgents(db, workspaceId, agentIds);
  const entries = await db
    .select({
      kind: egressBundleEntries.kind,
      host: egressBundleEntries.host,
      port: egressBundleEntries.port,
      agentId: egressBundlePlaces.agentId,
      plain: sql<boolean>`${plainAllow}`,
      createdAt: egressBundleEntries.createdAt,
    })
    .from(egressBundleEntries)
    .innerJoin(
      egressBundlePlaces,
      eq(egressBundlePlaces.bundleId, egressBundleEntries.bundleId),
    )
    .where(
      and(
        eq(egressBundleEntries.workspaceId, workspaceId),
        inArray(egressBundleEntries.host, hosts),
      ),
    );
  const requests =
    agentIds.length === 0
      ? []
      : await db
          .selectDistinctOn(
            [
              egressAllowRequestAgents.agentId,
              egressAllowRequests.host,
              egressAllowRequests.port,
            ],
            {
              agentId: egressAllowRequestAgents.agentId,
              host: egressAllowRequests.host,
              port: egressAllowRequests.port,
              id: egressAllowRequests.id,
              state: egressAllowRequests.state,
              reason: egressAllowRequests.reason,
              decidedAt: egressAllowRequests.decidedAt,
            },
          )
          .from(egressAllowRequests)
          .innerJoin(
            egressAllowRequestAgents,
            eq(egressAllowRequestAgents.requestId, egressAllowRequests.id),
          )
          .where(
            and(
              eq(egressAllowRequests.workspaceId, workspaceId),
              inArray(egressAllowRequestAgents.agentId, agentIds),
              inArray(egressAllowRequests.host, hosts),
              sql`${egressAllowRequestAgents.createdAt} >= ${since}`,
            ),
          )
          .orderBy(
            egressAllowRequestAgents.agentId,
            egressAllowRequests.host,
            egressAllowRequests.port,
            sql`${egressAllowRequests.createdAt} DESC`,
            sql`${egressAllowRequests.id} DESC`,
          );
  const heldBySecret = lines.filter(
    (line) => line.agent_id !== null && line.detail.last_reason === "key_rules",
  );
  const fields = await agentApiConnectionFieldsOfEach(
    db,
    workspaceId,
    heldBySecret.map(({ agent_id, host, port }) => ({
      agentId: agent_id as string,
      address: { host, port: Number(port) },
    })),
  );
  return (line) => {
    const port = Number(line.port);
    const lastAt = new Date(line.last_at);
    const opening = egressHostsOpening(line.host);
    const placed = entries.filter(
      (entry) =>
        entry.port === port &&
        opening.includes(entry.host) &&
        (entry.agentId === null || entry.agentId === line.agent_id),
    );
    const request = requests.find(
      (one) =>
        one.agentId === line.agent_id &&
        one.host === line.host &&
        one.port === port,
    );
    const levels = new Set(
      (fields[heldBySecret.indexOf(line)] ?? [])
        .filter(
          (field) =>
            !field.followsAllowed &&
            (field.methods !== null || field.pathPatterns.length > 0),
        )
        .map((field) => (field.ownerAgentId === null ? "workspace" : "agent")),
    );
    return {
      agent_gone: line.agent_id !== null && !live.has(line.agent_id),
      blocked: placed.some((entry) => entry.kind === "block"),
      // One open to every request changes nothing by being added again.
      allowed: placed.some(
        (entry) =>
          entry.kind === "allow" &&
          entry.host === line.host &&
          (entry.plain || entry.createdAt > lastAt),
      ),
      secret_levels: (["workspace", "agent"] as const).filter((level) =>
        levels.has(level),
      ),
      request:
        request === undefined ||
        (request.state === "allowed" &&
          request.decidedAt !== null &&
          lastAt > request.decidedAt)
          ? null
          : {
              id: request.id,
              state: request.state as EgressAllowRequestState,
              reason: request.reason,
            },
    };
  };
}
