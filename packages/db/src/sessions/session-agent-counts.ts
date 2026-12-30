import type {
  CountSessionsQuery,
  CountSessionsResponse,
} from "@werft-ai/contracts";
import type { SessionViewer } from "@werft-ai/platform";
import { and, type SQL, sql } from "drizzle-orm";
import {
  agentsNamedInSessions,
  seenGivers,
  sessionVisibilityBranches,
} from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { agentReleases, agents, sessions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { publicStatusOfSessionIs } from "./pending-status.ts";
import { sessionFilter, stateCounts, statusCounts } from "./session-fleet.ts";
import type { SessionSourceParticipation } from "./source-participation.ts";

type AgentCounts = NonNullable<CountSessionsResponse["agents"]>;

const STATUSES = ["running", "needs_input", "idle"] as const;

/**
 * The counts of the sessions `viewer` may see and, asked `by=agent`, the same
 * sessions by agent, or `by=state`, by state, both read from one snapshot so
 * that the rows add up to the counts. A count reads up to every session there
 * is, so the viewer's agents are looked up once for all of them.
 */
export function countVisibleSessions(
  db: Database,
  sources: Pick<SessionSourceParticipation, "titleDeletedAt">,
  ownerId: string,
  query: CountSessionsQuery,
  viewer: SessionViewer,
): Promise<Pick<CountSessionsResponse, "counts" | "states" | "agents">> {
  const listed = sessionFilter(
    db,
    sources,
    ownerId,
    query,
    viewer,
    "givers_first",
  );
  const givers = seenGivers(db, ownerId, viewer);
  const counted = (on: Database) => ({
    listed,
    branches: sessionVisibilityBranches(on, viewer, true),
    first: givers,
  });
  if (query.by === undefined)
    return statusCounts(db, counted(db)).then((counts) => ({ counts }));
  return db.transaction(
    async (tx) => {
      // As statusCounts: compiling the plan would cost more than running it.
      await tx.execute(sql`SET LOCAL jit = off`);
      const counts = await statusCounts(tx, counted(tx));
      return query.by === "state"
        ? { counts, states: await stateCounts(tx, counted(tx)) }
        : { counts, agents: await agentCounts(tx, givers, listed, viewer) };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

/**
 * An agent the viewer is not told of on its sessions stands, with every other
 * such agent, in one row that names none of them.
 */
async function agentCounts(
  db: Database,
  givers: SQL,
  listed: SQL | undefined,
  viewer: SessionViewer,
): Promise<AgentCounts> {
  const inStatus = STATUSES.map(
    (status) => sql`SELECT ${sessions.agentReleaseId} AS release_id,
        ${status}::text AS status, count(*)::int AS counted
      FROM ${sessions}
      WHERE ${and(listed, publicStatusOfSessionIs(db, status))}
      GROUP BY ${sessions.agentReleaseId}`,
  );
  const sum = (status: (typeof STATUSES)[number]) =>
    sql`coalesce(sum(c.counted) FILTER (WHERE c.status = ${status}), 0)::int`;
  const rows = rowsOf<{
    id: string | null;
    name: string | null;
    running: number;
    needs_input: number;
    idle: number;
  }>(
    await db.execute(sql`${givers}
      SELECT a.id, a.name, ${sum("running")} AS running,
        ${sum("needs_input")} AS needs_input, ${sum("idle")} AS idle
      FROM (${sql.join(inStatus, sql` UNION ALL `)}) c
      LEFT JOIN ${agentReleases} r ON r.id = c.release_id
      LEFT JOIN ${agents} a ON a.id = r.agent_id
      GROUP BY a.id, a.name`),
  );
  const ids = rows.flatMap((row) => (row.id === null ? [] : [row.id]));
  const named =
    ids.length === 0
      ? new Set<string>()
      : await agentsNamedInSessions(db, viewer, ids);
  const hidden = { running: 0, needs_input: 0, idle: 0 };
  let hides = false;
  const shown: AgentCounts = [];
  for (const { id, name, ...counts } of rows) {
    if (id !== null && !named.has(id)) {
      hides = true;
      for (const status of STATUSES) hidden[status] += counts[status];
      continue;
    }
    shown.push({
      agent: id === null ? null : { id, name: String(name) },
      agent_hidden: false,
      sessions: counts,
    });
  }
  const busy = ({ sessions: { running, needs_input } }: AgentCounts[number]) =>
    running + needs_input;
  shown.sort(
    (a, b) =>
      Number(a.agent === null) - Number(b.agent === null) ||
      busy(b) - busy(a) ||
      b.sessions.idle - a.sessions.idle ||
      (a.agent?.name ?? "").localeCompare(b.agent?.name ?? ""),
  );
  return hides
    ? [...shown, { agent: null, agent_hidden: true, sessions: hidden }]
    : shown;
}
