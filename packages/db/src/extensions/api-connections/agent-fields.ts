import {
  and,
  asc,
  eq,
  exists,
  isNull,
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
 * connection overrides.
 */
export function agentApiConnectionFields(
  db: Database,
  of: {
    workspaceId: string;
    agentId: string;
    address?: { host: string; port: number };
  },
) {
  return fieldsOf(db, {
    ...of,
    agentSubject: `agent:${of.agentId.toLowerCase()}`,
  });
}

export type FieldQuestion = {
  agentId: string;
  address: { host: string; port: number };
  /** Answers as if this connection were deleted. */
  without?: string | undefined;
};

/**
 * `agentApiConnectionFields` for many agents and addresses of one workspace in
 * one query; the answers stand in the questions' order.
 */
export async function agentApiConnectionFieldsOfEach(
  db: Database,
  workspaceId: string,
  questions: readonly FieldQuestion[],
) {
  const asked = JSON.stringify(
    questions.map(({ agentId, address, without = null }, at) => ({
      at,
      agent_id: agentId,
      ...address,
      without,
    })),
  );
  const found = fieldsOf(db, {
    workspaceId,
    agentId: sql`asked.agent_id`,
    agentSubject: sql`'agent:' || asked.agent_id::text`,
    address: { host: sql`asked.host`, port: sql`asked.port` },
    without: sql`asked.without`,
  }).as("found");
  const rows = await db
    .select({
      at: sql<number>`asked.at`,
      connectionId: found.connectionId,
      opensAddress: found.opensAddress,
      placement: found.placement,
      paramName: found.paramName,
    })
    .from(
      sql`jsonb_to_recordset(${asked}::jsonb) AS asked(at int, agent_id uuid, host text, port int, without uuid)`,
    )
    .crossJoinLateral(found);
  const answers = questions.map((): typeof rows => []);
  for (const row of rows) answers[row.at]?.push(row);
  return answers;
}

function fieldsOf(
  db: Database,
  of: {
    workspaceId: string;
    agentId: string | SQL;
    /** Whom the agent's own keys are kept for. */
    agentSubject: string | SQL;
    address?: { host: string | SQL; port: number | SQL };
    /** Null, which only a column can be, leaves every connection in. */
    without?: SQL;
  },
) {
  const one = { one: sql`1` };
  const kept = (connectionId: SQL) =>
    of.without && sql`${connectionId} IS DISTINCT FROM ${of.without}`;
  const theirs = alias(apiConnectionFields, "workspace_fields");
  const mine = alias(apiConnectionFields, "agent_fields");
  const { agentSubject } = of;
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
  const holdsKey = (connectionId: SQL, subject: string | SQL) =>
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
  // This connection overrides a workspace one that opens the same address.
  const overridesAnOpenOne =
    of.address === undefined
      ? undefined
      : exists(
          db
            .select(one)
            .from(mine)
            .innerJoin(
              theirs,
              and(
                eq(theirs.workspaceId, mine.workspaceId),
                eq(theirs.envName, mine.envName),
                isNull(theirs.agentId),
              ),
            )
            .where(
              and(
                eq(mine.connectionId, apiConnections.id),
                kept(sql`${theirs.connectionId}`),
                goesTo(sql`${theirs.connectionId}`),
                holdsKey(sql`${theirs.connectionId}`, "workspace"),
              ),
            ),
        );
  const id = sql`${apiConnections.id}`;
  return db
    .select({
      connectionId: apiConnectionFields.connectionId,
      connectionName: apiConnections.name,
      agentId: apiConnections.agentId,
      opensAddress:
        sql<boolean>`${or(eq(apiConnections.opensHosts, true), overridesAnOpenOne)}`.as(
          "opens_address",
        ),
      methods: apiConnections.methods,
      pathPatterns: apiConnections.pathPatterns,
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
}
