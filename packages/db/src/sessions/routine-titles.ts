import type { SessionViewer } from "@werft-ai/platform";
import { and, inArray, type SQL, type SQLWrapper, sql } from "drizzle-orm";
import { insideAgent } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import type { SessionRowName } from "./session-projections.ts";

type TitleViewer = Pick<SessionViewer, "userId" | "apiKeyId">;

/**
 * Who a session's title is told to: `viewer`, or whoever reads the Slack
 * channel it is `posted` to, where a routine's runs are named to all.
 */
export type TitleReader = { db: Database; viewer: TitleViewer } | "posted";

/**
 * Whether the title of the outer statement's `session` row is the name of the
 * routine that opened it, and `viewer` may not know of that routine: only a
 * person signed in who is inside its agent may (`agent.read`). A person's
 * rename is theirs and is shown: its time is on the row, or, for one an API
 * from before that column wrote, the title is in a status event. A session
 * with neither reads as never renamed.
 */
export function routineTitleWithheld(
  db: Database,
  viewer: TitleViewer,
  session: SessionRowName = "sessions",
): SQL<boolean> {
  const s = sql.raw(session);
  const inside =
    viewer.userId === null || viewer.apiKeyId !== null
      ? sql`false`
      : sql`EXISTS (SELECT 1 FROM agent_releases title_release
          WHERE title_release.id = ${s}.agent_release_id
            AND ${insideAgent(db, sql`${s}.workspace_id`, viewer.userId, sql`title_release.agent_id`)})`;
  return sql<boolean>`(${s}.requester_kind IS NOT DISTINCT FROM 'routine'
    AND ${s}.title_renamed_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM events title_event
      WHERE title_event.session_id = ${s}.id AND title_event.type = 'status'
        AND title_event.payload ? 'title')
    AND NOT ${inside})`;
}

/**
 * What an achievement of the outer statement's `session` row is called. One
 * counted for the conversation keeps a copy of the title the session had,
 * which in a routine's session is the routine's name: `viewer` is told the
 * session's title as it stands, or the rule's in its place.
 */
export function achievementTitle(
  db: Database,
  viewer: TitleViewer,
  session: SessionRowName,
  of: { title: SQLWrapper; evidenceKind: SQLWrapper; ruleTitle: SQLWrapper },
): SQL<string> {
  const s = sql.raw(session);
  return sql<string>`(CASE
    WHEN ${of.evidenceKind} <> 'conversation'
      OR ${s}.requester_kind IS DISTINCT FROM 'routine' THEN ${of.title}
    WHEN ${routineTitleWithheld(db, viewer, session)} THEN ${of.ruleTitle}
    ELSE COALESCE(${s}.title, ${of.ruleTitle}) END)`;
}

/** Those of the sessions `ids` whose title `viewer` is not told. */
export async function routineTitlesWithheld(
  db: Database,
  viewer: TitleViewer,
  ids: readonly string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(
      and(inArray(sessions.id, [...ids]), routineTitleWithheld(db, viewer)),
    );
  return new Set(rows.map(({ id }) => id));
}
