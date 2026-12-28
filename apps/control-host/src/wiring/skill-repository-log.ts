import type { StructuredLogger } from "@werft-ai/observability";
import type { createSkillRepositoryService } from "@werft-ai/platform";

type Reports = Pick<
  Parameters<typeof createSkillRepositoryService>[0],
  "failed" | "skipped" | "unguarded"
>;

/** What the skill repository service reports, as log lines. */
export function skillRepositoryLog(
  logger: Pick<StructuredLogger, "info" | "warn">,
): Reports {
  return {
    // No error message: a store's can quote what a check found in a file.
    failed: (error, fields) =>
      logger.warn("A skill repository check failed", {
        ...fields,
        error_name: error instanceof Error ? error.name : typeof error,
      }),
    skipped: (fields) =>
      logger.info(
        "A skill repository check skipped skills whose tree already passed",
        fields,
      ),
    unguarded: (fields) =>
      logger.info(
        "A skill repository write came without If-Match, so no generation was checked",
        fields,
      ),
  };
}
