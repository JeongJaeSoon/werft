import {
  createPostgresWorkReadStore,
  createPostgresWorkStore,
  type Database,
} from "@werft-ai/db";
import { createWorkFinder, findWorkPart } from "@werft-ai/platform";

type PartDeps = Parameters<typeof findWorkPart>[0];

/**
 * An agent's own past and present work, found by one judgment of who reads
 * the answer: as the tool of its sessions, and what its conversations' turns
 * call the same tool with.
 */
export function wireWorkFinding({
  db,
  events,
  consoleOrigin,
  ...asked
}: Pick<PartDeps, "authorization" | "readers"> &
  Omit<Parameters<typeof createWorkFinder>[0], "store"> & { db: Database }) {
  const deps = {
    ...asked,
    finder: createWorkFinder({
      store: createPostgresWorkStore(db),
      events,
      consoleOrigin,
    }),
    reads: createPostgresWorkReadStore(db),
  };
  return { deps, part: findWorkPart(deps) };
}
