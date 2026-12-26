import {
  and,
  asc,
  eq,
  exists,
  isNull,
  ne,
  not,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Database } from "../../queries.ts";
import {
  apiConnectionFields,
  apiConnectionHosts,
  apiConnectionKeys,
  apiConnections,
} from "../../schema.ts";

/**
 * The fields of every connection the agent uses: its own, and the workspace's
 * that none of its own overrides by a variable name. An overridden one is as
 * if it did not exist, whether or not the agent's can be used. Each holds its
 * level's key. With an address, only the connections whose keys go there.
 *
 * `opensAddress` says the address needs no allow of its own: a workspace
 * admin registered it, on this connection or on a workspace one this
 * connection overrides. `openedBy` is then what each such connection opens,
 * this one's own included; empty when that is this one's own alone. `without`
 * answers as if that connection were deleted.
 */
export async function agentApiConnectionFields(
  db: Database,
  of: {
    workspaceId: string;
    agentId: string;
    address?: { host: string; port: number };
    without?: string | undefined;
  },
) {
  const one = { one: sql`1` };
  const kept = (connectionId: SQL) =>
    of.without === undefined ? undefined : ne(connectionId, of.without);
  const theirs = alias(apiConnectionFields, "workspace_fields");
  const mine = alias(apiConnectionFields, "agent_fields");
  const agentSubject = `agent:${of.agentId.toLowerCase()}`;
  const goesTo = (connectionId: SQL) =>
    of.address === undefined
      ? undefined
      : exists(
          db
            .select(one)
            .from(apiConnectionHosts)
            .where(
              and(
                eq(apiConnectionHosts.connectionId, connectionId),
                eq(apiConnectionHosts.host, of.address.host),
                eq(apiConnectionHosts.port, of.address.port),
              ),
            ),
        );
  const holdsKey = (connectionId: SQL, subject: string) =>
    exists(
      db
        .select(one)
        .from(apiConnectionKeys)
        .where(
          and(
            eq(apiConnectionKeys.connectionId, connectionId),
            eq(apiConnectionKeys.subject, subject),
          ),
        ),
    );
  // The workspace connection shares a variable name with one of the agent's.
  const overridden = exists(
    db
      .select(one)
      .from(theirs)
      .innerJoin(
        mine,
        and(
          eq(mine.workspaceId, theirs.workspaceId),
          eq(mine.envName, theirs.envName),
          eq(mine.agentId, of.agentId),
        ),
      )
      .where(
        and(
          eq(theirs.connectionId, apiConnections.id),
          kept(sql`${mine.connectionId}`),
        ),
      ),
  );
  // The workspace connections this one overrides that open the same address,
  // with the requests each opens; null when there is none.
  const opener = alias(apiConnections, "opener");
  const openedBy =
    of.address === undefined
      ? sql<null>`NULL`
      : sql<{ methods: string[] | null; pathPatterns: string[] }[] | null>`(${db
          .select({
            rules: sql`json_agg(DISTINCT jsonb_build_object('methods', ${opener.methods}, 'pathPatterns', ${opener.pathPatterns}))`,
          })
          .from(mine)
          .innerJoin(
            theirs,
            and(
              eq(theirs.workspaceId, mine.workspaceId),
              eq(theirs.envName, mine.envName),
              isNull(theirs.agentId),
            ),
          )
          .innerJoin(opener, eq(opener.id, theirs.connectionId))
          .where(
            and(
              eq(mine.connectionId, apiConnections.id),
              kept(sql`${theirs.connectionId}`),
              goesTo(sql`${theirs.connectionId}`),
              holdsKey(sql`${theirs.connectionId}`, "workspace"),
            ),
          )})`;
  const id = sql`${apiConnections.id}`;
  const rows = await db
    .select({
      connectionId: apiConnectionFields.connectionId,
      connectionName: apiConnections.name,
      agentId: apiConnections.agentId,
      opensHosts: apiConnections.opensHosts,
      openedBy,
      methods: apiConnections.methods,
      pathPatterns: apiConnections.pathPatterns,
      followsAllowed: apiConnections.followsAllowed,
      fieldNo: apiConnectionFields.fieldNo,
      envName: apiConnectionFields.envName,
      placement: apiConnectionFields.placement,
      paramName: apiConnectionFields.paramName,
      fakePrefix: apiConnectionFields.fakePrefix,
      fakeLength: apiConnectionFields.fakeLength,
    })
    .from(apiConnections)
    .innerJoin(
      apiConnectionFields,
      eq(apiConnectionFields.connectionId, apiConnections.id),
    )
    .where(
      and(
        eq(apiConnections.workspaceId, of.workspaceId),
        kept(id),
        or(
          and(
            isNull(apiConnections.agentId),
            not(overridden),
            holdsKey(id, "workspace"),
          ),
          and(
            eq(apiConnections.agentId, of.agentId),
            holdsKey(id, agentSubject),
          ),
        ),
        goesTo(id),
      ),
    )
    .orderBy(
      asc(apiConnectionFields.envName),
      asc(apiConnectionFields.connectionId),
    );
  return rows.map(({ opensHosts, openedBy, ...field }) => ({
    ...field,
    opensAddress: opensHosts || openedBy !== null,
    openedBy:
      openedBy === null
        ? []
        : [
            ...(opensHosts
              ? [{ methods: field.methods, pathPatterns: field.pathPatterns }]
              : []),
            ...openedBy,
          ],
  }));
}
