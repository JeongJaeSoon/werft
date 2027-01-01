import type {
  BootstrapClaimResponse,
  SessionId,
  WorkerCapabilities,
} from "@werft-ai/contracts";
import type { WorkerMemory } from "../memory/index.ts";
import { carriesMemory } from "./memory-wire.ts";
import type { WorkerBinding } from "./ports/worker-unit-of-work.ts";

export type ClaimSessionDeps = {
  // Absent, no claim names a memory folder and `/memory-files` hands none:
  // every engine's own memory stays off.
  memory?: WorkerMemory;
};

/** What a claim says of its session's memory folder and registered skills. */
export async function claimSessionFields(
  deps: ClaimSessionDeps,
  {
    sessionId,
    registeredSkills = [],
  }: Pick<WorkerBinding, "sessionId" | "registeredSkills">,
  capabilities: WorkerCapabilities | undefined,
): Promise<Pick<BootstrapClaimResponse, "agent_memory" | "registered_skills">> {
  const agentMemory =
    carriesMemory(capabilities) &&
    (await deps.memory?.sessionMounts(sessionId as SessionId)) === true;
  return {
    ...(agentMemory ? { agent_memory: true as const } : {}),
    ...(registeredSkills.length === 0
      ? {}
      : {
          registered_skills: registeredSkills.map(({ repositoryId, path }) => ({
            repository_id: repositoryId,
            path,
          })),
        }),
  };
}
