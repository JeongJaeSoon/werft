// The entrance other platform domains import (A2 in tests/architecture.test.ts):
// only the names other domains use, not a barrel over the directory.
export {
  additionalContextOf,
  additionalRepositoriesOf,
  additionalRepositoryAllowed,
  ownRepositoryRevoked,
} from "./additional-repositories.ts";
export { agentMark, quotedAgent } from "./agent-marks.ts";
export { seesBudgetAmounts, withoutBudgetAmounts } from "./budget-amounts.ts";
export { EARLIER_THREADS_TOLD, type ToldThread } from "./earlier-work-text.ts";
export { type NeutralizeEvent, neutralFieldsOf } from "./event-codecs.ts";
export {
  type AgentWorkFinder,
  aloneThere,
  outsidersRead,
  type PrivateChannelReader,
  personViewer,
} from "./find-work-part.ts";
export { answerableIn, withFleet } from "./fleet.ts";
export { withFoundBefore } from "./found-by-search.ts";
export {
  appBotAuthor,
  claimGitFieldsOf,
  claimGitOf,
  coAuthorOf,
  coAuthorOfLink,
  sessionUrlOf,
} from "./git-attribution.ts";
export type { InterruptService } from "./interrupt-service.ts";
export { levelOfRuntime } from "./launch-record-read.ts";
export {
  mcpChoiceMismatch,
  mcpChoiceReach,
  type StoredMcpConfirm,
} from "./mcp-confirm.ts";
export type { SessionStartRequest } from "./named-release.ts";
export { agentBudgetZeroError } from "./not-runnable.ts";
export type { SessionOutputSource } from "./output-service.ts";
export type { MessageFileStore } from "./ports/message-files.ts";
export type { SessionFleetReader } from "./ports/session-fleet.ts";
export type { SessionStartChannels } from "./ports/session-start-channels.ts";
export type { RepositoryAttachmentService } from "./repository-attachment-service.ts";
export { fileUnavailable } from "./session-refusals.ts";
export { pathNameOf } from "./session-repository.ts";
export {
  idempotencyConflict,
  type SessionService,
  selfApproval,
} from "./session-service.ts";
export {
  SESSION_SIGNALS,
  type SessionSignalCounts,
} from "./session-signals.ts";
export { ThreadContinued } from "./session-start.ts";
export { startChannelReads } from "./session-start-channel-reads.ts";
export type { SessionStop } from "./session-stop.ts";
export type { ThreadGoneOn } from "./session-threads.ts";
export { viewerFor, viewerOf } from "./session-viewer.ts";
export { assistantThere } from "./status-part.ts";
export type { TextAuthor } from "./turn-text-authors.ts";
export {
  NOT_DONE_LINE_STARTS,
  UNATTENDED_REFUSAL,
  UNATTENDED_WORK_RULE,
} from "./unattended.ts";
