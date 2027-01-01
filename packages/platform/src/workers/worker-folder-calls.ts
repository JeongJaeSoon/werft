import type {
  AttemptId,
  MemoryFilesRequest,
  MemoryFilesResponse,
  MemoryHarvestRequest,
  MemoryHarvestResponse,
  SentFilesRequest,
  SentFilesResponse,
  SessionFileAnswer,
  SessionFileRequest,
  SessionId,
  ToldErrorsRequest,
  ToldErrorsResponse,
  WorkerScope,
} from "@werft-ai/contracts";
import type { ToldErrorStore } from "../access-control/ports/told-errors.ts";
import type { WorkerMemory } from "../memory/index.ts";
import type { WorkerSentFiles } from "./ports/sent-files.ts";
import type { WorkerSessionFiles } from "./ports/session-files.ts";
import type { WorkerFence } from "./ports/worker-unit-of-work.ts";

/**
 * The calls that fill the folders beside a worker's workspace, and hand back
 * what a turn changed there. Fenced like every post-claim call: `owned`
 * refuses an attempt that no longer owns the session, before anything is kept
 * for it.
 */
export function workerFolderCalls<Principal>(
  requireScope: (principal: Principal, scope: WorkerScope) => WorkerFence,
  owned: (fence: WorkerFence) => Promise<void>,
  deps: {
    // Absent, no claim names a memory folder and `/memory-files` hands none:
    // every engine's own memory stays off.
    memory?: WorkerMemory;
    // Absent, a turn names no file attached to its message.
    sessionFiles?: WorkerSessionFiles;
    // Absent, no turn has a file to check.
    sentFiles?: WorkerSentFiles;
    // Absent, a command's result says nothing of what was stopped in it.
    toldErrors?: Pick<ToldErrorStore, "ofAttempt">;
  },
) {
  const turnOf = (id: string | null) =>
    id !== null && /^[1-9][0-9]{0,8}$/.test(id) ? Number(id) : null;
  return {
    // The folders of the agent's memory for the attempt to lay out.
    async memoryFiles(
      principal: Principal,
      request: MemoryFilesRequest,
    ): Promise<MemoryFilesResponse> {
      const fence = requireScope(principal, request);
      if (deps.memory === undefined) return { files: [] };
      await owned(fence);
      const { directories, index, files } = await deps.memory.mountFolders(
        fence.sessionId as SessionId,
        fence.attemptId as AttemptId,
      );
      const dropped = await deps.memory.handDropped(
        fence.sessionId as SessionId,
        fence.attemptId as AttemptId,
      );
      return {
        folders: directories,
        index,
        files: files.map((file) => ({
          folder: file.directory,
          path: file.path,
          revision: file.revision,
          body_sha256: file.bodySha256,
          body: file.body,
        })),
        ...(dropped.paths.length > 0 || dropped.more > 0 ? { dropped } : {}),
      };
    },

    // A file attached to a message of the session, read from where it was
    // posted into the session's own objects. Asked of the session's rows, so
    // an attempt is given no file its session was not.
    async sessionFile(
      principal: Principal,
      request: SessionFileRequest,
    ): Promise<SessionFileAnswer> {
      const fence = requireScope(principal, request);
      if (deps.sessionFiles === undefined) {
        return { outcome: "unread", reason: "failed" };
      }
      await owned(fence);
      const sessionId = fence.sessionId as SessionId;
      return request.open === true
        ? deps.sessionFiles.open(
            { sessionId, attemptId: fence.attemptId },
            request.file_id,
          )
        : deps.sessionFiles.store(sessionId, request.file_id);
    },

    // The files a completed turn picked to send, and what its worker made of
    // each. Which are whose is read from their own rows.
    async sentFiles(
      principal: Principal,
      request: SentFilesRequest,
    ): Promise<SentFilesResponse> {
      const fence = requireScope(principal, request);
      const turn = turnOf(request.turn_id);
      if (deps.sentFiles === undefined || turn === null) return { files: [] };
      await owned(fence);
      const of = {
        sessionId: fence.sessionId as SessionId,
        attemptId: fence.attemptId as AttemptId,
        turn,
      };
      if (request.saved !== undefined) {
        return { files: await deps.sentFiles.saved(of, request.saved) };
      }
      if (request.found === undefined) return deps.sentFiles.toCheck(of);
      await deps.sentFiles.checked(of, request.found);
      return { files: [] };
    },

    // What Werft stopped for the attempt while a command of its engine ran.
    async toldErrors(
      principal: Principal,
      request: ToldErrorsRequest,
    ): Promise<ToldErrorsResponse> {
      const fence = requireScope(principal, request);
      if (deps.toldErrors === undefined) return { errors: [] };
      await owned(fence);
      return {
        errors: await deps.toldErrors.ofAttempt(
          fence.attemptId,
          request.since_ms,
          request.max,
        ),
      };
    },

    // What a turn changed in the agent's memory folder. The worker names the
    // turn; whether it may write, and whether it is this attempt's last
    // handed-out turn at all, is read from the turn's own row.
    async memoryHarvest(
      principal: Principal,
      request: MemoryHarvestRequest,
    ): Promise<MemoryHarvestResponse> {
      const fence = requireScope(principal, request);
      if (deps.memory === undefined) return { refused: "memory_off" };
      await owned(fence);
      const turn = turnOf(request.turn_id);
      if (turn === null) return { refused: "no_turn" };
      return deps.memory.harvestTurn(
        {
          sessionId: fence.sessionId as SessionId,
          attemptId: fence.attemptId as AttemptId,
          turn,
        },
        request.files.map((file) => ({
          path: file.path,
          baseRevision: file.base_revision,
          body: file.body,
        })),
        request.unread.map((file) => ({
          path: file.path,
          bytes: file.bytes,
          bodySha256: file.body_sha256,
          reason: file.reason,
        })),
      );
    },
  };
}
