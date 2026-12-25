import type {
  ListAgentApiConnectionsResponse,
  ListApiConnectionsResponse,
} from "@werft-ai/contracts";
import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Database } from "../../queries.ts";
import {
  agents,
  apiConnectionFields,
  apiConnectionHosts,
  apiConnectionKeys,
  apiConnections,
  egressRequests,
  users,
} from "../../schema.ts";
import { envNameUnusable } from "./api-connections.ts";
import { reaches } from "./requests.ts";

// What the console lists of connections. No query here reads a key value.

/** The workspace's connections, and the agent's when one is named. */
async function summaries(
  db: Database,
  workspaceId: string,
  agentId: string | null,
) {
  const connections = await db
    .select()
    .from(apiConnections)
    .where(
      and(
        eq(apiConnections.workspaceId, workspaceId),
        or(
          isNull(apiConnections.agentId),
          agentId === null ? undefined : eq(apiConnections.agentId, agentId),
        ),
      ),
    )
    .orderBy(asc(apiConnections.name), asc(apiConnections.agentId));
  const ids = connections.map(({ id }) => id);
  const hosts = await db
    .select()
    .from(apiConnectionHosts)
    .where(inArray(apiConnectionHosts.connectionId, ids))
    .orderBy(asc(apiConnectionHosts.host), asc(apiConnectionHosts.port));
  const fields = await db
    .select()
    .from(apiConnectionFields)
    .where(inArray(apiConnectionFields.connectionId, ids))
    .orderBy(asc(apiConnectionFields.fieldNo));
  // A connection holds one level's key, so at most one row each.
  const keys = await db
    .select()
    .from(apiConnectionKeys)
    .where(inArray(apiConnectionKeys.connectionId, ids));
  const used = await db
    .select({
      connectionId: egressRequests.connectionId,
      on: sql<string>`to_char(max(${egressRequests.allowedAt}) AT TIME ZONE 'UTC', 'YYYY-MM-DD')`,
    })
    .from(egressRequests)
    .where(
      and(
        inArray(egressRequests.connectionId, ids),
        isNotNull(egressRequests.keySubject),
        agentId === null ? undefined : eq(egressRequests.agentId, agentId),
      ),
    )
    .groupBy(egressRequests.connectionId);
  const changed = connections.map((row) => {
    const own = row.agentId === null ? "workspace" : `agent:${row.agentId}`;
    const key = keys.find(
      (held) => held.connectionId === row.id && held.subject === own,
    );
    return {
      row,
      at: key?.setAt ?? row.createdAt,
      by: key ? key.setByUserId : row.createdByUserId,
    };
  });
  const people = await db
    .select({ id: users.id, name: users.displayName })
    .from(users)
    .where(
      inArray(
        users.id,
        changed.flatMap(({ by }) => by ?? []),
      ),
    );
  return changed.map(({ row, at, by }) => {
    return {
      agentId: row.agentId,
      summary: {
        id: row.id,
        name: row.name,
        hosts: hosts
          .filter((host) => host.connectionId === row.id)
          .map(({ host, port }) => ({ host, port })),
        fields: fields
          .filter((field) => field.connectionId === row.id)
          .map(({ fieldNo, envName, placement, paramName }) => ({
            field_no: fieldNo,
            env_name: envName,
            env_name_usable: !envNameUnusable(envName),
            placement,
            param_name: paramName,
          })),
        opens_hosts: row.opensHosts,
        updated_at: at.toISOString(),
        updated_by: by,
        updated_by_name: people.find(({ id }) => id === by)?.name ?? null,
        last_used_on:
          used.find(({ connectionId }) => connectionId === row.id)?.on ?? null,
      },
    };
  });
}

export async function listApiConnections(
  db: Database,
  workspaceId: string,
): Promise<ListApiConnectionsResponse> {
  const rows = await summaries(db, workspaceId, null);
  const ids = rows.map(({ summary }) => summary.id);
  const named = { agent_id: agents.id, name: agents.name };
  const live = and(
    eq(agents.workspaceId, workspaceId),
    isNull(agents.deletedAt),
  );
  const used = await db
    .selectDistinct({ connectionId: egressRequests.connectionId, ...named })
    .from(egressRequests)
    .innerJoin(agents, and(eq(agents.id, egressRequests.agentId), live))
    .where(
      and(
        inArray(egressRequests.connectionId, ids),
        isNotNull(egressRequests.keySubject),
        sql`${egressRequests.allowedAt} > now() - interval '7 days'`,
      ),
    )
    .orderBy(asc(agents.name), asc(agents.id));
  const theirs = alias(apiConnectionFields, "workspace_fields");
  const replaced = await db
    .selectDistinct({ connectionId: theirs.connectionId, ...named })
    .from(theirs)
    .innerJoin(
      apiConnectionFields,
      and(
        eq(apiConnectionFields.workspaceId, theirs.workspaceId),
        eq(apiConnectionFields.envName, theirs.envName),
      ),
    )
    .innerJoin(agents, and(eq(agents.id, apiConnectionFields.agentId), live))
    .where(inArray(theirs.connectionId, ids))
    .orderBy(asc(agents.name), asc(agents.id));
  const of = (listed: typeof used, id: string) =>
    listed
      .filter(({ connectionId }) => connectionId === id)
      .map(({ agent_id, name }) => ({ agent_id, name }));
  return {
    connections: rows.map(({ summary }) => ({
      ...summary,
      used_by: of(used, summary.id),
      replaced_by: of(replaced, summary.id),
    })),
  };
}

/**
 * The workspace's and the agent's connections, and which the agent's replace.
 * Null when the workspace has no such agent.
 */
export async function listAgentApiConnections(
  db: Database,
  { workspaceId, agentId }: { workspaceId: string; agentId: string },
): Promise<ListAgentApiConnectionsResponse | null> {
  const [agent] = await db
    .select({ id: agents.id })
    .from(agents)
    .where(
      and(
        eq(agents.id, agentId),
        eq(agents.workspaceId, workspaceId),
        isNull(agents.deletedAt),
      ),
    );
  if (!agent) return null;
  const rows = await summaries(db, workspaceId, agentId);
  const taken = new Set(
    rows.flatMap((row) =>
      row.agentId === null
        ? []
        : row.summary.fields.map(({ env_name }) => env_name),
    ),
  );
  const connections: ListAgentApiConnectionsResponse["connections"] = [];
  for (const { agentId: owner, summary } of rows) {
    const overridden =
      owner === null &&
      summary.fields.some(({ env_name }) => taken.has(env_name));
    const hosts = [];
    for (const address of summary.hosts) {
      hosts.push({
        ...address,
        open:
          !overridden &&
          (await reaches(db, { workspaceId, agentId, address }, summary)),
      });
    }
    connections.push({
      ...summary,
      hosts,
      level: owner === null ? "workspace" : "agent",
      overridden,
    });
  }
  return { connections };
}
