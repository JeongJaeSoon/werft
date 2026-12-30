import {
  attachmentConfigurationDelivery,
  createPostgresWerftConfigMemory,
  type Database,
  notifyRepositoryDocker,
} from "@werft-ai/db";
import {
  type AttachmentConfiguration,
  createRepositoryAttachmentService,
  type InstalledIsolation,
} from "@werft-ai/platform";
import { wireWerftConfigReads } from "./werft-config-reads.ts";

type AttachmentConfigurationDeps = Omit<
  Parameters<typeof wireWerftConfigReads>[0],
  "memory"
> & {
  db: Database;
  installed: InstalledIsolation;
};

function wireAttachmentConfiguration(
  deps: AttachmentConfigurationDeps,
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

type AttachmentServiceDeps = Parameters<
  typeof createRepositoryAttachmentService
>[0];

export const wireRepositoryAttachments = (
  deps: AttachmentConfigurationDeps & Pick<AttachmentServiceDeps, "catalog">,
  stores: Pick<AttachmentServiceDeps, "store" | "pins" | "context">,
) =>
  createRepositoryAttachmentService({
    ...stores,
    configuration: wireAttachmentConfiguration(deps),
    catalog: deps.catalog,
  });
