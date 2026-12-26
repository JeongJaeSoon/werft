import type {
  ListAgentApiConnectionsResponse,
  ListApiConnectionsResponse,
} from "@werft-ai/contracts";
import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { presentTeamSince } from "../../access-control/index.ts";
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
import {
  type CredentialRoutes,
  closesWithout,
  NO_CREDENTIAL_ROUTES,
  neverAttached,
  reaches,
  staysOpenTo,
} from "./requests.ts";

// What the console lists of connections. No query here reads a key value.

/** The workspace's connections, and the agent's when one is named. */
async function summaries(
  db: Database,
  workspaceId: string,
  agentId: string | null,
  presentTeamOnly = false,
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
        agentId !== null && presentTeamOnly
          ? sql`${egressRequests.allowedAt} >= ${presentTeamSince(sql`${agentId}::uuid`)}`
          : undefined,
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
      hasKey: key !== undefined,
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
  return changed.map(({ row, hasKey, at, by }) => {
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
        methods: row.methods,
        path_patterns: row.pathPatterns,
        follows_allowed: row.followsAllowed,
        has_key: hasKey,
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
  routes: CredentialRoutes = NO_CREDENTIAL_ROUTES,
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
    .selectDistinct({
      connectionId: theirs.connectionId,
      own: apiConnectionFields.connectionId,
      ...named,
    })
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
  const theirHosts = await db
    .select()
    .from(apiConnectionHosts)
    .where(
      inArray(
        apiConnectionHosts.connectionId,
        replaced.map(({ own }) => own),
      ),
    )
    .orderBy(asc(apiConnectionHosts.host), asc(apiConnectionHosts.port));
  const connections: ListApiConnectionsResponse["connections"] = [];
  for (const { summary } of rows) {
    const hosts = [];
    for (const address of summary.hosts) {
      const of = { workspaceId, agentId: null, address };
      const closes = await closesWithout(db, routes, of, summary.id);
      const stays = closes ? await staysOpenTo(db, routes, of, summary.id) : [];
      hosts.push({
        ...address,
        closes_on_delete: closes && stays?.length === 0,
        ...(stays?.length ? { stays_open_to: stays } : {}),
        ...((await neverAttached(db, routes, of)) ? { unused: true } : {}),
      });
    }
    // An agent may replace one connection with several of its own.
    const replacing = new Map<
      string,
      (typeof connections)[number]["replaced_by"][number]
    >();
    for (const { connectionId, own, agent_id, name } of replaced) {
      if (connectionId !== summary.id) continue;
      const agent = replacing.get(agent_id) ?? {
        agent_id,
        name,
        closes_on_delete: [],
      };
      replacing.set(agent_id, agent);
      for (const { connectionId: at, host, port } of theirHosts) {
        if (at !== own) continue;
        const of = { workspaceId, agentId: agent_id, address: { host, port } };
        if (
          (await reaches(db, routes, of, own)) &&
          !(await reaches(db, routes, { ...of, without: summary.id }, own))
        ) {
          agent.closes_on_delete.push({ host, port });
        }
      }
    }
    connections.push({
      ...summary,
      hosts,
      used_by: used
        .filter(({ connectionId }) => connectionId === summary.id)
        .map(({ agent_id, name }) => ({ agent_id, name })),
      replaced_by: [...replacing.values()],
    });
  }
  return { connections };
}

/**
 * The workspace's and the agent's connections, and which the agent's replace.
 * Null when the workspace has no such agent.
 * `presentTeamOnly` tells no use of before its managing team came to it.
 */
export async function listAgentApiConnections(
  db: Database,
  {
    workspaceId,
    agentId,
    presentTeamOnly,
  }: { workspaceId: string; agentId: string; presentTeamOnly?: boolean },
  routes: CredentialRoutes = NO_CREDENTIAL_ROUTES,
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
  const rows = await summaries(db, workspaceId, agentId, presentTeamOnly);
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
      const of = { workspaceId, agentId, address };
      hosts.push({
        ...address,
        open: await reaches(db, routes, of, summary.id),
        closes_on_delete: await closesWithout(db, routes, of, summary.id),
        ...((await neverAttached(db, routes, of)) ? { unused: true } : {}),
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
