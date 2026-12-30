import {
  addressAskPart,
  type WerftMcpCall,
  type WerftMcpPart,
} from "../extensions/index.ts";
import { outsidersRead } from "./find-work-part.ts";
import type { SessionPlaceReaders } from "./ports/session-place-readers.ts";
import type { WorkReadStore } from "./ports/work-store.ts";

/** The card about a refused address, for whoever asked the session's turn. */
export const sessionAddressAskPart = (
  deps: Omit<Parameters<typeof addressAskPart>[0], "turnOf"> & {
    reads: Pick<WorkReadStore, "callingTurn">;
    readers: SessionPlaceReaders;
  },
): WerftMcpPart =>
  addressAskPart({
    ...deps,
    async turnOf(call: WerftMcpCall) {
      await deps.readers.settle({ sessionId: call.sessionId });
      const turn = await deps.reads.callingTurn(call);
      return turn && { ...turn, outsiders: outsidersRead(turn.audiences) };
    },
  });
