import {
  createPostgresCodeChannelStore,
  createPostgresHandoffLineStore,
} from "@werft-ai/db";
import { messageOf } from "@werft-ai/platform";
import { wireAuthorization } from "../wiring/authorization.ts";
import { wireCodeChannelGate } from "../wiring/channel-reading.ts";
import {
  createOutboxSlackNoticeSink,
  createSlackBotApi,
  createSlackCodeChannelApi,
  createSlackCodeChannelPass,
} from "../wiring/chat-slack.ts";
import { slackApiOptions } from "../wiring/slack-api.ts";

type PassDeps = Parameters<typeof createSlackCodeChannelPass>[0];

/**
 * The pass's step for work moved to code channels: before the outbox, so its
 * lines go out in the same pass. One that fails leaves the pass its others.
 */
export async function slackCodeChannelStep(
  deps: Parameters<typeof wireAuthorization>[0] &
    Pick<PassDeps, "botToken" | "consoleOrigin" | "leaseMs"> & {
      outbox: Parameters<typeof createOutboxSlackNoticeSink>[0] &
        PassDeps["outbox"];
    },
  options: { limit: number; deadline: number },
): Promise<void> {
  const { db, logger } = deps;
  try {
    const slack = slackApiOptions(deps);
    const { channelPlace } = createSlackBotApi(slack);
    const did = await createSlackCodeChannelPass({
      store: createPostgresCodeChannelStore(db),
      lines: createPostgresHandoffLineStore(db),
      slack: {
        ...createSlackCodeChannelApi(slack),
        ...(channelPlace === undefined ? {} : { channelPlace }),
      },
      gate: wireCodeChannelGate({ ...deps, access: wireAuthorization(deps) }),
      outbox: deps.outbox,
      notices: createOutboxSlackNoticeSink(deps.outbox),
      botToken: deps.botToken,
      consoleOrigin: deps.consoleOrigin,
      logger,
      leaseMs: deps.leaseMs,
    })(options);
    if (did.opened + did.told + did.ended > 0) {
      logger.info("Slack code channels pass", did);
    }
  } catch (error) {
    logger.warn("Slack code channels pass failed", { error: messageOf(error) });
  }
}
