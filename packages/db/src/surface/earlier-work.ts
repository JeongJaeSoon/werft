import { TURN_FILE_MAX_BYTES } from "@werft-ai/contracts";
import {
  EARLIER_THREADS_TOLD,
  type EarlierWork,
  type EarlierWorkStore,
  mergeSources,
  REQUEST_DONE_WHEN,
  type SourceKey,
  sourceSetOf,
  type UntoldWork,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  anyHeardUnknown,
  readsFolders,
  talkThreads,
  withoutDeletedSources,
} from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { createPostgresMessageFiles } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { placesIn, requestsOf } from "./file-origins.ts";
import { slackSessionPlaceParticipation } from "./session-slack-place.ts";
import { withheldOf } from "./withheld-files.ts";

/** How much a new thread is told of what each earlier one came to. */
const RESULT_CHARS = 2_000;

type Row = {
  sources: unknown[];
  folders: string[];
  /** Of the talk it was given; null where it was given none. */
  given: { folders?: string[] } | null;
  words_alone: boolean;
  told_of_work: boolean;
  closed_to_guests: boolean;
  told_channel_ids: string[] | null;
  found_by_search: EarlierWork["foundBySearch"];
  files: {
    turn: number;
    path: string;
    bytes: number;
    sha256: string;
    key: string;
    version: string | null;
    from: string[] | null;
  }[];
};

/** What the threads of a DM before a new one came to, and their files. */
export function createPostgresEarlierWork(db: Database): EarlierWorkStore {
  /** What one of them was made of; null for a session that is gone. */
  async function madeOf(sessionId: string): Promise<Row | null> {
    const [row] = rowsOf<Row>(
      await db.execute(sql`
        SELECT s.closed_to_guests, s.told_channel_ids, s.found_by_search,
          COALESCE((SELECT jsonb_agg(t.sources) FROM turns t
            WHERE t.session_id = s.id AND t.sources IS NOT NULL), '[]')
            AS sources,
          ARRAY(SELECT DISTINCT unnest(t.memory_folder_ids)::text FROM turns t
            WHERE t.session_id = s.id AND t.started_at IS NOT NULL
              AND t.memory_access IS DISTINCT FROM 'off') AS folders,
          (SELECT t.talk_before - 'text' - 'earlier' FROM turns t
            WHERE t.session_id = s.id AND t.sequence = 1) AS given,
          -- Opened with no reading of its person's words, nor from a draft.
          COALESCE(s.task_interpretation->>'doneWhen' = ${REQUEST_DONE_WHEN}
            AND s.forked_from_session_id IS NULL
            AND NOT EXISTS (SELECT 1 FROM conversation_turn_sessions ts
              JOIN web_task_drafts d ON d.turn_id = ts.turn_id
              WHERE ts.session_id = s.id), false) AS words_alone,
          EXISTS (SELECT 1 FROM agent_work_reads r
            WHERE r.session_id = s.id) AS told_of_work,
          COALESCE((SELECT jsonb_agg(jsonb_build_object('turn', f.turn,
              'path', f.path, 'bytes', f.bytes, 'sha256', f.sha256,
              'key', f.object_key, 'version', f.object_version,
              'from', (WITH RECURSIVE line (id, ago) AS (
                  SELECT s.id, 0
                  UNION ALL
                  SELECT f.forked_from_session_id, line.ago + 1
                  FROM line JOIN sessions f ON f.id = line.id
                  WHERE f.forked_from_session_id IS NOT NULL)
                SELECT m.from_session_ids FROM line
                JOIN message_files m ON m.session_id = line.id
                WHERE m.sha256 = f.sha256 AND m.from_session_ids IS NOT NULL
                ORDER BY line.ago LIMIT 1))
              ORDER BY f.turn DESC, f.position)
            FROM (SELECT DISTINCT ON (h.path) h.turn_sequence AS turn, h.*
              FROM session_sent_files h
              JOIN turns t ON t.session_id = h.session_id
                AND t.sequence = h.turn_sequence AND t.status = 'completed'
              WHERE h.session_id = s.id AND h.object_key IS NOT NULL
                AND h.sha256 IS NOT NULL
                AND h.bytes <= ${TURN_FILE_MAX_BYTES}
              ORDER BY h.path, h.turn_sequence DESC) f), '[]') AS files
        FROM sessions s WHERE s.id = ${sessionId}::uuid`),
    );
    return row ?? null;
  }

  return {
    async earlierWork({
      turnId,
      workspaceId,
      conversationId,
      requesterUserId,
    }) {
      const threads = await talkThreads(
        db,
        { id: conversationId, personUserId: requesterUserId },
        EARLIER_THREADS_TOLD,
        RESULT_CHARS,
      );
      // Work that only heard of what one not known to be a member called for is
      // not handed on for that alone: each thread would keep the next from the
      // agent's memory. A thread that hears of such work anyway is told it.
      const hears =
        threads.some(({ unknownCaller }) => unknownCaller === "called") ||
        (await anyHeardUnknown(db, [turnId]));
      const works: (EarlierWork | UntoldWork)[] = [];
      for (const thread of threads) {
        const { sessionId, title, result, untold, at, staysPrivate } = thread;
        if (result === null && untold === undefined) continue;
        const made = await madeOf(sessionId);
        if (made === null) continue;
        const sets = made.sources.map(sourceSetOf);
        const places = placesIn(await requestsOf(db, sessionId));
        const asked = places.map((place): SourceKey => {
          const [teamId = "", channelId = "", ts = ""] = place.split("/");
          return { inputId: null, place: { teamId, channelId, ts } };
        });
        const { keys, overflow } = mergeSources([
          ...sets.flatMap(({ direct, inherited }) => [direct, inherited]),
          asked,
        ]);
        // Past its list, a deleted source would not be seen.
        if (
          result === null ||
          overflow ||
          sets.some((set) => set.overflow) ||
          (thread.unknownCaller === "heard" && !hears)
        ) {
          works.push({ result: null, sources: keys });
          continue;
        }
        const withheld = await withheldOf(db, sessionId);
        works.push({
          sessionId,
          title,
          result,
          at,
          sources: keys,
          asked,
          folders: [
            ...new Set([...made.folders, ...(made.given?.folders ?? [])]),
          ],
          noOtherMemory:
            made.words_alone &&
            !made.told_of_work &&
            (made.given === null || made.given.folders !== undefined),
          staysPrivate,
          closedToGuests: made.closed_to_guests
            ? { channels: made.told_channel_ids }
            : null,
          foundBySearch: made.found_by_search,
          files: made.files.flatMap(
            ({ turn, path, bytes, sha256, key, version, from }) =>
              (withheld.turn(turn) ?? withheld.output(path, { turn })) === null
                ? [
                    {
                      path,
                      bytes,
                      sha256,
                      object: { key, version },
                      fromSessionIds: [sessionId, ...(from ?? [])],
                    },
                  ]
                : [],
          ),
        });
      }
      return db.transaction((tx) =>
        withoutDeletedSources(tx, workspaceId, works),
      );
    },

    readsFolders: (ask, sources, standings, folders) =>
      readsFolders(
        db,
        ask,
        sources,
        standings,
        slackSessionPlaceParticipation,
        folders,
      ),

    addFile: createPostgresMessageFiles(db).add,
  };
}
