import { viewNoteSeals } from "@werft-ai/platform";
import { wireSlackPresses } from "../../wiring/slack-api.ts";
import type { ApiRouter } from "../app.ts";
import { slackEventsGateOf } from "../rate-limit.ts";
import { registerSlackInteractionRoutes } from "../routes/surface/slack-interactions.ts";
import type { Access } from "./access.ts";
import type { Agents } from "./agents.ts";
import type { Catalog } from "./catalog.ts";
import type { Conversations } from "./conversations.ts";
import type { Databases } from "./databases.ts";
import type { Environment } from "./environment.ts";
import type { GitHubApp } from "./github-app.ts";
import type { Judgments } from "./judgments.ts";
import type { Sessions } from "./sessions.ts";
import type { Slack } from "./slack.ts";

export type SlackPresses = ReturnType<typeof wirePresses>;

export function wirePresses(
  parts: Databases &
    Catalog &
    Access &
    GitHubApp &
    Agents &
    Sessions &
    Slack &
    Conversations &
    Judgments,
) {
  const {
    slackReads,
    proposalStarts,
    access,
    githubOAuth,
    slackLookups,
    slackSigningSecrets,
    secretKey,
    installationConfig,
    pendingRequests,
    catalog,
    interrupts,
    agents,
    routineCards,
  } = parts;
  const slackPresses = wireSlackPresses({
    ...slackReads,
    ...proposalStarts,
    guestsIn: access.channelGuests.guestsIn,
    githubOAuth,
    startChannels: slackLookups.startChannels,
    signingSecrets: slackSigningSecrets,
    viewSeals: viewNoteSeals(secretKey),
    gate: slackEventsGateOf(installationConfig),
    pending: pendingRequests,
    catalog,
    interrupts,
    agentSettings: agents,
    routineCards,
  });
  return { slackPresses };
}

export function publicSlackPressesRoutes(
  router: ApiRouter,
  parts: Environment & SlackPresses,
) {
  const { slackPresses, logger } = parts;
  registerSlackInteractionRoutes(router, {
    interactions: slackPresses.interactions,
    logger,
  });
}

export function slackPressesRoutes(router: ApiRouter, parts: SlackPresses) {
  const { slackPresses } = parts;
  slackPresses.proposalStartRoutes(router);
}
