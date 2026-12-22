import {
  attachmentConfigurationDelivery,
  createPostgresWerftConfigMemory,
  type Database,
} from "@werft-ai/db";
import type { AttachmentConfiguration } from "@werft-ai/platform";
import { wireWerftConfigReads } from "./werft-config-reads.ts";

export function wireAttachmentConfiguration(
  deps: Omit<Parameters<typeof wireWerftConfigReads>[0], "memory"> & {
    db: Database;
  },
): AttachmentConfiguration {
  return {
    read: wireWerftConfigReads({
      ...deps,
      memory: createPostgresWerftConfigMemory(deps.db),
    }),
    deliver: attachmentConfigurationDelivery(deps.db),
  };
}
