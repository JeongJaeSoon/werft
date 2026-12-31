import { OVERVIEW_AGENTS, type OverviewResponse } from "@werft-ai/contracts";
import type { OverviewReader, OverviewStore } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  hasAgentRelation,
  insideAgent,
  liveMember,
  namedPeople,
  seenGivers,
  staffsAgent,
} from "../access-control/index.ts";
import { agentIdOfRelease } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import { agentReleases, agents, memberships, sessions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { askedPersonSince, oldestOpenRequestAt } from "./day-outcomes.ts";
import { sessionFilter } from "./session-fleet.ts";
import type { SessionSourceParticipation } from "./source-participation.ts";

/** What the conversations and routines folders tell the overview, given at index.ts. */
export type OverviewParts = {
  sources: Pick<SessionSourceParticipation, "titleDeletedAt">;
  replyCounts: (
    db: Database,
    reader: OverviewReader,
    since: string,
  ) => Promise<Map<string, number>>;
  lastReplyAt: (db: Database, reader: OverviewReader, agentId: SQL) => SQL;
  replies: (
    db: Database,
    reader: OverviewReader,
    page: Parameters<OverviewStore["replies"]>[1],
  ) => ReturnType<OverviewStore["replies"]>;
  stoppedRoutines: (
    db: Database,
    workspaceId: string,
    agentIds: readonly string[],
    guest: boolean,
  ) => Promise<
    {
      id: string;
      name: string;
      nameShownTo: string | null;
      agentId: string;
      pausedReason: OverviewResponse["stopped_routines"][number]["paused_reason"];
    }[]
  >;
};

type Filter = Parameters<typeof sessionFilter>[3];
type LongWaits = OverviewResponse["long_waits"];

export function createOverviewStoreWith(
  db: Database,
  parts: OverviewParts,
): OverviewStore {
  // The sessions GET /v1/sessions lists with `filter`, so a figure is its
  // list's length. The statement begins with `seenGivers`.
  const listed = (reader: OverviewReader, filter: Filter) =>
    sessionFilter(
      db,
      parts.sources,
      reader.workspaceId,
      {
        ...filter,
        ...(reader.everyAgent ? {} : { relation: "assigned" as const }),
      },
      reader.viewer,
      "givers_first",
    );
  const givers = (reader: OverviewReader) =>
    seenGivers(db, reader.workspaceId, reader.viewer);

  async function figures(tx: Database, reader: OverviewReader, since: string) {
    const counted = (kind: string, filter: Filter, asked: SQL = sql`false`) =>
      sql`SELECT ${sessions.agentReleaseId} AS release_id, ${kind}::text AS kind,
          ${asked} AS asked
        FROM ${sessions} WHERE ${listed(reader, filter)}`;
    return rowsOf<{
      agent_id: string | null;
      kind: "finished" | "failed" | "running" | "queued";
      asked: boolean;
      counted: number;
    }>(
      await tx.execute(sql`${givers(reader)}
        SELECT ${agentIdOfRelease(sql`f.release_id`)}::text AS agent_id,
          f.kind, f.asked, count(*)::int AS counted
        FROM (${sql.join(
          [
            counted(
              "finished",
              { finished_since: since },
              askedPersonSince(since),
            ),
            counted("failed", { failed_since: since }),
            counted("running", { status: "running" }),
            counted("queued", { status: "queued" }),
          ],
          sql` UNION ALL `,
        )}) f
        GROUP BY 1, 2, 3`),
    );
  }

  /** The reader's agents, with when each last worked where they may see it. */
  async function agentsOf(tx: Database, reader: OverviewReader) {
    const { workspaceId, userId } = reader;
    const theirs = (reader.everyAgent ? insideAgent : staffsAgent)(
      db,
      workspaceId,
      userId,
      sql`${agents}.id`,
    );
    const at = sql`coalesce(${sessions.lastTurnAt}, ${sessions.createdAt})`;
    return rowsOf<{ id: string; name: string; at: Date | string | null }>(
      await tx.execute(sql`${givers(reader)}
        SELECT ${agents.id}::text AS id, ${agents.name} AS name, greatest(
          (SELECT max(latest.at) FROM ${agentReleases} lr
            CROSS JOIN LATERAL (
              SELECT ${at} AS at FROM ${sessions}
              WHERE ${sessions.agentReleaseId} = lr.id AND ${listed(reader, {})}
              ORDER BY ${at} DESC LIMIT 1) latest
            WHERE lr.agent_id = ${agents}.id),
          ${parts.lastReplyAt(db, reader, sql`${agents}.id`)}) AS at
        FROM ${agents}
        WHERE ${agents.workspaceId} = ${workspaceId}::uuid
          AND ${agents.status} <> 'archived' AND ${theirs}
        ORDER BY at DESC NULLS LAST, ${agents.name}`),
    );
  }

  async function longWaits(
    tx: Database,
    reader: OverviewReader,
  ): Promise<LongWaits> {
    const { workspaceId } = reader;
    const waiting = rowsOf<{
      asked_by: string | null;
      agent_id: string | null;
      at: Date | string;
    }>(
      await tx.execute(sql`${givers(reader)}
        SELECT ${sessions.createdByUserId}::text AS asked_by,
          ${agentIdOfRelease(sessions.agentReleaseId)}::text AS agent_id,
          ${oldestOpenRequestAt(db)} AS at
        FROM ${sessions}
        WHERE ${listed(reader, { long_wait: "true" })}`),
    );
    if (waiting.length === 0) {
      return { sessions: 0, oldest_at: null, people: [] };
    }
    const askers = new Set(
      (
        await namedPeople(
          tx,
          workspaceId,
          waiting.map((row) => row.asked_by),
        )
      ).flatMap((person) => (person.active ? [person.user_id] : [])),
    );
    const left = waiting.flatMap(({ asked_by, agent_id }) =>
      agent_id === null || (asked_by !== null && askers.has(asked_by))
        ? []
        : [agent_id],
    );
    const admins = await adminsOf(tx, workspaceId, [...new Set(left)]);
    const waits = new Map<string, number>();
    for (const { asked_by, agent_id } of waiting) {
      const whom =
        asked_by !== null && askers.has(asked_by)
          ? [asked_by]
          : admins.flatMap((row) =>
              row.agent_id === agent_id ? [row.user_id] : [],
            );
      for (const id of whom) waits.set(id, (waits.get(id) ?? 0) + 1);
    }
    const people = await namedPeople(tx, workspaceId, [...waits.keys()]);
    return {
      sessions: waiting.length,
      oldest_at: new Date(
        Math.min(...waiting.map(({ at }) => new Date(at).getTime())),
      ).toISOString(),
      people: people
        .map(({ user_id, display_name }) => ({
          user_id,
          display_name,
          sessions: waits.get(user_id) ?? 0,
        }))
        .sort((a, b) => b.sessions - a.sessions),
    };
  }

  async function adminsOf(
    tx: Database,
    workspaceId: string,
    agentIds: readonly string[],
  ) {
    if (agentIds.length === 0) return [];
    const agentId = sql`${agents}.id`;
    // Its own name: `liveMember` reads memberships too, and would take the
    // table's for its own row.
    const userId = sql`person.user_id`;
    return rowsOf<{ agent_id: string; user_id: string }>(
      await tx.execute(sql`
        SELECT ${agents.id}::text AS agent_id, ${userId}::text AS user_id
        FROM ${agents} JOIN ${memberships} person
          ON person.workspace_id = ${agents.workspaceId}
        WHERE ${agents.workspaceId} = ${workspaceId}::uuid
          AND ${agents.id} IN (${sql.join(
            agentIds.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})
          AND ${liveMember(db, workspaceId, userId)}
          AND ${hasAgentRelation(db, workspaceId, userId, agentId, "manager")}`),
    );
  }

  return {
    // One snapshot, so an agent's figures are a part of the day's.
    read: (reader, since) =>
      db.transaction(
        async (tx) => {
          // As every read over the visibility rule: compiling the plan costs
          // more than running it.
          await tx.execute(sql`SET LOCAL jit = off`);
          const counts = await figures(tx, reader, since);
          const replies = await parts.replyCounts(tx, reader, since);
          const own = await agentsOf(tx, reader);
          const sum = (kind: string, of?: string, asked?: boolean) =>
            counts.reduce(
              (total, row) =>
                row.kind === kind &&
                (of === undefined || row.agent_id === of) &&
                (asked === undefined || row.asked === asked)
                  ? total + row.counted
                  : total,
              0,
            );
          const names = new Map(own.map(({ id, name }) => [id, name]));
          const stopped = await parts.stoppedRoutines(
            tx,
            reader.workspaceId,
            [...names.keys()],
            reader.viewer.guest !== undefined,
          );
          return {
            day: {
              finished: sum("finished"),
              finished_without_asking: sum("finished", undefined, false),
              failed: sum("failed"),
              replies: [...replies.values()].reduce((a, b) => a + b, 0),
              running: sum("running"),
              queued: sum("queued"),
            },
            agents: own
              .flatMap(({ id, name, at }) =>
                at === null
                  ? []
                  : [
                      {
                        agent: { id, name },
                        finished: sum("finished", id),
                        failed: sum("failed", id),
                        replies: replies.get(id) ?? 0,
                        running: sum("running", id),
                        last_active_at: new Date(at).toISOString(),
                      },
                    ],
              )
              // Stable: the rest stay in the order they last worked.
              .sort((a, b) => Number(b.running > 0) - Number(a.running > 0))
              .slice(0, OVERVIEW_AGENTS),
            long_waits: await longWaits(tx, reader),
            stopped_routines: stopped.map((routine) => ({
              id: routine.id,
              name: routine.name,
              nameShownTo: routine.nameShownTo,
              agent: {
                id: routine.agentId,
                name: names.get(routine.agentId) ?? "",
              },
              paused_reason: routine.pausedReason,
            })),
          };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      ),
    replies: (reader, page) => parts.replies(db, reader, page),
  };
}
