import type { ConsoleSessionChange, SessionState } from "@werft-ai/contracts";
import {
  type ConsoleChangeReader,
  publicStatus,
  type SessionViewer,
} from "@werft-ai/platform";
import { and, asc, eq, exists, inArray, sql } from "drizzle-orm";
import { UUID } from "../control-shared.ts";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { attempts, pendingRequests, sessions, turns } from "../schema.ts";
import { rowsOf, withoutJit } from "../statement-rows.ts";
import { sourceKept } from "./pending-requests.ts";
import {
  actionableOfSession,
  answerable,
  takesAnswers,
} from "./pending-status.ts";
import { sessionFilter } from "./session-fleet.ts";
import { sessionStateWord } from "./session-state-sql.ts";

type ConsoleSources = Parameters<typeof sessionFilter>[1] &
  Parameters<typeof sourceKept>[0];

// Each viewer is a branch of its own in one statement; past this many the
// statement text grows long enough to be worth a second one.
const VIEWERS_PER_STATEMENT = 100;

const uuids = (ids: readonly string[]) =>
  [...new Set(ids.map((id) => id.toLowerCase()))].filter((id) => UUID.test(id));

type Row = {
  viewer: number;
  id: string;
  status: string;
  state: SessionState;
  awaiting: boolean;
  request_ids: string[] | null;
};

export function createPostgresConsoleChanges(
  db: Database,
  sources: ConsoleSources,
): ConsoleChangeReader {
  // What a person can still answer, as the session's pending requests list it.
  const openRequestIds = () =>
    db
      .select({ id: pendingRequests.requestId })
      .from(pendingRequests)
      .innerJoin(attempts, eq(attempts.id, pendingRequests.attemptId))
      .innerJoin(turns, eq(turns.id, pendingRequests.turnId))
      .where(
        and(
          eq(pendingRequests.sessionId, sessions.id),
          answerable(DB_NOW),
          takesAnswers(),
          sourceKept(sources),
        ),
      )
      .orderBy(asc(pendingRequests.createdAt), asc(pendingRequests.requestId));

  async function read(
    ownerId: string,
    ids: string[],
    viewers: readonly SessionViewer[],
    from: number,
  ): Promise<Row[]> {
    // The same filter GET /v1/sessions lists with, per viewer: what the list
    // would not show that viewer is not told to it either.
    const seen = sql.join(
      viewers.map(
        (viewer, index) =>
          sql`(SELECT ${from + index}::int AS viewer, ${sessions.id} AS session_id FROM ${sessions} WHERE ${and(
            sessionFilter(db, sources, ownerId, {}, viewer),
            inArray(sessions.id, ids),
          )})`,
      ),
      sql` UNION ALL `,
    );
    return withoutJit(db, async (tx) =>
      rowsOf<Row>(
        await tx.execute(
          // A state is judged once for its session, not once a viewer.
          sql`WITH stands AS MATERIALIZED (SELECT ${sessions.id} AS id, ${sessionStateWord(db)} AS state FROM ${sessions} WHERE ${inArray(sessions.id, ids)})
            SELECT seen.viewer, ${sessions.id} AS id, ${sessions.status} AS status, stands.state, ${exists(actionableOfSession(db))} AS awaiting, ARRAY(${openRequestIds()}) AS request_ids FROM ${sessions} JOIN (${seen}) seen ON seen.session_id = ${sessions.id} JOIN stands ON stands.id = ${sessions.id}`,
        ),
      ),
    );
  }

  return {
    async ownersOf(sessionIds) {
      const ids = uuids(sessionIds);
      if (ids.length === 0) return [];
      const rows = await db
        .selectDistinct({ ownerId: sessions.ownerId })
        .from(sessions)
        .where(inArray(sessions.id, ids));
      return rows.map((row) => row.ownerId);
    },

    async changesFor(ownerId, sessionIds, viewers) {
      const changes: ConsoleSessionChange[][] = viewers.map(() => []);
      const ids = uuids(sessionIds);
      if (ids.length === 0) return changes;
      for (let from = 0; from < viewers.length; from += VIEWERS_PER_STATEMENT) {
        const part = viewers.slice(from, from + VIEWERS_PER_STATEMENT);
        for (const row of await read(ownerId, ids, part, from)) {
          changes[Number(row.viewer)]?.push({
            session_id: row.id,
            status: publicStatus(
              row.status,
              row.awaiting,
            ) as ConsoleSessionChange["status"],
            state: row.state,
            open_request_ids: row.request_ids ?? [],
          });
        }
      }
      return changes;
    },
  };
}
