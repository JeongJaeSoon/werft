import type { createPostgresScheduledWork, Database } from "@werft-ai/db";
import { routineNameFor, type ToldRoutine } from "@werft-ai/platform";
import { wireCompanyMasking } from "./masking-rules.ts";

/**
 * The agent's routines as the agent is told of them: each name with what the
 * masking rules find hidden, whoever asks. It names one by its id.
 */
export async function toldRoutines(
  db: Database,
  stored: Pick<ReturnType<typeof createPostgresScheduledWork>, "routines">,
  workspaceId: string,
  agentId: string,
): Promise<ToldRoutine[]> {
  const { checked } = wireCompanyMasking(db);
  const routines = await stored.routines(workspaceId, agentId);
  return Promise.all(
    routines.map(async (routine) => ({
      ...routine,
      name: await routineNameFor(
        checked,
        workspaceId,
        { name: routine.name, nameShownTo: null },
        null,
      ),
    })),
  );
}
