import { conversationTurnRuns } from "../conversations/handoff-turns.ts";
import { createPostgresTopicHandoffWakes as createTopicHandoffWakesWith } from "../conversations/handoff-wakes.ts";
import { conversationSessionSourceParticipation as sessionSources } from "../conversations/session-source-participation.ts";
import { takeWords } from "../conversations/work-reads.ts";
import {
  createAssistantDraftStore,
  createPostgresHandoffReader as createHandoffReaderWith,
  createPostgresHandoffStore as createHandoffStoreWith,
} from "../handoffs/index.ts";
import type { Database } from "../queries.ts";
import { slackAskerKind } from "../surface/asker-kind.ts";
import {
  returnsBudgetNotices,
  returnsUnconfirmedNotices,
} from "../surface/returns-unconfirmed-notices.ts";
import { slackSessionPlaceParticipation } from "../surface/session-slack-place.ts";
import { endWaitsOfHandedWork, sessionHasOpenWait } from "../waits/index.ts";
import { answersNotForAll, draftParts } from "./parts.ts";

export { createPostgresConversationHandingStore } from "../conversations/handoff-turns.ts";
export type {
  DueTopicReturns,
  TopicReturnsJudged,
} from "../conversations/handoff-wakes.ts";
export { syncHandOffClosing } from "../conversations/standalone-tasks.ts";
export { createHandoffSaidStops } from "../handoffs/handoff-said-stops.ts";
export * from "../surface/handoff-lines.ts";

/** The work agents hand each other: a session with a wait open goes on. */
export const createPostgresHandoffStore = (
  db: Database,
  onError: Parameters<typeof createHandoffStoreWith>[1]["onError"],
  onUnread: Parameters<typeof createHandoffStoreWith>[1]["onUnread"],
) =>
  createHandoffStoreWith(db, {
    goesOn: sessionHasOpenWait,
    endWaits: endWaitsOfHandedWork,
    placeOf: slackSessionPlaceParticipation.place,
    takeWords,
    answersNotForAll,
    tellUnconfirmed: returnsUnconfirmedNotices.tellSession,
    tellBudget: returnsBudgetNotices.tellSession,
    conversationTurnRuns,
    onError,
    onUnread,
  });

/** What the assistant sends in its person's name. */
export const createPostgresAssistantDraftStore = (db: Database) =>
  createAssistantDraftStore(db, { ...draftParts, goesOn: sessionHasOpenWait });

/** What came back to threads, for the person who asked as Slack knows them now. */
export const createPostgresTopicHandoffWakes = (db: Database) =>
  createTopicHandoffWakesWith(db, {
    ...slackAskerKind,
    answersNotForAll,
    tellUnconfirmed: returnsUnconfirmedNotices.tellTopic,
    tellBudget: returnsBudgetNotices.tellTopic,
  });

/** The work a session was handed and handed on, a deleted source's title withheld. */
export const createPostgresHandoffReader = (db: Database) =>
  createHandoffReaderWith(db, sessionSources.servedTitle);
