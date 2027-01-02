import {
  ADMISSION_STATE_VALUES,
  type CountSessionsQuery,
  type CountSessionsResponse,
  FLEET_COST_DAYS,
  type ListSessionsQuery,
  PILED_SESSION_STATES,
  SESSION_COUNT_EXACT_UP_TO,
  SESSION_STATE_VALUES,
  SESSION_STATUS_VALUES,
  type SessionState,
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
import { agentReleases, agents, sessionOutcomes, sessions } from "../schema.ts";
import { rowsOf, withoutJit } from "../statement-rows.ts";
import { upInBackground, worksInBackground } from "./background-stop.ts";
import { sessionCleanedUp } from "./cleanup-hidden.ts";
import { FAILED, FINISHED, restsSince, waitsLong } from "./day-outcomes.ts";
import { answerableRefs, openPlaces } from "./pending-requests.ts";
import { publicStatusOfSessionIs } from "./pending-status.ts";
import { requesterDeparted } from "./requester-departed.ts";
import { routineTitleWithheld } from "./routine-titles.ts";
import { waitsAtSave } from "./saved-point.ts";
import { sessionAlias } from "./session-fragments.ts";
import { sessionPart, sessionParts } from "./session-parts.ts";
import { LAST_TURN_CUT_OFF, sessionStateIs } from "./session-state-sql.ts";
import type { SessionSourceParticipation } from "./source-participation.ts";
import { sessionAgentDeleted } from "./turn-projections.ts";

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
  const states = query.state?.split(",");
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
    states === undefined
      ? undefined
      : or(
          ...SESSION_STATE_VALUES.filter((state) => states.includes(state)).map(
            (state) => sessionStateIs(db, state),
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

/** What `last_turn_cut_off` of a list's query keeps: all when not given. */
export const lastTurnCutOff = (
  asked: ListSessionsQuery["last_turn_cut_off"],
) =>
  asked === undefined
    ? undefined
    : asked === "true"
      ? LAST_TURN_CUT_OFF
      : not(LAST_TURN_CUT_OFF);

/**
 * Of the sessions `ids`, those cut off, those that rest at their last save,
 * those with work running behind their last turn, and those whose agent was
 * deleted.
 */
export async function restingSessions(
  db: Database,
  ids: string[],
): Promise<Record<"cutOff" | "atSave" | "behind" | "gone", Set<string>>> {
  const rows = await db
    .select({
      id: sessions.id,
      cutOff: LAST_TURN_CUT_OFF,
      atSave: sql<boolean>`${waitsAtSave(sessionAlias("sessions"))}`,
      behind: worksInBackground(sessionAlias("sessions")),
      gone: sessionAgentDeleted(sessionAlias("sessions")),
    })
    .from(sessions)
    .where(inArray(sessions.id, ids));
  const those = (is: "cutOff" | "atSave" | "behind" | "gone") =>
    new Set(rows.filter((row) => row[is]).map(({ id }) => id));
  return {
    cutOff: those("cutOff"),
    atSave: those("atSave"),
    behind: those("behind"),
    gone: those("gone"),
  };
}

/**
 * What a count reads: the sessions `listed` keeps, by the `branches` that
 * together hold them. `first` is what the statement begins with, where
 * `listed` reads it.
 */
type Counted = {
  listed: SQL | undefined;
  branches: (SQL | undefined)[];
  first?: SQL;
};

/**
 * How many of the counted sessions each of `parts` keeps: to the end, or, of
 * those that pile up, to one past SESSION_COUNT_EXACT_UP_TO, so a count costs
 * the same over a million sessions.
 */
async function countParts<Part extends string>(
  db: Database,
  { listed, branches, first = sql`` }: Counted,
  parts: Readonly<Record<Part, { where: SQL | undefined; piles: boolean }>>,
): Promise<Record<Part, number>> {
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
  const names = Object.keys(parts) as Part[];
  // The per-row visibility and input subqueries push the plan's cost past
  // jit_above_cost: over 50,000 sessions compiling took 296 of 331 ms and
  // the count itself 35, so JIT is off for this read.
  const [row] = await withoutJit(db, async (tx) =>
    rowsOf<Record<Part, number>>(
      await tx.execute(
        sql`${first} SELECT ${sql.join(
          names.map((name) => {
            const { where, piles } = parts[name];
            return sql`${piles ? upTo(where) : all(where)} AS ${sql.identifier(name)}`;
          }),
          sql`, `,
        )}`,
      ),
    ),
  );
  if (row === undefined) throw new Error("The session counts read no row");
  return Object.fromEntries(
    names.map((name) => [
      name,
      parts[name].piles
        ? Math.min(row[name], SESSION_COUNT_EXACT_UP_TO + 1)
        : row[name],
    ]),
  ) as Record<Part, number>;
}

/** GET /v1/sessions/counts' figures by status. */
export async function statusCounts(
  db: Database,
  counted: Counted,
): Promise<CountSessionsResponse["counts"]> {
  const is = (status: SessionStatus) => publicStatusOfSessionIs(db, status);
  const read = await countParts(db, counted, {
    queued: { where: is("queued"), piles: false },
    running: { where: is("running"), piles: false },
    needs_input: { where: is("needs_input"), piles: false },
    idle: { where: and(is("idle"), not(LAST_TURN_CUT_OFF)), piles: true },
    cut_off: { where: and(is("idle"), LAST_TURN_CUT_OFF), piles: true },
    failed: { where: is("failed"), piles: true },
    stopped: { where: is("stopped"), piles: true },
  });
  // Read as two parts, so the idle tab (idle less cut_off) stays above
  // the figure shown when its own part is.
  return { ...read, idle: read.idle + read.cut_off };
}

/** The same sessions by the one state each is at. */
export function stateCounts(
  db: Database,
  counted: Counted,
): Promise<Record<SessionState, number>> {
  return countParts(
    db,
    counted,
    Object.fromEntries(
      SESSION_STATE_VALUES.map((state) => [
        state,
        {
          where: sessionStateIs(db, state),
          piles: PILED_SESSION_STATES.includes(state),
        },
      ]),
    ) as Record<SessionState, { where: SQL; piles: boolean }>,
  );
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
    async outOfViewCounts(ownerId, query, viewer) {
      const counted = {
        listed: filterSessions(db, sources, ownerId, query, viewer, true, {
          unseen: true,
          ofThousands: "givers_first",
        }),
        branches: [undefined],
        first: seenGivers(db, ownerId, viewer),
      };
      return {
        out_of_view: await statusCounts(db, counted),
        ...(query.by === "state" && {
          out_of_view_states: await stateCounts(db, counted),
        }),
      };
    },

    async agentFleet(ownerId, agentIds, viewer) {
      if (agentIds.length === 0) return new Map();
      const agent = agentOfSession();
      const ofAgents = inArray(agent, [...agentIds]);
      const seen = and(
        sessionFilter(db, sources, ownerId, {}, viewer),
        ofAgents,
      );
      const counted = (which: SQL | undefined) =>
        withoutJit(db, (tx) =>
          tx
            .select({ agentId: agent, count: sql<number>`count(*)::int` })
            .from(sessions)
            .where(and(seen, which))
            .groupBy(sql`1`),
        );
      const [totals, behind, costs, tasks] = await Promise.all([
        counted(undefined),
        counted(upInBackground(sessionAlias("sessions"))),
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
              backgroundCount:
                behind.find((row) => row.agentId === id)?.count ?? 0,
            },
          ];
        }),
      );
    },
  };
}
