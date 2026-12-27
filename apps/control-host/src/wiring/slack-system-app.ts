// The workspace's own Slack app, installed so that it sends members notices.
import {
  createPostgresSlackSystemAppStore,
  type Database,
  enqueueMemberNotice,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import type { SecretKey, SurfaceAppStore } from "@werft-ai/platform";
import {
  createSlackSystemAppApi,
  createSlackSystemAppService,
  type SlackAppService,
  type SlackSystemAppService,
} from "./chat-slack.ts";
import {
  type SecretStoreSource,
  type SlackConfigStage,
  type SlackServicesStage,
  slackApiOptions,
} from "./slack-api.ts";
import type { Param } from "./slack-shared.ts";

// The image carries this one picture beside the sources.
const ICON = new URL(
  "../../../../assets/branding/werft-face-512.png",
  import.meta.url,
);

/** Also starts what is checked of the workspaces' Slack apps once per start. */
export function startSlackSystemApp(deps: {
  db: Database;
  key: SecretKey;
  authorization: Param<typeof createSlackSystemAppService>["authorization"];
  apiUrl: string;
  fetch?: typeof fetch;
  appStore: Pick<SurfaceAppStore, "linkAppClient">;
  secrets: SecretStoreSource;
  config: SlackConfigStage;
  slack: Pick<SlackServicesStage, "apps" | "linkApps" | "lastNotice">;
  logger: Pick<StructuredLogger, "info" | "warn">;
}): SlackSystemAppService {
  const service = createSlackSystemAppService({
    authorization: deps.authorization,
    store: createPostgresSlackSystemAppStore(deps.db, deps.key),
    apps: deps.appStore,
    secrets: deps.secrets(),
    tokens: deps.config.tokens,
    linkApps: deps.slack.linkApps,
    slackApps: deps.slack.apps,
    api: {
      ...deps.config.api,
      ...createSlackSystemAppApi(slackApiOptions(deps)),
    },
    notify: (notice) => enqueueMemberNotice(deps.db, notice),
    lastNotice: deps.slack.lastNotice,
    icon: () => Bun.file(ICON).bytes(),
    logger: deps.logger,
  });
  checkAppsAtStart(deps.slack.apps, service, deps.logger);
  return service;
}

/**
 * An agent app whose manifest lacks only the events this build subscribes to
 * is sent them, so a deploy needs no recheck per agent; and a workspace's own
 * app that was removed in Slack is found out.
 */
function checkAppsAtStart(
  apps: Pick<SlackAppService, "syncAgentAppManifests">,
  system: Pick<SlackSystemAppService, "checkInstalls">,
  logger: Pick<StructuredLogger, "info" | "warn">,
): void {
  const failed = (message: string) => (error: unknown) =>
    logger.warn(message, {
      error_name: error instanceof Error ? error.name : typeof error,
    });
  void apps
    .syncAgentAppManifests()
    .then((summary) => {
      if (summary.checked > 0)
        logger.info("Slack app manifests checked", summary);
    })
    .catch(failed("The Slack app manifest check failed"));
  void system
    .checkInstalls()
    .catch(failed("The check of the workspaces' own Slack apps failed"));
}
