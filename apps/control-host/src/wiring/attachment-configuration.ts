import {
  attachmentConfigurationDelivery,
  createPostgresWerftConfigMemory,
  type Database,
  notifyRepositoryDocker,
} from "@werft-ai/db";
import type {
  AttachmentConfiguration,
  InstalledIsolation,
} from "@werft-ai/platform";
import { wireWerftConfigReads } from "./werft-config-reads.ts";

export function wireAttachmentConfiguration(
  deps: Omit<Parameters<typeof wireWerftConfigReads>[0], "memory"> & {
    db: Database;
    installed: InstalledIsolation;
  },
): AttachmentConfiguration {
  const read = wireWerftConfigReads({
    ...deps,
    memory: createPostgresWerftConfigMemory(deps.db),
  });
  return {
    async read(key, sessionId) {
      const result = await read(key);
      await notifyRepositoryDocker(deps.db, {
        sessionId,
        repositoryId: key.repositoryId,
        installed: deps.installed,
        logger: deps.logger,
      });
      return result;
    },
    deliver: attachmentConfigurationDelivery(deps.db),
  };
}
