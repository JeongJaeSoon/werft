import type { WorkerCapabilities } from "@werft-ai/contracts";
import type { DeliveredInput } from "./ports/worker-unit-of-work.ts";

/**
 * Whether a worker lays the agent's memory folders out and keeps a turn from
 * writing any but its own; any other runs with memory off.
 */
export const carriesMemory = (capabilities: WorkerCapabilities | undefined) =>
  capabilities?.agent_memory === true &&
  capabilities.agent_memory_folders === true;

/** A turn's memory as its input says it. */
export const memoryOnWire = ({
  memoryAccess,
  memoryFolder,
}: Pick<DeliveredInput, "memoryAccess" | "memoryFolder">) => ({
  memory_access: memoryAccess,
  ...(memoryFolder === undefined ? {} : { memory_folder: memoryFolder }),
});
