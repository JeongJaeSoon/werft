import {
  createPostgresHandedFiles,
  createPostgresMessageFiles,
  type Database,
} from "@werft-ai/db";
import {
  createMessageFileService,
  type MessageFileService,
} from "@werft-ai/platform";
import { scratchDirectory } from "./push-space.ts";

type ServiceDeps = Parameters<typeof createMessageFileService>[0];

/** The files of console messages; none where the install keeps no objects. */
export function wireMessageFiles(
  db: Database,
  sessions: ServiceDeps["sessions"],
  objects: ServiceDeps["objects"] | undefined,
  environment: Readonly<Record<string, string | undefined>>,
): MessageFileService | undefined {
  if (objects === undefined) return undefined;
  return createMessageFileService({
    sessions,
    store: createPostgresMessageFiles(db),
    handed: createPostgresHandedFiles(db),
    objects,
    tempRoot: scratchDirectory(environment, "werft-message-files"),
  });
}
