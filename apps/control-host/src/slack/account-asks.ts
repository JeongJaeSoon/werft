import {
  createPostgresAccountAskPassStore,
  createPostgresAgentIdentityStore,
  createPostgresLinkedAccountStore,
  createPostgresSecretStore,
  createPostgresSlackAppStore,
  createPostgresSurfaceBindingStore,
} from "@werft-ai/db";
import type { SurfaceOutboxWriter } from "@werft-ai/platform";
import { consoleOriginFrom } from "../api/slack-config.ts";
import {
  createSlackAccountAskPass,
  type createSlackBotApi,
  createSlackChannelSharingReader,
} from "../wiring/chat-slack.ts";
import { wireOwnAccountWork } from "../wiring/slack-account-asks.ts";
import { slackConnectUrl } from "../wiring/slack-shared.ts";
import { slackSessionServices } from "./session-services.ts";

/**
 * The pass's step that asks a turn's requester about their own account, and
 * does what was chosen where a press could not. Before the outbox, so a card
 * goes out in the pass that asks. One that fails is logged and leaves the
 * pass its others.
 */
export async function slackAccountAskStep(
  deps: Parameters<typeof slackSessionServices>[0] & {
    slack: ReturnType<typeof createSlackBotApi>;
    outbox: Pick<SurfaceOutboxWriter, "enqueue" | "readerLocale">;
  },
  by: { limit: number; deadline: number },
): Promise<void> {
  const { db, logger, secretKey, slack, outbox } = deps;
  const bindings = createPostgresSurfaceBindingStore(db);
  try {
    const { authorization, sessions, channelGuests } =
      slackSessionServices(deps);
    const secrets = createPostgresSecretStore(db, secretKey);
    const consoleOrigin = consoleOriginFrom(deps.environment);
    const pass = createSlackAccountAskPass({
      store: createPostgresAccountAskPassStore(db),
      guests: channelGuests,
      sharing: createSlackChannelSharingReader({
        apps: createPostgresSlackAppStore(db, secretKey),
        secrets,
        slack,
        bindings,
      }),
      outbox,
      carryOut: wireOwnAccountWork({
        db,
        secrets: () => secrets,
        botApi: slack,
        authorization,
        agents: createPostgresAgentIdentityStore(db),
        links: createPostgresLinkedAccountStore(db),
        bindings,
        sessions,
        outbox,
        consoleOrigin,
        logger,
      }),
      connectUrl: slackConnectUrl(consoleOrigin),
      consoleOrigin,
      logger,
    });
    const done = await pass(by);
    if (Object.values(done).some((count) => count > 0)) {
      logger.info("Slack account question pass", done);
    }
  } catch (error) {
    logger.warn("Slack account question pass failed", {
      error: error instanceof Error ? error.name : "error",
    });
  }
}
