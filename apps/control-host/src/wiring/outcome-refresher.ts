import { createPostgresTaskCloses, type Database } from "@werft-ai/db";
import { createPostgresEnvironmentScreenStore } from "@werft-ai/db/environments";
import { CONFIG_FILE, createOutcomeRefresher } from "@werft-ai/platform";

/** Reads how the pull requests sessions opened stand now. */
export function wireOutcomeRefresher(
  db: Database,
  deps: Omit<
    Parameters<typeof createOutcomeRefresher>[0],
    "askedFile" | "tasks"
  >,
) {
  const environments = createPostgresEnvironmentScreenStore(db);
  return createOutcomeRefresher({
    ...deps,
    tasks: createPostgresTaskCloses(db),
    askedFile: async (of) =>
      (await environments.asked(of)) ? CONFIG_FILE : null,
  });
}
