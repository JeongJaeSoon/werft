import {
  type CountSessionsQuery,
  type CountSessionsResponse,
  FLEET_COST_DAYS,
  type SessionStatus,
} from "@werft-ai/contracts";
import {
  type AgentFleetRead,
  IN_FLIGHT_STATUSES,
  type SessionFleetReader,
  type SessionViewer,
} from "@werft-ai/platform";
import { and, desc, eq, inArray, not, or, type SQL, sql } from "drizzle-orm";
import {
  sessionRelationIs,
  sessionVisibleTo,
} from "../access-control/session-shares.ts";
import { agentIdOfRelease } from "../agents/index.ts";
import { containsPattern } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { sessionCleanedUp } from "./cleanup-hidden.ts";
import { answerableRefs, openPlaces } from "./pending-requests.ts";
import {
  LAST_TURN_CUT_OFF,
  publicStatusOfSessionIs,
} from "./pending-status.ts";
import type { SessionSourceParticipation } from "./source-participation.ts";

type FleetSources = Pick<
  SessionSourceParticipation,
  "directSourceDeletedAt" | "titleDeletedAt" | "servedTitle"
>;

const ID_PREFIX = /^[0-9a-f-]+$/;

function filterSessions(
  db: Database,
  sources: Pick<FleetSources, "titleDeletedAt">,
  ownerId: string,
  query: CountSessionsQuery,
  viewer: SessionViewer,
  hideCleanedUp: boolean,
) {
  const q = query.q?.toLowerCase();
  return and(
    eq(sessions.ownerId, ownerId),
    sessionVisibleTo(db, viewer),
    hideCleanedUp ? not(sessionCleanedUp(sessions.id)) : undefined,
    query.relation === undefined || query.relation === "all"
      ? undefined
      : sessionRelationIs(db, viewer, query.relation),
    q === undefined
      ? undefined
      : or(
          // A title withheld for its deleted message finds nothing.
          sql`(${sessions.title} ILIKE ${containsPattern(q)} AND ${sources.titleDeletedAt("sessions")} IS NULL)`,
          ID_PREFIX.test(q)
            ? sql`${sessions.id}::text LIKE ${`${q}%`}`
            : undefined,
        ),
  );
}

/**
 * What GET /v1/sessions, its counts and the fleet's lists all read, so a count
 * is always the list read to its end with the same filters; agent_id is the
 * list's alone.
 */
export function sessionFilter(
  db: Database,
  sources: Pick<FleetSources, "titleDeletedAt">,
  ownerId: string,
  query: CountSessionsQuery,
  viewer: SessionViewer,
) {
  return filterSessions(db, sources, ownerId, query, viewer, true);
}

/**
 * The sessions the viewer may see, cleaned up or not: what money spent is
 * summed over, since a cleanup hides a session and does not unspend its cost.
 */
function sessionScope(
  db: Database,
  sources: Pick<FleetSources, "titleDeletedAt">,
  ownerId: string,
  query: CountSessionsQuery,
  viewer: SessionViewer,
) {
  return filterSessions(db, sources, ownerId, query, viewer, false);
}

/**
 * GET /v1/sessions/counts' figures over the sessions `where` keeps, every
 * one counted. One pass: each status read apart walked the rows, and the
 * visibility test on each, once per status.
 */
export async function statusCounts(
  db: Database,
  where: SQL | undefined,
): Promise<CountSessionsResponse["counts"]> {
  const of = (status: SQL | undefined) =>
    sql`count(*) FILTER (WHERE ${status})::int`;
  const is = (status: SessionStatus) => publicStatusOfSessionIs(db, status);
  // The per-row visibility and input subqueries push the plan's cost past
  // jit_above_cost: over 50,000 sessions compiling took 296 of 331 ms and
  // the count itself 35 (P-LIST-SCALE), so JIT is off for this read.
  const [row] = await db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL jit = off`);
    return rowsOf<CountSessionsResponse["counts"]>(
      await tx.execute(sql`SELECT
        ${of(is("queued"))} AS queued,
        ${of(is("running"))} AS running,
        ${of(is("needs_input"))} AS needs_input,
        ${of(is("idle"))} AS idle,
        ${of(and(is("idle"), LAST_TURN_CUT_OFF))} AS cut_off,
        ${of(is("failed"))} AS failed,
        ${of(is("stopped"))} AS stopped
        FROM ${sessions} WHERE ${where ?? sql`true`}`),
    );
  });
  if (row === undefined) throw new Error("The session counts read no row");
  return row;
}

// From 00:00 UTC FLEET_COST_DAYS back, as the console's usage overview reads.
const IN_COST_WINDOW = sql`${sessions.createdAt} >= date_trunc('day', now(), 'UTC') - make_interval(days => ${FLEET_COST_DAYS}::int)`;
const COST_SUM = sql<string>`coalesce(sum(${sessions.costUsd}), 0)::text`;
// Built on call: agents/index.ts is still loading when a cycle reaches here.
const agentOfSession = () => agentIdOfRelease(sessions.agentReleaseId);
const ofAgentsIf = (agentIds: readonly string[] | undefined) =>
  agentIds === undefined ? undefined : inArray(agentOfSession(), [...agentIds]);

export function createPostgresSessionFleet(
  db: Database,
  sources: FleetSources,
): SessionFleetReader {
  return {
    async openRequests(ownerId, query, viewer, limit, agentIds) {
      if (agentIds?.length === 0) return [];
      return answerableRefs(
        db,
        sources,
        and(
          sessionFilter(db, sources, ownerId, query, viewer),
          ofAgentsIf(agentIds),
        ),
        limit,
      );
    },

    async openPlaces(ownerId, query, viewer, agentIds) {
      if (agentIds?.length === 0) return [];
      const open = await openPlaces(
        db,
        sources,
        ownerId,
        and(
          sessionFilter(db, sources, ownerId, query, viewer),
          ofAgentsIf(agentIds),
        ),
      );
      return open.map((ref) => ({ ...ref, agentId: ref.place.agentId }));
    },

    async costOf(ownerId, query, viewer) {
      const [row] = await db
        .select({ cost: COST_SUM })
        .from(sessions)
        .where(
          and(
            sessionScope(db, sources, ownerId, query, viewer),
            IN_COST_WINDOW,
          ),
        );
      return row?.cost ?? "0";
    },

    outOfViewCounts(ownerId, relation, viewer) {
      // IS NOT TRUE: a visibility test on a session no person started
      // compares NULL, and that session is out of view too.
      return statusCounts(
        db,
        and(
          eq(sessions.ownerId, ownerId),
          sql`(${sessionVisibleTo(db, viewer)}) IS NOT TRUE`,
          not(sessionCleanedUp(sessions.id)),
          relation === "all"
            ? undefined
            : sessionRelationIs(db, viewer, relation),
        ),
      );
    },

    async agentFleet(ownerId, agentIds, viewer) {
      if (agentIds.length === 0) return new Map();
      const agent = agentOfSession();
      const ofAgents = inArray(agent, [...agentIds]);
      const seen = and(
        sessionFilter(db, sources, ownerId, {}, viewer),
        ofAgents,
      );
      const [costs, tasks] = await Promise.all([
        db
          .select({ agentId: agent, cost: COST_SUM })
          .from(sessions)
          .where(
            and(
              sessionScope(db, sources, ownerId, {}, viewer),
              ofAgents,
              IN_COST_WINDOW,
            ),
          )
          .groupBy(sql`1`),
        db
          .selectDistinctOn([agent], {
            agentId: agent,
            id: sessions.id,
            title: sql<string | null>`${sources.servedTitle("sessions")}`,
          })
          .from(sessions)
          .where(and(seen, inArray(sessions.status, IN_FLIGHT_STATUSES)))
          .orderBy(agent, desc(sessions.createdAt), desc(sessions.id)),
      ]);
      return new Map(
        agentIds.map((id): [string, AgentFleetRead] => {
          const task = tasks.find((row) => row.agentId === id);
          return [
            id,
            {
              costUsd: costs.find((row) => row.agentId === id)?.cost ?? "0",
              currentTask: task
                ? { session_id: task.id, title: task.title }
                : null,
            },
          ];
        }),
      );
    },
  };
}
