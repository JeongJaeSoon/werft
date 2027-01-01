import {
  type ClaimCatalog,
  type InstalledEngine,
  placementRefusal,
  runtimeShipped,
  type SessionPlacement,
} from "@werft-ai/platform";
import { eq } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { workerLaunches } from "../schema.ts";
import { specConnectionId } from "./egress-authorize.ts";
import type { AttemptRow, SessionRow } from "./fence.ts";
import { specRuntime } from "./spec-runtime.ts";

export type RunnableFields = Pick<
  SessionRow,
  | "runtimeSpec"
  | "model"
  | "repositoryMode"
  | "repositoryId"
  | "repoUrl"
  | "branch"
>;

/** The session row as `placementRefusal` reads it. */
export function placementOf(session: RunnableFields): SessionPlacement {
  return {
    connectionId: specConnectionId(session),
    model: session.model,
    runtime: specRuntime(session),
    repository:
      session.repositoryMode === "none"
        ? null
        : {
            id: session.repositoryId,
            url: session.repoUrl,
            branch: session.branch,
          },
  };
}

/**
 * Whether this host runs the session as it was created, with no model move
 * applied. `runnableCondition` is its SQL form.
 */
export function runsHere(
  session: RunnableFields,
  runnable: ClaimCatalog,
): boolean {
  return placementRefusal(placementOf(session), runnable) === null;
}

/** Whether the session's model left its connection's list. */
export const modelRemoved = (
  session: RunnableFields,
  runnable: ClaimCatalog,
): boolean =>
  placementRefusal(placementOf(session), runnable) === "model_removed";

/**
 * Whether this host runs the session's runtime as its stored spec names it,
 * and, once a checkpoint named its engine, that engine.
 */
export function runtimeRunsHere(
  session: SessionRow,
  runnable: ClaimCatalog,
  installed: readonly InstalledEngine[] | undefined,
): boolean {
  const runtime = specRuntime(session);
  if (runtime === null || !runtimeShipped(runnable, runtime)) return false;
  return (
    installed === undefined ||
    session.runtimeEngine === null ||
    installed.some((each) => each.engine === session.runtimeEngine)
  );
}

export async function engineUninstalled(
  tx: Database,
  fenced: { session: SessionRow; attempt: AttemptRow },
  installed: readonly InstalledEngine[] | undefined,
): Promise<boolean> {
  if (installed === undefined) return false;
  // Read raw from the stored spec: a session of a removed runtime has no
  // engine on its row or launch until its first checkpoint.
  const runtime = specRuntime(fenced.session);
  if (
    runtime !== null &&
    !installed.some((each) => each.runtime === runtime.kind)
  ) {
    return true;
  }
  const known = (engine: string | null) =>
    engine === null || installed.some((each) => each.engine === engine);
  if (!known(fenced.session.runtimeEngine)) return true;
  const [launch] = await tx
    .select({ engine: workerLaunches.runtimeEngine })
    .from(workerLaunches)
    .where(eq(workerLaunches.claimedAttemptId, fenced.attempt.id))
    .limit(1);
  return launch !== undefined && !known(launch.engine);
}
