import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "../../../..");

/** The migrations the way back undoes, by the names after their times. */
export const ROLE_MIGRATIONS = [
  "_workspace_owner_team_manager",
  "_agent_keeps_live_manager",
  "_owner_recovered_notices",
  "_drop_grants",
  "_names_without_email",
  "_one_kind_of_team",
] as const;

// Where the upgrade's steps are: a release moves them from the first folder
// into the page of the same name in the second.
const GUIDE_FOLDERS = [
  "apps/docs/content/upgrade.d/94S-4026",
  "apps/docs/content/docs/run-server/self-hosting",
];

/** The upgrade guide in each language it is written in. */
export const UPGRADE_GUIDES = [
  "upgrade-compose.mdx",
  "upgrade-compose.en.mdx",
  "upgrade-compose.ja.mdx",
] as const;

/**
 * The SQL a guide gives an operator for going back to the release before the
 * roles took their new names, word for word: what is tested is what they run.
 */
export function wayBackFromRoles(
  guide: (typeof UPGRADE_GUIDES)[number] = UPGRADE_GUIDES[0],
): string {
  const path = GUIDE_FOLDERS.map((folder) => join(root, folder, guide)).find(
    (at) => existsSync(at),
  );
  if (!path) throw new Error(`no ${guide}`);
  const blocks = [
    ...readFileSync(path, "utf8").matchAll(/```sql\n([\s\S]*?)\n```/g),
  ].flatMap(([, sql = ""]) =>
    sql.includes("team_managers_keep_one") ? [sql] : [],
  );
  const [found] = blocks;
  if (!found || blocks.length > 1) throw new Error("one way back is expected");
  return found;
}

// deploy/kind/upgrade.sh names the migrations it ran with the servers stopped:
// prints the SQL when it undoes one of them, else nothing.
if (import.meta.main) {
  const undone = process.argv
    .slice(2)
    .some((ran) => ROLE_MIGRATIONS.some((name) => ran.endsWith(`${name}.sql`)));
  if (undone) console.log(wayBackFromRoles());
}
