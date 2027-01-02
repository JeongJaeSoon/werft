import {
  createPostgresConversationCalls,
  createPostgresConversationReadToolStore,
  createPostgresConversationTurnQueue,
} from "@werft-ai/db";
import { createConversationRuntimeTurns } from "@werft-ai/platform";
import { wireConversationReads } from "../../wiring/conversation-repository-reads.ts";
import { wireTalkFolding } from "../../wiring/talk-folding.ts";
import { turnPickUpCheck } from "../../wiring/turn-pick-up-check.ts";
import { startAgentMemory } from "../agent-memory.ts";
import { turnHandOut } from "../gateway-wiring.ts";
import type { Access } from "./access.ts";
import type { Achievements } from "./achievements.ts";
import type { Agents } from "./agents.ts";
import type { Catalog } from "./catalog.ts";
import type { CheckpointStorage } from "./checkpoint-storage.ts";
import type { Conversations } from "./conversations.ts";
import type { Databases } from "./databases.ts";
import type { Environment } from "./environment.ts";
import type { GitHubApp } from "./github-app.ts";
import type { Judgments } from "./judgments.ts";
import type { WerftMcp } from "./werft-mcp.ts";

export type ConversationTurns = ReturnType<typeof wireConversationTurns>;

export function wireConversationTurns(
  parts: Environment &
    Databases &
    Catalog &
    CheckpointStorage &
    Access &
    GitHubApp &
    Agents &
    Conversations &
    Achievements &
    Judgments &
    WerftMcp,
) {
  const {
    db,
    secretKey,
    judging,
    slackLookups,
    judgeEgressUrl,
    counters,
    slackReads,
    tools,
    proposalStarts,
    slackBotApi,
    slackChannelMembers,
    work,
    agentStatus,
    github,
    catalog,
    channelReads,
    agents,
    routineCards,
    workStops,
    deletionRecords,
    sessionPlace,
    logger,
    heartbeatDb,
    conversationTurnNotifier,
    consoleOrigin,
    authorization,
  } = parts;
  const conversationCallStore = createPostgresConversationCalls(db);
  const turnQueueOn = (on: typeof db) =>
    createPostgresConversationTurnQueue(on, secretKey);
  const conversationTurnQueue = turnQueueOn(db);
  const conversationReadToolStore = createPostgresConversationReadToolStore(db);
  const fold = wireTalkFolding(judging, slackLookups.postTexts, judgeEgressUrl);
  const conversationReads = wireConversationReads(counters.topicSessionsMoved, {
    ...slackLookups,
    ...slackLookups.postTexts,
    ...slackReads,
    tools,
    ...proposalStarts,
    store: conversationReadToolStore,
    slack: slackBotApi,
    door: slackChannelMembers,
    work: work.deps,
    status: agentStatus.deps,
    gate: github,
    catalog,
    channels: channelReads,
    agents,
    routineCards,
    workStops,
    secretKey,
  });
  const agentMemory = startAgentMemory(
    db,
    deletionRecords,
    sessionPlace,
    logger,
  );
  const conversationTurns = createConversationRuntimeTurns({
    queue: conversationTurnQueue,
    beats: turnQueueOn(heartbeatDb),
    memory: agentMemory.conversationFolders,
    earlierReads: conversationReadToolStore.earlierReads,
    pickUpCheck: turnPickUpCheck({
      ...slackReads,
      slack: slackBotApi,
      consoleOrigin,
      authorization,
    }),
    wakeup: conversationTurnNotifier,
    ...turnHandOut(conversationCallStore, fold),
    everyTurnTools: conversationReads.everyTurnTools,
    topicSessions: conversationReads.topicSessionChecks,
    logger,
  });
  return {
    conversationCallStore,
    conversationTurnQueue,
    conversationReads,
    agentMemory,
    conversationTurns,
  };
}
