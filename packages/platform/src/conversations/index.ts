// The entrance other platform domains import (A2 in tests/architecture.test.ts):
// only the names other domains use, not a barrel over the directory.

export { dataBlock } from "../data-block.ts";
export {
  type CodeChannelJudge,
  keptFromCodeChannel,
} from "./code-channel-work.ts";
export {
  type ConversationCallExecutor,
  worthAskingAgain,
} from "./conversation-call-executor.ts";
export type { TurnChannelSharingNow } from "./conversation-repository-reads.ts";
export {
  ASKED_BACK_LINE,
  type ConversationTaskDraft,
  type ConversationTurnSurfaceSubject,
  callerOf,
  fitsSessionMessage,
  READING_LABEL,
  RETRYABLE_SESSION_CODES,
  standingRefusalLine,
  WOKEN_TASK_LINE,
} from "./conversation-tasks.ts";
export type { DmRequester } from "./direct-message-writes.ts";
export {
  answerObject,
  NULLABLE_STRING,
  nullableOneOf,
  readJsonAnswer,
} from "./json-answers.ts";
export type { M1Release } from "./m1-judge.ts";
export { messageOrigin } from "./message-origin.ts";
export {
  mergeSources,
  placeSource,
  readSources,
  SESSION_READ_TOO_MUCH,
  SOURCE_SET_LIMIT,
  type SourceKey,
  type SourcePlace,
  type StoredSourceSet,
  storedSourceSet,
} from "./source-sets.ts";
export {
  type StoredTaskProposal,
  taskProposalResult,
  taskProposalView,
} from "./task-proposal-rules.ts";
export {
  PROPOSED_TASK_LINE,
  STARTER_WORDS_LABEL,
} from "./task-proposal-start.ts";
export type {
  AskedAuthor,
  AuthorStanding,
  CarriedAuthors,
  ReadBefore,
} from "./text-authors.ts";
export {
  shareScopeOf,
  type ThreadOpening,
  type ThreadRoute,
  type ThreadSessionRouter,
} from "./thread-sessions.ts";
export {
  continueThreadWork,
  type ThreadWorkChoice,
  threadWorkChoice,
  threadWorkTarget,
} from "./thread-work.ts";
