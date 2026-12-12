// The entrance other platform domains import (A2 in tests/architecture.test.ts):
// only the names other domains use, not a barrel over the directory.
export type {
  ConversationTaskDraft,
  ConversationTurnSurfaceSubject,
} from "./conversation-tasks.ts";
export type {
  SourceKey,
  SourcePlace,
  StoredSourceSet,
} from "./source-sets.ts";
export {
  type StoredTaskProposal,
  taskProposalResult,
  taskProposalView,
} from "./task-proposal-rules.ts";
