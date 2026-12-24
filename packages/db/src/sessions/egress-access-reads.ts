import type { EgressRequestLine } from "@werft-ai/contracts";
import type { EgressAccessReadStore } from "@werft-ai/platform";
import { and, asc, count, desc, eq, isNull, like, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { unarchivedAgents } from "../agents/index.ts";
import {
  decodeCreatedAtCursor,
  decodeEgressAccessSummaryCursor,
  encodeCreatedAtCursor,
  encodeEgressAccessSummaryCursor,
  rethrowCursorCastError,
} from "../cursors.ts";
import type { Database } from "../queries.ts";
import {
  apiConnections,
  egressAccesses,
  egressRequests,
  turns,
} from "../schema.ts";
import { sessionAgentOf } from "./egress-denials.ts";

const iso = (value: Date) => value.toISOString();

export function createPostgresEgressAccessRead(
  db: Database,
): EgressAccessReadStore {
  return {
    sessionAgent: (sessionId) => sessionAgentOf(db, sessionId),

    async requests({
      workspaceId,
      agentId,
      connection_id,
      key_level,
      requester_id,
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
      const rows = await db
        .select({
          row: egressRequests,
          sequence: turns.sequence,
          connectionName: apiConnections.name,
          cursorAt: sql<string>`${egressRequests.allowedAt}::text`,
        })
        .from(egressRequests)
        .leftJoin(turns, eq(turns.id, egressRequests.turnId))
        .leftJoin(
          apiConnections,
          and(
            eq(apiConnections.workspaceId, egressRequests.workspaceId),
            eq(apiConnections.id, egressRequests.connectionId),
          ),
        )
        .where(
          and(
            eq(egressRequests.workspaceId, workspaceId),
            agentId === undefined
              ? undefined
              : eq(egressRequests.agentId, agentId),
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
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        items: page.map(({ row, sequence, connectionName }) => ({
          id: row.id,
          agent_id: row.agentId,
          session_id: row.sessionId,
          turn_id: sequence === null ? null : String(sequence),
          requester_kind: row.requesterKind,
          requester_id: row.requesterId,
          connection_id: row.connectionId,
          connection_name: connectionName,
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
          path: row.path,
          path_truncated: row.pathTruncated,
          allowed_at: iso(row.allowedAt),
          ended_at: row.endedAt === null ? null : iso(row.endedAt),
          status: row.status,
          bytes_sent: row.bytesSent,
          bytes_received: row.bytesReceived,
          end_reason: row.endReason as EgressRequestLine["end_reason"],
        })),
        nextCursor:
          rows.length > limit && last
            ? encodeCreatedAtCursor({
                created_at: last.cursorAt,
                id: last.row.id,
              })
            : null,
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

    async summaries({ workspaceId, agentId, route, cursor: after, limit }) {
      if (
        agentId !== undefined &&
        !(await unarchivedAgents(db, workspaceId, [agentId])).has(agentId)
      ) {
        return null;
      }
      const cursor = after ? decodeEgressAccessSummaryCursor(after) : null;
      const lastAt = sql<Date>`max(${egressAccesses.lastAt})`.mapWith(
        egressAccesses.lastAt,
      );
      const total = (column: AnyPgColumn) =>
        sql<number>`sum(${column})`.mapWith(Number);
      // The line's least row id, so a page can end between two lines of the
      // same last_at.
      const key = sql<string>`min(${egressAccesses.id}::text)`;
      const rows = await db
        .select({
          agentId: egressAccesses.agentId,
          route: egressAccesses.route,
          routeRef: egressAccesses.routeRef,
          host: egressAccesses.host,
          port: egressAccesses.port,
          network: egressAccesses.network,
          firstAllowedAt:
            sql<Date>`min(${egressAccesses.firstAllowedAt})`.mapWith(
              egressAccesses.firstAllowedAt,
            ),
          lastAt,
          cursorAt: sql<string>`${lastAt}::text`,
          key,
          turns: count(egressAccesses.turnId),
          connections: total(egressAccesses.connections),
          bytesSent: total(egressAccesses.bytesSent),
          bytesReceived: total(egressAccesses.bytesReceived),
        })
        .from(egressAccesses)
        .where(
          and(
            eq(egressAccesses.workspaceId, workspaceId),
            agentId === undefined
              ? undefined
              : eq(egressAccesses.agentId, agentId),
            route ? eq(egressAccesses.route, route) : undefined,
          ),
        )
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
            ? sql`(${lastAt}, ${key}) < (${cursor.last_at}::timestamptz, ${cursor.key})`
            : undefined,
        )
        .orderBy(desc(lastAt), desc(key))
        .limit(limit + 1)
        .catch(rethrowCursorCastError);
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        items: page.map((row) => ({
          agent_id: row.agentId,
          route: row.route,
          route_ref: row.routeRef,
          host: row.host,
          port: row.port,
          network: row.network,
          first_allowed_at: iso(row.firstAllowedAt),
          last_at: iso(row.lastAt),
          turns: row.turns,
          connections: row.connections,
          bytes_sent: row.bytesSent,
          bytes_received: row.bytesReceived,
        })),
        nextCursor:
          rows.length > limit && last
            ? encodeEgressAccessSummaryCursor({
                last_at: last.cursorAt,
                key: last.key,
              })
            : null,
      };
    },
  };
}
