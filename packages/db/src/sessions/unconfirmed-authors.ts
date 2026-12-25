import { type TextAuthor, textAuthorsOf } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { turns } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";

// Writers a turn of the session took unconfirmed (`turns.text_authors`),
// because Slack did not say then what they are.

type Named = Extract<TextAuthor, { kind: "slack_user" | "bot" }>;
type Writer = { kind: Named["kind"]; teamId: string; id: string | null };
/** One to ask about, with the channels a bot's posts are in. */
type AskedWriter = Writer & { channelIds: string[] };

const tookUnconfirmed = (sessionId: string) => sql`
  session_id = ${sessionId}::uuid
    AND text_authors @> '[{"standing": "unknown"}]'::jsonb`;

const keyOf = ({ kind, teamId, id }: Writer) =>
  JSON.stringify([kind, teamId, id]);

/**
 * Those Slack can be asked about again, each once. A writer nobody knows is
 * not one, nor is a bot whose post the turn's sources no longer say the
 * channel of: it may be judged by its channels.
 */
export async function unconfirmedAuthors(
  db: Database,
  session: { workspaceId: string; id: string },
  authorsToAsk: (
    db: Database,
    workspaceId: string,
    sources: unknown,
  ) => Promise<AskedWriter[]>,
): Promise<AskedWriter[]> {
  const people = new Map<string, AskedWriter>();
  const bots = new Map<string, AskedWriter | null>();
  for (const turn of rowsOf<{ sources: unknown; text_authors: unknown }>(
    await db.execute(sql`
      SELECT sources, text_authors FROM ${turns}
      WHERE ${tookUnconfirmed(session.id)}`),
  )) {
    const unknown = textAuthorsOf(turn.text_authors).flatMap((author) =>
      (author.kind === "slack_user" || author.kind === "bot") &&
      author.standing === "unknown"
        ? [{ kind: author.kind, teamId: author.team_id, id: author.id }]
        : [],
    );
    const placed = unknown.some(({ kind }) => kind === "bot")
      ? await authorsToAsk(db, session.workspaceId, turn.sources)
      : [];
    for (const author of unknown) {
      const key = keyOf(author);
      if (author.kind === "slack_user") {
        people.set(key, { ...author, channelIds: [] });
        continue;
      }
      const here = placed.find((one) => keyOf(one) === key)?.channelIds;
      const kept = bots.get(key);
      bots.set(
        key,
        here === undefined || kept === null
          ? null
          : {
              ...author,
              channelIds: [...new Set([...(kept?.channelIds ?? []), ...here])],
            },
      );
    }
  }
  return [...people.values(), ...bots.values()].filter((one) => one !== null);
}

/**
 * Writes what Slack said of them since over `unknown`, and over nothing else:
 * one a turn took as a guest or another organization's stays that.
 */
export async function confirmTextAuthors(
  tx: Database,
  sessionId: string,
  standings: readonly (Writer & Pick<Named, "standing">)[],
): Promise<void> {
  const known = standings.filter(({ standing }) => standing !== "unknown");
  if (known.length === 0) return;
  const column = (of: (one: (typeof known)[number]) => string | null) =>
    sql`${sql.param(known.map(of))}::text[]`;
  await tx.execute(sql`
    UPDATE ${turns} SET text_authors = (
      SELECT jsonb_agg(CASE
        WHEN author->>'standing' = 'unknown' AND said.standing IS NOT NULL
          THEN author || jsonb_build_object('standing', said.standing)
        ELSE author END ORDER BY nr)
      FROM jsonb_array_elements(text_authors) WITH ORDINALITY took (author, nr)
      LEFT JOIN unnest(${column((one) => one.kind)},
        ${column((one) => one.teamId)}, ${column((one) => one.id)},
        ${column((one) => one.standing)}) said (kind, team_id, id, standing)
        ON said.kind = author->>'kind' AND said.team_id = author->>'team_id'
        AND said.id IS NOT DISTINCT FROM author->>'id')
    WHERE ${tookUnconfirmed(sessionId)}`);
}
