// The workspace's own Slack app, installed so that it sends members notices.
import {
  createPostgresSlackSystemAppStore,
  type Database,
  enqueueMemberNotice,
  nameAssistants,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import type { SecretBox } from "@werft-ai/platform";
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
  key: SecretBox;
  authorization: Param<typeof createSlackSystemAppService>["authorization"];
  apiUrl: string;
  fetch?: typeof fetch;
  appStore: Param<typeof createSlackSystemAppService>["apps"];
  secrets: SecretStoreSource;
  config: Pick<SlackConfigStage, "api" | "tokens">;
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
  checkAppsAtStart(deps.db, deps.slack.apps, service, deps.logger);
  return service;
}

/** How soon an app's name follows a language or a config token set later. */
const NAME_CHECK_MS = 60 * 60_000;

/**
 * An agent app whose manifest lacks only the events this build subscribes to
 * is sent them, so a deploy needs no recheck per agent; a workspace's own app
 * that was removed in Slack is found out, and its name and the assistant's
 * kept up with.
 */
function checkAppsAtStart(
  db: Database,
  apps: Pick<SlackAppService, "syncAgentAppManifests">,
  system: Pick<SlackSystemAppService, "checkInstalls" | "syncNames">,
  logger: Pick<StructuredLogger, "info" | "warn">,
): void {
  const failed = (message: string) => (error: unknown) =>
    logger.warn(message, {
      error_name: error instanceof Error ? error.name : typeof error,
    });
  const syncNames = () =>
    void system
      .syncNames()
      .then((summary) => {
        if (summary.sent + summary.failed > 0)
          logger.info("The workspaces' own Slack apps named", summary);
      })
      .catch(failed("The names of the workspaces' own Slack apps failed"));
  const syncAgentApps = (only?: "assistant") =>
    void nameAssistants(db)
      .catch(failed("The assistants were not named"))
      .then(() => apps.syncAgentAppManifests(only))
      .then((summary) => {
        if (only ? summary.sent + summary.failed > 0 : summary.checked > 0)
          logger.info("Slack app manifests checked", summary);
      })
      .catch(failed("The Slack app manifest check failed"));
  syncNames();
  syncAgentApps();
  setInterval(() => {
    syncNames();
    syncAgentApps("assistant");
  }, NAME_CHECK_MS).unref();
  void system
    .checkInstalls()
    .catch(failed("The check of the workspaces' own Slack apps failed"));
}
