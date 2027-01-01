import {
  wireConsoleRoutines,
  wireRoutineCards,
} from "../../wiring/console-routines.ts";
import { wireDmMoves } from "../../wiring/dm-moves.ts";
import { agentSettingRoutes } from "../agent-setting-routes.ts";
import type { ApiRouter } from "../app.ts";
import { conversationConsoleRoutes } from "../conversation-console.ts";
import type { Access } from "./access.ts";
import type { Agents } from "./agents.ts";
import type { Catalog } from "./catalog.ts";
import type { CheckpointStorage } from "./checkpoint-storage.ts";
import type { Databases } from "./databases.ts";
import type { Environment } from "./environment.ts";
import type { Sessions } from "./sessions.ts";
import type { Slack } from "./slack.ts";

export type Conversations = ReturnType<typeof wireConversations>;

export function wireConversations(
  parts: Environment &
    Databases &
    Catalog &
    CheckpointStorage &
    Access &
    Agents &
    Sessions &
    Slack,
) {
  const {
    db,
    logger,
    secretKey,
    authorization,
    agentStore,
    catalog,
    slackLookups,
    inboxNotices,
    deletionRecords,
    slackChannelMembers,
    slackReads,
    sessions,
    slackBotApi,
    channelReads,
    skillObjects,
    slackChannelKinds,
    access,
    slackBindings,
    agents,
  } = parts;
  const conversationConsole = conversationConsoleRoutes({
    db,
    logger,
    secretKey,
    authorization,
    agents: agentStore,
    catalog,
    ...slackLookups,
    ...inboxNotices,
    deletionRecords,
    channelMembers: slackChannelMembers,
    moves: wireDmMoves({
      ...slackReads,
      authorization,
      sessions,
      slack: slackBotApi,
      channelReads,
      objects: skillObjects,
      ...slackLookups.postTexts,
    }),
  });
  const consoleRoutines = wireConsoleRoutines({
    ...slackReads,
    ...slackLookups,
    authorization,
    channelMembers: slackChannelMembers,
    channelSharing: slackChannelKinds,
    channelGuests: access.channelGuests,
    slackBindings,
    catalog,
  });
  const routineCards = wireRoutineCards(db, consoleRoutines);
  const agentSettings = agentSettingRoutes({
    ...slackReads,
    authorization,
    agents: agentStore,
    saveAgentSettings: agents.saveSettings,
    ...slackLookups,
    channelSharing: slackChannelKinds,
    channelReads,
    routines: consoleRoutines,
    routineCards,
    sessions,
    ...conversationConsole.talks,
    deletionRecords,
  });
  return { conversationConsole, routineCards, agentSettings };
}

export function conversationsRoutes(router: ApiRouter, parts: Conversations) {
  const { agentSettings, conversationConsole } = parts;
  agentSettings(router);
  conversationConsole.register(router);
}
