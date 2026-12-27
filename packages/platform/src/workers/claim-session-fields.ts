import type {
  HideAsk,
  SessionId,
  WorkerCapabilities,
} from "@werft-ai/contracts";
import type { WorkerMemory } from "../memory/index.ts";
import { carriesMemory } from "./memory-wire.ts";

export type ClaimSessionDeps = {
  // Absent, no claim names a memory folder and `/memory-files` hands none:
  // every engine's own memory stays off.
  memory?: WorkerMemory;
  // Absent, or null for a session, no claim carries `hide_ask`.
  hideAsk?: (sessionId: string) => Promise<HideAsk | null>;
};

/** What a claim says of its session's memory folder and of asking for a hide. */
export async function claimSessionFields(
  deps: ClaimSessionDeps,
  sessionId: string,
  capabilities: WorkerCapabilities | undefined,
): Promise<{ agent_memory?: true; hide_ask?: HideAsk }> {
  const agentMemory =
    carriesMemory(capabilities) &&
    (await deps.memory?.sessionMounts(sessionId as SessionId)) === true;
  // One that cannot be read is left out: the session runs all the same.
  const hideAsk = await deps.hideAsk?.(sessionId).catch(() => null);
  return {
    ...(agentMemory ? { agent_memory: true } : {}),
    ...(hideAsk == null ? {} : { hide_ask: hideAsk }),
  };
}
