import type { MaskingPreviewTexts } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { sessionShownTo } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { events, sessionProgressNotes, sessions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";

// Every workspace's events share the ids a page is cut from, so a page of a
// quiet workspace holds few texts and is still read by the primary key alone.
const PAGE_EVENTS = 2_000;

/** The oldest event of a page; null where no event is left. */
type PageStart = { id: string | null; at: Date | string | null };

/** What a masking rule is tried on: only what the stored text already shows. */
export function createPostgresMaskingPreviewTexts(
  db: Database,
  pageEvents = PAGE_EVENTS,
): MaskingPreviewTexts {
  return {
    async *pages({ workspaceId, viewer, since }) {
      const shown = sql`${sessions.workspaceId} = ${workspaceId}::uuid
        AND ${sessionShownTo(db, viewer)}`;
      const after = sql`${since.toISOString()}::timestamptz`;

      const n = sessionProgressNotes;
      const notes = rowsOf<{ text: string }>(
        await db.execute(sql`
          SELECT concat_ws(E'\n', ${n.plan}, ${n.now}, ${n.changed}, ${n.learned}, ${n.blockedOn}) AS text
          FROM ${n} JOIN ${sessions} ON ${sessions.id} = ${n.sessionId}
          WHERE ${n.updatedAt} >= ${after} AND ${shown}
          ORDER BY ${n.updatedAt} DESC`),
      ).map(({ text }) => text);

      let before: string | null = null;
      for (let first = true; ; first = false) {
        const [page]: PageStart[] = rowsOf<PageStart>(
          await db.execute(sql`
            SELECT min(e.id)::text AS id, min(e.created_at) AS at
            FROM (
              SELECT ${events.id}, ${events.createdAt} FROM ${events}
              ${before === null ? sql`` : sql`WHERE ${events.id} < ${before}::bigint`}
              ORDER BY ${events.id} DESC LIMIT ${pageEvents}
            ) e`),
        );
        const from: string | null = page?.id ?? null;
        const at = page?.at == null ? since : new Date(page.at);
        // A subagent's words are not an answer anybody was given.
        const answers =
          from === null
            ? []
            : rowsOf<{ text: string }>(
                await db.execute(sql`
                  SELECT ${events.neutral} ->> 'text' AS text
                  FROM ${events} JOIN ${sessions} ON ${sessions.id} = ${events.sessionId}
                  WHERE ${events.id} >= ${from}::bigint
                    ${before === null ? sql`` : sql`AND ${events.id} < ${before}::bigint`}
                    AND ${events.createdAt} >= ${after}
                    AND ${events.type} = 'assistant'
                    AND ${events.payload} ->> 'parent_tool_use_id' IS NULL
                    AND ${events.neutral} ->> 'text' <> ''
                    AND ${shown}
                  ORDER BY ${events.id} DESC`),
              ).map(({ text }) => text);
        const last = from === null || at <= since;
        yield {
          texts: first ? [...notes, ...answers] : answers,
          from: last ? since : at,
        };
        if (last) return;
        before = from;
      }
    },
  };
}
