import { type TextAuthor, UNKNOWN_AUTHOR } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { UUID } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import { requesterRootOf } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";

type AskedTurn = Parameters<typeof requesterRootOf>[0];

/** The text as a uuid, null for one that is none. */
const uuidOr = (text: "who.id" | "who.install") =>
  sql`CASE WHEN ${sql.raw(text)} ~* ${UUID.source} THEN ${sql.raw(text)}::uuid END`;

/**
 * Who asked for the turns, as writers of what the agent read there: the
 * person a turn carries on, the maker of a key or a routine, a bot as one of
 * its team. The agent's own turn is nobody's, and one that names nobody known
 * is an unknown's.
 */
export async function askersOf(
  tx: Database,
  turns: readonly AskedTurn[],
): Promise<TextAuthor[]> {
  const askers = [
    ...new Map(
      turns.map(requesterRootOf).map((root) => {
        const kind = root.requester_kind;
        const id = root.requester_id;
        const auth = root.requester_auth as {
          installation_id?: unknown;
        } | null;
        const install =
          typeof auth?.installation_id === "string"
            ? auth.installation_id
            : null;
        const asker = {
          kind,
          id,
          install: kind === "slack_bot" ? install : null,
        };
        return [JSON.stringify(asker), asker];
      }),
    ).values(),
  ].filter(({ kind }) => kind !== "agent");
  if (askers.length === 0) return [];
  const rows = rowsOf<{
    id: string | null;
    person: string | null;
    team: string | null;
  }>(
    await tx.execute(sql`
      SELECT who.id, CASE who.kind
          WHEN 'user' THEN who.id
          WHEN 'api_key' THEN (SELECT k.created_by_user_id::text FROM api_keys k
            WHERE k.id = ${uuidOr("who.id")})
          WHEN 'routine' THEN (SELECT r.created_by_user_id::text FROM routines r
            WHERE r.id = ${uuidOr("who.id")}) END AS person,
        (SELECT i.team_id FROM slack_installations i
          WHERE i.id = ${uuidOr("who.install")}) AS team
      FROM unnest(${sql.param(askers.map(({ kind }) => kind))}::text[],
        ${sql.param(askers.map(({ id }) => id))}::text[],
        ${sql.param(askers.map(({ install }) => install))}::text[])
        AS who (kind, id, install)`),
  );
  return rows.map(({ id, person, team }): TextAuthor => {
    if (person !== null) return { kind: "user", id: person };
    return team === null
      ? UNKNOWN_AUTHOR
      : { kind: "bot", team_id: team, id, standing: "member" };
  });
}
