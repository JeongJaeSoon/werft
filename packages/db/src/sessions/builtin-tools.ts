import {
  type BuiltinToolPermissions,
  builtinToolPermissionsOf,
  builtinToolsThat,
  canonicalJsonOfJson,
} from "@werft-ai/contracts";
import type { WorkerBinding } from "@werft-ai/platform";
import { eq } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { agentReleases, agents } from "../schema.ts";
import type { AttemptRow, SessionRow } from "./fence.ts";

type SessionAgent = Pick<SessionRow, "agentReleaseId">;

/** What the session's agent keeps of the engine's own tools now. */
export async function agentBuiltinToolsOf(
  tx: Database,
  { agentReleaseId }: SessionAgent,
): Promise<Partial<BuiltinToolPermissions>> {
  if (agentReleaseId === null) return {};
  const [row] = await tx
    .select({ kept: agents.builtinTools })
    .from(agentReleases)
    .innerJoin(agents, eq(agents.id, agentReleases.agentId))
    .where(eq(agentReleases.id, agentReleaseId))
    .limit(1);
  return row?.kept ?? {};
}

type Claimed = Pick<AttemptRow, "builtinTools">;

/** The claim's field: the tools its worker asks about or goes without. */
export function claimedBuiltinTools(
  attempt: Claimed,
): Pick<WorkerBinding, "builtinTools"> {
  const values = builtinToolPermissionsOf(attempt.builtinTools);
  const ask = builtinToolsThat("ask", values);
  const block = builtinToolsThat("block", values);
  return ask.length + block.length === 0
    ? {}
    : { builtinTools: { ask, block } };
}

export const asksAboutBuiltin = (attempt: Claimed, tool: string): boolean =>
  claimedBuiltinTools(attempt).builtinTools?.ask.includes(tool) === true;

/** Whether the agent's values are others than the attempt's worker keeps. */
export async function builtinToolsMoved(
  tx: Database,
  session: SessionAgent,
  attempt: Claimed,
): Promise<boolean> {
  return (
    canonicalJsonOfJson(await agentBuiltinToolsOf(tx, session)) !==
    canonicalJsonOfJson(attempt.builtinTools ?? {})
  );
}
