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
import type {
  SessionOutputBodyResult,
  SessionOutputsResult,
} from "../checkpoints/index.ts";
import type { CompanyFileCheck } from "../secrets/index.ts";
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

async function* once(bytes: Uint8Array) {
  yield bytes;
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
  /** Absent, a file is opened whatever it holds. */
  checkFile?: CompanyFileCheck;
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
        return { session_id: sessionId, checkpoint_revision: null, items: [] };
      }
      return {
        session_id: sessionId,
        checkpoint_revision: listed.revision,
        items: listed.outputs.map((output) =>
          "omitted" in output
            ? {
                path: output.path,
                bytes: output.bytes,
                sha256: null,
                omitted: output.omitted,
                lines: null,
              }
            : {
                path: output.path,
                bytes: output.bytes,
                sha256: output.sha256,
                omitted: null,
                lines: output.lines ?? null,
              },
        ),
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
      const { output, body } = opened;
      if (deps.checkFile === undefined) return { body, output };
      // The bytes that were checked are those that go out.
      let whole: Uint8Array | undefined;
      const found = await deps.checkFile({
        sessionId,
        path: output.path,
        size: output.bytes,
        bytes: async () => {
          whole = Buffer.concat(await Array.fromAsync(body));
          return whole;
        },
      });
      if (found !== "clear") {
        throw new SessionServiceError(
          "FORBIDDEN",
          found === "secret"
            ? "This file has a value that a masking rule of the workspace keeps from going out"
            : "This file could not be checked by the workspace's masking rules, so it is not opened",
          undefined,
          { reason_code: `file_${found}` },
        );
      }
      return { body: whole === undefined ? body : once(whole), output };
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
