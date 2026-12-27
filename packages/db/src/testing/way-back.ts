import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "../../../..");

/** The migrations the way back undoes, by the names after their times. */
export const ROLE_MIGRATIONS = [
  "_workspace_owner_team_manager",
  "_agent_keeps_live_manager",
  "_owner_recovered_notices",
  "_drop_grants",
] as const;

/** The upgrade guide in each language it is written in. */
export const UPGRADE_GUIDES = [
  "apps/docs/content/docs/run-server/self-hosting/upgrade-compose.mdx",
  "apps/docs/content/docs/run-server/self-hosting/upgrade-compose.en.mdx",
  "apps/docs/content/docs/run-server/self-hosting/upgrade-compose.ja.mdx",
] as const;

/**
 * The SQL a guide gives an operator for going back to the release before the
 * roles took their new names, word for word: what is tested is what they run.
 */
export function wayBackFromRoles(
  guide: (typeof UPGRADE_GUIDES)[number] = UPGRADE_GUIDES[0],
): string {
  const blocks = [
    ...readFileSync(join(root, guide), "utf8").matchAll(
      /```sql\n([\s\S]*?)\n```/g,
    ),
  ].flatMap(([, sql = ""]) =>
    sql.includes("team_managers_keep_one") ? [sql] : [],
  );
  const [found] = blocks;
  if (!found || blocks.length > 1) throw new Error("one way back is expected");
  return found;
}
