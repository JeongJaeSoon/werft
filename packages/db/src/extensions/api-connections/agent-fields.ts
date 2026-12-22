import { and, asc, eq, exists, inArray, sql } from "drizzle-orm";
import type { Database } from "../../queries.ts";
import {
  agentApiConnections,
  apiConnectionFields,
  apiConnectionHosts,
  apiConnectionKeys,
  apiConnections,
} from "../../schema.ts";

/**
 * The fields of every connection turned on for the agent that holds a key the
 * agent can use: its own or the workspace's. With an address, only the
 * connections whose keys go there.
 */
export function agentApiConnectionFields(
  db: Database,
  of: {
    workspaceId: string;
    agentId: string;
    address?: { host: string; port: number };
  },
) {
  return db
    .select({
      connectionId: apiConnectionFields.connectionId,
      connectionName: apiConnections.name,
      subjectKinds: apiConnections.subjectKinds,
      methods: apiConnections.methods,
      pathPatterns: apiConnections.pathPatterns,
      fieldNo: apiConnectionFields.fieldNo,
      envName: apiConnectionFields.envName,
      placement: apiConnectionFields.placement,
      paramName: apiConnectionFields.paramName,
      fakePrefix: apiConnectionFields.fakePrefix,
      fakeLength: apiConnectionFields.fakeLength,
    })
    .from(agentApiConnections)
    .innerJoin(
      apiConnections,
      eq(apiConnections.id, agentApiConnections.connectionId),
    )
    .innerJoin(
      apiConnectionFields,
      eq(apiConnectionFields.connectionId, apiConnections.id),
    )
    .where(
      and(
        eq(agentApiConnections.workspaceId, of.workspaceId),
        eq(agentApiConnections.agentId, of.agentId),
        of.address === undefined
          ? undefined
          : exists(
              db
                .select({ one: sql`1` })
                .from(apiConnectionHosts)
                .where(
                  and(
                    eq(apiConnectionHosts.connectionId, apiConnections.id),
                    eq(apiConnectionHosts.host, of.address.host),
                    eq(apiConnectionHosts.port, of.address.port),
                  ),
                ),
            ),
        exists(
          db
            .select({ one: sql`1` })
            .from(apiConnectionKeys)
            .where(
              and(
                eq(apiConnectionKeys.connectionId, apiConnections.id),
                inArray(apiConnectionKeys.subject, [
                  "workspace",
                  `agent:${of.agentId.toLowerCase()}`,
                ]),
              ),
            ),
        ),
      ),
    )
    .orderBy(
      asc(apiConnectionFields.envName),
      asc(apiConnectionFields.connectionId),
    );
}
