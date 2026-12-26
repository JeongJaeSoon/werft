import type { StructuredLogger } from "@werft-ai/observability";
import {
  type createSkillRepositoryService,
  SKILL_DAILY_CHECK_PASS_MS,
} from "@werft-ai/platform";

/** A repository's listing and every skill switched on in it, about once a day. */
export function startDailySkillCheck(
  repositories:
    | Pick<ReturnType<typeof createSkillRepositoryService>, "daily">
    | undefined,
  logger: Pick<StructuredLogger, "warn">,
): void {
  if (repositories === undefined) return;
  const daily = () => {
    void repositories.daily().catch((error: unknown) =>
      logger.warn("The daily skill repository check failed", {
        error_name: error instanceof Error ? error.name : typeof error,
      }),
    );
  };
  setInterval(daily, SKILL_DAILY_CHECK_PASS_MS).unref();
}
