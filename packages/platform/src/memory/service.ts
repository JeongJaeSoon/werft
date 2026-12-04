import type {
  AgentId,
  AttemptId,
  MemoryDropped,
  SessionId,
  WorkspaceId,
} from "@werft-ai/contracts";
import { maskSecrets } from "../text-checks.ts";
import { checkMemoryFile } from "./harvest-checks.ts";
import type {
  CheckedMemoryFile,
  MemoryActionResult,
  MemoryFile,
  MemoryFileAction,
  MemoryHarvestResult,
  MemoryStore,
  MemoryTurnRef,
  MemoryUnreadFile,
} from "./ports/memory-store.ts";

export type MemoryHandedFile = Omit<CheckedMemoryFile, "verdict">;

export function createMemoryService(store: MemoryStore) {
  /**
   * A revision a person brings back passes the content checks again: the
   * secret shapes may have grown since it was written. A held one may still
   * hold its instruction pattern; that is what the person read and let in.
   */
  async function recheck(
    input: MemoryFileAction & { revision: number },
    allowHeld: boolean,
  ): Promise<MemoryActionResult | null> {
    const read = await store.revision(
      input.workspaceId,
      input.agentId,
      input.documentId,
      input.revision,
    );
    if (read === null) return { outcome: "not_found" };
    const verdict = checkMemoryFile({
      path: read.path,
      body: read.body,
      variableValues: [],
    });
    if (verdict.kind === "refused") {
      return { outcome: "refused", reason: verdict.reason };
    }
    if (verdict.kind === "quarantined" && !allowHeld) {
      return { outcome: "refused", reason: "not_clean" };
    }
    return null;
  }

  async function folder(
    workspaceId: WorkspaceId,
    agentId: AgentId,
  ): Promise<MemoryFile[]> {
    const files = await store.folder(workspaceId, agentId);
    // Secret shapes found after a body was taken are masked on the way out.
    return files.map((file) => ({ ...file, body: maskSecrets(file.body) }));
  }

  async function harvest(
    turn: MemoryTurnRef,
    files: readonly MemoryHandedFile[],
    unread: readonly MemoryUnreadFile[] = [],
  ): Promise<MemoryHarvestResult> {
    const variableValues = await store.turnVariableValues(turn);
    const checked = files.map(
      (file): CheckedMemoryFile => ({
        ...file,
        verdict:
          file.body === null
            ? null
            : checkMemoryFile({
                path: file.path,
                body: file.body,
                variableValues,
              }),
      }),
    );
    const result = await store.harvest(turn, checked, variableValues, unread);
    if ("refused" in result) return result;
    // A file handed back holds other sessions' lines: masked as a mounted
    // one is.
    return {
      files: result.files.map((file) =>
        file.outcome === "accepted" && file.body !== null
          ? { ...file, body: maskSecrets(file.body) }
          : file.outcome === "refused" && file.current !== undefined
            ? {
                ...file,
                current: {
                  ...file.current,
                  body: maskSecrets(file.current.body),
                },
              }
            : file,
      ),
    };
  }

  return {
    folder,

    /** Whether an attempt of the session lays a folder out: its agent's memory is on. */
    async sessionMounts(sessionId: SessionId): Promise<boolean> {
      const agent = await store.sessionAgent(sessionId);
      return agent !== null && agent.access !== "off";
    },

    /**
     * The folder an attempt of the session lays out, with the revisions
     * handed over kept as its mount; empty while the agent's memory is off.
     */
    async mountFolder(
      sessionId: SessionId,
      attemptId: AttemptId,
    ): Promise<MemoryFile[]> {
      const agent = await store.sessionAgent(sessionId);
      if (agent === null || agent.access === "off") return [];
      const files = await folder(agent.workspaceId, agent.agentId);
      await store.recordMount(attemptId, files);
      return files;
    },

    /**
     * What the session keeps of files its earlier attempts could not tell,
     * for the attempt mounting its folder; nothing while its memory is off.
     */
    async handDropped(
      sessionId: SessionId,
      attemptId: AttemptId,
    ): Promise<MemoryDropped> {
      const agent = await store.sessionAgent(sessionId);
      if (agent === null || agent.access === "off") {
        return { paths: [], more: 0 };
      }
      return store.handDropped(sessionId, attemptId);
    },

    recordDropped: store.recordDropped,

    /** The folder a conversation turn of the agent reads; null while its memory is off. */
    async conversationFolder(
      workspaceId: WorkspaceId,
      agentId: AgentId,
    ): Promise<MemoryFile[] | null> {
      const access = await store.conversationAccess(workspaceId, agentId);
      return access === "off" ? null : folder(workspaceId, agentId);
    },

    /**
     * What an attempt hands in at the end of a turn of its session. A
     * session with no agent has no folder to hand anything in to.
     */
    async harvestTurn(
      turn: Omit<MemoryTurnRef, "agentId">,
      files: readonly MemoryHandedFile[],
      unread: readonly MemoryUnreadFile[],
    ): Promise<MemoryHarvestResult> {
      const agent = await store.sessionAgent(turn.sessionId);
      if (agent === null) return { refused: "no_turn" };
      return harvest({ ...turn, agentId: agent.agentId }, files, unread);
    },

    harvest,

    recordMount: store.recordMount,

    async revertFile(input: MemoryFileAction & { revision: number }) {
      return (await recheck(input, false)) ?? store.revertFile(input);
    },

    async releaseFile(input: MemoryFileAction & { revision: number }) {
      return (await recheck(input, true)) ?? store.releaseFile(input);
    },

    purgeFile: (input: MemoryFileAction) => store.purgeFile(input),
  };
}

export type MemoryService = ReturnType<typeof createMemoryService>;
