import type { StructuredLogger } from "@werft-ai/observability";
import type {
  SearchedStartChannels,
  SecretStore,
  SessionStartChannels,
  SurfaceAppStore,
} from "@werft-ai/platform";
import {
  type createSlackBotApi,
  createSlackBotNames,
  createSlackStartChannels,
} from "./chat-slack.ts";

/** Names the channels and bots work started with, for who is looking. */
export function slackStartChannels(deps: {
  api: ReturnType<typeof createSlackBotApi>;
  appStore: SurfaceAppStore;
  secrets: () => SecretStore;
  members: Parameters<typeof createSlackStartChannels>[0]["members"];
  logger: StructuredLogger;
}): SessionStartChannels & SearchedStartChannels {
  const asked = {
    apps: deps.appStore,
    secrets: deps.secrets(),
    slack: deps.api,
    logger: deps.logger,
  };
  return {
    ...createSlackStartChannels({ ...asked, members: deps.members }),
    ...createSlackBotNames(asked),
  };
}
