import {
  createPostgresSentFiles,
  createPostgresSlackOutboxStore,
} from "@werft-ai/db";
import {
  type CompanyFileCheck,
  createWorkerSentFiles,
  type FileSender,
  type SecretBox,
  type SessionOutputSource,
  startPolling,
  type WorkerSentFiles,
} from "@werft-ai/platform";
import type { createCheckpointObjectStore } from "@werft-ai/storage";
import {
  slackOutboxSharing,
  slackThreadFiles,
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
  checkFile: CompanyFileCheck;
  secretKey: SecretBox;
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
 * The files agents send to Slack: what the agent's tool picks them with, and
 * what the worker gateway has them checked by. None where the install keeps no
 * objects, as a session's files are not kept there.
 */
export function wireSentFiles(
  deps: Parameters<typeof slackThreadFiles>[0],
  outputs: Pick<SessionOutputSource, "readOutputs">,
  objects: Parameters<typeof createWorkerSentFiles>[0]["objects"] | undefined,
): {
  tool: { fileSender?: FileSender };
  gateway: { sentFiles?: WorkerSentFiles };
} {
  if (objects === undefined) return { tool: {}, gateway: {} };
  const store = createPostgresSentFiles(deps.db);
  const sharingOf = slackThreadFiles(deps);
  const pick: FileSender["pick"] = async (call, paths) => {
    const linkOf = async () => (await store.goesTo(call))?.linkId ?? null;
    const linkId = await linkOf();
    const sharing = linkId === null ? "internal" : await sharingOf(linkId);
    const answer = await store.pick(call, paths);
    if (answer !== "picked") return answer;
    // What Slack just said of its sharing may have ended the thread's part.
    if (linkId === null || (await linkOf()) === null) return "console";
    if (sharing === "internal") return answer;
    return sharing === "external" ? "shared" : "unconfirmed";
  };
  return {
    tool: { fileSender: { availableTo: store.availableTo, pick } },
    gateway: { sentFiles: createWorkerSentFiles({ store, outputs, objects }) },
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
  const step = {
    store: createPostgresSentFiles(deps.db),
    outbox: createPostgresSlackOutboxStore(deps.db),
    read: ({ key, version }: { key: string; version: string | null }) =>
      objects.get(key, version ?? undefined),
    checkFile: deps.checkFile,
    upload: createSlackFileUploader(slack),
    botToken: (workspaceId: string, slackAppId: string) =>
      slackBotToken(deps.secrets(), workspaceId, slackAppId),
    sharingOf: slackOutboxSharing({ ...deps, slack: createSlackBotApi(slack) }),
    members: deps.access.channelMembers,
    ...wireOutboxReadChecks(deps, over),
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
