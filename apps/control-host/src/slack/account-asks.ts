import {
  createPostgresAccountAskPassStore,
  createPostgresAgentIdentityStore,
  createPostgresConnectionWaitStore,
  createPostgresLinkedAccountStore,
  createPostgresSecretStore,
  createPostgresSlackAppStore,
  createPostgresSurfaceBindingStore,
} from "@werft-ai/db";
import {
  createConnectionWaitPass,
  type SurfaceOutboxWriter,
} from "@werft-ai/platform";
import { consoleOriginFrom } from "../api/slack-config.ts";
import {
  createSlackAccountAskPass,
  type createSlackBotApi,
  createSlackChannelSharingReader,
} from "../wiring/chat-slack.ts";
import {
  judgesSlackRequester,
  wireOwnAccountWork,
} from "../wiring/slack-account-asks.ts";
import { slackConnectUrl } from "../wiring/slack-shared.ts";
import { slackSessionServices } from "./session-services.ts";

/**
 * The pass's step that asks a turn's requester about their own account, and
 * does what was chosen where a press could not. Before the outbox, so a card
 * goes out in the pass that asks. Then goes on with work whose account was
 * connected. One that fails is logged and leaves the pass its others.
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
  const consoleOrigin = consoleOriginFrom(deps.environment);
  async function step(
    name: string,
    pass: () => Promise<Record<string, number>>,
  ): Promise<void> {
    try {
      const done = await pass();
      if (Object.values(done).some((count) => count > 0)) {
        logger.info(`${name} pass`, done);
      }
    } catch (error) {
      logger.warn(`${name} pass failed`, {
        error: error instanceof Error ? error.name : "error",
      });
    }
  }
  /** What judges a person now, and queues work of theirs. */
  function requester() {
    const { authorization, sessions, codeChannels, channelMembers } =
      slackSessionServices(deps);
    const secrets = createPostgresSecretStore(db, secretKey);
    return {
      secrets: () => secrets,
      botApi: slack,
      authorization,
      agents: createPostgresAgentIdentityStore(db),
      links: createPostgresLinkedAccountStore(db),
      bindings,
      channelMembers,
      sessions,
      codeChannels: codeChannels.gate,
      consoleOrigin,
    };
  }

  await step("Slack account question", async () => {
    const services = requester();
    return createSlackAccountAskPass({
      store: createPostgresAccountAskPassStore(db),
      sharing: createSlackChannelSharingReader({
        apps: createPostgresSlackAppStore(db, secretKey),
        secrets: services.secrets(),
        slack,
        bindings,
      }),
      outbox,
      carryOut: wireOwnAccountWork({ db, ...services, outbox, logger }),
      connectUrl: slackConnectUrl(consoleOrigin),
      consoleOrigin,
      logger,
    })(by);
  });
  await step("Connected work", async () => {
    const services = requester();
    return createConnectionWaitPass({
      store: createPostgresConnectionWaitStore(db),
      sessions: services.sessions,
      codeChannels: services.codeChannels,
      judge: judgesSlackRequester(services),
      logger,
    })(by);
  });
}
