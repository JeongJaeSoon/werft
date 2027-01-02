import type {
  ListSessionCheckpointsQuery,
  ListSessionCheckpointsResponse,
  ListSessionOutputsResponse,
} from "@werft-ai/contracts";
import type { StoredOutput } from "@werft-ai/runtime-core";
import {
  type Caller,
  NOT_FOUND,
  SessionServiceError,
} from "../access-control/index.ts";
import {
  isStored,
  type SessionOutputBodyResult,
  type SessionOutputsResult,
} from "../checkpoints/index.ts";
import type { SessionService } from "./session-service.ts";

export interface SessionOutputSource {
  readOutputs(sessionId: string): Promise<SessionOutputsResult>;
  openOutput(sessionId: string, path: string): Promise<SessionOutputBodyResult>;
}

/** A session id `getSession` showed the caller; the source reads no other. */
export type ReadableSessionId = string & {
  readonly __brand: "ReadableSessionId";
};

export interface CheckpointHistorySource {
  /** Null when the session is gone; a cursor it did not issue throws. */
  listCheckpoints(
    sessionId: ReadableSessionId,
    query: ListSessionCheckpointsQuery,
  ): Promise<ListSessionCheckpointsResponse | null>;
}

/**
 * What a session's checkpoints hold: the `out/` files its latest committed
 * checkpoint lists and their bytes, and every checkpoint with what it
 * changed. Whoever may read the session may read them, and is refused
 * exactly as `getSession` would refuse them.
 */
export function createSessionOutputService(deps: {
  sessions: Pick<SessionService, "getSession">;
  source: SessionOutputSource & CheckpointHistorySource;
}) {
  const { sessions, source } = deps;

  async function requireReadable(
    actor: Caller,
    sessionId: string,
  ): Promise<ReadableSessionId> {
    await sessions.getSession(actor, sessionId);
    return sessionId as ReadableSessionId;
  }

  function unavailable(reason: string): never {
    throw new SessionServiceError(
      "CHECKPOINT_UNAVAILABLE",
      `The session's latest checkpoint cannot be read: ${reason}`,
    );
  }

  return {
    async listOutputs(
      actor: Caller,
      sessionId: string,
    ): Promise<ListSessionOutputsResponse> {
      await requireReadable(actor, sessionId);
      const listed = await source.readOutputs(sessionId);
      if (listed.status === "unavailable") unavailable(listed.reason);
      if (listed.status === "none") {
        return {
          session_id: sessionId,
          checkpoint_revision: null,
          items: [],
          withheld: listed.withheld ?? null,
        };
      }
      return {
        session_id: sessionId,
        checkpoint_revision: listed.revision,
        withheld: listed.withheld ?? null,
        items: listed.outputs.map((output) => ({
          path: output.path,
          bytes: output.bytes,
          ...(isStored(output)
            ? {
                sha256: output.sha256,
                omitted: null,
                lines: output.lines ?? null,
              }
            : {
                sha256: null,
                omitted: "omitted" in output ? output.omitted : null,
                lines: null,
                ...("expired" in output && { expired: true as const }),
              }),
        })),
      };
    },

    async openOutput(
      actor: Caller,
      sessionId: string,
      path: string,
    ): Promise<{ body: AsyncIterable<Uint8Array>; output: StoredOutput }> {
      await requireReadable(actor, sessionId);
      const opened = await source.openOutput(sessionId, path);
      if (opened.status === "unavailable") unavailable(opened.reason);
      if (opened.status === "missing") {
        throw NOT_FOUND();
      }
      if (opened.status === "lost") {
        throw new SessionServiceError(
          "CHECKPOINT_UNAVAILABLE",
          `The file ${path} is no longer in the object store and cannot be downloaded. The session itself continues as it was.`,
        );
      }
      return { body: opened.body, output: opened.output };
    },

    async listCheckpoints(
      actor: Caller,
      sessionId: string,
      query: ListSessionCheckpointsQuery,
    ): Promise<ListSessionCheckpointsResponse> {
      const readable = await requireReadable(actor, sessionId);
      const listed = await source.listCheckpoints(readable, query);
      if (listed === null) throw NOT_FOUND();
      return listed;
    },
  };
}

export type SessionOutputService = ReturnType<
  typeof createSessionOutputService
>;
