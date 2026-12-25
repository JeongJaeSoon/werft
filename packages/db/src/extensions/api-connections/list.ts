import type {
  ListAgentApiConnectionsResponse,
  ListApiConnectionsResponse,
} from "@werft-ai/contracts";
import { and, asc, eq, inArray, isNotNull, isNull, max, or } from "drizzle-orm";
import type { Database } from "../../queries.ts";
import {
  agents,
  apiConnectionFields,
  apiConnectionHosts,
  apiConnectionKeys,
  apiConnections,
  egressRequests,
} from "../../schema.ts";
import { findForEntryRules } from "../../sessions/egress-forward.ts";
import { agentApiConnectionFields } from "./agent-fields.ts";
import { envNameUnusable } from "./api-connections.ts";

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
  return connections.map((row) => {
    const own = row.agentId === null ? "workspace" : `agent:${row.agentId}`;
    const key = keys.find(
      (held) => held.connectionId === row.id && held.subject === own,
    );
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
        updated_at: (key?.setAt ?? row.createdAt).toISOString(),
        updated_by: key ? key.setByUserId : row.createdByUserId,
      },
    };
  });
}

export async function listApiConnections(
  db: Database,
  workspaceId: string,
): Promise<ListApiConnectionsResponse> {
  const rows = await summaries(db, workspaceId, null);
  const used = await db
    .select({
      connectionId: egressRequests.connectionId,
      at: max(egressRequests.allowedAt),
    })
    .from(egressRequests)
    .where(
      and(
        inArray(
          egressRequests.connectionId,
          rows.map(({ summary }) => summary.id),
        ),
        isNotNull(egressRequests.keySubject),
      ),
    )
    .groupBy(egressRequests.connectionId);
  const lastUsed = new Map(used.map((row) => [row.connectionId, row.at]));
  return {
    connections: rows.map(({ summary }) => ({
      ...summary,
      last_used_at: lastUsed.get(summary.id)?.toISOString() ?? null,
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

/**
 * Whether the connection's key would be let out to the address for this
 * agent, by the two reads the egress proxy's question makes.
 */
async function reaches(
  db: Database,
  of: {
    workspaceId: string;
    agentId: string;
    address: { host: string; port: number };
  },
  connection: { id: string; opens_hosts: boolean },
): Promise<boolean> {
  const fields = await agentApiConnectionFields(db, of);
  const opens =
    fields.find((field) => field.connectionId === connection.id)
      ?.opensAddress ?? connection.opens_hosts;
  const apart = await findForEntryRules(db, {
    workspaceId: of.workspaceId,
    agentId: of.agentId,
    ...of.address,
    apiConnections: false,
    publicWebRead: false,
  });
  if (apart.outcome === "listed") return true;
  return opens && !(apart.outcome === "unlisted" && apart.blocked);
}
