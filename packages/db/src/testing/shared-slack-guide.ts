import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { UPGRADE_GUIDES } from "./way-back.ts";

// A release moves the steps from the first folder into the second's page.
const GUIDE_FOLDERS = [
  "apps/docs/content/upgrade.d/94S-4217",
  "apps/docs/content/docs/run-server/self-hosting",
];

/**
 * What the guide has an operator ask before the upgrade, word for word: which
 * agents share a Slack bot token.
 */
export function sharedSlackSql(guide: (typeof UPGRADE_GUIDES)[number]): string {
  const path = GUIDE_FOLDERS.map((folder) =>
    join(import.meta.dir, "../../../..", folder, guide),
  ).find((at) => existsSync(at));
  if (!path) throw new Error(`no ${guide}`);
  const found = [
    ...readFileSync(path, "utf8").matchAll(/```sql\n([\s\S]*?)\n```/g),
  ].flatMap(([, sql = ""]) =>
    sql.includes("FROM agent_identities i") ? [sql] : [],
  );
  if (found.length !== 1) throw new Error("one question is expected");
  return found[0] ?? "";
}
