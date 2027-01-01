import { type MemoryAudience, soleReaderOf } from "../access-control/index.ts";
import {
  type StatusAsk,
  type StatusToolDeps,
  statusTool,
  type WerftMcpCall,
  type WerftMcpPart,
} from "../extensions/index.ts";
import { aloneThere, outsidersRead, personViewer } from "./find-work-part.ts";
import type { SessionPlaceReaders } from "./ports/session-place-readers.ts";
import type { WorkReadStore } from "./ports/work-store.ts";

/** For an ask of the assistant, the person it works for there. */
export function assistantThere(
  audiences: readonly MemoryAudience[],
): Pick<StatusAsk, "assistantOf"> {
  const [first] = audiences;
  return first?.kind === "assistant" &&
    audiences.every(({ kind }) => kind === "assistant")
    ? { assistantOf: first.userId }
    : {};
}

/** `get_status` in a session, of the session itself. */
export function sessionStatusPart(
  deps: Omit<
    StatusToolDeps<WerftMcpCall>,
    "askOf" | "keepRead" | "keepHeard"
  > & {
    reads: Pick<WorkReadStore, "callingTurn" | "openTo" | "keepHeard">;
    readers: SessionPlaceReaders;
  },
): WerftMcpPart {
  /** Whoever reads the session in itself has opened it; the rest are asked of. */
  async function opensTo(
    sessionId: string,
    {
      workspaceId,
      agentId,
      elsewhere,
      askers,
    }: NonNullable<Awaited<ReturnType<WorkReadStore["callingTurn"]>>>,
  ): Promise<boolean> {
    if (elsewhere.length === 0) return true;
    const people = new Set(
      [
        ...askers,
        ...elsewhere.flatMap((audience) => soleReaderOf(audience) ?? []),
      ].map((id) => id.toLowerCase()),
    );
    const viewers = await Promise.all(
      [...people].map((userId) =>
        personViewer(deps.authorization, workspaceId, userId),
      ),
    );
    return deps.reads.openTo(
      { workspaceId, agentId, audiences: elsewhere, viewers },
      sessionId,
    );
  }

  return {
    tools: [
      statusTool<WerftMcpCall>({
        ...deps,
        async keepHeard(call, from) {
          // A turn of its thread's talk may have set a wait it is told of.
          const turnIds = from.flatMap((by) =>
            "turnId" in by ? [by.turnId] : [],
          );
          const sessionIds = from.flatMap((by) =>
            "sessionId" in by && by.sessionId !== call.sessionId
              ? [by.sessionId]
              : [],
          );
          return (
            turnIds.length + sessionIds.length === 0 ||
            deps.reads.keepHeard(call, { turnIds, sessionIds })
          );
        },
        async askOf(call) {
          await deps.readers.settle({ sessionId: call.sessionId });
          const turn = await deps.reads.callingTurn(call);
          if (turn === null) return null;
          const { workspaceId, agentId, audiences, askers, handed } = turn;
          const outsiders = outsidersRead(audiences);
          return {
            workspaceId,
            agentId,
            sessionId: call.sessionId,
            topicId: null,
            // The agent that handed the work on reads its answers too.
            alone: handed ? null : aloneThere(audiences, askers),
            ...assistantThere(audiences),
            outsiders,
            opens: !outsiders && (await opensTo(call.sessionId, turn)),
          };
        },
      }),
    ],
  };
}
