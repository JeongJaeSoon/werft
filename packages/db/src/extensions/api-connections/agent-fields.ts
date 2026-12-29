import {
  and,
  asc,
  eq,
  exists,
  inArray,
  isNull,
  not,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { notOfAssistant } from "../../agents/index.ts";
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
 * owner registered it, on this connection or on a workspace one this
 * connection overrides. `openedBy` is then what each such connection opens,
 * this one's own included; empty when that is this one's own alone.
 */
export async function agentApiConnectionFields(
  db: Database,
  of: {
    workspaceId: string;
    agentId: string;
    address?: { host: string; port: number };
  },
) {
  const rows = await fieldsOf(db, {
    ...of,
    agentSubject: `agent:${of.agentId.toLowerCase()}`,
  });
  return rows.map(withOpeners);
}

/** Every address the connections' keys go to. */
export function apiConnectionAddresses(
  db: Database,
  connectionIds: readonly string[],
) {
  return db
    .select()
    .from(apiConnectionHosts)
    .where(inArray(apiConnectionHosts.connectionId, [...connectionIds]))
    .orderBy(asc(apiConnectionHosts.host), asc(apiConnectionHosts.port));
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
      // The agent whose own connection it is; null for a workspace's.
      ownerAgentId: found.agentId,
      opensHosts: found.opensHosts,
      openedBy: found.openedBy,
      methods: found.methods,
      pathPatterns: found.pathPatterns,
      followsAllowed: found.followsAllowed,
      placement: found.placement,
      paramName: found.paramName,
    })
    .from(
      sql`jsonb_to_recordset(${asked}::jsonb) AS asked(at int, agent_id uuid, host text, port int, without uuid)`,
    )
    .crossJoinLateral(found);
  const fields = rows.map(withOpeners);
  const answers = questions.map((): typeof fields => []);
  for (const field of fields) answers[field.at]?.push(field);
  return answers;
}

type Requests = { methods: string[] | null; pathPatterns: string[] };

/** Tells what opens the address from the connection's own row and those it overrides. */
function withOpeners<
  Row extends Requests & { opensHosts: boolean; openedBy: Requests[] | null },
>({ opensHosts, openedBy, ...field }: Row) {
  const { methods, pathPatterns } = field;
  return {
    ...field,
    opensAddress: opensHosts || openedBy !== null,
    openedBy:
      openedBy === null
        ? []
        : [...(opensHosts ? [{ methods, pathPatterns }] : []), ...openedBy],
  };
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
  // The workspace connections this one overrides that open the same address,
  // with the requests each opens; null when there is none.
  const opener = alias(apiConnections, "opener");
  const openedBy =
    of.address === undefined
      ? sql<Requests[] | null>`NULL`
      : sql<Requests[] | null>`(${db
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
  return db
    .select({
      connectionId: apiConnectionFields.connectionId,
      connectionName: apiConnections.name,
      agentId: apiConnections.agentId,
      opensHosts: apiConnections.opensHosts,
      openedBy: openedBy.as("opened_by"),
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
        // The assistant works with its person's accounts, never a company key.
        notOfAssistant(sql`${of.agentId}::uuid`),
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
