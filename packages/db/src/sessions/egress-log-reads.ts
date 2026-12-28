import {
  ALLOWED_BY_PUBLIC_WEB_READ,
  EGRESS_LOG_SESSIONS_MAX,
  type EgressAllowRequestState,
  type EgressLogReached,
  type EgressLogRoute,
} from "@werft-ai/contracts";
import type { EgressLogReadStore, EgressLogRefusal } from "@werft-ai/platform";
import { egressHostsOpening } from "@werft-ai/system/entry-rules";
import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import { presentTeamSince, sessionShownTo } from "../access-control/index.ts";
import { unarchivedAgents } from "../agents/index.ts";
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
  sessions,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { plainAllow } from "./egress-bundle-match.ts";
import {
  FOLDED_REFUSALS,
  type FoldedRefusals,
  foldedRefusals,
  refusalRows,
  utcDate,
} from "./egress-denials.ts";

type Seen = { id: string; title: string | null; last_at: string };

type LineRow = {
  agent_id: string | null;
  agent_name: string | null;
  host: string;
  port: number | string;
  first_on: string;
  last_on: string;
  last_at: Date | string;
  sessions: Seen[] | null;
  route: string;
  route_ref: string;
} & (
  | {
      result: "reached";
      detail: {
        turns: number;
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

/** A count that is not all of it is no count: `uncounted`, or none came yet. */
const countsOf = ({
  uncounted,
  requests,
  bytes_sent,
  bytes_received,
}: Extract<LineRow, { result: "reached" }>["detail"]) =>
  uncounted || requests === 0
    ? { requests: null, bytes_sent: null, bytes_received: null }
    : { requests, bytes_sent, bytes_received };

export function createPostgresEgressLogRead(db: Database): EgressLogReadStore {
  return {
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
                  'turns', count(r.turn_id),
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
                f.last_at, json_build_object('denied_turns', f.denied_turns,
                  'reasons', f.reasons, 'last_reason', f.last_reason,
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
          ), of_line AS MATERIALIZED (
            -- A refusal has no route, which tells the two results apart.
            SELECT l.agent_id, l.host, l.port, l.route, l.route_ref,
              r.session_id, max(r.last_at) AS last_at
            FROM l JOIN (
              SELECT agent_id, host, port, route, route_ref, session_id,
                last_at FROM reached
              UNION ALL
              SELECT agent_id, host, port, '', '', session_id, last_at
              FROM refused
            ) r ON r.host = l.host AND r.port = l.port
              AND r.route = l.route AND r.route_ref = l.route_ref
              AND r.agent_id IS NOT DISTINCT FROM l.agent_id
            GROUP BY 1, 2, 3, 4, 5, 6
          )
          SELECT l.*, (SELECT ag.name FROM ${agents} ag
              WHERE ag.id = l.agent_id AND ag.deleted_at IS NULL) AS agent_name,
            -- The latest sessions of the line, of those the reader may view.
            (SELECT json_agg(json_build_object('id', s.id, 'title', s.title, 'last_at', s.last_at) ORDER BY s.last_at DESC, s.id)
              FROM (
                SELECT ${sessions.id} AS id, ${sessions.title} AS title, x.last_at
                FROM of_line x
                JOIN ${sessions} ON ${sessions.id} = x.session_id
                WHERE x.agent_id IS NOT DISTINCT FROM l.agent_id
                  AND x.host = l.host AND x.port = l.port
                  AND x.route = l.route AND x.route_ref = l.route_ref
                  AND ${sessionShownTo(db, input.viewer)}
                -- By x alone: whether a session is shown is asked until enough are.
                ORDER BY x.last_at DESC, x.session_id
                LIMIT ${EGRESS_LOG_SESSIONS_MAX}
              ) s) AS sessions
          FROM l
          ORDER BY l.last_on DESC, l.host, l.port, l.result, l.route,
            l.route_ref, coalesce(l.agent_id::text, '')`),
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
            sessions: (row.sessions ?? []).map(({ last_at, ...session }) => ({
              ...session,
              last_at: new Date(last_at).toISOString(),
            })),
          };
          if (row.result === "denied") {
            const { denied_turns, last_reason, ...refusal } = foldedRefusals(
              row.detail,
            );
            return {
              result: "denied" as const,
              ...line,
              turns: denied_turns,
              ...refusal,
              last_reason: last_reason ?? null,
              ...now(row),
            };
          }
          const { turns, network, allowed_by } = row.detail;
          return {
            result: "reached" as const,
            ...line,
            turns,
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

type RefusedLine = Extract<LineRow, { result: "denied" }>;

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
    "blocked" | "allowed" | "secret_levels" | "request"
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
