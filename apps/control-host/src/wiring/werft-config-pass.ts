import {
  claimConfigRead,
  createPostgresWerftConfigMemory,
  type Database,
  notifyRepositoryDocker,
  pendingConfigReads,
} from "@werft-ai/db";
import type { InstalledIsolation } from "@werft-ai/platform";
import { wireWerftConfigReads } from "./werft-config-reads.ts";

/** Only the API has the gate. A missed pass costs at most the scheduler's wait. */
export function startConfigReads(
  deps: Omit<Parameters<typeof wireWerftConfigReads>[0], "memory"> & {
    db: Database;
    installed: InstalledIsolation;
  },
) {
  let running = false;
  const readPendingConfigs = async () => {
    if (running) return;
    running = true;
    try {
      const pending = await pendingConfigReads(deps.db, 100);
      await Promise.all(
        pending.slice(0, 4).map(async ({ key, signaledAt, sessionIds }) => {
          try {
            const checked = await claimConfigRead(
              deps.db,
              key,
              signaledAt,
              async (tx) => {
                if (
                  deps.catalog.repositories[key.repositoryId]?.branch !==
                  key.branch
                )
                  return false;
                const read = wireWerftConfigReads({
                  ...deps,
                  memory: createPostgresWerftConfigMemory(tx),
                });
                await read(key);
                return true;
              },
            );
            if (checked && deps.installed.docker) {
              for (const sessionId of sessionIds)
                await notifyRepositoryDocker(deps.db, {
                  sessionId,
                  repositoryId: key.repositoryId,
                  installed: deps.installed,
                  logger: deps.logger,
                });
            }
          } catch {
            deps.logger.warn("Repository config read failed", {
              repositoryId: key.repositoryId,
            });
          }
        }),
      );
    } catch {
      deps.logger.warn("Pending repository configs not read");
    } finally {
      running = false;
    }
  };
  setInterval(() => void readPendingConfigs(), 500).unref();
}
