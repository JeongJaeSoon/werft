import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";

/**
 * A copy of the release `from` that names a repository, and with `github` a
 * pin, as an installation's releases from before the agent's GitHub settings
 * had a row of their own do. No request makes one any more.
 */
export async function pinnedRelease(
  db: Pick<Database, "execute">,
  from: string,
  pinned: { repositoryId?: string; github?: unknown },
): Promise<string> {
  const id = `sha256:${randomUUID().replaceAll("-", "").padEnd(64, "0")}`;
  const over = {
    id,
    ...(pinned.repositoryId === undefined
      ? {}
      : { repository_id: pinned.repositoryId }),
  };
  const pins = pinned.github === undefined ? {} : { github: pinned.github };
  await db.execute(sql`
    INSERT INTO agent_releases
    SELECT (jsonb_populate_record(r, ${JSON.stringify(over)}::jsonb
      || jsonb_build_object(
        'policy_pins', r.policy_pins || ${JSON.stringify(pins)}::jsonb,
        'created_at', clock_timestamp()))).*
    FROM agent_releases r WHERE r.id = ${from}`);
  return id;
}
