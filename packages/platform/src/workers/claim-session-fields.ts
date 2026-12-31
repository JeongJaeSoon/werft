import type { SessionId, WorkerCapabilities } from "@werft-ai/contracts";
import type { WorkerMemory } from "../memory/index.ts";
import { carriesMemory } from "./memory-wire.ts";

export type ClaimSessionDeps = {
  // Absent, no claim names a memory folder and `/memory-files` hands none:
  // every engine's own memory stays off.
  memory?: WorkerMemory;
};

/** What a claim says of its session's memory folder. */
export async function claimSessionFields(
  deps: ClaimSessionDeps,
  sessionId: string,
  capabilities: WorkerCapabilities | undefined,
): Promise<{ agent_memory?: true }> {
  const agentMemory =
    carriesMemory(capabilities) &&
    (await deps.memory?.sessionMounts(sessionId as SessionId)) === true;
  return agentMemory ? { agent_memory: true } : {};
}
