import type { EgressAccessReadStore } from "@werft-ai/platform";
import { and, asc, count, desc, eq, sql } from "drizzle-orm";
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
import { egressAccesses, turns } from "../schema.ts";
import { sessionAgentOf } from "./egress-denials.ts";

const iso = (value: Date) => value.toISOString();

export function createPostgresEgressAccessRead(
  db: Database,
): EgressAccessReadStore {
  return {
    sessionAgent: (sessionId) => sessionAgentOf(db, sessionId),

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
        })),
        nextCursor:
          rows.length > limit && last
            ? encodeCreatedAtCursor({ created_at: last.cursorAt, id: last.id })
            : null,
      };
    },

    async summaries({ workspaceId, agentId, route, cursor: after, limit }) {
      const workspace = workspaceId.toLowerCase();
      const agent = agentId?.toLowerCase();
      if (
        agent !== undefined &&
        !(await unarchivedAgents(db, workspace, [agent])).has(agent)
      ) {
        return null;
      }
      const cursor = after ? decodeEgressAccessSummaryCursor(after) : null;
      const lastAt = sql<Date>`max(${egressAccesses.lastAt})`.mapWith(
        egressAccesses.lastAt,
      );
      const total = (column: AnyPgColumn) =>
        sql<number>`sum(${column})`.mapWith(Number);
      // A line's identity as one text, so the page can end between two lines
      // of the same last_at.
      const key = sql<string>`jsonb_build_array(${egressAccesses.agentId}, ${egressAccesses.route}, ${egressAccesses.routeRef}, ${egressAccesses.host}, ${egressAccesses.port}, ${egressAccesses.network})::text`;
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
            eq(egressAccesses.workspaceId, workspace),
            agent === undefined ? undefined : eq(egressAccesses.agentId, agent),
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
