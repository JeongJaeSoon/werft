import { createHash } from "node:crypto";
import {
  type SessionFileAnswer,
  SLACK_FEATURES,
  slackAppCan,
  TURN_FILE_KIND_VALUES,
  TURN_FILES_OBJECT_DIRECTORY,
} from "@werft-ai/contracts";
import {
  createPostgresMessageFiles,
  createPostgresSessionFiles,
  createPostgresSurfaceBindingStore,
  createPostgresThreadFiles,
  type Database,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  createGate,
  keepMessageFile,
  openThreadFile,
  type SecretStore,
  type SurfaceAppStore,
  sessionObjectPrefix,
  type ThreadFileLister,
  type WorkerSessionFiles,
} from "@werft-ai/platform";
import type { createCheckpointObjectStore } from "@werft-ai/storage";
import { createSlackFileReader, slackBotToken } from "./chat-slack.ts";
import { startSentFiles, wireSentFiles } from "./sent-files.ts";
import { slackApiOptions, wireSlackThreadFiles } from "./slack-api.ts";

/** Where a session's files are in the object store, one object a file. */
export const sessionFilesPrefix = (sessionId: string) =>
  `${sessionObjectPrefix(sessionId)}${TURN_FILES_OBJECT_DIRECTORY}/`;

/** Files read at once by this process: each is whole in its memory. */
const READS_AT_ONCE = 3;

/** How often a turn is asked for before it goes out with a file unread. */
const NOTE_TRIES = 5;

/** A stored file, by a key that ends in what the reader found it to be. */
const storedAt = (key: string): SessionFileAnswer => ({
  outcome: "stored",
  key,
  kind: TURN_FILE_KIND_VALUES.find((kind) => key.endsWith(`.${kind}`)) ?? "txt",
});

type SessionFilesDeps = Parameters<typeof wireSessionFiles>[0];

/**
 * A session's files with Slack, both ways: what the agent's tools and the
 * worker gateway have of them, and the loops that post those an agent sends.
 */
export function wireSlackFiles(
  deps: Parameters<typeof startSentFiles>[0] &
    Parameters<typeof wireWorkerSessionFiles>[0],
  outputs: Parameters<typeof wireSentFiles>[1],
  objects:
    | Pick<
        ReturnType<typeof createCheckpointObjectStore>,
        "get" | "head" | "list" | "putImmutable" | "stream"
      >
    | undefined,
) {
  const taken = wireWorkerSessionFiles(deps, objects);
  const sent = wireSentFiles(deps, outputs, objects);
  return {
    tool: { ...taken.tool, ...sent.tool },
    gateway: { ...taken.gateway, ...sent.gateway },
    loops: startSentFiles(deps, objects),
  };
}

/**
 * A session's files: what the agent's tools see its thread's with, and what
 * the worker gateway hands over. None where the install keeps no objects.
 */
function wireWorkerSessionFiles(
  deps: Omit<Parameters<typeof wireSlackThreadFiles>[0], "bindings"> & {
    db: Database;
  },
  objects: SessionFilesDeps["objects"] | undefined,
): {
  tool: { threadFiles?: ThreadFileLister };
  gateway: { sessionFiles?: WorkerSessionFiles };
} {
  if (objects === undefined) return { tool: {}, gateway: {} };
  const { db } = deps;
  const files = createPostgresSessionFiles(db);
  const thread = {
    store: createPostgresThreadFiles(db),
    reader: wireSlackThreadFiles({
      ...deps,
      bindings: createPostgresSurfaceBindingStore(db),
    }),
  };
  return {
    tool: {
      threadFiles: {
        availableTo: async (call) =>
          (await thread.store.threadOf(call)) !== null,
        list: async (call) => {
          const at = await thread.store.threadOf(call);
          return at && thread.reader.read(at);
        },
        has: async (sessionId, fileId) =>
          (await files.reader(sessionId, fileId))?.held === null,
      },
    },
    gateway: {
      sessionFiles: wireSessionFiles({
        files,
        sent: createPostgresMessageFiles(db),
        thread,
        objects,
        apps: deps.appStore,
        secrets: deps.secrets,
        slack: slackApiOptions(deps),
        logger: deps.logger,
      }),
    },
  };
}

/**
 * The files of the messages a session's turns take, kept with the session when
 * a worker first asks: those of Slack read there with the agent's bot token,
 * those sent from the console from their upload.
 */
export function wireSessionFiles(deps: {
  files: ReturnType<typeof createPostgresSessionFiles>;
  sent: Pick<
    ReturnType<typeof createPostgresMessageFiles>,
    "markStored" | "ofSession"
  >;
  thread: Parameters<typeof openThreadFile>[0];
  objects: Pick<
    ReturnType<typeof createCheckpointObjectStore>,
    "list" | "putImmutable" | "stream"
  >;
  apps: Pick<SurfaceAppStore, "findForAgent">;
  secrets: () => Pick<SecretStore, "get">;
  slack: { apiUrl: string; fetch?: typeof fetch };
  logger: Pick<StructuredLogger, "warn">;
}): WorkerSessionFiles {
  const { files } = deps;
  const reader = createSlackFileReader(deps.slack);
  const gate = createGate(READS_AT_ONCE);
  // A worker whose call ran out asks again for a read still under way.
  const reading = new Map<string, Promise<SessionFileAnswer>>();
  // By session: the tries in a row that left a stored file unread.
  const misses = new Map<string, number>();
  // Before the worker has it: a copy it makes goes by this. An empty file is
  // like any other empty one, and says nothing of either.
  const noteGiven = async (
    sessionId: string,
    id: string,
    body: Iterable<Uint8Array> | AsyncIterable<Uint8Array>,
  ) => {
    const digest = createHash("sha256");
    let bytes = 0;
    for await (const chunk of body) {
      digest.update(chunk);
      bytes += chunk.byteLength;
    }
    if (bytes === 0) return;
    await files.noteGiven(sessionId, { id, sha256: digest.digest("hex") });
  };
  const noteObject = async (sessionId: string, id: string, key: string) =>
    noteGiven(sessionId, id, (await deps.objects.stream(key)) ?? []);
  const read: WorkerSessionFiles["store"] = async (sessionId, fileId) => {
    const owner = await files.reader(sessionId, fileId);
    if (owner === null) return { outcome: "unread", reason: "deleted" };
    if (owner.held !== null) {
      return { outcome: "unread", reason: "failed", held: owner.held };
    }
    const sent = await deps.sent.ofSession(sessionId, fileId);
    if (sent !== null) {
      const kept = { store: deps.sent, objects: deps.objects };
      return storedAt(await keepMessageFile(kept, sessionId, sent));
    }
    const prefix = `${sessionFilesPrefix(sessionId)}${fileId}.`;
    const [stored] = await deps.objects.list(prefix);
    if (stored !== undefined) {
      if ((await files.unnoted(sessionId)).has(fileId)) {
        await noteObject(sessionId, fileId, stored);
      }
      return storedAt(stored);
    }
    const app = await deps.apps.findForAgent(owner.workspaceId, owner.agentId);
    const botToken =
      app !== null && slackAppCan(app, SLACK_FEATURES.files)
        ? await slackBotToken(deps.secrets(), owner.workspaceId, app.id)
        : null;
    if (botToken === null) {
      return { outcome: "unread", reason: "no_permission" };
    }
    const got = await gate(async () => {
      const file = await reader.read(botToken, fileId);
      if (file.outcome === "unread") return file;
      const key = `${prefix}${file.kind}`;
      await deps.objects.putImmutable(key, file.bytes);
      await noteGiven(sessionId, fileId, [file.bytes]);
      return storedAt(key);
    });
    if (got.outcome === "unread") return got;
    // Deleted while it was read: the copy is left to the collection.
    if ((await files.reader(sessionId, fileId)) === null) {
      return { outcome: "unread", reason: "deleted" };
    }
    return got;
  };
  const readOnce: WorkerSessionFiles["store"] = (sessionId, fileId) => {
    const key = `${sessionId}/${fileId}`;
    const one =
      reading.get(key) ??
      read(sessionId, fileId).finally(() => reading.delete(key));
    reading.set(key, one);
    return one;
  };
  const failed = (sessionId: string, message: string, error: unknown) =>
    deps.logger.warn(message, {
      session_id: sessionId,
      error_name: error instanceof Error ? error.name : "UnknownError",
    });
  const store: WorkerSessionFiles["store"] = async (sessionId, fileId) => {
    const answer = await readOnce(sessionId, fileId).catch(
      (error): SessionFileAnswer => {
        failed(
          sessionId,
          "A file attached to a session's message was not read",
          error,
        );
        return { outcome: "unread", reason: "failed" };
      },
    );
    // What people are shown of it never holds the file back from the work.
    await files
      .noteUnread(
        sessionId,
        fileId,
        answer.outcome === "unread" ? (answer.held ?? answer.reason) : null,
      )
      .catch((error) =>
        failed(
          sessionId,
          "Whether a session's file was read was not kept",
          error,
        ),
      );
    return answer;
  };
  return {
    upToTurn: (sessionId, turn) => files.upToTurn(sessionId, turn),
    erased: (sessionId) => files.erased(sessionId),
    async noteStored(sessionId) {
      const unnoted = new Set(
        [...(await files.unnoted(sessionId))].flatMap(([id, unread]) =>
          unread ? [] : [id],
        ),
      );
      if (unnoted.size === 0) return;
      const prefix = sessionFilesPrefix(sessionId);
      const unread = new Set<string>();
      let cause: unknown;
      const missed = (ids: Iterable<string>, error: unknown) => {
        for (const id of ids) unread.add(id);
        cause = error;
      };
      const keys = await deps.objects.list(prefix).catch((error) => {
        missed(unnoted, error);
        return [];
      });
      for (const key of keys) {
        const id = key.slice(prefix.length, key.lastIndexOf("."));
        if (!unnoted.has(id)) continue;
        await noteObject(sessionId, id, key).catch((error) =>
          missed([id], error),
        );
      }
      const tries = (misses.get(sessionId) ?? 0) + 1;
      if (unread.size > 0 && tries < NOTE_TRIES) {
        misses.set(sessionId, tries);
        throw cause;
      }
      // The turn waits no longer: what is not known of a file is kept instead.
      for (const id of unread) {
        await files.noteGiven(sessionId, { id, sha256: null });
      }
      misses.delete(sessionId);
      if (unread.size > 0) {
        failed(
          sessionId,
          "Files a session keeps could not be read: a turn went out without a note of what is in them",
          cause,
        );
      }
    },
    store,
    async open(call, fileId) {
      const file = await openThreadFile(deps.thread, call, fileId).catch(
        (error) => {
          failed(
            call.sessionId,
            "A file of a session's thread was not opened",
            error,
          );
          return null;
        },
      );
      if (file === null) return { outcome: "unread", reason: "failed" };
      if (file === "none") return { outcome: "unread", reason: "deleted" };
      const answer = await store(call.sessionId, fileId);
      return answer.outcome === "stored"
        ? { ...answer, name: file.name }
        : answer;
    },
  };
}
