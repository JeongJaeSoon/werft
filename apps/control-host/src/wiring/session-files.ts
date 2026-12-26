import {
  SLACK_FEATURES,
  slackAppCan,
  TURN_FILE_KIND_VALUES,
  TURN_FILES_OBJECT_DIRECTORY,
} from "@werft-ai/contracts";
import { createPostgresSessionFiles, type Database } from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type SecretStore,
  type SurfaceAppStore,
  sessionObjectPrefix,
  type WorkerSessionFiles,
} from "@werft-ai/platform";
import type { createCheckpointObjectStore } from "@werft-ai/storage";
import { createSlackFileReader, slackBotToken } from "./chat-slack.ts";
import { slackApiOptions } from "./slack-api.ts";

/** Where a session's files are in the object store, one object a file. */
export const sessionFilesPrefix = (sessionId: string) =>
  `${sessionObjectPrefix(sessionId)}${TURN_FILES_OBJECT_DIRECTORY}/`;

type SessionFilesDeps = Parameters<typeof wireSessionFiles>[0];

/** The worker gateway's files; none where the install keeps no objects. */
export const wireWorkerSessionFiles = (
  deps: Pick<SessionFilesDeps, "secrets" | "logger"> & {
    db: Database;
    appStore: SessionFilesDeps["apps"];
    apiUrl: string;
    fetch?: typeof fetch;
  },
  objects: SessionFilesDeps["objects"] | undefined,
): { sessionFiles?: WorkerSessionFiles } =>
  objects === undefined
    ? {}
    : {
        sessionFiles: wireSessionFiles({
          files: createPostgresSessionFiles(deps.db),
          objects,
          apps: deps.appStore,
          secrets: deps.secrets,
          slack: slackApiOptions(deps),
          logger: deps.logger,
        }),
      };

/**
 * The files of the Slack messages a session's turns take, read from Slack with
 * the agent's bot token when a worker first asks and kept with the session.
 */
export function wireSessionFiles(deps: {
  files: ReturnType<typeof createPostgresSessionFiles>;
  objects: Pick<
    ReturnType<typeof createCheckpointObjectStore>,
    "list" | "putImmutable"
  >;
  apps: Pick<SurfaceAppStore, "findForAgent">;
  secrets: () => Pick<SecretStore, "get">;
  slack: { apiUrl: string; fetch?: typeof fetch };
  logger: Pick<StructuredLogger, "warn">;
}): WorkerSessionFiles {
  const { files } = deps;
  const reader = createSlackFileReader(deps.slack);
  const read: WorkerSessionFiles["store"] = async (sessionId, fileId) => {
    const owner = await files.reader(sessionId, fileId);
    if (owner === null) return { outcome: "unread", reason: "deleted" };
    const prefix = `${sessionFilesPrefix(sessionId)}${fileId}.`;
    const [stored] = await deps.objects.list(prefix);
    const kind = TURN_FILE_KIND_VALUES.find(
      (one) => stored === `${prefix}${one}`,
    );
    if (stored !== undefined && kind !== undefined) {
      return { outcome: "stored", key: stored, kind };
    }
    const app = await deps.apps.findForAgent(owner.workspaceId, owner.agentId);
    const botToken =
      app !== null && slackAppCan(app, SLACK_FEATURES.files)
        ? await slackBotToken(deps.secrets(), owner.workspaceId, app.id)
        : null;
    if (botToken === null) {
      return { outcome: "unread", reason: "no_permission" };
    }
    const got = await reader.read(botToken, fileId);
    if (got.outcome === "unread") return got;
    const key = `${prefix}${got.kind}`;
    await deps.objects.putImmutable(key, got.bytes);
    // Deleted while it was read: the copy is left to the collection.
    if ((await files.reader(sessionId, fileId)) === null) {
      return { outcome: "unread", reason: "deleted" };
    }
    return { outcome: "stored", key, kind: got.kind };
  };
  return {
    upToTurn: (sessionId, turn) => files.upToTurn(sessionId, turn),
    async store(sessionId, fileId) {
      const failed = (message: string, error: unknown) =>
        deps.logger.warn(message, {
          session_id: sessionId,
          error_name: error instanceof Error ? error.name : "UnknownError",
        });
      const answer = await read(sessionId, fileId).catch((error) => {
        failed("A file attached to a session's message was not read", error);
        return { outcome: "unread", reason: "failed" } as const;
      });
      // What people are shown of it never holds the file back from the work.
      await files
        .noteUnread(
          sessionId,
          fileId,
          answer.outcome === "unread" ? answer.reason : null,
        )
        .catch((error) =>
          failed("Whether a session's file was read was not kept", error),
        );
      return answer;
    },
  };
}
