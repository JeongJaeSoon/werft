import {
  createPostgresSentFiles,
  createPostgresSlackOutboxStore,
  type Database,
} from "@werft-ai/db";
import {
  createWorkerSentFiles,
  type FileSender,
  type SecretKey,
  type SessionOutputSource,
  startPolling,
  type WorkerSentFiles,
} from "@werft-ai/platform";
import type { createCheckpointObjectStore } from "@werft-ai/storage";
import {
  slackOutboxSharing,
  type wireChannelReadAudience,
  wireOutboxReadChecks,
} from "./channel-reading.ts";
import {
  createSlackBotApi,
  createSlackFileUploader,
  postSlackSentFiles,
  slackBotToken,
} from "./chat-slack.ts";
import { slackApiOptions } from "./slack-api.ts";

type SentFilesDeps = Parameters<typeof wireChannelReadAudience>[0] & {
  consoleOrigin: string | null;
  secretKey: SecretKey;
};
type SentFileObjects = Pick<
  ReturnType<typeof createCheckpointObjectStore>,
  "get"
>;

const LOOK_EVERY_MS = 2_000;
/** Turns brought on at once by this process: a file is whole in its memory. */
const TURNS_AT_ONCE = 3;
/** Past the slowest upload of a few files; a turn cut off is taken again. */
const LEASE_MS = 10 * 60_000;

/**
 * The files agents send to Slack: what the agent's tool picks them with and
 * the worker gateway has them checked by. None where the install keeps no
 * objects, as a session's files are not kept there.
 */
export function wireSentFiles(
  db: Database,
  outputs: Pick<SessionOutputSource, "readOutputs">,
  objects: SentFileObjects | undefined,
): {
  tool: { fileSender?: FileSender };
  gateway: { sentFiles?: WorkerSentFiles };
} {
  if (objects === undefined) return { tool: {}, gateway: {} };
  const store = createPostgresSentFiles(db);
  return {
    tool: { fileSender: store },
    gateway: { sentFiles: createWorkerSentFiles({ store, outputs }) },
  };
}

/**
 * Brings one turn's files a step on; how many turns it found. Once `over`
 * aborts, Slack is asked for no more.
 */
export function wireSentFilesStep(
  deps: SentFilesDeps,
  objects: SentFileObjects,
  over: AbortSignal,
): () => Promise<number> {
  const send = deps.fetch ?? fetch;
  const slack = slackApiOptions({
    ...deps,
    fetch: (async (input, init) => {
      over.throwIfAborted();
      return send(input, init);
    }) as typeof fetch,
  });
  const { channelReads, outsidersIn, readByMembersOnly, codeChannels } =
    wireOutboxReadChecks(deps, over);
  const step = {
    store: createPostgresSentFiles(deps.db),
    outbox: createPostgresSlackOutboxStore(deps.db),
    read: ({ key, version }: { key: string; version: string | null }) =>
      objects.get(key, version ?? undefined),
    upload: createSlackFileUploader(slack),
    botToken: (workspaceId: string, slackAppId: string) =>
      slackBotToken(deps.secrets(), workspaceId, slackAppId),
    sharingOf: slackOutboxSharing({ ...deps, slack: createSlackBotApi(slack) }),
    members: deps.access.channelMembers,
    channelReads,
    outsidersIn,
    readByMembersOnly,
    codeChannels,
    consoleOrigin: deps.consoleOrigin,
    logger: deps.logger,
    limit: 1,
    leaseMs: LEASE_MS,
  };
  return () => postSlackSentFiles(step);
}

/** Has this replica put checked files under their answers. */
export function startSentFiles(
  deps: SentFilesDeps,
  objects: SentFileObjects | undefined,
) {
  if (objects === undefined) return [];
  const over = new AbortController();
  const step = wireSentFilesStep(deps, objects, over.signal);
  const lanes = Array.from({ length: TURNS_AT_ONCE }, () =>
    startPolling(
      LOOK_EVERY_MS,
      async (stopped) => {
        while (!stopped() && (await step()) > 0);
      },
      (error) =>
        deps.logger.warn("Files for Slack were not looked at", {
          error: error instanceof Error ? error.name : "error",
        }),
    ),
  );
  return [
    {
      name: "sent-files",
      close: async () => {
        over.abort();
        await Promise.all(lanes.map((lane) => lane.stop()));
      },
    },
  ];
}
