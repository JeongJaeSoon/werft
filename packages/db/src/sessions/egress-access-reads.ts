import type { EgressRequestLine } from "@werft-ai/contracts";
import type { EgressAccessReadStore } from "@werft-ai/platform";
import { maskedQuery } from "@werft-ai/system/redaction";
import { and, asc, desc, eq, isNull, like, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { presentTeamSince, sessionVisibleTo } from "../access-control/index.ts";
import { notOfAssistant, unarchivedAgents } from "../agents/index.ts";
import {
  decodeCreatedAtCursor,
  decodeEgressAccessSummaryCursor,
  encodeCreatedAtCursor,
  encodeEgressAccessSummaryCursor,
  rethrowCursorCastError,
} from "../cursors.ts";
import type { Database } from "../queries.ts";
import {
  agents,
  apiConnections,
  egressAccesses,
  egressRequests,
  sessions,
  turns,
  users,
} from "../schema.ts";
import { sessionCleanedUp } from "./cleanup-hidden.ts";
import { sessionAgentOf, utcDate } from "./egress-denials.ts";
import { viewedTurns } from "./egress-viewed-turns.ts";

const iso = (value: Date) => value.toISOString();

/** The same on every row of a request the proxy asked about more than once. */
const oneRequest = sql`coalesce(${egressRequests.exchangeId}, ${egressRequests.id})`;

/**
 * The first row of the request a row was written again for; null on that one.
 * The proxy holds a request for 75 seconds at most, so the minutes only keep
 * the read to a few rows of the session's index.
 */
const firstAsked = sql<string | null>`(
  SELECT first.id FROM egress_requests first
  WHERE first.session_id = ${egressRequests.sessionId}
    AND first.exchange_id = ${egressRequests.exchangeId}
    AND first.allowed_at > ${egressRequests.allowedAt} - interval '5 minutes'
    AND (first.allowed_at, first.id) < (${egressRequests.allowedAt}, ${egressRequests.id})
  ORDER BY first.allowed_at, first.id LIMIT 1)`;

/** Masked again on the way out, whatever the row holds. */
function maskedRecordedPath(path: string): string {
  const at = path.indexOf("?");
  return at < 0
    ? path
    : `${path.slice(0, at)}?${maskedQuery(path.slice(at + 1))}`;
}

export function createPostgresEgressAccessRead(
  db: Database,
): EgressAccessReadStore {
  return {
    sessionAgent: (sessionId) => sessionAgentOf(db, sessionId),

    async requests({
      workspaceId,
      agentId,
      presentTeamOnly = false,
      viewer,
      connection_id,
      key_level,
      requester_id,
      linesOnly,
      cursor: after,
      limit,
    }) {
      if (
        agentId !== undefined &&
        !(await unarchivedAgents(db, workspaceId, [agentId])).has(agentId)
      ) {
        return null;
      }
      const cursor = after ? decodeCreatedAtCursor(after) : null;
      const named = and(
        eq(apiConnections.workspaceId, egressRequests.workspaceId),
        eq(apiConnections.id, egressRequests.connectionId),
      );
      const requester = and(
        eq(egressRequests.requesterKind, "user"),
        eq(sql`${users.id}::text`, egressRequests.requesterId),
      );
      const within = and(
        eq(egressRequests.workspaceId, workspaceId),
        agentId === undefined ? undefined : eq(egressRequests.agentId, agentId),
        agentId !== undefined && presentTeamOnly
          ? sql`${egressRequests.allowedAt} >= ${presentTeamSince(sql`${agentId}::uuid`)}`
          : undefined,
      );
      const asked = and(
        within,
        connection_id
          ? eq(egressRequests.connectionId, connection_id)
          : undefined,
        key_level === undefined
          ? undefined
          : key_level === "none"
            ? isNull(egressRequests.keySubject)
            : key_level === "workspace"
              ? eq(egressRequests.keySubject, "workspace")
              : like(egressRequests.keySubject, "agent:%"),
      );
      // What the sessions screen would show the viewer. A line is kept out
      // unless this is true, and counted where it is not.
      const viewable = sql`(${sessionVisibleTo(db, viewer)} AND NOT ${sessionCleanedUp(sessions.id)})`;
      const rows = await db
        .select({
          row: egressRequests,
          sequence: turns.sequence,
          connectionName: apiConnections.name,
          agentName: agents.name,
          requesterName: users.displayName,
          cursorAt: sql<string>`${egressRequests.allowedAt}::text`,
          recheckOf: firstAsked,
        })
        .from(egressRequests)
        .innerJoin(sessions, eq(sessions.id, egressRequests.sessionId))
        .leftJoin(turns, eq(turns.id, egressRequests.turnId))
        .leftJoin(apiConnections, named)
        .leftJoin(
          agents,
          and(eq(agents.id, egressRequests.agentId), isNull(agents.deletedAt)),
        )
        .leftJoin(users, requester)
        .where(
          and(
            asked,
            viewable,
            requester_id
              ? eq(egressRequests.requesterId, requester_id)
              : undefined,
            cursor
              ? sql`(${egressRequests.allowedAt}, ${egressRequests.id}) < (${cursor.created_at}::timestamptz, ${cursor.id}::uuid)`
              : undefined,
          ),
        )
        .orderBy(desc(egressRequests.allowedAt), desc(egressRequests.id))
        .limit(limit + 1)
        .catch(rethrowCursorCastError);
      // Whatever the filters, so picking one person leaves the others to pick.
      const requesters =
        after || linesOnly
          ? undefined
          : await db
              .selectDistinct({
                requester_id: users.id,
                requester_name: users.displayName,
              })
              .from(egressRequests)
              .innerJoin(sessions, eq(sessions.id, egressRequests.sessionId))
              .innerJoin(users, requester)
              .where(and(within, viewable))
              .orderBy(asc(users.displayName), asc(users.id));
      const unseen =
        after || linesOnly || requester_id
          ? undefined
          : await db
              .select({
                connection_id: egressRequests.connectionId,
                connection_name: apiConnections.name,
                host: egressRequests.host,
                port: egressRequests.port,
                requests: sql<number>`count(DISTINCT ${oneRequest})`.mapWith(
                  Number,
                ),
                failed:
                  sql<number>`count(DISTINCT ${oneRequest}) FILTER (WHERE ${egressRequests.status} >= 400 OR ${egressRequests.endReason} IN ('echo_cut', 'upstream_failed'))`.mapWith(
                    Number,
                  ),
                // Of a request asked about again, only the last row is told
                // its end.
                unknown_end:
                  sql<number>`count(DISTINCT ${oneRequest}) - count(DISTINCT ${oneRequest}) FILTER (WHERE ${egressRequests.endedAt} IS NOT NULL)`.mapWith(
                    Number,
                  ),
                last_used_on: sql<string>`to_char(max(${egressRequests.allowedAt}) AT TIME ZONE 'UTC', 'YYYY-MM-DD')`,
              })
              .from(egressRequests)
              .innerJoin(sessions, eq(sessions.id, egressRequests.sessionId))
              .leftJoin(apiConnections, named)
              .where(
                and(
                  asked,
                  sql`${viewable} IS NOT TRUE`,
                  notOfAssistant(egressRequests.agentId),
                ),
              )
              .groupBy(
                egressRequests.connectionId,
                apiConnections.name,
                egressRequests.host,
                egressRequests.port,
              )
              .orderBy(
                asc(egressRequests.connectionId),
                asc(egressRequests.host),
                asc(egressRequests.port),
              );
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        items: page.map(
          ({
            row,
            sequence,
            connectionName,
            agentName,
            requesterName,
            recheckOf,
          }) => ({
            id: row.id,
            agent_id: row.agentId,
            agent_name: agentName,
            session_id: row.sessionId,
            turn_id: sequence === null ? null : String(sequence),
            requester_kind: row.requesterKind,
            requester_id: row.requesterId,
            requester_name: requesterName,
            connection_id: row.connectionId,
            connection_name: connectionName,
            identity: row.identity as EgressRequestLine["identity"],
            key_level:
              row.keySubject === null
                ? "none"
                : row.keySubject === "workspace"
                  ? "workspace"
                  : "agent",
            key_version: row.keyVersion,
            method: row.method,
            host: row.host,
            port: row.port,
            path: maskedRecordedPath(row.path),
            path_truncated: row.pathTruncated,
            allowed_at: iso(row.allowedAt),
            ended_at: row.endedAt === null ? null : iso(row.endedAt),
            status: row.status,
            bytes_sent: row.bytesSent,
            bytes_received: row.bytesReceived,
            end_reason: row.endReason as EgressRequestLine["end_reason"],
            ...(recheckOf === null ? {} : { recheck_of: recheckOf }),
          }),
        ),
        nextCursor:
          rows.length > limit && last
            ? encodeCreatedAtCursor({
                created_at: last.cursorAt,
                id: last.row.id,
              })
            : null,
        ...(unseen && { unseen }),
        ...(requesters && { requesters }),
      };
    },

    async listOfSession({ sessionId, route, cursor: after, limit }) {
      const cursor = after ? decodeCreatedAtCursor(after) : null;
      const rows = await db
        .select({
          id: egressAccesses.id,
          sequence: turns.sequence,
          route: egressAccesses.route,
          routeRef: egressAccesses.routeRef,
          host: egressAccesses.host,
          port: egressAccesses.port,
          network: egressAccesses.network,
          allowedBy: egressAccesses.allowedBy,
          firstAllowedAt: egressAccesses.firstAllowedAt,
          lastAt: egressAccesses.lastAt,
          connections: egressAccesses.connections,
          bytesSent: egressAccesses.bytesSent,
          bytesReceived: egressAccesses.bytesReceived,
          cursorAt: sql<string>`${egressAccesses.firstAllowedAt}::text`,
        })
        .from(egressAccesses)
        .leftJoin(turns, eq(turns.id, egressAccesses.turnId))
        .where(
          and(
            eq(egressAccesses.sessionId, sessionId),
            route ? eq(egressAccesses.route, route) : undefined,
            cursor
              ? sql`(${egressAccesses.firstAllowedAt}, ${egressAccesses.id}) > (${cursor.created_at}::timestamptz, ${cursor.id}::uuid)`
              : undefined,
          ),
        )
        .orderBy(asc(egressAccesses.firstAllowedAt), asc(egressAccesses.id))
        .limit(limit + 1)
        .catch(rethrowCursorCastError);
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        items: page.map((row) => ({
          turn_id: row.sequence === null ? null : String(row.sequence),
          route: row.route,
          route_ref: row.routeRef,
          host: row.host,
          port: row.port,
          network: row.network,
          first_allowed_at: iso(row.firstAllowedAt),
          last_at: iso(row.lastAt),
          connections: row.connections,
          bytes_sent: row.bytesSent,
          bytes_received: row.bytesReceived,
          ...(row.allowedBy === null ? {} : { allowed_by: row.allowedBy }),
        })),
        nextCursor:
          rows.length > limit && last
            ? encodeCreatedAtCursor({ created_at: last.cursorAt, id: last.id })
            : null,
      };
    },

    async summaries({
      workspaceId,
      agentId,
      presentTeamOnly = false,
      viewer,
      route,
      cursor: after,
      limit,
    }) {
      if (
        agentId !== undefined &&
        !(await unarchivedAgents(db, workspaceId, [agentId])).has(agentId)
      ) {
        return null;
      }
      const cursor = after ? decodeEgressAccessSummaryCursor(after) : null;
      const lastOn = utcDate(sql`max(${egressAccesses.lastAt})`);
      const teamSince =
        agentId !== undefined && presentTeamOnly
          ? presentTeamSince(sql`${agentId}::uuid`)
          : undefined;
      const total = (column: AnyPgColumn) =>
        sql<number>`sum(${column})`.mapWith(Number);
      // What a line is folded by, so no two lines of one day are the same.
      const named = [
        egressAccesses.host,
        egressAccesses.port,
        egressAccesses.route,
        sql`coalesce(${egressAccesses.routeRef}, '')`,
        egressAccesses.network,
        sql`coalesce(${egressAccesses.agentId}::text, '')`,
      ];
      const asked = and(
        eq(egressAccesses.workspaceId, workspaceId),
        notOfAssistant(egressAccesses.agentId),
        agentId === undefined ? undefined : eq(egressAccesses.agentId, agentId),
        teamSince && sql`${egressAccesses.lastAt} >= ${teamSince}`,
        route ? eq(egressAccesses.route, route) : undefined,
      );
      const rows = await db
        .select({
          agentId: egressAccesses.agentId,
          route: egressAccesses.route,
          routeRef: egressAccesses.routeRef,
          host: egressAccesses.host,
          port: egressAccesses.port,
          network: egressAccesses.network,
          // Of a turn that went on through the change, from the change.
          firstOn: utcDate(
            teamSince === undefined
              ? sql`min(${egressAccesses.firstAllowedAt})`
              : sql`min(greatest(${egressAccesses.firstAllowedAt}, ${teamSince}))`,
          ),
          lastOn,
          connections: total(egressAccesses.connections),
          bytesSent: total(egressAccesses.bytesSent),
          bytesReceived: total(egressAccesses.bytesReceived),
        })
        .from(egressAccesses)
        .where(asked)
        .groupBy(
          egressAccesses.agentId,
          egressAccesses.route,
          egressAccesses.routeRef,
          egressAccesses.host,
          egressAccesses.port,
          egressAccesses.network,
        )
        .having(
          cursor
            ? sql`(${lastOn} < ${cursor.last_on} OR (${lastOn} = ${cursor.last_on} AND (${sql.join(named, sql`, `)}) > (${cursor.host}, ${cursor.port}::integer, ${cursor.route}, ${cursor.route_ref}, ${cursor.network}, ${cursor.agent})))`
            : undefined,
        )
        .orderBy(desc(lastOn), ...named.map((name) => asc(name)))
        .limit(limit + 1);
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      const turnsOf = await viewedTurns(
        db,
        viewer,
        page.map((row) => ({
          agent_id: row.agentId,
          host: row.host,
          port: row.port,
          route: row.route,
          route_ref: row.routeRef ?? "",
          network: row.network,
        })),
        sql`
          SELECT line.n, ${egressAccesses.sessionId} AS session_id,
            count(${egressAccesses.turnId}) AS turns
          FROM line JOIN ${egressAccesses}
            ON ${egressAccesses.host} = line.host
            AND ${egressAccesses.port} = line.port
            AND ${egressAccesses.route} = line.route
            AND coalesce(${egressAccesses.routeRef}, '') = line.route_ref
            AND ${egressAccesses.network} = line.network
            AND ${egressAccesses.agentId} IS NOT DISTINCT FROM line.agent_id
          WHERE ${asked}
          GROUP BY line.n, ${egressAccesses.sessionId}`,
      );
      return {
        items: page.map((row, n) => ({
          agent_id: row.agentId,
          route: row.route,
          route_ref: row.routeRef,
          host: row.host,
          port: row.port,
          network: row.network,
          first_on: row.firstOn,
          last_on: row.lastOn,
          ...(turnsOf[n] === undefined ? {} : { turns: turnsOf[n] }),
          connections: row.connections,
          bytes_sent: row.bytesSent,
          bytes_received: row.bytesReceived,
        })),
        nextCursor:
          rows.length > limit && last
            ? encodeEgressAccessSummaryCursor({
                last_on: last.lastOn,
                host: last.host,
                port: last.port,
                route: last.route,
                route_ref: last.routeRef ?? "",
                network: last.network,
                agent: last.agentId ?? "",
              })
            : null,
      };
    },
  };
}
