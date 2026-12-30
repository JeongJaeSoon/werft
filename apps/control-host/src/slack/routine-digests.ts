import {
  createPostgresRoutineDigestStore,
  createPostgresSecretStore,
  createPostgresSlackAppStore,
  type Database,
  routineContinueKey,
  routineDigestKey,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import type { SecretBox, SurfaceOutboxWriter } from "@werft-ai/platform";
import { consoleOriginFrom, slackApiUrlFrom } from "../api/slack-config.ts";
import { wireOutboxOutsiders } from "../wiring/channel-reading.ts";
import { createSlackRoutineDigests } from "../wiring/chat-slack.ts";

/** The routine pass's step that puts up digests and lines about undone work. */
export function slackRoutineDigestPass(deps: {
  db: Database;
  environment: Readonly<Record<string, string | undefined>>;
  logger: StructuredLogger;
  secretKey: SecretBox;
  outbox: Pick<SurfaceOutboxWriter, "enqueue">;
  channelMembers: Parameters<
    typeof wireOutboxOutsiders
  >[0]["access"]["channelMembers"];
  slackApiUrl?: string;
  fetch?: typeof fetch;
}) {
  const { db, secretKey } = deps;
  return createSlackRoutineDigests({
    store: createPostgresRoutineDigestStore(db),
    outbox: deps.outbox,
    outsidersIn: wireOutboxOutsiders({
      db,
      apiUrl: deps.slackApiUrl ?? slackApiUrlFrom(deps.environment),
      ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
      appStore: createPostgresSlackAppStore(db, secretKey),
      secrets: () => createPostgresSecretStore(db, secretKey),
      logger: deps.logger,
      access: { channelMembers: deps.channelMembers },
    }),
    continueKey: routineContinueKey,
    digestKey: routineDigestKey,
    consoleOrigin: consoleOriginFrom(deps.environment),
  });
}
