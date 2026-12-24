// The entrance other platform domains import (A2 in tests/architecture.test.ts):
// only the names other domains use, not a barrel over the directory.
export {
  type ConversationTaskDraft,
  type ConversationTurnSurfaceSubject,
  RETRYABLE_SESSION_CODES,
} from "./conversation-tasks.ts";
export { dataBlock } from "./data-block.ts";
export {
  SESSION_READ_TOO_MUCH,
  type SourceKey,
  type SourcePlace,
  type StoredSourceSet,
} from "./source-sets.ts";
export {
  type StoredTaskProposal,
  taskProposalResult,
  taskProposalView,
} from "./task-proposal-rules.ts";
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
