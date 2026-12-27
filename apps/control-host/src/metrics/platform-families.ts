import type { Database } from "@werft-ai/db";
import { readPlatformMetrics } from "@werft-ai/db";
import { InstallationConfigUnavailableError } from "@werft-ai/platform";
import type { installationConfigOf } from "../wiring/installation-config.ts";
import {
  type Family,
  metricFamilies,
  TURN_DURATION_BUCKETS,
} from "./families.ts";

const nullWhileUnread = (error: unknown): null => {
  if (error instanceof InstallationConfigUnavailableError) return null;
  throw error;
};

/** Every figure the database holds, as /metrics shows it and a monitoring tool is sent it. */
export async function readPlatformFamilies(
  db: Database,
  installationConfig: Pick<
    ReturnType<typeof installationConfigOf>,
    "sessionBudget" | "get"
  >,
): Promise<Family[]> {
  return metricFamilies(
    await readPlatformMetrics(db, {
      // The scheduler's budget, so the launch queue counts what it would launch.
      budget: await installationConfig.sessionBudget().catch(nullWhileUnread),
      buckets: TURN_DURATION_BUCKETS,
      storageLimitBytes: await installationConfig
        .get("storage_limit_bytes")
        .catch(nullWhileUnread),
    }),
  );
}
