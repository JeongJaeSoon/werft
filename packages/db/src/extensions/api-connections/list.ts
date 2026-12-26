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
  judgeAddresses,
  losesRequests,
  NO_CREDENTIAL_ROUTES,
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
  const judge = await judgeAddresses(db, routes, {
    workspaceId,
    addresses: [...rows.flatMap(({ summary }) => summary.hosts), ...theirHosts],
  });
  type Connection = ListApiConnectionsResponse["connections"][number];

  async function hostOf(
    id: string,
    address: { host: string; port: number },
  ): Promise<Connection["hosts"][number]> {
    const closes = await judge.closesWithout({ agentId: null, address }, id);
    const stays = closes ? await judge.staysOpenTo(address, id) : [];
    const never = judge.neverAttachedFor(address);
    return {
      ...address,
      closes_on_delete: closes && stays.length === 0,
      ...(stays === "all"
        ? { closes_to_new_agents: true }
        : stays.length > 0 && { stays_open_to: stays }),
      ...(never === "all"
        ? { unused: true }
        : never.length > 0 && { unused_for: never }),
    };
  }

  /** The agent's own connections' addresses where this one alone opens requests. */
  async function shutWithout(id: string, agentId: string, own: Set<string>) {
    const theirs = theirHosts.filter((host) => own.has(host.connectionId));
    const shut = await Promise.all(
      theirs.map(async ({ connectionId, host, port }) => {
        const place = { agentId, address: { host, port } };
        const [now, after] = await Promise.all([
          judge.carries(place, connectionId),
          judge.carries(place, connectionId, id),
        ]);
        return losesRequests(now, after);
      }),
    );
    return theirs
      .filter((_, at) => shut[at])
      .map(({ host, port }) => ({ host, port }));
  }

  const connections = await Promise.all(
    rows.map(async ({ summary }): Promise<Connection> => {
      // An agent may replace one connection with several of its own.
      const replacing = new Map<string, { name: string; own: Set<string> }>();
      for (const { connectionId, own, agent_id, name } of replaced) {
        if (connectionId !== summary.id) continue;
        const agent = replacing.get(agent_id) ?? { name, own: new Set() };
        agent.own.add(own);
        replacing.set(agent_id, agent);
      }
      const [hosts, replaced_by] = await Promise.all([
        Promise.all(
          summary.hosts.map((address) => hostOf(summary.id, address)),
        ),
        Promise.all(
          [...replacing].map(async ([agent_id, { name, own }]) => ({
            agent_id,
            name,
            closes_on_delete: await shutWithout(summary.id, agent_id, own),
          })),
        ),
      ]);
      return {
        ...summary,
        hosts,
        used_by: used
          .filter(({ connectionId }) => connectionId === summary.id)
          .map(({ agent_id, name }) => ({ agent_id, name })),
        replaced_by,
      };
    }),
  );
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
  const judge = await judgeAddresses(db, routes, {
    workspaceId,
    agentId: agent.id,
    addresses: rows.flatMap(({ summary }) => summary.hosts),
  });
  const connections = await Promise.all(
    rows.map(async ({ agentId: owner, summary }) => ({
      ...summary,
      hosts: await Promise.all(
        summary.hosts.map(async (address) => {
          const place = { agentId: agent.id, address };
          const [carried, closes_on_delete] = await Promise.all([
            judge.carries(place, summary.id),
            judge.closesWithout(place, summary.id),
          ]);
          return {
            ...address,
            open: carried.size > 0,
            closes_on_delete,
            ...(judge.neverAttached(place) && { unused: true }),
          };
        }),
      ),
      level: owner === null ? ("workspace" as const) : ("agent" as const),
      overridden:
        owner === null &&
        summary.fields.some(({ env_name }) => taken.has(env_name)),
    })),
  );
  return { connections };
}
