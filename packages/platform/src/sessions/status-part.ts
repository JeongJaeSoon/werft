import {
  type StatusToolDeps,
  statusTool,
  type WerftMcpCall,
  type WerftMcpPart,
} from "../extensions/index.ts";
import type { MemoryAudience } from "../memory/index.ts";
import { outsidersRead } from "./find-work-part.ts";
import type { SessionPlaceReaders } from "./ports/session-place-readers.ts";
import type { WorkReadStore } from "./ports/work-store.ts";

/** Who asked, when they alone read what is said there; null otherwise. */
export function aloneThere(
  audiences: readonly MemoryAudience[],
  askers: readonly string[],
): string | null {
  const [asker, ...others] = new Set(askers.map((id) => id.toLowerCase()));
  return asker !== undefined &&
    others.length === 0 &&
    audiences.length > 0 &&
    audiences.every(
      (audience) =>
        audience.kind === "person" && audience.userId.toLowerCase() === asker,
    )
    ? asker
    : null;
}

/** `get_status` in a session, of the session itself. */
export function sessionStatusPart(
  deps: Omit<StatusToolDeps<WerftMcpCall>, "askOf"> & {
    reads: Pick<WorkReadStore, "callingTurn">;
    readers: SessionPlaceReaders;
  },
): WerftMcpPart {
  return {
    tools: [
      statusTool<WerftMcpCall>({
        ...deps,
        async askOf(call) {
          await deps.readers.settle({ sessionId: call.sessionId });
          const turn = await deps.reads.callingTurn(call);
          if (turn === null) return null;
          const { workspaceId, agentId, audiences, askers, handed } = turn;
          return {
            workspaceId,
            agentId,
            sessionId: call.sessionId,
            topicId: null,
            // The agent that handed the work on reads its answers too.
            alone: handed ? null : aloneThere(audiences, askers),
            outsiders: outsidersRead(audiences),
          };
        },
      }),
    ],
  };
}
