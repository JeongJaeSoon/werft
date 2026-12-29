import {
  createPostgresHandedFiles,
  createPostgresMessageFiles,
  type Database,
} from "@werft-ai/db";
import { createMessageFileService } from "@werft-ai/platform";
import type { ApiRouter } from "../api/app.ts";
import { registerMessageFileRoutes } from "../api/routes/sessions/files.ts";
import { registerSessionOutputRoutes } from "../api/routes/sessions/outputs.ts";
import { scratchDirectory } from "./push-space.ts";

type ServiceDeps = Parameters<typeof createMessageFileService>[0];

/**
 * A session's files: its outputs, and those of its messages, whose routes are
 * absent where the install keeps no objects.
 */
export function registerFileRoutes(
  router: ApiRouter,
  outputs: Parameters<typeof registerSessionOutputRoutes>[1],
  db: Database,
  {
    objects,
    ...deps
  }: Pick<ServiceDeps, "sessions"> & {
    checkFile: NonNullable<ServiceDeps["checkFile"]>;
    objects: ServiceDeps["objects"] | undefined;
  },
): void {
  registerSessionOutputRoutes(router, outputs);
  if (objects === undefined) return;
  registerMessageFileRoutes(
    router,
    createMessageFileService({
      ...deps,
      store: createPostgresMessageFiles(db),
      handed: createPostgresHandedFiles(db),
      objects,
      tempRoot: scratchDirectory(process.env, "werft-message-files"),
    }),
  );
}
