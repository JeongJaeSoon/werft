import type { ConsoleSessionChange } from "@werft-ai/contracts";
import type { Caller, ReadingPolicy } from "../access-control/index.ts";
import type { SessionViewer } from "./ports/session-share-store.ts";
import { viewerFor, viewerOf } from "./session-viewer.ts";

/** The reads behind the console's stream. */
export interface ConsoleChangeReader {
  /** The owners `sessionIds` belong to, each once. */
  ownersOf(sessionIds: readonly string[]): Promise<string[]>;
  /**
   * For each of `viewers`, in order, how those of the owner's `sessionIds`
   * it sees stand now, by the predicate GET /v1/sessions lists with. One
   * statement for them all.
   */
  changesFor(
    ownerId: string,
    sessionIds: readonly string[],
    viewers: readonly SessionViewer[],
  ): Promise<ConsoleSessionChange[][]>;
}

export interface ConsoleChanges {
  ownersOf(sessionIds: readonly string[]): Promise<string[]>;
  /**
   * For each of `callers`, in order, how the sessions of `sessionIds` it sees
   * stand now; nothing for a caller of another owner.
   */
  changesFor(
    ownerId: string,
    sessionIds: readonly string[],
    callers: readonly Caller[],
  ): Promise<ConsoleSessionChange[][]>;
}

const identityOf = (caller: Caller) => {
  const viewer = viewerOf(caller);
  return `${viewer.userId}/${viewer.apiKeyId}/${viewer.keyAgentId}`;
};

export function createConsoleChanges(deps: {
  authorization: Pick<ReadingPolicy, "privateChannelsOf" | "forOneRead">;
  reader: ConsoleChangeReader;
}): ConsoleChanges {
  return {
    ownersOf: (sessionIds) =>
      sessionIds.length === 0
        ? Promise.resolve([])
        : deps.reader.ownersOf(sessionIds),

    async changesFor(ownerId, sessionIds, callers) {
      // A person's tabs share one viewer, judged once.
      const at = new Map<string, number>();
      const unique: Caller[] = [];
      for (const caller of callers) {
        const identity = identityOf(caller);
        if (caller.ownerId !== ownerId || at.has(identity)) continue;
        at.set(identity, unique.length);
        unique.push(caller);
      }
      if (unique.length === 0 || sessionIds.length === 0) {
        return callers.map(() => []);
      }
      // One read a delivery, so the next one follows what was taken away.
      const reading = deps.authorization.forOneRead?.() ?? deps.authorization;
      const viewers = await Promise.all(
        unique.map(async (caller) => (await viewerFor(reading, caller)).viewer),
      );
      const read = await deps.reader.changesFor(ownerId, sessionIds, viewers);
      return callers.map((caller) => {
        if (caller.ownerId !== ownerId) return [];
        return read[at.get(identityOf(caller)) ?? -1] ?? [];
      });
    },
  };
}
