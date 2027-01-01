import { createPostgresSlackOutboxStore } from "@werft-ai/db";
import { startMentions } from "../../wiring/github-mentions.ts";
import { wireM1JudgmentRunner } from "../../wiring/m1-judgments.ts";
import { startStarterQuestions } from "../../wiring/starter-questions.ts";
import { wireLookAroundTargetReader } from "../../wiring/werft-mcp-stores.ts";
import { runtimeCanEnroll } from "../conversation-runtime.ts";
import { startConversationTurnNotifier } from "../conversation-turn-notifier.ts";
import type { Access } from "./access.ts";
import type { Achievements } from "./achievements.ts";
import type { Agents } from "./agents.ts";
import type { Catalog } from "./catalog.ts";
import type { Databases } from "./databases.ts";
import type { Environment } from "./environment.ts";
import type { GitHubApp } from "./github-app.ts";
import type { GitHubWork } from "./github-work.ts";
import type { Sessions } from "./sessions.ts";
import type { Slack } from "./slack.ts";

export type Judgments = ReturnType<typeof startJudgments>;

/** The small model's judgments: unmentioned posts, starter questions and GitHub mentions. */
export function startJudgments(
  parts: Environment &
    Databases &
    Catalog &
    Access &
    GitHubApp &
    Agents &
    Sessions &
    Slack &
    GitHubWork &
    Achievements,
) {
  const {
    slackSecretStore,
    slackBotApi,
    authorization,
    slackIdentityStore,
    surfaceBindingStore,
    slackChannelMembers,
    sessions,
    db,
    consoleOrigin,
    github,
    channelReads,
    slackChannelKinds,
    databaseUrl,
    logger,
    agentStore,
    catalog,
    judgeEgressUrl,
    secretKey,
    slackApps,
    interrupts,
    checkText,
  } = parts;
  // What starts a task proposal, for a reply M1 read so and for a press.
  const proposalStarts = {
    secrets: slackSecretStore,
    botApi: slackBotApi,
    authorization,
    agents: slackIdentityStore,
    bindings: surfaceBindingStore,
    channelMembers: slackChannelMembers,
    sessions,
    outbox: createPostgresSlackOutboxStore(db),
    consoleOrigin,
    lookAroundTargets: wireLookAroundTargetReader(db, github),
    channelReads,
    sharing: slackChannelKinds,
  };
  const conversationRuntime = runtimeCanEnroll();
  const conversationTurnNotifier = conversationRuntime
    ? startConversationTurnNotifier(databaseUrl, db, logger)
    : undefined;
  const judging = { db, agents: agentStore, catalog, logger };
  // M1 judges unmentioned Slack posts; without it they wait for the disk's floor.
  const m1Judgments =
    judgeEgressUrl === null
      ? undefined
      : wireM1JudgmentRunner({
          ...judging,
          secretKey,
          egressUrl: judgeEgressUrl,
          proposals: proposalStarts,
          wakeup: conversationTurnNotifier,
        }).start();
  startStarterQuestions({ ...judging, egressUrl: judgeEgressUrl, slackApps });
  const mentions = startMentions({
    ...judging,
    gate: github,
    sessions,
    authorization,
    interrupts,
    checkText,
    consoleOrigin,
    egressUrl: judgeEgressUrl,
  });
  return {
    proposalStarts,
    conversationRuntime,
    conversationTurnNotifier,
    judging,
    m1Judgments,
    mentions,
  };
}
