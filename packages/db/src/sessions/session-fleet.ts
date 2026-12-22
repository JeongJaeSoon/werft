import {
  ADMISSION_STATE_VALUES,
  type CountSessionsQuery,
  FLEET_COST_DAYS,
  SESSION_STATUS_VALUES,
} from "@werft-ai/contracts";
import {
  type AgentFleetRead,
  IN_FLIGHT_STATUSES,
  type SessionFleetReader,
  type SessionViewer,
} from "@werft-ai/platform";
import { and, desc, eq, inArray, not, or, sql } from "drizzle-orm";
import {
  agentNamedInSession,
  sessionRelationIs,
  sessionVisibleTo,
} from "../access-control/index.ts";
import { agentIdOfRelease } from "../agents/index.ts";
import { containsPattern } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import { agentReleases, agents, sessions } from "../schema.ts";
import { sessionCleanedUp } from "./cleanup-hidden.ts";
import { answerableRefs, openPlaces } from "./pending-requests.ts";
import { publicStatusOfSessionIs } from "./pending-status.ts";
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
  const statuses = query.status?.split(",");
  const admissionStates = query.admission_state?.split(",");
  return and(
    eq(sessions.ownerId, ownerId),
    sessionVisibleTo(db, viewer),
    statuses === undefined
      ? undefined
      : or(
          ...SESSION_STATUS_VALUES.filter((status) =>
            statuses.includes(status),
          ).map((status) => publicStatusOfSessionIs(db, status)),
        ),
    admissionStates === undefined
      ? undefined
      : inArray(
          sessions.admissionState,
          ADMISSION_STATE_VALUES.filter((state) =>
            admissionStates.includes(state),
          ),
        ),
    hideCleanedUp ? not(sessionCleanedUp(sessions.id)) : undefined,
    query.agent_id === undefined
      ? undefined
      : inArray(
          sessions.agentReleaseId,
          db
            .select({ id: agentReleases.id })
            .from(agentReleases)
            .innerJoin(agents, eq(agents.id, agentReleases.agentId))
            .where(
              and(
                eq(agentReleases.agentId, query.agent_id),
                // An agent the viewer may not use, or is outside, filters
                // like one that is not there, save one the holding team
                // holds, named on its sessions.
                agentNamedInSession(
                  db,
                  agents.workspaceId,
                  {
                    userId: viewer.userId,
                    keyAgentId: viewer.keyAgentId ?? null,
                  },
                  agents.id,
                ),
              ),
            ),
        ),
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
 * is always the list read to its end with the same filters.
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

    async agentFleet(ownerId, agentIds, viewer) {
      if (agentIds.length === 0) return new Map();
      const agent = agentOfSession();
      const ofAgents = inArray(agent, [...agentIds]);
      const seen = and(
        sessionFilter(db, sources, ownerId, {}, viewer),
        ofAgents,
      );
      const [totals, costs, tasks] = await Promise.all([
        db
          .select({ agentId: agent, count: sql<number>`count(*)::int` })
          .from(sessions)
          .where(seen)
          .groupBy(sql`1`),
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
              sessionCount:
                totals.find((row) => row.agentId === id)?.count ?? 0,
            },
          ];
        }),
      );
    },
  };
}
