import { and, eq, inArray } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { slackPeopleKinds } from "../schema.ts";

const CALLED = /<@([UW][A-Z0-9]{1,63})(?:\|[^<>]*)?>/g;

/**
 * The people an agent's words call that Slack told are of the company, whom a
 * post of its may then call. A group, a guest, someone of another company and
 * an account not known stay plain text.
 */
export async function calledMembers(
  db: Database,
  installationId: string,
  text: string,
): Promise<string[]> {
  const ids = [
    ...new Set([...text.matchAll(CALLED)].map(([, id]) => id ?? "")),
  ];
  if (ids.length === 0) return [];
  const p = slackPeopleKinds;
  const members = await db
    .select({ id: p.slackUserId })
    .from(p)
    .where(
      and(
        eq(p.installationId, installationId),
        inArray(p.slackUserId, ids),
        eq(p.kind, "member"),
      ),
    );
  const known = new Set(members.map(({ id }) => id));
  return ids.filter((id) => known.has(id));
}
