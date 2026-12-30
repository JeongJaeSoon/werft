import {
  ADMISSION_STATE_VALUES,
  type CountSessionsQuery,
  type CountSessionsResponse,
  CUT_OFF_TURN_REASONS,
  FLEET_COST_DAYS,
  type ListSessionsQuery,
  SESSION_COUNT_EXACT_UP_TO,
  SESSION_STATUS_VALUES,
  type SessionStatus,
  TURN_DRAIN_HELD,
  TURN_WORKER_DRAINED_REASON,
} from "@werft-ai/contracts";
import {
  type AgentFleetRead,
  IN_FLIGHT_STATUSES,
  type SessionFleetReader,
  type SessionViewer,
} from "@werft-ai/platform";
import { and, desc, eq, inArray, not, or, type SQL, sql } from "drizzle-orm";
import {
  agentNamedInSession,
  seenGivers,
  sessionCostSeenBy,
  sessionRelationIs,
  sessionSpentForTeam,
  sessionVisibleTo,
} from "../access-control/index.ts";
import { agentIdOfRelease } from "../agents/index.ts";
import { containsPattern } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  agents,
  events,
  sessionOutcomes,
  sessions,
  turns,
} from "../schema.ts";
import { rowsOf, withoutJit } from "../statement-rows.ts";
import { sessionCleanedUp } from "./cleanup-hidden.ts";
import { FAILED, FINISHED, restsSince, waitsLong } from "./day-outcomes.ts";
import { answerableRefs, openPlaces } from "./pending-requests.ts";
import { publicStatusOfSessionIs } from "./pending-status.ts";
import { requesterDeparted } from "./requester-departed.ts";
import { routineTitleWithheld } from "./routine-titles.ts";
import { waitsAtSave } from "./saved-point.ts";
import { sessionAlias } from "./session-fragments.ts";
import { sessionPart, sessionParts } from "./session-parts.ts";
import type { SessionSourceParticipation } from "./source-participation.ts";

type FleetSources = Pick<
  SessionSourceParticipation,
  "directSourceDeletedAt" | "titleDeletedAt" | "servedTitle"
>;

type OfThousands = Parameters<typeof sessionVisibleTo>[3];

const ID_PREFIX = /^[0-9a-f-]+$/;
const PULL_NUMBER = /^(?:pr ?)?#?(\d{1,9})$/;
/** Of any page of the pull request: its files, or one comment. */
const PULL_URL =
  /^(https:\/\/[^/\s]+\/[^/\s]+\/[^/\s]+\/pull\/\d{1,9})(?:[/?#]|$)/;

/** The sessions a pull request came of, by its number or its address. */
function openedPull(db: Database, q: string): SQL | undefined {
  const number = PULL_NUMBER.exec(q)?.[1];
  const url = PULL_URL.exec(q)?.[1];
  const named =
    number !== undefined
      ? eq(sessionOutcomes.externalId, String(Number(number)))
      : url !== undefined
        ? sql`lower(${sessionOutcomes.url}) = ${url}`
        : undefined;
  return (
    named &&
    inArray(
      sessions.id,
      db
        .select({ id: sessionOutcomes.sessionId })
        .from(sessionOutcomes)
        .where(and(eq(sessionOutcomes.type, "github_pull_request"), named)),
    )
  );
}

function filterSessions(
  db: Database,
  sources: Pick<FleetSources, "titleDeletedAt">,
  ownerId: string,
  query: CountSessionsQuery,
  viewer: SessionViewer,
  hideCleanedUp: boolean,
  {
    unseen = false,
    ofThousands = false,
  }: { unseen?: boolean; ofThousands?: OfThousands } = {},
) {
  const visible = sessionVisibleTo(db, viewer, "view_session", ofThousands);
  const q = query.q?.toLowerCase();
  const statuses = query.status?.split(",");
  const admissionStates = query.admission_state?.split(",");
  return and(
    eq(sessions.ownerId, ownerId),
    // IS NOT TRUE: a visibility test on a session no person started compares
    // NULL, and that session is out of view too.
    unseen ? sql`(${visible}) IS NOT TRUE` : visible,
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
                // One not named to the viewer filters like one not there.
                agentNamedInSession(db, agents.workspaceId, viewer, agents.id),
              ),
            ),
        ),
    query.requester_departed === undefined ? undefined : requesterDeparted(db),
    query.finished_since === undefined
      ? undefined
      : restsSince(db, FINISHED, query.finished_since),
    query.failed_since === undefined
      ? undefined
      : restsSince(db, FAILED, query.failed_since),
    query.long_wait === undefined ? undefined : waitsLong(db),
    query.relation === undefined || query.relation === "all"
      ? undefined
      : sessionRelationIs(db, viewer, query.relation),
    q === undefined
      ? undefined
      : or(
          // A title withheld, for its deleted message or as a routine's name,
          // finds nothing.
          sql`(${sessions.title} ILIKE ${containsPattern(q)} AND ${sources.titleDeletedAt("sessions")} IS NULL AND NOT ${routineTitleWithheld(db, viewer)})`,
          ID_PREFIX.test(q)
            ? sql`${sessions.id}::text LIKE ${`${q}%`}`
            : undefined,
          openedPull(db, q),
        ),
  );
}

/**
 * What GET /v1/sessions, its counts and the fleet's lists all read, so a count
 * is always the list read to its end with the same filters. `ofThousands` as
 * in sessionVisibleTo.
 */
export function sessionFilter(
  db: Database,
  sources: Pick<FleetSources, "titleDeletedAt">,
  ownerId: string,
  query: CountSessionsQuery,
  viewer: SessionViewer,
  ofThousands: OfThousands = false,
) {
  return filterSessions(db, sources, ownerId, query, viewer, true, {
    ofThousands,
  });
}

// The session's last turn was cut off: by its worker's lost lease, by an
// emergency stop of its channel, or by a server shutdown after which nothing
// carries it on (held for a person). One cancelled before it ran (an
// emergency stop's) is not the last. Nor is it said of a session that goes on
// from its last save: nothing of that turn is left to carry on.
export const LAST_TURN_CUT_OFF = sql<boolean>`coalesce((
  SELECT t.sequence > coalesce(${sessions}.unsaved_turn_sequence, 0)
    AND NOT (${sessions}.admission_state = 'recovery_required'
      AND ${waitsAtSave(sessionAlias("sessions"))})
    AND ((t.status = 'failed' AND t.terminal_reason IN (${sql.join(
      CUT_OFF_TURN_REASONS.map((reason) => sql`${reason}`),
      sql`, `,
    )})) OR (t.status = 'interrupted'
    AND t.terminal_reason = ${TURN_WORKER_DRAINED_REASON}
    AND EXISTS (
      SELECT 1 FROM ${events} e
      WHERE e.session_id = t.session_id AND e.turn_id = t.id
        AND e.type = 'system' AND e.payload ->> 'subtype' = ${TURN_DRAIN_HELD})))
  FROM ${turns} t
  WHERE t.session_id = ${sessions}.id AND t.status <> 'cancelled'
  ORDER BY t.sequence DESC LIMIT 1
), false)`;

/** What `last_turn_cut_off` of a list's query keeps: all when not given. */
export const lastTurnCutOff = (
  asked: ListSessionsQuery["last_turn_cut_off"],
) =>
  asked === undefined
    ? undefined
    : asked === "true"
      ? LAST_TURN_CUT_OFF
      : not(LAST_TURN_CUT_OFF);

/** Those of the sessions `ids` whose last turn was cut off. */
export async function cutOffSessions(
  db: Database,
  ids: string[],
): Promise<Set<string>> {
  const rows = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(and(inArray(sessions.id, ids), LAST_TURN_CUT_OFF));
  return new Set(rows.map(({ id }) => id));
}

/**
 * GET /v1/sessions/counts' figures over the sessions `listed` keeps: the live
 * statuses are counted to the end, the ones that pile up (idle, cut off,
 * failed, stopped) to one past SESSION_COUNT_EXACT_UP_TO, each read from the
 * `branches` that together hold them, so a count costs the same over a
 * million sessions. `first` is what the statement begins with, where `listed`
 * reads it.
 */
export async function statusCounts(
  db: Database,
  listed: SQL | undefined,
  branches: (SQL | undefined)[],
  first: SQL = sql``,
): Promise<CountSessionsResponse["counts"]> {
  const all = (where: SQL | undefined) =>
    sql`(SELECT count(*)::int FROM ${sessions} WHERE ${and(listed, where)})`;
  const upTo = (where: SQL | undefined) =>
    sql`(SELECT count(*)::int FROM (${sql.join(
      branches.map(
        (branch) =>
          sql`(${db
            .select({ id: sessions.id })
            .from(sessions)
            .where(and(listed, branch, where))
            .limit(SESSION_COUNT_EXACT_UP_TO + 1)})`,
      ),
      sql` UNION `,
    )}) AS counted)`;
  const piled = (count: number) =>
    Math.min(count, SESSION_COUNT_EXACT_UP_TO + 1);
  const is = (status: SessionStatus) => publicStatusOfSessionIs(db, status);
  // The per-row visibility and input subqueries push the plan's cost past
  // jit_above_cost: over 50,000 sessions compiling took 296 of 331 ms and
  // the count itself 35 (P-LIST-SCALE), so JIT is off for this read.
  const [row] = await withoutJit(db, async (tx) =>
    rowsOf<CountSessionsResponse["counts"]>(
      await tx.execute(sql`${first} SELECT
        ${all(is("queued"))} AS queued,
        ${all(is("running"))} AS running,
        ${all(is("needs_input"))} AS needs_input,
        ${upTo(and(is("idle"), not(LAST_TURN_CUT_OFF)))} AS idle,
        ${upTo(and(is("idle"), LAST_TURN_CUT_OFF))} AS cut_off,
        ${upTo(is("failed"))} AS failed,
        ${upTo(is("stopped"))} AS stopped`),
    ),
  );
  if (row === undefined) throw new Error("The session counts read no row");
  return {
    queued: row.queued,
    running: row.running,
    needs_input: row.needs_input,
    // Read as two parts, so the idle tab (idle less cut_off) stays above
    // the figure shown when its own part is.
    idle: piled(row.idle) + piled(row.cut_off),
    cut_off: piled(row.cut_off),
    failed: piled(row.failed),
    stopped: piled(row.stopped),
  };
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

// The last FLEET_COST_DAYS UTC days, today's too, as the usage screen reads.
const IN_COST_WINDOW = sql`${sessions.createdAt} >= date_trunc('day', now(), 'UTC') - make_interval(days => ${FLEET_COST_DAYS - 1}::int)`;
// Of the parts of `sessionParts` whose cost the viewer is told: 0 over none,
// null over some with none told.
const costSum = (db: Database, viewer: SessionViewer) =>
  sql<
    string | null
  >`CASE WHEN count(*) = 0 THEN '0' ELSE (sum(${sessionPart.costUsd}) FILTER (WHERE ${sessionCostSeenBy(db, viewer, sessionPart.teamSince)}))::text END`;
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
      const [row] = await withoutJit(db, (tx) =>
        tx
          .select({ cost: costSum(db, viewer) })
          .from(
            sessionParts(
              sql`${sessions.ownerId} = ${ownerId} AND ${IN_COST_WINDOW}`,
            ),
          )
          .where(sessionScope(db, sources, ownerId, query, viewer)),
      );
      return row?.cost ?? null;
    },

    // Numbers only, whatever `query` filters on.
    outOfViewCounts(ownerId, query, viewer) {
      return statusCounts(
        db,
        filterSessions(db, sources, ownerId, query, viewer, true, {
          unseen: true,
          ofThousands: "givers_first",
        }),
        [undefined],
        seenGivers(db, ownerId, viewer),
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
      const [totals, costs, tasks] = await Promise.all([
        withoutJit(db, (tx) =>
          tx
            .select({ agentId: agent, count: sql<number>`count(*)::int` })
            .from(sessions)
            .where(seen)
            .groupBy(sql`1`),
        ),
        withoutJit(db, (tx) =>
          tx
            .select({ agentId: agent, cost: costSum(db, viewer) })
            .from(
              sessionParts(
                sql`${sessions.ownerId} = ${ownerId} AND ${ofAgents} AND ${IN_COST_WINDOW}`,
              ),
            )
            .where(
              or(
                sessionScope(db, sources, ownerId, {}, viewer),
                and(
                  sessionPart.used,
                  sessionSpentForTeam(db, viewer, sessionPart.teamSince),
                ),
              ),
            )
            .groupBy(sql`1`),
        ),
        withoutJit(db, (tx) =>
          tx
            .selectDistinctOn([agent], {
              agentId: agent,
              id: sessions.id,
              title: sql<
                string | null
              >`${sources.servedTitle("sessions", { db, viewer })}`,
            })
            .from(sessions)
            .where(and(seen, inArray(sessions.status, IN_FLIGHT_STATUSES)))
            .orderBy(agent, desc(sessions.createdAt), desc(sessions.id)),
        ),
      ]);
      return new Map(
        agentIds.map((id): [string, AgentFleetRead] => {
          const task = tasks.find((row) => row.agentId === id);
          const sum = costs.find((row) => row.agentId === id);
          return [
            id,
            {
              costUsd: sum === undefined ? "0" : sum.cost,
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
